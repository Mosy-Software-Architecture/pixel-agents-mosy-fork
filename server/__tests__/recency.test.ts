import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resendAgentActivity } from '../src/agentActivityResend.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { RECENCY_SEND_MIN_GAP_MS } from '../src/constants.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import { recencyFromRecord, transcriptRecency } from '../src/providers/hook/claude/recency.js';
import { flushRecency, laterRecency, recencyDue, seedRecency } from '../src/recency.js';
import { processTranscriptLine, setHookProvider } from '../src/transcriptParser.js';
import type { AgentState } from '../src/types.js';

/**
 * The card's recency: when the user last prompted each agent (its ring) and
 * when the agent last did something (the age after its "Idle"), read off the
 * transcript by the provider, seeded when watching starts, moved record by
 * record, and told to the office.
 */

const T0 = Date.parse('2026-12-02T10:00:00.000Z');
const iso = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

const prompt = (at: number, text = 'do it') => ({
  type: 'user',
  timestamp: iso(at),
  message: { role: 'user', content: text },
});
const assistant = (at: number) => ({
  type: 'assistant',
  timestamp: iso(at),
  message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
});
const toolResult = (at: number) => ({
  type: 'user',
  timestamp: iso(at),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] },
});
const turnEnd = (at: number) => ({
  type: 'system',
  subtype: 'turn_duration',
  timestamp: iso(at),
  durationMs: 1,
});
const localCommand = (at: number) => ({
  type: 'user',
  timestamp: iso(at),
  message: { role: 'user', content: '<command-name>/color</command-name>' },
});

const line = (record: Record<string, unknown>) => JSON.stringify(record);

describe('the Claude reading of a record', () => {
  it('a typed prompt is the user speaking, never the agent working', () => {
    expect(recencyFromRecord(prompt(0))).toEqual({ promptAt: T0 });
    expect(recencyFromRecord(prompt(0, '<bash-input>ls</bash-input>'))).toEqual({ promptAt: T0 });
  });

  it("the agent's output, its tools' results and progress, and a turn's end are activity", () => {
    expect(recencyFromRecord(assistant(1))).toEqual({ activityAt: T0 + 1 });
    expect(recencyFromRecord(toolResult(2))).toEqual({ activityAt: T0 + 2 });
    expect(recencyFromRecord({ type: 'progress', timestamp: iso(3) })).toEqual({
      activityAt: T0 + 3,
    });
    expect(recencyFromRecord(turnEnd(4))).toEqual({ activityAt: T0 + 4 });
  });

  it('a local command, a notice, bookkeeping or an untimed record move nothing', () => {
    expect(recencyFromRecord(localCommand(0))).toBeNull();
    expect(recencyFromRecord({ ...prompt(0), origin: { kind: 'task-notification' } })).toBeNull();
    expect(
      recencyFromRecord({ type: 'system', subtype: 'local_command', timestamp: iso(0) }),
    ).toBeNull();
    expect(recencyFromRecord({ type: 'file-history-snapshot', timestamp: iso(0) })).toBeNull();
    expect(recencyFromRecord({ type: 'assistant' })).toBeNull();
    expect(recencyFromRecord('not a record')).toBeNull();
  });
});

describe('transcriptRecency: read back from the end', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-recency-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const transcript = (records: Array<Record<string, unknown>>) => {
    const file = path.join(dir, 'session.jsonl');
    fs.writeFileSync(file, records.map(line).join('\n') + '\n');
    return file;
  };

  it('finds the newest prompt and the newest activity', () => {
    const file = transcript([
      prompt(0),
      assistant(1000),
      prompt(5000),
      toolResult(6000),
      turnEnd(7000),
      localCommand(9000),
      { type: 'last-prompt', lastPrompt: 'x' },
    ]);
    expect(transcriptRecency(file)).toEqual({ promptAt: T0 + 5000, activityAt: T0 + 7000 });
  });

  it('leaves out what it does not find within its reach', () => {
    const filler = {
      ...assistant(2000),
      message: { content: [{ type: 'text', text: 'x'.repeat(300 * 1024) }] },
    };
    const file = transcript([prompt(0), filler]);
    expect(transcriptRecency(file)).toEqual({ promptAt: T0, activityAt: T0 + 2000 });
    expect(transcriptRecency(file, 1024)).toEqual({});
    expect(transcriptRecency(path.join(dir, 'missing.jsonl'))).toEqual({});
  });
});

