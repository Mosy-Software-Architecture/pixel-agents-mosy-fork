import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createAntigravityReader, parseAgyUsage } from '../src/cliUsage/antigravityUsage.js';
import { findExecutable, hasExecutable, readFileTail } from '../src/cliUsage/cliFiles.js';
import {
  codexWindowLabel,
  codexWindows,
  lastCodexRateLimits,
  readCodexUsage,
} from '../src/cliUsage/codexUsage.js';
import { removeTempDir } from './helpers/removeTempDir.js';

/** A token_count event as Codex 0.155.0 writes it. */
const tokenCount = (timestamp: string, rateLimits: unknown) =>
  JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: { type: 'token_count', info: null, rate_limits: rateLimits },
  });

const RATE_LIMITS = {
  limit_id: 'codex',
  limit_name: null,
  primary: { used_percent: 12.5, window_minutes: 300, resets_at: 1_796_140_415 },
  secondary: { used_percent: 41, window_minutes: 10080, resets_at: 1_796_279_919 },
  credits: { has_credits: false, unlimited: false, balance: '0' },
  individual_limit: null,
  spend_control_reached: null,
  plan_type: 'plus',
  rate_limit_reached_type: null,
};

let home: string;
let bin: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-cli-'));
  bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
});

afterEach(() => {
  removeTempDir(home);
});

function installCli(name: string): void {
  const file = path.join(bin, name);
  fs.writeFileSync(file, '#!/bin/sh\n');
  fs.chmodSync(file, 0o755);
}

/** The env a reader sees: only our bin on the PATH. */
const env = () => ({ PATH: bin });

describe('hasExecutable', () => {
  it('finds an executable on the PATH, not a plain file or a folder', () => {
    installCli('codex');
    fs.writeFileSync(path.join(bin, 'plain'), '');
    fs.mkdirSync(path.join(bin, 'dir'));
    expect(hasExecutable('codex', bin, home)).toBe(true);
    expect(hasExecutable('plain', bin, home)).toBe(process.platform === 'win32');
    expect(hasExecutable('dir', bin, home)).toBe(false);
    expect(hasExecutable('agy', bin, home)).toBe(false);
  });

  it('also looks in ~/.local/bin for a server started without the shell PATH', () => {
    const local = path.join(home, '.local', 'bin');
    fs.mkdirSync(local, { recursive: true });
    fs.writeFileSync(path.join(local, 'agy'), '');
    fs.chmodSync(path.join(local, 'agy'), 0o755);
    expect(hasExecutable('agy', '', home)).toBe(true);
  });
});

describe('readFileTail', () => {
  it('drops the line cut in half and keeps the rest', () => {
    const file = path.join(home, 'log');
    fs.writeFileSync(file, 'first line\nsecond\nthird\n');
    expect(readFileTail(file, 1000)).toBe('first line\nsecond\nthird\n');
    expect(readFileTail(file, 10)).toBe('third\n');
  });
});

describe('codexWindows', () => {
  it('reads the 5-hour and weekly windows', () => {
    expect(codexWindows(RATE_LIMITS, 0)).toEqual([
      {
        key: 'primary',
        label: '5-hour',
        group: 'session',
        usedPercentage: 12.5,
        resetsAt: 1_796_140_415,
      },
      {
        key: 'secondary',
        label: 'Weekly',
        group: 'weekly',
        usedPercentage: 41,
        resetsAt: 1_796_279_919,
      },
    ]);
  });

  it('counts the older resets_in_seconds from the record, and clamps percentages', () => {
    expect(
      codexWindows(
        { primary: { used_percent: 130, window_minutes: 300, resets_in_seconds: 60 } },
        1_000_000,
      ),
    ).toEqual([
      { key: 'primary', label: '5-hour', group: 'session', usedPercentage: 100, resetsAt: 1060 },
    ]);
  });

  it('leaves out windows it cannot read', () => {
    expect(codexWindows(null, 0)).toEqual([]);
    expect(codexWindows({ primary: null, secondary: { used_percent: '4' } }, 0)).toEqual([]);
    expect(codexWindows({ primary: { used_percent: 4, window_minutes: 0 } }, 0)).toEqual([]);
  });

  it('names other window lengths', () => {
    expect(codexWindowLabel(2880)).toBe('2-day');
    expect(codexWindowLabel(120)).toBe('2-hour');
    expect(codexWindowLabel(90)).toBe('90-min');
  });
});

