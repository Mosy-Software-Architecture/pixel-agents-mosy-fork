import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { HookProvider } from '../../core/src/provider.js';
import { resendAgentActivity } from '../src/agentActivityResend.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import {
  seedProvisionalAgentSetting,
  seedSessionInfo,
  settleSessionInfo,
  updateSessionInfo,
} from '../src/sessionInfo.js';
import { processTranscriptLine, setHookProvider } from '../src/transcriptParser.js';
import type { AgentState } from '../src/types.js';

/**
 * The session's name, colour and agent setting over each character: seeded
 * from the transcript when watching starts, then kept current record by
 * record, and re-sent to a connecting office.
 */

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
    hookDelivered: false,
    contextTokens: 0,
    maxContextTokens: 200_000,
    ...overrides,
  } as AgentState;
}

const line = (record: Record<string, unknown>) => JSON.stringify(record) + '\n';

describe('session info', () => {
  let dir: string;
  let agents: AgentStateStore;
  let messages: Array<Record<string, unknown>>;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-session-info-'));
    agents = new AgentStateStore();
    messages = [];
    agents.on('broadcast', (msg) => messages.push(msg as Record<string, unknown>));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function agentOn(body: string): AgentState {
    const file = path.join(dir, 'session.jsonl');
    fs.writeFileSync(file, body);
    const agent = createTestAgent({ jsonlFile: file });
    agents.set(1, agent);
    return agent;
  }

  it('seeds an adopted agent with its name, colour and agent setting', () => {
    const agent = agentOn(
      line({ type: 'ai-title', aiTitle: 'Generated' }) +
        line({ type: 'custom-title', customTitle: 'lead' }) +
        line({ type: 'agent-color', agentColor: 'Red' }) +
        line({ type: 'agent-setting', agentSetting: 'tools:lead' }) +
        line({ type: 'user' }),
    );
    seedSessionInfo(1, agents, claudeProvider);
    expect(agent.sessionInfo).toEqual({
      title: 'lead',
      titleIsUsers: true,
      color: 'red',
      agentSetting: 'tools:lead',
    });
    expect(messages).toEqual([
      { type: 'agentSessionInfo', id: 1, title: 'lead', color: 'red', agentSetting: 'tools:lead' },
    ]);
  });

  it('tells the office nothing for a session with nothing to show', () => {
    agentOn(line({ type: 'user' }) + line({ type: 'last-prompt', lastPrompt: 'hi' }));
    seedSessionInfo(1, agents, claudeProvider);
    expect(messages).toEqual([]);
  });

  it('keeps a rename over a later generated title, and follows colour changes', () => {
    const agent = agentOn('');
    seedSessionInfo(1, agents, claudeProvider);
    const read = (record: Record<string, unknown>) =>
      updateSessionInfo(1, agent, agents, record, claudeProvider);

    read({ type: 'ai-title', aiTitle: 'Fix the login bug' });
    read({ type: 'custom-title', customTitle: 'login' });
    read({ type: 'ai-title', aiTitle: 'Something else' });
    read({ type: 'agent-color', agentColor: 'blue' });
    read({ type: 'agent-color', agentColor: 'default' });
    // The same name again (Claude Code re-appends it): no new message.
    read({ type: 'custom-title', customTitle: 'login' });

    expect(messages.map((m) => [m.title, m.color])).toEqual([
      ['Fix the login bug', undefined],
      ['login', undefined],
      ['login', 'blue'],
      ['login', undefined],
    ]);
  });

  it('reads the records as transcript lines arrive', () => {
    setHookProvider(claudeProvider);
    const agent = agentOn('');
    processTranscriptLine(
      1,
      JSON.stringify({ type: 'custom-title', customTitle: 'marketing' }),
      agents,
      new Map(),
      new Map(),
    );
    expect(agent.sessionInfo?.title).toBe('marketing');
    expect(messages).toContainEqual({
      type: 'agentSessionInfo',
      id: 1,
      title: 'marketing',
      color: undefined,
      agentSetting: undefined,
    });
  });

  it('re-sends it to a connecting office, after the context', () => {
    agents.set(
      1,
      createTestAgent({
        contextTokens: 10_000,
        sessionInfo: { title: 'lead', titleIsUsers: true, color: 'red' },
      }),
    );
    agents.set(2, createTestAgent({ id: 2 }));
    const sent: Array<Record<string, unknown>> = [];
    resendAgentActivity((msg) => sent.push(msg), agents);
    expect(sent.map((m) => m.type)).toEqual(['agentContextUsage', 'agentSessionInfo']);
    expect(sent[1]).toMatchObject({ id: 1, title: 'lead', color: 'red' });
  });
});

/**
 * MOS-1196: the CLI writes no transcript until the session's first message,
 * so a role's session launched with no prompt had no agent setting and its
 * card sat in Development. Until the transcript is read, the agent it was
 * launched as (else the registry's) stands in; the transcript then says.
 */