function createTestAgent(overrides: Partial<AgentState> = {}): AgentState {
  return {
    id: 1,
    sessionId: 'session',
    isExternal: true,
    projectDir: '/test',
    jsonlFile: '/test/session.jsonl',
    fileOffset: 0,
    lineBuffer: '',
    activeToolIds: new Set(),
    activeToolStatuses: new Map(),
    activeToolNames: new Map(),
    activeSubagentToolIds: new Map(),
    activeSubagentToolNames: new Map(),
    backgroundSpawns: new Map(),
    isWaiting: false,
    permissionSent: false,
    hadToolsInTurn: false,
    lastDataAt: 0,
    linesProcessed: 0,
    seenUnknownRecordTypes: new Set(),
    hookDelivered: true,
    contextTokens: 0,
    maxContextTokens: 200_000,
    ...overrides,
  } as AgentState;
}

describe('laterRecency and recencyDue', () => {
  it('each time only moves forward', () => {
    expect(laterRecency({ promptAt: 5, activityAt: 9 }, { promptAt: 3, activityAt: 10 })).toEqual({
      promptAt: 5,
      activityAt: 10,
    });
    expect(laterRecency(undefined, { activityAt: 1 })).toEqual({ activityAt: 1 });
    expect(laterRecency({ promptAt: 2 }, null)).toEqual({ promptAt: 2 });
  });

  it('a prompt is due at once, activity during a turn at most once a gap', () => {
    const sent = { promptAt: 1, activityAt: 2, sentAt: 1000 };
    expect(recencyDue({ recency: {} }, 0)).toBe(false);
    expect(recencyDue({ recency: { activityAt: 2 } }, 0)).toBe(true);
    expect(recencyDue({ recency: { promptAt: 1, activityAt: 2 }, recencySent: sent }, 1001)).toBe(
      false,
    );
    expect(
      recencyDue(
        { recency: { promptAt: 3, activityAt: 2 }, recencySent: sent, turnActive: true },
        1001,
      ),
    ).toBe(true);
    const moved = { promptAt: 1, activityAt: 5 };
    expect(recencyDue({ recency: moved, recencySent: sent, turnActive: true }, 1001)).toBe(false);
    expect(
      recencyDue(
        { recency: moved, recencySent: sent, turnActive: true },
        1000 + RECENCY_SEND_MIN_GAP_MS,
      ),
    ).toBe(true);
    expect(recencyDue({ recency: moved, recencySent: sent, turnActive: false }, 1001)).toBe(true);
  });
});

describe("an agent's recency in the office", () => {
  let dir: string;
  let agents: AgentStateStore;
  let messages: Array<Record<string, unknown>>;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-recency-agent-'));
    agents = new AgentStateStore();
    messages = [];
    agents.on('broadcast', (msg) => messages.push(msg as Record<string, unknown>));
    setHookProvider(claudeProvider);
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('seeds from the transcript, keeps an older one across a new file, and tells the office', () => {
    const file = path.join(dir, 'a.jsonl');
    fs.writeFileSync(file, [prompt(0), assistant(1000)].map(line).join('\n') + '\n');
    const agent = createTestAgent({ jsonlFile: file });
    agents.set(1, agent);
    seedRecency(1, agents, claudeProvider);
    expect(messages).toEqual([
      { type: 'agentRecency', id: 1, promptAt: T0, activityAt: T0 + 1000 },
    ]);

    // A /clear's new transcript starts with the command, no prompt: the
    // ring keeps the old prompt.
    const cleared = path.join(dir, 'b.jsonl');
    fs.writeFileSync(cleared, line(localCommand(2000)) + '\n');
    agent.jsonlFile = cleared;
    messages.length = 0;
    seedRecency(1, agents, claudeProvider);
    expect(agent.recency).toEqual({ promptAt: T0, activityAt: T0 + 1000 });
    expect(messages).toEqual([]);
  });

  it('moves with each record, and the poll tells the office', () => {
    const agent = createTestAgent();
    agents.set(1, agent);
    const read = (record: Record<string, unknown>) =>
      processTranscriptLine(1, line(record), agents, new Map(), new Map());

    read(prompt(0));
    read(assistant(1000));
    expect(agent.recency).toEqual({ promptAt: T0, activityAt: T0 + 1000 });
    flushRecency(1, agent, agents);
    const sent = messages.filter((m) => m.type === 'agentRecency');
    expect(sent).toEqual([{ type: 'agentRecency', id: 1, promptAt: T0, activityAt: T0 + 1000 }]);

    // Nothing new: nothing sent.
    flushRecency(1, agent, agents);
    expect(messages.filter((m) => m.type === 'agentRecency')).toHaveLength(1);
  });

  it('is re-sent to a connecting office', () => {
    const agent = createTestAgent({ recency: { promptAt: T0, activityAt: T0 + 5 } });
    agents.set(1, agent);
    agents.set(2, createTestAgent({ id: 2 }));
    const sent: Array<Record<string, unknown>> = [];
    resendAgentActivity((m) => sent.push(m), agents);
    expect(sent.filter((m) => m.type === 'agentRecency')).toEqual([
      { type: 'agentRecency', id: 1, promptAt: T0, activityAt: T0 + 5 },
    ]);
  });
});
