/**
 * Antigravity's plan usage (the `agy` CLI), from the CLI itself:
 * `agy -p /usage --output-format json` (checked on agy 1.5.21) prints the
 * account's quota without starting a conversation or spending tokens, about
 * 3 s a run:
 *
 *   { "status": "SUCCESS", "command": { "name": "usage", "data": { "groups": [
 *     { "name": "Gemini Models", "description": "Models within this group: …",
 *       "buckets": [ { "id": "gemini-weekly", "name": "Weekly Limit Remaining",
 *         "window": "weekly", "remaining_fraction": 0.86,
 *         "reset_time": "2026-12-08T06:41:54Z" } ] } ] } } }
 *
 * agy asks Google with its own sign-in; the office runs the command and reads
 * its output, never agy's credentials. `--log-file` goes to the null device,
 * or every run would leave a log in ~/.gemini/antigravity-cli/log/. Each run
 * is a request to Google, so it runs at most every ANTIGRAVITY_USAGE_INTERVAL_MS.
 *
 * Shown only while `agy` is installed and the command succeeds: not signed
 * in, or signed in with an API key (no account quota; `/usage` exits 2), it
 * answers something other than SUCCESS and Antigravity is left out.
 */

import { execFile } from 'child_process';
import * as os from 'os';

import type { CliUsageEntry, UsagePlanWindow } from '../../../core/src/messages.js';
import { ANTIGRAVITY_USAGE_INTERVAL_MS, ANTIGRAVITY_USAGE_TIMEOUT_MS } from '../constants.js';
import { isRecord } from '../serverConfig.js';
import { findExecutable } from './cliFiles.js';

export const ANTIGRAVITY_CLI_ID = 'antigravity';
const ANTIGRAVITY_NAME = 'Antigravity';
const FAILED_NOTE = 'The last /usage run failed: these are the numbers it read before';
const NO_LIMIT_NOTE = 'Signed in; /usage lists no limit';

/** What one `/usage` run said: the windows (and the groups' descriptions),
 *  a refusal (not signed in, an API key), or nothing readable. */
export type AgyUsageResult =
  | { kind: 'ok'; windows: UsagePlanWindow[]; note?: string }
  | { kind: 'refused' }
  | { kind: 'unreadable' };

function windowLabel(window: unknown, name: unknown): string {
  if (window === 'weekly') return 'Weekly';
  if (window === 'daily') return 'Daily';
  return typeof name === 'string' && name ? name : 'Quota';
}

/** Read `agy -p /usage --output-format json`'s output. */
export function parseAgyUsage(stdout: string): AgyUsageResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return { kind: 'unreadable' };
  }
  if (!isRecord(parsed)) return { kind: 'unreadable' };
  if (parsed.status !== 'SUCCESS') return { kind: 'refused' };
  const data = isRecord(parsed.command) ? parsed.command.data : undefined;
  const groups = isRecord(data) && Array.isArray(data.groups) ? data.groups.filter(isRecord) : [];
  const windows: UsagePlanWindow[] = [];
  const notes: string[] = [];
  for (const group of groups) {
    const groupName = typeof group.name === 'string' ? group.name : '';
    if (typeof group.description === 'string' && group.description) notes.push(group.description);
    const buckets = Array.isArray(group.buckets) ? group.buckets.filter(isRecord) : [];
    for (const bucket of buckets) {
      const remaining = bucket.remaining_fraction;
      if (typeof remaining !== 'number' || !Number.isFinite(remaining)) continue;
      const label = windowLabel(bucket.window, bucket.name);
      const resetMs = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
      windows.push({
        key: `${groupName}:${typeof bucket.id === 'string' ? bucket.id : label}`,
        label: groups.length > 1 && groupName ? `${groupName} ${label}` : label,
        group: bucket.window === 'weekly' ? 'weekly' : 'session',
        usedPercentage: Math.min(100, Math.max(0, (1 - remaining) * 100)),
        ...(Number.isFinite(resetMs) ? { resetsAt: Math.round(resetMs / 1000) } : {}),
      });
    }
  }
  return { kind: 'ok', windows, ...(notes.length > 0 ? { note: notes.join('; ') } : {}) };
}

/** Run `agy -p /usage` and hand back what it printed (stdout, whatever the
 *  exit code: a refusal is JSON too), or null when it could not run. */
export type RunAgyUsage = (agyPath: string) => Promise<string | null>;

const runAgyUsage: RunAgyUsage = (agyPath) =>
  new Promise((resolve) => {
    execFile(
      agyPath,
      ['-p', '/usage', '--output-format', 'json', '--log-file', os.devNull],
      { cwd: os.tmpdir(), timeout: ANTIGRAVITY_USAGE_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        const out = String(stdout ?? '');
        resolve(err && !out.trim() ? null : out);
      },
    );
  });

export interface AntigravityReaderOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  run?: RunAgyUsage;
  now?: () => number;
}

/**
 * Antigravity's reader: its entry for the usage bars, or null when agy is
 * not installed or `/usage` refuses. Runs the command at most every
 * ANTIGRAVITY_USAGE_INTERVAL_MS and answers with the last result in between.
 * A run that fails outright keeps the last numbers, with a note saying so.
 */
export function createAntigravityReader(
  options: AntigravityReaderOptions = {},
): () => Promise<CliUsageEntry | null> {
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  const run = options.run ?? runAgyUsage;
  const now = options.now ?? Date.now;
  let last: CliUsageEntry | null = null;
  let lastRunAt: number | undefined;
  return async () => {
    const agy = findExecutable('agy', env.PATH, home);
    if (!agy) {
      last = null;
      lastRunAt = undefined;
      return null;
    }
    const at = now();
    if (lastRunAt !== undefined && at - lastRunAt < ANTIGRAVITY_USAGE_INTERVAL_MS) return last;
    lastRunAt = at;
    const stdout = await run(agy);
    const result: AgyUsageResult = stdout === null ? { kind: 'unreadable' } : parseAgyUsage(stdout);
    if (result.kind === 'refused') {
      last = null;
    } else if (result.kind === 'unreadable') {
      if (last) last = { ...last, note: FAILED_NOTE };
    } else {
      const note = result.windows.length > 0 ? result.note : NO_LIMIT_NOTE;
      last = {
        id: ANTIGRAVITY_CLI_ID,
        name: ANTIGRAVITY_NAME,
        ...(result.windows.length > 0 ? { windows: result.windows } : {}),
        readAt: at,
        ...(note ? { note } : {}),
      };
    }
    return last;
  };
}
