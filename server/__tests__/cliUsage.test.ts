import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  antigravityLogFacts,
  combineAntigravityLogs,
  parseGoDuration,
  readAntigravityUsage,
} from '../src/cliUsage/antigravityUsage.js';
import { hasExecutable, readFileTail } from '../src/cliUsage/cliFiles.js';
import {
  codexWindowLabel,
  codexWindows,
  lastCodexRateLimits,
  readCodexUsage,
} from '../src/cliUsage/codexUsage.js';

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
  fs.rmSync(home, { recursive: true, force: true });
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

const AUTH_OK = [
  'E1201 15:50:00.243723      66 errorreport.go:282] error getting token source: You are not logged into Antigravity.',
  'I1201 15:50:00.599616       1 auth.go:157] ChainedAuth: authenticated via keyring (effective: keyring)',
  'I1201 15:50:00.599707       1 server_oauth.go:226] OAuth: authenticated successfully as someone@example.com',
].join('\n');
const QUOTA_LINE =
  'E1125 17:18:26.653986     662 errorreport.go:282] agent executor error: generating and executing: transport error (ResourceExhausted, HTTP 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 157h26m15s.: RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 157h26m15s.';
const TURN_LINE =
  'I1201 12:09:05.100000     202 session.go:204] Print mode: conversation=e227072c, sending';

describe('antigravity logs', () => {
  it('parses Go durations', () => {
    expect(parseGoDuration('157h26m15s')).toBe(((157 * 60 + 26) * 60 + 15) * 1000);
    expect(parseGoDuration('3m')).toBe(180_000);
    expect(parseGoDuration('1.5s')).toBe(1500);
    expect(parseGoDuration('')).toBeNull();
  });

  it('reads the sign-in: a success wins over the startup "not logged in" lines', () => {
    expect(antigravityLogFacts(AUTH_OK, 'cli-20261201_155000.log').signedIn).toBe(true);
    expect(antigravityLogFacts(AUTH_OK.split('\n')[0], 'cli-20261201_155000.log').signedIn).toBe(
      false,
    );
    expect(
      antigravityLogFacts('I1201 nothing', 'cli-20261201_155000.log').signedIn,
    ).toBeUndefined();
  });

  it('reads a quota refusal: logged at local time, resets after the stated wait', () => {
    const facts = antigravityLogFacts(QUOTA_LINE, 'cli-20261125_171824.log');
    const at = new Date(2026, 10, 25, 17, 18, 26, 653).getTime();
    expect(facts.quotaReached).toEqual({
      atMs: at,
      resetsAtMs: at + ((157 * 60 + 26) * 60 + 15) * 1000,
    });
  });

  it('takes the year after the file for a run that crossed New Year', () => {
    const facts = antigravityLogFacts(
      QUOTA_LINE.replace('E1125', 'E0101'),
      'cli-20261231_235900.log',
    );
    expect(new Date(facts.quotaReached!.atMs).getFullYear()).toBe(2027);
  });

  it('the newest log with a refusal or a turn decides the quota', () => {
    const refused = { quotaReached: { atMs: 1, resetsAtMs: 2 }, turnSent: true };
    const turn = { turnSent: true };
    const quiet = { signedIn: true, turnSent: false };
    expect(combineAntigravityLogs([quiet, refused])).toEqual({
      signedIn: true,
      quotaReached: refused.quotaReached,
    });
    expect(combineAntigravityLogs([quiet, turn, refused])).toEqual({ signedIn: true });
    expect(combineAntigravityLogs([])).toEqual({ signedIn: false });
  });
});

describe('readAntigravityUsage', () => {
  const logDir = () => path.join(home, '.gemini', 'antigravity-cli', 'log');
  const writeLog = (name: string, text: string) => {
    fs.mkdirSync(logDir(), { recursive: true });
    fs.writeFileSync(path.join(logDir(), name), text + '\n');
  };

  it('is absent without the CLI or without a sign-in', () => {
    writeLog('cli-20261201_155000.log', AUTH_OK);
    expect(readAntigravityUsage(env(), home)).toBeNull();
    installCli('agy');
    writeLog('cli-20261201_160000.log', AUTH_OK.split('\n')[0]);
    expect(readAntigravityUsage(env(), home)).toBeNull();
  });

  it('is available with no number, and says why', () => {
    installCli('agy');
    writeLog('cli-20261201_155000.log', AUTH_OK);
    const entry = readAntigravityUsage(env(), home);
    expect(entry).toMatchObject({ id: 'antigravity', name: 'Antigravity' });
    expect(entry?.windows).toBeUndefined();
    expect(entry?.note).toMatch(/^signed in, no quota number/);
  });

  it('shows the quota out until its reset', () => {
    installCli('agy');
    writeLog('cli-20261125_171824.log', `${AUTH_OK.replace(/I1201/g, 'I1125')}\n${QUOTA_LINE}`);
    const at = new Date(2026, 10, 25, 17, 18, 26, 653).getTime();
    const resetsAtMs = at + ((157 * 60 + 26) * 60 + 15) * 1000;
    const entry = readAntigravityUsage(env(), home, at + 60_000);
    expect(entry?.windows).toEqual([
      {
        key: 'quota',
        label: 'Quota',
        group: 'weekly',
        usedPercentage: 100,
        resetsAt: Math.round(resetsAtMs / 1000),
      },
    ]);
    expect(entry?.readAt).toBe(at);
    expect(readAntigravityUsage(env(), home, resetsAtMs + 1)?.windows).toBeUndefined();
  });

  it('forgets the refusal once a later run sent a turn', () => {
    installCli('agy');
    writeLog('cli-20261125_171824.log', `${AUTH_OK}\n${QUOTA_LINE}`);
    writeLog('cli-20261126_090000.log', `${AUTH_OK}\n${TURN_LINE}`);
    const at = new Date(2026, 10, 25, 17, 18, 26).getTime();
    expect(readAntigravityUsage(env(), home, at + 3_600_000)?.windows).toBeUndefined();
  });
});
