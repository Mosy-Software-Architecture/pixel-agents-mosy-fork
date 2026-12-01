/**
 * The usage bars' other coding CLIs (Codex, Antigravity): each one's entry
 * while it is installed and signed in, read from what the CLI leaves on disk
 * (codexUsage.ts, antigravityUsage.ts). usageLimits.ts reads them with the
 * Claude usage endpoint (at startup, then every USAGE_POLL_INTERVAL_MS while a
 * privileged office is connected) and sends `cliUsage` when the list changes.
 * Not saved: the CLIs' own files are the record.
 */

import { isDeepStrictEqual } from 'util';

import type { CliUsage, CliUsageEntry } from '../../../core/src/messages.js';
import { readAntigravityUsage } from './antigravityUsage.js';
import { readCodexUsage } from './codexUsage.js';

type CliUsageReader = () => CliUsageEntry | null;

const defaultReaders: CliUsageReader[] = [() => readCodexUsage(), () => readAntigravityUsage()];
let readers = defaultReaders;
let last: CliUsageEntry[] | null = null;

/** Every CLI's entry, in a fixed order; a reader that fails is left out. */
function readAll(): CliUsageEntry[] {
  return readers.flatMap((read) => {
    try {
      const entry = read();
      return entry ? [entry] : [];
    } catch (err) {
      console.error('[Pixel Agents] Could not read a CLI usage:', err);
      return [];
    }
  });
}

/** The `cliUsage` message: the last read (read now when there is none). */
export function cliUsageMessage(): CliUsage {
  last ??= readAll();
  return { type: 'cliUsage', clis: last };
}

/** Read every CLI again. Returns whether the list changed (and the office
 *  should hear about it). */
export function refreshCliUsage(): boolean {
  const next = readAll();
  // Nothing read before: an empty list is what the office already assumes.
  const changed = last === null ? next.length > 0 : !isDeepStrictEqual(next, last);
  last = next;
  return changed;
}

/** Tests only: forget the last read, and read with `testReaders` (the real
 *  readers when omitted). */
export function resetCliUsageForTests(testReaders?: CliUsageReader[]): void {
  last = null;
  readers = testReaders ?? defaultReaders;
}
