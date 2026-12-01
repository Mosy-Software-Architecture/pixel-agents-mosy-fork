/**
 * Antigravity's plan usage (the `agy` CLI). There is no number to show:
 * checked on agy 1.5.21, it has no usage or quota command, and it asks
 * Google for its quota (`cloudcode-pa.googleapis.com/v1internal:
 * retrieveUserQuotaSummary`, an internal endpoint) with its own sign-in, kept
 * in the OS keyring, and holds the answer in memory: nothing on disk says how
 * much is left. Reading it would mean using agy's credentials, which the
 * office never does.
 *
 * What its CLI logs (~/.gemini/antigravity-cli/log/cli-YYYYMMDD_HHMMSS.log)
 * do say, without any credential:
 * - whether it is signed in: each run logs how its sign-in went;
 * - when the quota ran out: a request refused for quota logs "Individual
 *   quota reached. … Resets in 157h26m15s.", so until then the share left is
 *   none, and the office shows that as an empty bar with its reset time.
 *
 * Shown only while `agy` is installed and signed in. Only the lines above are
 * matched; nothing from a log (the account's address, say) is kept or sent.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { CliUsageEntry } from '../../../core/src/messages.js';
import { ANTIGRAVITY_LOG_MAX_FILES, ANTIGRAVITY_LOG_TAIL_BYTES } from '../constants.js';
import { hasExecutable, readFileTail } from './cliFiles.js';

export const ANTIGRAVITY_CLI_ID = 'antigravity';
const ANTIGRAVITY_NAME = 'Antigravity';

/** Why the bar has no number, for people. */
export const ANTIGRAVITY_NO_NUMBER_NOTE =
  'signed in, no quota number: agy keeps it in memory, behind its own sign-in';
const ANTIGRAVITY_QUOTA_REACHED_NOTE =
  'Quota reached, as its log says: nothing left until it resets';

const LOG_FILE = /^cli-(\d{4})(\d{2})(\d{2})_\d{6}\.log$/;
/** glog's prefix: severity, MMDD, HH:MM:SS.micros (local time). */
const LOG_LINE = /^[IWEF](\d{2})(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{1,6})\s/;
const SIGNED_IN = /ChainedAuth: authenticated|OAuth: authenticated successfully/;
const SIGNED_OUT = /You are not logged into Antigravity/;
const QUOTA_REACHED =
  /Individual quota reached\..*?Resets in ((?:\d+h)?(?:\d+m)?(?:\d+(?:\.\d+)?s)?)\./;
/** A print-mode run sent a turn: a later log with one and no refusal means
 *  the quota is no longer known to be out. */
const TURN_SENT = /Print mode: conversation=/;

/** What one CLI log says, as far as the usage bars care. */
export interface AntigravityLogFacts {
  /** true = signed in, false = only "not logged in", undefined = neither said. */
  signedIn?: boolean;
  /** The last quota refusal: when it was logged and when it resets (epoch ms). */
  quotaReached?: { atMs: number; resetsAtMs: number };
  /** A turn was sent in this run. */
  turnSent: boolean;
}

/** "157h26m15s" → milliseconds, or null when it holds no unit. */
export function parseGoDuration(text: string): number | null {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(text);
  if (!match || (!match[1] && !match[2] && !match[3])) return null;
  const [, h = '0', m = '0', s = '0'] = match;
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000;
}

/** A log line's local time, its year taken from the log's file name (a run
 *  that crosses New Year logs a month before the file's). */
function lineTimeMs(line: string, fileYear: number, fileMonth: number): number | null {
  const m = LOG_LINE.exec(line);
  if (!m) return null;
  const month = Number(m[1]);
  const year = month < fileMonth ? fileYear + 1 : fileYear;
  const ms = Math.floor(Number(m[6].padEnd(6, '0')) / 1000);
  return new Date(
    year,
    month - 1,
    Number(m[2]),
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    ms,
  ).getTime();
}

/** Read one CLI log (`fileName` gives the year). */
export function antigravityLogFacts(text: string, fileName: string): AntigravityLogFacts {
  const file = LOG_FILE.exec(fileName);
  const fileYear = file ? Number(file[1]) : new Date().getFullYear();
  const fileMonth = file ? Number(file[2]) : 1;
  let sawSignedIn = false;
  let sawSignedOut = false;
  let turnSent = false;
  let quotaReached: AntigravityLogFacts['quotaReached'];
  for (const line of text.split('\n')) {
    if (SIGNED_IN.test(line)) sawSignedIn = true;
    else if (SIGNED_OUT.test(line)) sawSignedOut = true;
    if (TURN_SENT.test(line)) turnSent = true;
    const quota = QUOTA_REACHED.exec(line);
    if (!quota) continue;
    const atMs = lineTimeMs(line, fileYear, fileMonth);
    const durationMs = parseGoDuration(quota[1]);
    if (atMs !== null && durationMs !== null) {
      quotaReached = { atMs, resetsAtMs: atMs + durationMs };
    }
  }
  return {
    ...(sawSignedIn ? { signedIn: true } : sawSignedOut ? { signedIn: false } : {}),
    ...(quotaReached ? { quotaReached } : {}),
    turnSent,
  };
}

/**
 * What the newest logs (newest first) say together: signed in as the newest
 * log that says either way; the quota out when the newest log that either
 * refused a request for quota or sent a turn did the former.
 */
export function combineAntigravityLogs(newestFirst: AntigravityLogFacts[]): {
  signedIn: boolean;
  quotaReached?: { atMs: number; resetsAtMs: number };
} {
  const signedIn = newestFirst.find((f) => f.signedIn !== undefined)?.signedIn ?? false;
  const deciding = newestFirst.find((f) => f.quotaReached || f.turnSent);
  return deciding?.quotaReached ? { signedIn, quotaReached: deciding.quotaReached } : { signedIn };
}

/** The newest CLI logs' facts, newest first. */
function readLogs(logDir: string): AntigravityLogFacts[] {
  let names: string[];
  try {
    names = fs.readdirSync(logDir).filter((name) => LOG_FILE.test(name));
  } catch {
    return [];
  }
  const facts: AntigravityLogFacts[] = [];
  for (const name of names.sort().reverse().slice(0, ANTIGRAVITY_LOG_MAX_FILES)) {
    try {
      facts.push(
        antigravityLogFacts(
          readFileTail(path.join(logDir, name), ANTIGRAVITY_LOG_TAIL_BYTES),
          name,
        ),
      );
    } catch {
      continue;
    }
  }
  return facts;
}

/** Antigravity's entry for the usage bars, or null when agy is not installed
 *  or not signed in. */
export function readAntigravityUsage(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  nowMs: number = Date.now(),
): CliUsageEntry | null {
  if (!hasExecutable('agy', env.PATH, home)) return null;
  const logs = readLogs(path.join(home, '.gemini', 'antigravity-cli', 'log'));
  const { signedIn, quotaReached } = combineAntigravityLogs(logs);
  if (!signedIn) return null;
  const entry: CliUsageEntry = { id: ANTIGRAVITY_CLI_ID, name: ANTIGRAVITY_NAME };
  if (quotaReached && quotaReached.resetsAtMs > nowMs) {
    return {
      ...entry,
      windows: [
        {
          key: 'quota',
          label: 'Quota',
          group: 'weekly',
          usedPercentage: 100,
          resetsAt: Math.round(quotaReached.resetsAtMs / 1000),
        },
      ],
      readAt: quotaReached.atMs,
      note: ANTIGRAVITY_QUOTA_REACHED_NOTE,
    };
  }
  return { ...entry, note: ANTIGRAVITY_NO_NUMBER_NOTE };
}