describe('agent setting before the transcript', () => {
  let dir: string;
  let file: string;
  let agents: AgentStateStore;
  let messages: Array<Record<string, unknown>>;
  const sessionId = 'a1c6abcb-944c-45bb-8818-f5f14278739f';

  /** The registry naming `agent` for the session. */
  const registry = (agent: string): HookProvider => ({
    ...claudeProvider,
    liveSessions: () => [{ sessionId, pid: 1, kind: 'background', agent }],
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-provisional-agent-'));
    file = path.join(dir, `${sessionId}.jsonl`);
    agents = new AgentStateStore();
    messages = [];
    agents.on('broadcast', (msg) => messages.push(msg as Record<string, unknown>));
    agents.set(1, createTestAgent({ sessionId, jsonlFile: file }));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const agent = () => agents.get(1)!;
  const agentSettings = () =>
    messages.filter((m) => m.type === 'agentSessionInfo').map((m) => m.agentSetting);

  it('stands in with the agent the office launched it as, and tells the office', () => {
    seedProvisionalAgentSetting(1, agents, registry('other:platform'), 'casita:charalanda');
    expect(agent().sessionInfo).toEqual({
      agentSetting: 'casita:charalanda',
      agentSettingProvisional: true,
    });
    // The office never sees the flag: only the agent setting.
    expect(messages).toEqual([
      {
        type: 'agentSessionInfo',
        id: 1,
        title: undefined,
        color: undefined,
        agentSetting: 'casita:charalanda',
      },
    ]);
  });

  it("a session launched elsewhere goes by the registry's agent", () => {
    seedProvisionalAgentSetting(1, agents, registry('casita:charalanda'));
    expect(agent().sessionInfo?.agentSetting).toBe('casita:charalanda');
  });

  it('stands in for nothing when the transcript already has lines, or nothing names an agent', () => {
    seedProvisionalAgentSetting(1, agents, claudeProvider);
    expect(agent().sessionInfo).toBeUndefined();
    fs.writeFileSync(file, line({ type: 'user' }));
    seedProvisionalAgentSetting(1, agents, registry('casita:charalanda'), 'casita:charalanda');
    expect(agent().sessionInfo).toBeUndefined();
    expect(messages).toEqual([]);
  });

  it('never replaces an agent setting the transcript gave', () => {
    agent().sessionInfo = { agentSetting: 'tools:lead' };
    seedProvisionalAgentSetting(1, agents, claudeProvider, 'casita:charalanda');
    expect(agent().sessionInfo).toEqual({ agentSetting: 'tools:lead' });
  });

  it("survives watching an empty transcript, then the transcript's own replaces it", () => {
    seedProvisionalAgentSetting(1, agents, claudeProvider, 'casita:charalanda');
    fs.writeFileSync(file, '');
    seedSessionInfo(1, agents, claudeProvider);
    expect(agent().sessionInfo?.agentSetting).toBe('casita:charalanda');

    for (const record of [
      { type: 'custom-title', customTitle: 'charalanda' },
      { type: 'agent-setting', agentSetting: 'charalanda-casita:charalanda' },
    ]) {
      updateSessionInfo(1, agent(), agents, record, claudeProvider);
    }
    settleSessionInfo(1, agent(), agents);
    expect(agent().sessionInfo).toEqual({
      title: 'charalanda',
      titleIsUsers: true,
      agentSetting: 'charalanda-casita:charalanda',
    });
    expect(agentSettings()).toEqual([
      'casita:charalanda',
      'casita:charalanda',
      'charalanda-casita:charalanda',
    ]);
  });

  it('a transcript that exists when watching starts says, whatever stood in', () => {
    seedProvisionalAgentSetting(1, agents, claudeProvider, 'casita:charalanda');
    fs.writeFileSync(file, line({ type: 'agent-setting', agentSetting: 'tools:lead' }));
    seedSessionInfo(1, agents, claudeProvider);
    expect(agent().sessionInfo).toEqual({ agentSetting: 'tools:lead' });
  });

  it("goes once the transcript's lines are read and name no agent", () => {
    seedProvisionalAgentSetting(1, agents, registry('casita:charalanda'));
    updateSessionInfo(
      1,
      agent(),
      agents,
      { type: 'custom-title', customTitle: 'x' },
      claudeProvider,
    );
    expect(agent().sessionInfo?.agentSetting).toBe('casita:charalanda');
    settleSessionInfo(1, agent(), agents);
    expect(agent().sessionInfo).toEqual({ title: 'x', titleIsUsers: true });
    expect(agentSettings().at(-1)).toBeUndefined();
    // Settled once: nothing more to drop.
    const sent = messages.length;
    settleSessionInfo(1, agent(), agents);
    expect(messages).toHaveLength(sent);
  });
});
