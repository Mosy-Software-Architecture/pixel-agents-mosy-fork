import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GoalsFileError, parseGoalsOrThrow } from '../../core/src/goals.js';
import type { GoalsLoaded } from '../../core/src/messages.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { handleClientMessage } from '../src/clientMessageHandler.js';
import { FileStateAdapter } from '../src/fileStateAdapter.js';
import { getGoals, goalsFilePath, goalsLoadedMessage, watchGoals } from '../src/goals.js';
import type { JsonFileWatcher } from '../src/jsonFileWatcher.js';
import { PRIVILEGED_BROADCAST_TYPES } from '../src/usageLimits.js';
import { removeTempDir } from './helpers/removeTempDir.js';

/** The contract's example (MOS-1065), with the fields the toolkit's skill adds. */
function sampleFile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    title: 'Objetivos de diciembre',
    period: { label: 'Diciembre 2026', start: '2026-12-01', end: '2026-12-31' },
    source: { label: 'Linear', url: 'https://linear.app/mosy/initiative/dic' },
    updatedAt: '2026-12-02T07:00:00Z',
    week: { label: 'Semana del 1 al 6 dic', done: 3, total: 7, url: 'https://linear.app/x' },
    objectives: [
      {
        id: 'O1',
        title: 'Más conversaciones',
        lever: 'adquisición',
        progress: 0.4,
        keyResults: [
          { id: 'O1.1', title: 'Leads', progress: 0.5, current: 5, target: 10, unit: 'leads' },
          { id: 'O1.2', title: 'Demos', progress: null, currentText: 'pendiente de leer' },
          { id: 'O1.3', title: 'Llamada', current: 1, currentText: '1 (1-dic)', kind: 'activity' },
        ],
      },
      { id: 'O2', title: 'MRR', progress: null, currentText: 'pendiente' },
    ],
    ...overrides,
  };
}

describe('parseGoalsOrThrow', () => {
  it('reads the contract, dropping unknown fields and null progress', () => {
    const goals = parseGoalsOrThrow({ ...sampleFile(), extra: true });
    expect(goals).toEqual({
      title: 'Objetivos de diciembre',
      period: { label: 'Diciembre 2026', start: '2026-12-01', end: '2026-12-31' },
      source: { label: 'Linear', url: 'https://linear.app/mosy/initiative/dic' },
      updatedAt: '2026-12-02T07:00:00Z',
      week: { label: 'Semana del 1 al 6 dic', done: 3, total: 7, url: 'https://linear.app/x' },
      objectives: [
        {
          id: 'O1',
          title: 'Más conversaciones',
          lever: 'adquisición',
          progress: 0.4,
          keyResults: [
            { id: 'O1.1', title: 'Leads', progress: 0.5, current: 5, target: 10, unit: 'leads' },
            { id: 'O1.2', title: 'Demos', currentText: 'pendiente de leer' },
            { id: 'O1.3', title: 'Llamada', current: 1, currentText: '1 (1-dic)' },
          ],
        },
        { id: 'O2', title: 'MRR', currentText: 'pendiente' },
      ],
    });
  });

  it('clamps progress to 0..1', () => {
    const goals = parseGoalsOrThrow(
      sampleFile({
        objectives: [
          { id: 'a', title: 'A', progress: 1.4 },
          { id: 'b', title: 'B', progress: -0.2 },
        ],
      }),
    );
    expect(goals.objectives.map((o) => o.progress)).toEqual([1, 0]);
  });

  it('drops an optional field of the wrong type, and links that are not http(s)', () => {
    const goals = parseGoalsOrThrow(
      sampleFile({
        period: 'December',
        source: { label: 'Linear', url: 'javascript:alert(1)' },
        week: { label: 'Week', done: '3', url: 'file:///etc/passwd' },
        objectives: [
          { id: 'a', title: 'A', lever: 7, keyResults: [{ id: 'k', title: 'K', unit: 3 }] },
        ],
      }),
    );
    expect(goals.period).toBeUndefined();
    expect(goals.source).toBeUndefined();
    expect(goals.week).toEqual({ label: 'Week' });
    expect(goals.objectives).toEqual([
      { id: 'a', title: 'A', keyResults: [{ id: 'k', title: 'K' }] },
    ]);
  });

  it.each([
    ['not an object', []],
    ['another version', sampleFile({ version: 2 })],
    ['no title', sampleFile({ title: '' })],
    ['no updatedAt', sampleFile({ updatedAt: undefined })],
    ['an updatedAt that is not a date', sampleFile({ updatedAt: 'yesterday' })],
    ['objectives not a list', sampleFile({ objectives: {} })],
    ['an objective without id', sampleFile({ objectives: [{ title: 'A' }] })],
    [
      'a progress that is a string',
      sampleFile({ objectives: [{ id: 'a', title: 'A', progress: '40%' }] }),
    ],
    [
      'a key result without title',
      sampleFile({ objectives: [{ id: 'a', title: 'A', keyResults: [{ id: 'k' }] }] }),
    ],
  ])('refuses a file with %s', (_why, value) => {
    expect(() => parseGoalsOrThrow(value)).toThrow(GoalsFileError);
  });
});