describe('lastCodexRateLimits', () => {
  it('takes the newest token_count with rate limits, timed by its record', () => {
    const text = [
      tokenCount('2026-12-01T10:00:00.000Z', { ...RATE_LIMITS, plan_type: 'old' }),
      tokenCount('2026-12-01T14:20:39.741Z', RATE_LIMITS),
      tokenCount('2026-12-01T14:21:00.000Z', null),
      '{"type":"response_item","payload":{}}',
      '',
    ].join('\n');
    const found = lastCodexRateLimits(text, 0);
    expect(found?.readAt).toBe(Date.parse('2026-12-01T14:20:39.741Z'));
    expect(found?.note).toBe('plus plan');
    expect(found?.windows).toHaveLength(2);
  });

  it('notes a reached limit and credits', () => {
    const found = lastCodexRateLimits(
      tokenCount('2026-12-01T14:20:39.741Z', {
        ...RATE_LIMITS,
        plan_type: null,
        rate_limit_reached_type: 'primary',
        credits: { has_credits: true, unlimited: false, balance: '12.5' },
      }),
      0,
    );
    expect(found?.note).toBe('limit reached, credits left: 12.5');
  });

  it('finds nothing in a log without rate limits', () => {
    expect(
      lastCodexRateLimits('{"type":"session_meta"}\nnot json "rate_limits" "token_count"', 0),
    ).toBeNull();
  });
});

describe('readCodexUsage', () => {
  const codexHome = () => path.join(home, '.codex');

  function writeRollout(day: string, name: string, lines: string[], mtime?: Date): void {
    const dir = path.join(codexHome(), 'sessions', ...day.split('/'));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    if (mtime) fs.utimesSync(file, mtime, mtime);
  }

  it('is absent without the CLI or without a sign-in', () => {
    fs.mkdirSync(codexHome(), { recursive: true });
    fs.writeFileSync(path.join(codexHome(), 'auth.json'), '{}');
    expect(readCodexUsage(env(), home)).toBeNull();
    installCli('codex');
    fs.rmSync(path.join(codexHome(), 'auth.json'));
    expect(readCodexUsage(env(), home)).toBeNull();
  });

  it('says so when signed in with nothing recorded yet', () => {
    installCli('codex');
    fs.mkdirSync(codexHome(), { recursive: true });
    fs.writeFileSync(path.join(codexHome(), 'auth.json'), '{}');
    expect(readCodexUsage(env(), home)).toEqual({
      id: 'codex',
      name: 'Codex',
      note: 'No usage recorded yet: Codex records it after its first reply',
    });
  });

  it('reads the newest written session, honouring $CODEX_HOME', () => {
    installCli('codex');
    const custom = path.join(home, 'custom-codex');
    fs.mkdirSync(custom, { recursive: true });
    fs.writeFileSync(path.join(custom, 'auth.json'), '{}');
    const write = (day: string, name: string, used: number, mtime: Date) => {
      const dir = path.join(custom, 'sessions', ...day.split('/'));
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, name);
      fs.writeFileSync(
        file,
        tokenCount(mtime.toISOString(), {
          ...RATE_LIMITS,
          secondary: { ...RATE_LIMITS.secondary, used_percent: used },
        }) + '\n',
      );
      fs.utimesSync(file, mtime, mtime);
    };
    // A long session started yesterday is the last one written.
    write(
      '2026/11/30',
      'rollout-2026-11-30T09-00-00-a.jsonl',
      70,
      new Date('2026-12-01T12:00:00Z'),
    );
    write(
      '2026/12/01',
      'rollout-2026-12-01T08-00-00-b.jsonl',
      30,
      new Date('2026-12-01T09:00:00Z'),
    );
    const entry = readCodexUsage({ ...env(), CODEX_HOME: custom }, home);
    expect(entry?.windows?.[1].usedPercentage).toBe(70);
    expect(entry?.readAt).toBe(Date.parse('2026-12-01T12:00:00Z'));
  });

  it('skips a session with no rate limits (an API key) for an older one', () => {
    installCli('codex');
    fs.mkdirSync(codexHome(), { recursive: true });
    fs.writeFileSync(path.join(codexHome(), 'auth.json'), '{}');
    writeRollout(
      '2026/11/30',
      'rollout-old.jsonl',
      [tokenCount('2026-11-30T10:00:00Z', RATE_LIMITS)],
      new Date('2026-11-30T10:00:00Z'),
    );
    writeRollout(
      '2026/12/01',
      'rollout-new.jsonl',
      [tokenCount('2026-12-01T10:00:00Z', null)],
      new Date('2026-12-01T10:00:00Z'),
    );
    expect(readCodexUsage(env(), home)?.readAt).toBe(Date.parse('2026-11-30T10:00:00Z'));
  });
});

