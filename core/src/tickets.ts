/**
 * The ticket strip's data: ~/.pixel-agents/tickets.json, written by another tool (the
 * toolkit's ticket-token sync, from Linear's `claude-session:` lines) and only read by the
 * office (MOS-1121).
 *
 * The file, version 1:
 *
 *   { version: 1, source?, team?, updatedAt (ISO 8601), tickets: [...] }
 *   ticket: { id, title, url (http(s)), state?, stateType?, completedAt?, project?,
 *     parent?: id | null, children?: { ids, total, done } | null, holder?: {...} | null,
 *     trail: [...] }
 *   holder: { agent, sessionId?, sessionName?, since?, pending?, from?, why?,
 *     conflictWith?: { agent, sessionId? } | null }
 *   trail entry: { commentId?, agent, sessionId?, sessionName?, did?, at?,
 *     token?: take|pass|release, to?, toSession?, why? }
 *
 * `holder: null` (or absent) = nobody holds the token. `agent` is a role (`platform`,
 * `development`) or `user`. Unknown fields are ignored. Pure data and validation, safe on
 * both sides of the wire.
 */

import { isRecord } from './isRecord.js';
import type {
  Ticket,
  TicketChildren,
  TicketConflict,
  TicketHolder,
  Tickets,
  TicketToken,
  TicketTrailEntry,
} from './messages.js';

export type { Tickets };

/** The only tickets.json version this office reads. */
export const TICKETS_FILE_VERSION = 1;
/** Bounds, so a runaway file can't flood the strip. */
export const MAX_TICKETS = 200;
/** The newest this many trail entries are kept (the writer keeps 12). */
export const MAX_TICKET_TRAIL = 20;
/** At most this many sub-ticket ids are kept per parent. */
export const MAX_TICKET_CHILDREN = 50;
const MAX_TEXT_CHARS = 300;
const MAX_URL_CHARS = 2048;
const TOKENS: readonly TicketToken[] = ['take', 'pass', 'release'];

/** Why a file was refused, for the server's log line. */
export class TicketsFileError extends Error {}

function fail(reason: string): never {
  throw new TicketsFileError(reason);
}

/** A required, non-empty string (trimmed, capped). */
function requiredText(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(`${where} must be a non-empty string`);
  return value.trim().slice(0, MAX_TEXT_CHARS);
}

/** An optional string: anything but a non-empty string is left out. */
function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== ''
    ? value.trim().slice(0, MAX_TEXT_CHARS)
    : undefined;
}

/** An optional date-time: a string that parses, else left out. */
function optionalDate(value: unknown): string | undefined {
  const text = optionalText(value);
  return text !== undefined && !Number.isNaN(Date.parse(text)) ? text : undefined;
}

/** An http(s) link, or undefined: the strip opens it, so no other scheme gets through. */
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

function parseConflict(value: unknown): TicketConflict | undefined {
  if (!isRecord(value)) return undefined;
  const agent = optionalText(value.agent);
  if (!agent) return undefined;
  return defined({ agent, sessionId: optionalText(value.sessionId) });
}

/** The holder, or undefined for none: null, absent, or not an object with an agent (an
 *  optional field of the wrong type is left out, like any other). */
function parseHolder(value: unknown): TicketHolder | undefined {
  if (!isRecord(value)) return undefined;
  const agent = optionalText(value.agent);
  if (!agent) return undefined;
  return defined({
    agent,
    sessionId: optionalText(value.sessionId),
    sessionName: optionalText(value.sessionName),
    since: optionalDate(value.since),
    pending: value.pending === true ? true : undefined,
    from: optionalText(value.from),
    why: optionalText(value.why),
    conflictWith: parseConflict(value.conflictWith),
  });
}

/** A parent's sub-tickets, or undefined when absent or not of this shape. */
function parseChildren(value: unknown): TicketChildren | undefined {
  if (!isRecord(value) || !Array.isArray(value.ids)) return undefined;
  const ids = value.ids
    .map(optionalText)
    .filter((id): id is string => id !== undefined)
    .slice(0, MAX_TICKET_CHILDREN);
  const total = value.total;
  const done = value.done;
  if (typeof total !== 'number' || !Number.isInteger(total) || total < 0) return undefined;
  if (typeof done !== 'number' || !Number.isInteger(done) || done < 0 || done > total) {
    return undefined;
  }
  return { ids, total, done };
}

/** A trail entry, or undefined when it names no agent (left out of the trail). */
function parseTrailEntry(value: unknown): TicketTrailEntry | undefined {
  if (!isRecord(value)) return undefined;
  const agent = optionalText(value.agent);
  if (!agent) return undefined;
  const token = TOKENS.find((t) => t === value.token);
  return defined({
    commentId: optionalText(value.commentId),
    agent,
    sessionId: optionalText(value.sessionId),
    sessionName: optionalText(value.sessionName),
    did: optionalText(value.did),
    at: optionalDate(value.at),
    token,
    to: optionalText(value.to),
    toSession: optionalText(value.toSession),
    why: optionalText(value.why),
  });
}

function parseTicket(value: unknown, where: string): Ticket {
  if (!isRecord(value)) fail(`${where} must be an object`);
  const id = requiredText(value.id, `${where}.id`);
  const title = requiredText(value.title, `${where}.title`);
  const url = safeLink(value.url);
  if (!url) fail(`${where}.url must be an http(s) link`);
  let trail: TicketTrailEntry[] = [];
  if (value.trail !== undefined && value.trail !== null) {
    if (!Array.isArray(value.trail)) fail(`${where}.trail must be an array`);
    trail = value.trail
      .slice(-MAX_TICKET_TRAIL)
      .map(parseTrailEntry)
      .filter((entry): entry is TicketTrailEntry => entry !== undefined);
  }
  return defined({
    id,
    title,
    url,
    state: optionalText(value.state),
    stateType: optionalText(value.stateType),
    completedAt: optionalDate(value.completedAt),
    parent: optionalText(value.parent),
    children: parseChildren(value.children),
    project: optionalText(value.project),
    holder: parseHolder(value.holder),
    trail,
  });
}

/**
 * tickets.json's content as the strip shows it, or a TicketsFileError saying why the file
 * is refused. Required: `version` 1, `updatedAt` (a date), `tickets` (an array), and every
 * ticket's `id`, `title` and an http(s) `url`. An optional field of the wrong type is left
 * out (a holder without an agent counts as none, a trail entry without one is dropped);
 * unknown fields are dropped.
 */
export function parseTicketsOrThrow(value: unknown): Tickets {
  if (!isRecord(value)) fail('the file must hold a JSON object');
  if (value.version !== TICKETS_FILE_VERSION) {
    fail(`version must be ${TICKETS_FILE_VERSION} (found ${JSON.stringify(value.version)})`);
  }
  if (typeof value.updatedAt !== 'string' || Number.isNaN(Date.parse(value.updatedAt))) {
    fail('updatedAt must be an ISO 8601 date-time');
  }
  if (!Array.isArray(value.tickets)) fail('tickets must be an array');
  const tickets = value.tickets
    .slice(0, MAX_TICKETS)
    .map((ticket, i) => parseTicket(ticket, `tickets[${i}]`));
  return defined({
    source: optionalText(value.source),
    team: optionalText(value.team),
    updatedAt: value.updatedAt,
    tickets,
  });
}
