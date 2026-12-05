/**
 * The ticket strip's code icons: ~/.pixel-agents/code-state.json, written by another tool
 * (feature-flow's `code-state` script, from git and the worktree registry) and only read
 * by the office (MOS-1128). The office joins it to tickets.json by ticket id and never
 * works out `clean` itself.
 *
 * The file, version 1:
 *
 *   { version: 1, source?, updatedAt (ISO 8601), tickets: { "<ticket id>": entry } }
 *   entry: { branches: [...], mergeCommit?: { repo, sha, subject? } | null,
 *     merged?: boolean | null, registry?: { status?, sessionId? } | null,
 *     sessions?: { total, done, doneIds? }, clean?, pending?: [unmerged | unpushed |
 *     worktree | branch | pr-open | registry],
 *     attention?: "merged-open" | "done-leftovers" | null }
 *   branch: { repo, name, local?, remote?, pushed?: boolean | null, ahead?: number | null,
 *     merged?, worktree?: string | null, pr?: { number?, state, url? } | null }
 *
 * The contract with the toolkit's script is MOS-1127's. `null` reads as absent; unknown
 * fields (`doneIds`) are ignored. Pure data and validation, safe on both sides of the wire.
 */

import { isRecord } from './isRecord.js';
import type {
  CodeAttention,
  CodeBranch,
  CodeMergeCommit,
  CodePullRequest,
  CodeRegistry,
  CodeSessions,
  CodeState,
  CodeTicket,
} from './messages.js';

export type { CodeState };

/** The only code-state.json version this office reads. */
export const CODE_STATE_FILE_VERSION = 1;
/** Bounds, so a runaway file can't flood the strip. */
export const MAX_CODE_TICKETS = 500;
export const MAX_CODE_BRANCHES = 10;
const MAX_TEXT_CHARS = 300;
const MAX_URL_CHARS = 2048;
const PR_STATES: readonly CodePullRequest['state'][] = ['open', 'draft', 'merged', 'closed'];
const ATTENTIONS: readonly CodeAttention[] = ['merged-open', 'done-leftovers'];

/** Why a file was refused, for the server's log line. */
export class CodeStateFileError extends Error {}

function fail(reason: string): never {
  throw new CodeStateFileError(reason);
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== ''
    ? value.trim().slice(0, MAX_TEXT_CHARS)
    : undefined;
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function optionalCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** An http(s) link, or undefined: the tooltip links it, so no other scheme gets through. */
function safeLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_URL_CHARS) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Copy the defined entries only, so the wire never carries `undefined`. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function parsePullRequest(value: unknown): CodePullRequest | undefined {
  if (!isRecord(value)) return undefined;
  const state = PR_STATES.find((s) => s === value.state);
  if (!state) return undefined;
  return defined({ number: optionalCount(value.number), state, url: safeLink(value.url) });
}

/** A branch, or undefined when it names no repo or branch (left out). */
function parseBranch(value: unknown): CodeBranch | undefined {
  if (!isRecord(value)) return undefined;
  const repo = optionalText(value.repo);
  const name = optionalText(value.name);
  if (!repo || !name) return undefined;
  return defined({
    repo,
    name,
    local: optionalBoolean(value.local),
    remote: optionalBoolean(value.remote),
    pushed: optionalBoolean(value.pushed),
    ahead: optionalCount(value.ahead),
    merged: optionalBoolean(value.merged),
    worktree: optionalText(value.worktree),
    pr: parsePullRequest(value.pr),
  });
}

function parseMergeCommit(value: unknown): CodeMergeCommit | undefined {
  if (!isRecord(value)) return undefined;
  const repo = optionalText(value.repo);
  const sha = optionalText(value.sha);
  if (!repo || !sha) return undefined;
  return defined({ repo, sha, subject: optionalText(value.subject) });
}

function parseRegistry(value: unknown): CodeRegistry | undefined {
  if (!isRecord(value)) return undefined;
  return defined({ status: optionalText(value.status), sessionId: optionalText(value.sessionId) });
}

function parseSessions(value: unknown): CodeSessions | undefined {
  if (!isRecord(value)) return undefined;
  const done = optionalCount(value.done);
  const total = optionalCount(value.total);
  if (done === undefined || total === undefined || done > total) return undefined;
  return { done, total };
}

function parseEntry(value: unknown, where: string): CodeTicket {
  if (!isRecord(value)) fail(`${where} must be an object`);
  let branches: CodeBranch[] = [];
  if (value.branches !== undefined && value.branches !== null) {
    if (!Array.isArray(value.branches)) fail(`${where}.branches must be an array`);
    branches = value.branches
      .slice(0, MAX_CODE_BRANCHES)
      .map(parseBranch)
      .filter((b): b is CodeBranch => b !== undefined);
  }
  const pending = Array.isArray(value.pending)
    ? value.pending
        .map(optionalText)
        .filter((p): p is string => p !== undefined)
        .slice(0, 20)
    : undefined;
  return defined({
    branches,
    mergeCommit: parseMergeCommit(value.mergeCommit),
    merged: optionalBoolean(value.merged),
    registry: parseRegistry(value.registry),
    attention: ATTENTIONS.find((a) => a === value.attention),
    sessions: parseSessions(value.sessions),
    clean: optionalBoolean(value.clean),
    pending,
  });
}

/**
 * code-state.json's content as the strip uses it, or a CodeStateFileError saying why the
 * file is refused. Required: `version` 1, `updatedAt` (a date) and `tickets` (an object
 * keyed by ticket id, each entry an object). A branch without `repo` or `name` is dropped;
 * an optional field of the wrong type is left out; unknown fields are dropped.
 */
export function parseCodeStateOrThrow(value: unknown): CodeState {
  if (!isRecord(value)) fail('the file must hold a JSON object');
  if (value.version !== CODE_STATE_FILE_VERSION) {
    fail(`version must be ${CODE_STATE_FILE_VERSION} (found ${JSON.stringify(value.version)})`);
  }
  if (typeof value.updatedAt !== 'string' || Number.isNaN(Date.parse(value.updatedAt))) {
    fail('updatedAt must be an ISO 8601 date-time');
  }
  if (!isRecord(value.tickets)) fail('tickets must be an object keyed by ticket id');
  const tickets: Record<string, CodeTicket> = {};
  for (const [id, entry] of Object.entries(value.tickets).slice(0, MAX_CODE_TICKETS)) {
    const key = optionalText(id);
    if (!key) continue;
    tickets[key] = parseEntry(entry, `tickets[${JSON.stringify(key)}]`);
  }
  return defined({ source: optionalText(value.source), updatedAt: value.updatedAt, tickets });
}
