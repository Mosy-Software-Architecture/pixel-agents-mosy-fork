/**
 * The usage bars' other coding CLIs (Codex, Antigravity): each one's entry
 * while it is installed and signed in, read from what the CLI leaves on disk
 * (codexUsage.ts) or what it prints (antigravityUsage.ts: `agy -p /usage`). usageLimits.ts reads them with the
 * Claude usage endpoint (at startup, then every USAGE_POLL_INTERVAL_MS while a
 * privileged office is connected) and sends `cliUsage` when the list changes.
 * Not saved: the CLIs' own files are the record.
 */

import { isDeepStrictEqual } from 'util';

import type { CliUsage, CliUsageEntry } from '../../../core/src/messages.js';
import { createAntigravityReader } from './antigravityUsage.js';
import { readCodexUsage } from './codexUsage.js';

type CliUsageReader = () => CliUsageEntry | null | Promise<CliUsageEntry | null>;

/** Set to `off`, the other CLIs are never read: no `agy` run, no Codex files.
 *  The test hosts set it, so a test HOME never reaches a real CLI or its
 *  service (`agy -p /usage` asks Google), MOS-1301. */
export const OTHER_CLIS_ENV = 'PIXEL_AGENTS_OTHER_CLIS';

const defaultReaders = (): CliUsageReader[] =>
  process.env[OTHER_CLIS_ENV] === 'off' ? [] : [() => readCodexUsage(), createAntigravityReader()];
let readers = defaultReaders();
let last: CliUsageEntry[] | null = null;
let refreshing: Promise<boolean> | null = null;

/** Every CLI's entry, in a fixed order; a reader that fails is left out. */
async function readAll(): Promise<CliUsageEntry[]> {
  const entries = await Promise.all(
    readers.map(async (read) => {
      try {
        return await read();
      } catch (err) {
        console.error('[Pixel Agents] Could not read a CLI usage:', err);
        return null;
      }
    }),
  );
  return entries.filter((entry): entry is CliUsageEntry => entry !== null);
}

/** The `cliUsage` message: the last read (empty before the first). */
export function cliUsageMessage(): CliUsage {
  return { type: 'cliUsage', clis: last ?? [] };
}

/** Read every CLI again, one read at a time. Resolves with whether the list
 *  changed (and the office should hear about it); a call made during a read
 *  waits for it and resolves false, so a change is announced once. */
export function refreshCliUsage(): Promise<boolean> {
  if (refreshing) return refreshing.then(() => false);
  refreshing = refresh().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function refresh(): Promise<boolean> {
  const next = await readAll();
  // Nothing read before: an empty list is what the office already assumes.
  const changed = last === null ? next.length > 0 : !isDeepStrictEqual(next, last);
  last = next;
  return changed;
}

/** Tests only: forget the last read, and read with `testReaders` (the real
 *  readers when omitted). */
export function resetCliUsageForTests(testReaders?: CliUsageReader[]): void {
  last = null;
  refreshing = null;
  readers = testReaders ?? defaultReaders();
}
