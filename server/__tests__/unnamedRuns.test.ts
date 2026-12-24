import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StateAdapter } from '../../core/src/adapter.js';
import type { PersistedAgent } from '../../core/src/schemas.js';
import { AgentRuntime } from '../src/agentRuntime.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { EXTERNAL_SCAN_INTERVAL_MS } from '../src/constants.js';
import { scanExternalDir } from '../src/fileWatcher.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import { isUnnamedRun } from '../src/providers/hook/claude/unnamedRuns.js';
import { removeTempDir } from './helpers/removeTempDir.js';

/** Unnamed `claude -p` runs are nobody's agent (MOS-1381). */

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const record = (entrypoint?: string, pad = '') => ({
  type: 'user',
  message: { role: 'user', content: `review this ${pad}` },
  ...(entrypoint ? { entrypoint } : {}),
});
const NAMED = { type: 'custom-title', customTitle: 'prueba' };
/** Past the global scan's minimum size. */
const PAD = 'x'.repeat(8 * 1024);

let root: string;
let projectDir: string;
let sessionsDir: string;
let store: AgentStateStore;
let runtime: AgentRuntime;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-unnamed-'));
  vi.stubEnv('HOME', root);
  vi.stubEnv('USERPROFILE', root);
  projectDir = path.join(root, '.claude', 'projects', '-private-var-folders-x');
  sessionsDir = path.join(root, '.claude', 'sessions');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(sessionsDir);
  store = new AgentStateStore();
  runtime = new AgentRuntime(store, claudeProvider);
  runtime.watchAllSessions.current = true;
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  runtime.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  removeTempDir(root);
});

function transcript(n: number, records: object[]): string {
  const file = path.join(projectDir, `${uuid(n)}.jsonl`);
  fs.writeFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return file;
}

function register(n: number, entry: object): void {
  fs.writeFileSync(
    path.join(sessionsDir, `${n}.json`),
    JSON.stringify({ pid: process.pid, sessionId: uuid(n), ...entry }),
  );
}

describe('isUnnamedRun', () => {
  it.each([
    ['a claude -p run', [record('sdk-cli')], true],
    [
      'one with only a generated title',
      [record('sdk-cli'), { type: 'ai-title', aiTitle: 'X' }],
      true,
    ],
    ['a named claude -p run', [NAMED, record('sdk-cli')], false],
    ['an interactive or background session', [record('cli')], false],
    ['a VS Code session', [record('claude-vscode')], false],
    ['a run resumed in a terminal', [record('sdk-cli'), record('cli')], false],
    ['a transcript that says nothing', [record()], false],
  ])('%s', (_name, records, expected) => {
    expect(isUnnamedRun(transcript(1, records), sessionsDir)).toBe(expected);
  });

  it('asks the registry while the transcript has no entrypoint', () => {
    const file = path.join(projectDir, `${uuid(1)}.jsonl`);
    register(1, { entrypoint: 'sdk-cli', name: 'rv10-d9', nameSource: 'derived' });
    expect(isUnnamedRun(file, sessionsDir)).toBe(true);
    register(1, { entrypoint: 'sdk-cli', name: 'prueba', nameSource: 'user' });
    expect(isUnnamedRun(file, sessionsDir)).toBe(false);
    register(1, { entrypoint: 'cli', name: 'workspace-a1', nameSource: 'derived' });
    expect(isUnnamedRun(file, sessionsDir)).toBe(false);
  });
});

describe('adoption through hooks', () => {
  function run(n: number, file: string): void {
    const base = { session_id: uuid(n), transcript_path: file, cwd: '/private/var/folders/x' };
    runtime.handleHookEvent('claude', {
      ...base,
      hook_event_name: 'SessionStart',
      source: 'startup',
    });
    runtime.handleHookEvent('claude', {
      ...base,
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      tool_input: { file_path: '/a.ts' },
    });
  }

  it('leaves an unnamed run out, its transcript untouched', () => {
    const file = transcript(1, [record('sdk-cli')]);
    const before = fs.readFileSync(file, 'utf8');
    run(1, file);
    expect(store.size).toBe(0);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('adopts a named run and an interactive session', () => {
    run(1, transcript(1, [NAMED, record('sdk-cli')]));
    run(2, transcript(2, [record('cli')]));
    expect([...store.values()].map((a) => a.sessionId)).toEqual([uuid(1), uuid(2)]);
  });

  it('adopts an unnamed run once the user resumes it in a terminal', () => {
    const file = transcript(1, [record('sdk-cli')]);
    run(1, file);
    fs.appendFileSync(file, `${JSON.stringify(record('cli'))}\n`);
    run(1, file);
    expect(store.size).toBe(1);
  });
});

describe('adoption by the transcript scanners', () => {
  it('the global scan takes the named run only', () => {
    transcript(1, [record('sdk-cli', PAD)]);
    transcript(2, [NAMED, record('sdk-cli', PAD)]);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    runtime.startExternalScanning(path.join(root, 'elsewhere'));
    vi.advanceTimersByTime(EXTERNAL_SCAN_INTERVAL_MS * 2);
    expect([...store.values()].map((a) => a.sessionId)).toEqual([uuid(2)]);
  });

  it('a tracked folder takes the named run only, and the unnamed one once resumed', () => {
    const unnamed = transcript(1, [record('sdk-cli')]);
    transcript(2, [NAMED, record('sdk-cli')]);
    const known = new Set<string>();
    const scan = () =>
      scanExternalDir(
        projectDir,
        known,
        store.nextAgentId,
        store,
        runtime.fileWatchers,
        runtime.pollingTimers,
        runtime.waitingTimers,
        runtime.permissionTimers,
        () => {},
      );
    scan();
    expect([...store.values()].map((a) => a.sessionId)).toEqual([uuid(2)]);
    fs.appendFileSync(unnamed, `${JSON.stringify(record('cli'))}\n`);
    scan();
    expect(store.size).toBe(2);
  });
});

describe('a restart', () => {
  const saved = (n: number, file: string) =>
    ({
      id: n,
      sessionId: uuid(n),
      isExternal: true,
      jsonlFile: file,
      projectDir,
    }) as PersistedAgent;

  function restore(records: PersistedAgent[]): number[] {
    store.setAdapter({
      loadAgents: () => records,
      saveAgents: () => {},
      loadSeats: () => ({}),
      saveSeats: () => {},
      loadCardOrder: () => [],
      saveCardOrder: () => {},
      getSetting: <T>(_key: string, fallback: T): T => fallback,
      setSetting: () => {},
    } as unknown as StateAdapter);
    runtime.restoreExternalAgents();
    return [...store.keys()];
  }

  it('drops the unnamed runs an older server saved', () => {
    const unnamed = saved(1, transcript(1, [record('sdk-cli')]));
    const named = saved(2, transcript(2, [NAMED, record('sdk-cli')]));
    expect(restore([unnamed, named])).toEqual([2]);
  });

  it('keeps one that now runs in the background service', () => {
    register(1, { entrypoint: 'cli', kind: 'bg', jobId: 'abcd1234' });
    expect(restore([saved(1, transcript(1, [record('sdk-cli')]))])).toEqual([1]);
  });
});