/** `agy -p /usage --output-format json` as agy 1.5.21 prints it. */
const AGY_USAGE = JSON.stringify({
  conversation_id: '',
  status: 'SUCCESS',
  response: 'Gemini Models\tWeekly Limit Remaining\t86%\t2026-12-08T06:41:54Z\n',
  duration_seconds: 0,
  num_turns: 0,
  usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
  command: {
    name: 'usage',
    data: {
      description: 'Within each group, models share a weekly limit.',
      groups: [
        {
          name: 'Gemini Models',
          description: 'Models within this group: Gemini 4 Hydrogen',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              description: 'You have used some of your weekly limit.',
              window: 'weekly',
              remaining_fraction: 0.86244797706604,
              reset_time: '2026-12-08T06:41:54Z',
            },
          ],
        },
      ],
    },
  },
});
const RESET_S = Date.parse('2026-12-08T06:41:54Z') / 1000;

describe('parseAgyUsage', () => {
  it('reads each bucket as a window', () => {
    const result = parseAgyUsage(AGY_USAGE + '\n');
    expect(result).toEqual({
      kind: 'ok',
      windows: [
        {
          key: 'Gemini Models:gemini-weekly',
          label: 'Weekly',
          group: 'weekly',
          usedPercentage: expect.closeTo(13.755, 2),
          resetsAt: RESET_S,
        },
      ],
      note: 'Models within this group: Gemini 4 Hydrogen',
    });
  });

  it('names windows after their group when there are several', () => {
    const two = JSON.parse(AGY_USAGE);
    two.command.data.groups.push({
      name: 'Other Models',
      buckets: [{ id: 'o', window: 'daily', remaining_fraction: 0.5 }],
    });
    const result = parseAgyUsage(JSON.stringify(two));
    expect(result.kind === 'ok' && result.windows.map((w) => [w.label, w.group])).toEqual([
      ['Gemini Models Weekly', 'weekly'],
      ['Other Models Daily', 'session'],
    ]);
  });

  it('tells a refusal from output it cannot read', () => {
    expect(parseAgyUsage(JSON.stringify({ status: 'ERROR', response: 'not logged in' }))).toEqual({
      kind: 'refused',
    });
    expect(parseAgyUsage('You are not logged into Antigravity.')).toEqual({ kind: 'unreadable' });
  });
});

describe('createAntigravityReader', () => {
  let now: number;
  let outputs: Array<string | null>;
  let runs: string[];
  const reader = () =>
    createAntigravityReader({
      env: env(),
      home,
      now: () => now,
      run: async (agyPath) => {
        runs.push(agyPath);
        return outputs.shift() ?? null;
      },
    });

  beforeEach(() => {
    now = 1_800_000_000_000;
    outputs = [];
    runs = [];
  });

  it('is absent without the CLI, and never runs anything', async () => {
    outputs = [AGY_USAGE];
    expect(await reader()()).toBeNull();
    expect(runs).toEqual([]);
  });

  it('shows the weekly quota, read now', async () => {
    installCli('agy');
    outputs = [AGY_USAGE];
    const entry = await reader()();
    expect(runs).toEqual([findExecutable('agy', bin, home)]);
    expect(entry).toMatchObject({
      id: 'antigravity',
      name: 'Antigravity',
      readAt: now,
      windows: [{ label: 'Weekly', group: 'weekly', resetsAt: RESET_S }],
    });
  });

  it('is absent when /usage refuses (not signed in, an API key)', async () => {
    installCli('agy');
    outputs = [JSON.stringify({ status: 'ERROR' })];
    expect(await reader()()).toBeNull();
  });

  it('runs at most every interval, and keeps the numbers through a failed run', async () => {
    installCli('agy');
    outputs = [AGY_USAGE, null];
    const read = reader();
    const first = await read();
    now += 60_000;
    expect(await read()).toBe(first);
    expect(runs).toHaveLength(1);
    now += 5 * 60_000;
    const failed = await read();
    expect(runs).toHaveLength(2);
    expect(failed?.windows).toEqual(first?.windows);
    expect(failed?.readAt).toBe(first?.readAt);
    expect(failed?.note).toMatch(/failed/);
  });

  it('says so when signed in with no limit listed', async () => {
    installCli('agy');
    const none = JSON.parse(AGY_USAGE);
    none.command.data.groups = [];
    outputs = [JSON.stringify(none)];
    expect(await reader()()).toEqual({
      id: 'antigravity',
      name: 'Antigravity',
      readAt: now,
      note: 'Signed in; /usage lists no limit',
    });
  });
});
