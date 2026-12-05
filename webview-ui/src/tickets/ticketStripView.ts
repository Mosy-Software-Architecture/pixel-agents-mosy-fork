/**
 * The ticket strip's rules, pure (Node-tested): which tickets show and in what order, each
 * one's kind, the agents involved (one face per role, in the order each first appeared),
 * which of them holds the token, the counter of In Progress tickets nobody holds, the words
 * and the tooltip (the hop-by-hop chain). The strip itself is TicketStrip.tsx.
 */

import type { RoleAgent, Ticket, TicketTrailEntry } from '../../../core/src/messages.js';
import {
  agentBaseName,
  DEFAULT_ROLE_NAME,
  defaultRole,
  roleAgentFor,
  roleCharacterIndex,
} from '../../../core/src/roleAgents.js';
import { TICKET_TITLE_MAX_CHARS, TICKETS_STALE_MS } from '../constants.js';

/**
 * What a shown ticket is in, by its holder:
 * - `working`: the holder's session runs in the office and is working now;
 * - `conflict`: taken without a clean take (`holder.conflictWith`);
 * - `live`: the holder's session runs in the office, not working (waiting, asking);
 * - `stopped`: held by a session the office does not run (closed, or elsewhere);
 * - `pending`: passed to a role that has not taken it yet;
 * - `user`: passed to the user (waits on a decision or an OK);
 * - `trail`: nobody holds it, but a session of its trail runs in the office.
 */
export type TicketKind = 'working' | 'conflict' | 'live' | 'stopped' | 'pending' | 'user' | 'trail';

/** The order the groups show in, left to right. */
const KIND_RANK: Record<TicketKind, number> = {
  working: 0,
  conflict: 1,
  live: 2,
  stopped: 3,
  pending: 4,
  user: 4,
  trail: 5,
};

/** The role a ticket waits on when passed to the user. */
export const USER_AGENT = 'user';

/** One face in the strip: a role, the sessions it stands for (in order), and the office
 *  agent running one of them, newest first (none: no "now", no focus). */
export interface StripFace {
  agent: string;
  sessionIds: string[];
  agentId?: number;
}

/** Who holds the token: the role, its session, and the office agent running that very
 *  session (none: not running here, or pending with no session named). */
export interface StripHolder {
  agent: string;
  sessionId?: string;
  agentId?: number;
  pending: boolean;
}

export interface StripTicket {
  ticket: Ticket;
  kind: TicketKind;
  /** The agents involved, one face per role, in the order each first appeared on the
   *  ticket; the holder's role is among them (added last when it never wrote a line). The
   *  hop-by-hop chain is only in the tooltip (ticketChainText). */
  faces: StripFace[];
  /** Which face is the holder's (highlighted); none without a holder. Its `agentId` is
   *  the holder's own session's, never another session of the same role. */
  holderIndex?: number;
  holder?: StripHolder;
  /** The session it was taken from without a clean take. */
  conflictWith?: StripFace;
  /** When the holder got it, else the trail's last line, else 0 (ms since the epoch). */
  since: number;
}

export interface StripModel {
  shown: StripTicket[];
  /** In Progress tickets nobody holds (the folded "No holder (N)"). */
  unheld: Ticket[];
  /** Shown tickets whose holder works now. */
  workingCount: number;
  /** Tickets with a holder (pending ones included). */
  heldCount: number;
}

/** The legacy spellings of the development role (`desarrollo`, or a line with no agent). */
function isDevelopment(agent: string): boolean {
  const a = agent.toLowerCase();
  return a === 'development' || a === 'desarrollo';
}

/** The key two lines must share to be the same agent: the role, with or without its
 *  plugin, development under any of its spellings. */
function roleKey(agent: string): string {
  if (isDevelopment(agent)) return 'development';
  return agentBaseName(agent).toLowerCase();
}

function liveAgent(
  sessionIds: readonly string[],
  sessionAgents: Readonly<Record<string, number>>,
): number | undefined {
  for (let i = sessionIds.length - 1; i >= 0; i--) {
    const id = sessionAgents[sessionIds[i]];
    if (id !== undefined) return id;
  }
  return undefined;
}

