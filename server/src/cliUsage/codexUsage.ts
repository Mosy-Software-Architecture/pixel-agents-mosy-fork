/**
 * Codex's plan usage, from its own session logs. After every reply Codex
 * writes a `token_count` event into the session's rollout file
 * ($CODEX_HOME or ~/.codex, `sessions/YYYY/MM/DD/rollout-*.jsonl`) carrying
 * `rate_limits`: `primary` (the 5-hour window, `window_minutes: 300`) and
 * `secondary` (the weekly one, 10080), each with `used_percent` and
 * `resets_at` (epoch seconds), plus `credits` and `plan_type` (checked on
 * Codex 0.155.0). The newest such event is the account's usage as of that
 * reply, so the numbers are as old as the last Codex reply on this machine.
 *
 * Shown only while `codex` is installed and signed in (`auth.json` exists;
 * it is never opened). No request leaves the machine.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { CliUsageEntry, UsagePlanWindow } from '../../../core/src/messages.js';
import { CODEX_USAGE_MAX_FILES, CODEX_USAGE_TAIL_BYTES } from '../constants.js';
import { isRecord } from '../serverConfig.js';
import { fileExists, hasExecutable, readFileTail } from './cliFiles.js';

export const CODEX_CLI_ID = 'codex';
const CODEX_NAME = 'Codex';
const MINUTES_PER_DAY = 24 * 60;
const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;

/** $CODEX_HOME, else ~/.codex. */
export function codexHome(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  return env.CODEX_HOME || path.join(home, '.codex');
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** "5-hour", "Weekly", "2-day", "90-min": a window's name from its length. */
export function codexWindowLabel(minutes: number): string {
  if (minutes === MINUTES_PER_WEEK) return 'Weekly';
  if (minutes % MINUTES_PER_DAY === 0) return `${minutes / MINUTES_PER_DAY}-day`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-min`;
}

/**
 * The windows of one `rate_limits` object: `primary` then `secondary`, each
 * a week long or longer as `weekly`, shorter as `session`. A window without
 * a usable percentage or length is left out; `resets_at` (epoch seconds), or
 * the older `resets_in_seconds` counted from `recordedAtMs`, gives the reset.
 */
export function codexWindows(rateLimits: unknown, recordedAtMs: number): UsagePlanWindow[] {
  if (!isRecord(rateLimits)) return [];
  const windows: UsagePlanWindow[] = [];
  for (const key of ['primary', 'secondary'] as const) {
    const raw = rateLimits[key];
    if (!isRecord(raw)) continue;
    const { used_percent: used, window_minutes: minutes } = raw;
    if (!finite(used) || !finite(minutes) || minutes <= 0) continue;
    const resetsAt = finite(raw.resets_at)
      ? raw.resets_at
      : finite(raw.resets_in_seconds)
        ? Math.round(recordedAtMs / 1000 + raw.resets_in_seconds)
        : undefined;
    windows.push({
      key,
      label: codexWindowLabel(minutes),
      group: minutes >= MINUTES_PER_WEEK ? 'weekly' : 'session',
      usedPercentage: Math.min(100, Math.max(0, used)),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    });
  }
  return windows;
}

/** What else a `rate_limits` object says, for people: the plan, a limit
 *  reached, the credits left. */
export function codexNote(rateLimits: unknown): string | undefined {
  if (!isRecord(rateLimits)) return undefined;
  const notes: string[] = [];
  if (typeof rateLimits.plan_type === 'string' && rateLimits.plan_type) {
    notes.push(`${rateLimits.plan_type} plan`);
  }
  if (typeof rateLimits.rate_limit_reached_type === 'string') notes.push('limit reached');
  const credits = rateLimits.credits;
  if (isRecord(credits) && credits.has_credits === true) {
    notes.push(
      credits.unlimited === true ? 'unlimited credits' : `credits left: ${String(credits.balance)}`,
    );
  }
  return notes.length > 0 ? notes.join(', ') : undefined;
}

/** The newest `token_count` event with rate limits in a stretch of a rollout
 *  file: its windows, note and time, or null when there is none. */
export function lastCodexRateLimits(
  text: string,
  fallbackTimeMs: number,
): Pick<CliUsageEntry, 'windows' | 'readAt' | 'note'> | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"rate_limits"') || !line.includes('"token_count"')) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(record) || !isRecord(record.payload)) continue;
    if (record.payload.type !== 'token_count') continue;
    const rateLimits = record.payload.rate_limits;
    const parsedTime =
      typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : Number.NaN;
    const readAt = Number.isFinite(parsedTime) ? parsedTime : fallbackTimeMs;
    const windows = codexWindows(rateLimits, readAt);
    if (windows.length === 0) continue; // an API-key session reports none
    const note = codexNote(rateLimits);
    return { windows, readAt, ...(note ? { note } : {}) };
  }
  return null;
}

function sortedDesc(dir: string, pattern: RegExp): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => pattern.test(name))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/** Codex's newest rollout files, newest written first: the day folders from
 *  the newest down until CODEX_USAGE_MAX_FILES are collected, then by mtime
 *  (a long session started days ago may still be the one writing). */
export function newestRolloutFiles(sessionsDir: string): Array<{ file: string; mtimeMs: number }> {
  const files: Array<{ file: string; mtimeMs: number }> = [];
  outer: for (const year of sortedDesc(sessionsDir, /^\d{4}$/)) {
    for (const month of sortedDesc(path.join(sessionsDir, year), /^\d{2}$/)) {
      for (const day of sortedDesc(path.join(sessionsDir, year, month), /^\d{2}$/)) {
        const dayDir = path.join(sessionsDir, year, month, day);
        for (const name of sortedDesc(dayDir, /^rollout-.*\.jsonl$/)) {
          const file = path.join(dayDir, name);
          try {
            files.push({ file, mtimeMs: fs.statSync(file).mtimeMs });
          } catch {
            continue;
          }
        }
        if (files.length >= CODEX_USAGE_MAX_FILES) break outer;
      }
    }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, CODEX_USAGE_MAX_FILES);
}

/**
 * Codex's entry for the usage bars, or null when Codex is not installed or
 * not signed in. Signed in with no reply recorded yet: no windows, and a
 * note that says so.
 */
export function readCodexUsage(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): CliUsageEntry | null {
  const root = codexHome(env, home);
  if (!hasExecutable('codex', env.PATH, home)) return null;
  if (!fileExists(path.join(root, 'auth.json'))) return null;
  const entry: CliUsageEntry = { id: CODEX_CLI_ID, name: CODEX_NAME };
  for (const { file, mtimeMs } of newestRolloutFiles(path.join(root, 'sessions'))) {
    let text: string;
    try {
      text = readFileTail(file, CODEX_USAGE_TAIL_BYTES);
    } catch {
      continue;
    }
    const found = lastCodexRateLimits(text, mtimeMs);
    if (found) return { ...entry, ...found };
  }
  return { ...entry, note: 'No usage recorded yet: Codex records it after its first reply' };
}