describe('goals.json on disk', () => {
  let home: string;
  let originalHome: string | undefined;
  let watcher: JsonFileWatcher | null = null;
  const seen: GoalsLoaded[] = [];

  const write = (value: unknown) => {
    fs.mkdirSync(path.dirname(goalsFilePath()), { recursive: true });
    fs.writeFileSync(goalsFilePath(), typeof value === 'string' ? value : JSON.stringify(value));
  };
  /** Another program's atomic write: a temp file renamed over the old one. */
  const replace = (value: unknown) => {
    const tmp = `${goalsFilePath()}.tmp-other`;
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, goalsFilePath());
  };
  const latest = () => seen.at(-1);

  beforeEach(() => {
    originalHome = process.env.HOME;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-goals-'));
    process.env.HOME = home;
    seen.length = 0;
  });

  afterEach(() => {
    watcher?.dispose();
    watcher = null;
    vi.restoreAllMocks();
    process.env.HOME = originalHome;
    removeTempDir(home);
  });

  it('no file: no goals', () => {
    expect(getGoals()).toBeNull();
    expect(goalsLoadedMessage()).toEqual({ type: 'goalsLoaded' });
  });

  it('reads a valid file', () => {
    write(sampleFile());
    expect(goalsLoadedMessage().goals?.title).toBe('Objetivos de diciembre');
  });

  it('an invalid or unreadable file: no goals, and a warning saying why', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    write(sampleFile({ version: 2 }));
    expect(getGoals()).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/invalid goals\.json: version must be 1/),
    );
  });

  it('follows the file: written, replaced by rename, made invalid, removed, back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    watcher = watchGoals((message) => seen.push(message));

    write(sampleFile());
    await vi.waitFor(() => expect(latest()?.goals?.objectives).toHaveLength(2), { timeout: 5000 });

    replace(sampleFile({ title: 'Renamed in' }));
    await vi.waitFor(() => expect(latest()?.goals?.title).toBe('Renamed in'), { timeout: 5000 });

    replace(sampleFile({ objectives: 'nope' }));
    await vi.waitFor(() => expect(latest()).toEqual({ type: 'goalsLoaded' }), { timeout: 5000 });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/objectives must be an array/));
    expect(getGoals()).toBeNull();

    replace(sampleFile({ title: 'Valid again' }));
    await vi.waitFor(() => expect(latest()?.goals?.title).toBe('Valid again'), { timeout: 5000 });

    fs.rmSync(goalsFilePath());
    await vi.waitFor(() => expect(latest()).toEqual({ type: 'goalsLoaded' }), { timeout: 5000 });

    write(sampleFile({ title: 'Back' }));
    await vi.waitFor(() => expect(latest()?.goals?.title).toBe('Back'), { timeout: 5000 });
    expect(getGoals()?.title).toBe('Back');
  });

  it('a file that does not parse hides the panel too', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    write(sampleFile());
    watcher = watchGoals((message) => seen.push(message));
    expect(getGoals()).not.toBeNull();
    // a later mtime than the one the watcher started from
    await new Promise((resolve) => setTimeout(resolve, 20));
    write('{ "version": 1, ');
    await vi.waitFor(() => expect(latest()).toEqual({ type: 'goalsLoaded' }), { timeout: 5000 });
  });

  it('only privileged offices get the goals', () => {
    write(sampleFile());
    expect(PRIVILEGED_BROADCAST_TYPES.has('goalsLoaded')).toBe(true);
    const handshake = (privileged: boolean) => {
      const store = new AgentStateStore();
      store.setAdapter(new FileStateAdapter({ namespace: 'standalone' }));
      const sent: Array<Record<string, unknown>> = [];
      handleClientMessage({ type: 'webviewReady' }, (m) => sent.push(m), {
        store,
        cache: null,
        privileged,
      });
      store.dispose();
      return sent.filter((m) => m.type === 'goalsLoaded');
    };
    expect(handshake(true)).toEqual([goalsLoadedMessage()]);
    expect(handshake(true)[0].goals).toBeDefined();
    expect(handshake(false)).toEqual([]);
  });
});