function face(
  agent: string,
  sessionIds: string[],
  sessionAgents: Readonly<Record<string, number>>,
): StripFace {
  const agentId = liveAgent(sessionIds, sessionAgents);
  return agentId === undefined ? { agent, sessionIds } : { agent, sessionIds, agentId };
}

/** The agents involved: one face per role, in the order each first wrote a line, with
 *  every session of that role (so a live one can be focused). */
export function involvedFaces(
  trail: readonly TicketTrailEntry[],
  sessionAgents: Readonly<Record<string, number>>,
): StripFace[] {
  const groups = new Map<string, { agent: string; sessionIds: string[] }>();
  for (const entry of trail) {
    const key = roleKey(entry.agent);
    let group = groups.get(key);
    if (!group) {
      group = { agent: entry.agent, sessionIds: [] };
      groups.set(key, group);
    }
    if (entry.sessionId && !group.sessionIds.includes(entry.sessionId)) {
      group.sessionIds.push(entry.sessionId);
    }
  }
  return [...groups.values()].map((g) => face(g.agent, g.sessionIds, sessionAgents));
}

function timeOf(value: string | undefined): number {
  const at = value ? Date.parse(value) : NaN;
  return Number.isNaN(at) ? 0 : at;
}

/** What one ticket is in; undefined when it does not show (no holder, no live session). */
function kindOf(
  ticket: Ticket,
  faces: readonly StripFace[],
  holder: StripHolder | undefined,
  statusOf: (agentId: number) => string | null,
): TicketKind | undefined {
  const h = ticket.holder;
  if (!h || !holder) return faces.some((f) => f.agentId !== undefined) ? 'trail' : undefined;
  if (h.conflictWith) return 'conflict';
  if (roleKey(h.agent) === USER_AGENT) return 'user';
  if (h.pending) return 'pending';
  if (holder.agentId !== undefined) {
    return statusOf(holder.agentId) === 'working' ? 'working' : 'live';
  }
  return 'stopped';
}

/**
 * The strip: the tickets with a holder, and those nobody holds with a session of their
 * trail running in the office; ordered holder working, conflict, holder live, holder
 * stopped, pending (to a role or to the user), then trail-only; within a group, newest
 * `since` first.
 */
export function stripModel(
  tickets: readonly Ticket[],
  sessionAgents: Readonly<Record<string, number>>,
  statusOf: (agentId: number) => string | null,
): StripModel {
  const shown: StripTicket[] = [];
  for (const ticket of tickets) {
    const faces = involvedFaces(ticket.trail, sessionAgents);
    const h = ticket.holder;
    let holder: StripHolder | undefined;
    let holderIndex: number | undefined;
    if (h) {
      const agentId = h.sessionId ? sessionAgents[h.sessionId] : undefined;
      holder = {
        agent: h.agent,
        ...(h.sessionId ? { sessionId: h.sessionId } : {}),
        ...(agentId !== undefined ? { agentId } : {}),
        pending: h.pending === true,
      };
      holderIndex = faces.findIndex((f) => roleKey(f.agent) === roleKey(h.agent));
      if (holderIndex < 0) {
        holderIndex = faces.length;
        faces.push({ agent: h.agent, sessionIds: h.sessionId ? [h.sessionId] : [] });
      }
      // The highlighted face is the holder's own session, not another of its role.
      const base = faces[holderIndex];
      faces[holderIndex] = {
        agent: base.agent,
        sessionIds: base.sessionIds,
        ...(agentId !== undefined ? { agentId } : {}),
      };
    }
    const kind = kindOf(ticket, faces, holder, statusOf);
    if (!kind) continue;
    const conflict = h?.conflictWith;
    shown.push({
      ticket,
      kind,
      faces,
      ...(holder ? { holder, holderIndex } : {}),
      ...(conflict
        ? {
            conflictWith: face(
              conflict.agent,
              conflict.sessionId ? [conflict.sessionId] : [],
              sessionAgents,
            ),
          }
        : {}),
      since: timeOf(h?.since) || timeOf(ticket.trail.at(-1)?.at),
    });
  }
  shown.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || b.since - a.since);
  return {
    shown,
    unheld: tickets.filter((t) => t.stateType === 'started' && !t.holder),
    workingCount: shown.filter((t) => t.kind === 'working').length,
    heldCount: tickets.filter((t) => t.holder).length,
  };
}

/** A title cut to `max` characters, an ellipsis standing for the rest. */
export function cutTitle(title: string, max: number = TICKET_TITLE_MAX_CHARS): string {
  const chars = [...title];
  return chars.length <= max
    ? title
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

/** What a role is called in the strip: the user's label, the role list's name (the
 *  default role for development), else the agent's own name. */
export function roleName(agent: string, roles: readonly RoleAgent[], userLabel: string): string {
  if (roleKey(agent) === USER_AGENT) return userLabel;
  if (isDevelopment(agent)) return defaultRole(roles)?.name ?? DEFAULT_ROLE_NAME;
  return roleAgentFor(roles, agent)?.name ?? agentBaseName(agent);
}

/** The character a role wears, as a palette index into `profiles`; -1 when the list does
 *  not name the role or its character is not in the cast (a generic silhouette). */
export function rolePalette(
  agent: string,
  roles: readonly RoleAgent[],
  profiles: readonly { id?: string; name?: string }[],
): number {
  const role = isDevelopment(agent) ? defaultRole(roles) : roleAgentFor(roles, agent);
  return role ? roleCharacterIndex(profiles, role.character) : -1;
}

/** Whether `agent` is the user (a ticket passed to them). */
export function isUser(agent: string): boolean {
  return roleKey(agent) === USER_AGENT;
}

/** The chip's state label. */
export function kindLabel(kind: TicketKind, userLabel: string): string {
  switch (kind) {
    case 'working':
      return 'working';
    case 'conflict':
      return 'conflict';
    case 'live':
      return 'waiting';
    case 'stopped':
      return 'session closed';
    case 'pending':
      return 'not taken';
    case 'user':
      return `waits on ${userLabel}`;
    case 'trail':
      return 'no holder';
  }
}

/** One trail line as the tooltip says it: "planner → platform: install the plugin",
 *  "development took it", "platform: create the ticket". */
export function trailLineText(
  entry: TicketTrailEntry,
  roles: readonly RoleAgent[],
  userLabel: string,
): string {
  const who = roleName(entry.agent, roles, userLabel);
  const why = entry.why ? `: ${entry.why}` : '';
  switch (entry.token) {
    case 'pass':
      return `${who} → ${entry.to ? roleName(entry.to, roles, userLabel) : '?'}${why}`;
    case 'take':
      return `${who} took it${entry.did ? ` (${entry.did})` : ''}`;
    case 'release':
      return `${who} released it${why}`;
    default:
      return entry.did ? `${who}: ${entry.did}` : who;
  }
}

/** The ticket's tooltip: its id and whole title, then the chain with the reasons, each
 *  line with its time (`formatAt`, the caller's locale). */
export function ticketChainText(
  ticket: Ticket,
  roles: readonly RoleAgent[],
  userLabel: string,
  formatAt: (at: number) => string,
): string {
  const lines = [`${ticket.id} · ${ticket.title}`];
  for (const entry of ticket.trail) {
    const at = timeOf(entry.at);
    lines.push(`${trailLineText(entry, roles, userLabel)}${at ? ` · ${formatAt(at)}` : ''}`);
  }
  const h = ticket.holder;
  if (h?.conflictWith) {
    lines.push(
      `Conflict: ${roleName(h.agent, roles, userLabel)} took it from ${roleName(h.conflictWith.agent, roles, userLabel)}`,
    );
  }
  return lines.join('\n');
}

/** How old the data is once it matters ("47 min", "3 h"): past TICKETS_STALE_MS, else
 *  nothing. An unreadable date says nothing either (the server checked it parses). */
export function staleText(updatedAt: string, now: number): string | undefined {
  const at = Date.parse(updatedAt);
  if (Number.isNaN(at) || now - at < TICKETS_STALE_MS) return undefined;
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}
