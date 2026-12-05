/**
 * The ticket strip's rules, pure (Node-tested): which tickets show and in what order, each
 * one's kind, the agents involved (one face per role, in the order each first appeared),
 * which of them holds the token, the counter of In Progress tickets nobody holds, the words
 * and the tooltip (the hop-by-hop chain). The strip itself is TicketStrip.tsx.
 */

import type {
  CodeAttention,
  CodeState,
  CodeTicket,
  RoleAgent,
  Ticket,
  TicketTrailEntry,
} from '../../../core/src/messages.js';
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
 * - `trail`: nobody holds it, but a session of its trail runs in the office, or its code
 *   is already merged;
 * - `cleanup`: completed (Done of the last few days), with code left to clean.
 */
export type TicketKind =
  'working' | 'conflict' | 'live' | 'stopped' | 'pending' | 'user' | 'trail' | 'cleanup';

/** The order the groups show in, left to right. */
const KIND_RANK: Record<TicketKind, number> = {
  working: 0,
  conflict: 1,
  live: 2,
  stopped: 3,
  pending: 4,
  user: 4,
  trail: 5,
  cleanup: 6,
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
  /** The state of its code (code-state.json), when the script knows the ticket. */
  code?: CodeTicket;
  /** What the strip marks: code merged on a ticket still open, or a completed ticket with
   *  something left to clean (the script's `attention`, never worked out here). */
  attention?: CodeAttention;
}

export interface StripModel {
  /** The open tickets the strip shows, in order. */
  shown: StripTicket[];
  /** The completed tickets with code left to clean (`cleanup`), newest first: folded
   *  behind the header's "To clean (N)" so they never crowd out the open ones. */
  toClean: StripTicket[];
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

/** A ticket the tracker closed: completed (Done) or canceled. */
export function isClosed(ticket: Ticket): boolean {
  return ticket.stateType === 'completed' || ticket.stateType === 'canceled';
}

/** What one ticket is in; undefined when it does not show (no holder, no live session; a
 *  closed one unless its code is known and not clean). */
function kindOf(
  ticket: Ticket,
  faces: readonly StripFace[],
  holder: StripHolder | undefined,
  statusOf: (agentId: number) => string | null,
  code: CodeTicket | undefined,
): TicketKind | undefined {
  if (isClosed(ticket)) return code?.clean === false ? 'cleanup' : undefined;
  const h = ticket.holder;
  if (!h || !holder) {
    // Nobody holds it: shown while a session of its trail runs here, or when its code
    // is already merged and it is still open (something to close).
    const live = faces.some((f) => f.agentId !== undefined);
    return live || code?.attention === 'merged-open' ? 'trail' : undefined;
  }
  if (h.conflictWith) return 'conflict';
  if (roleKey(h.agent) === USER_AGENT) return 'user';
  if (h.pending) return 'pending';
  if (holder.agentId !== undefined) {
    return statusOf(holder.agentId) === 'working' ? 'working' : 'live';
  }
  return 'stopped';
}

/**
 * The strip: the open tickets with a holder, those nobody holds with a session of their
 * trail running in the office, and the completed ones whose code is not clean yet
 * (code-state.json; the sync sends Done tickets of the last 7 days); ordered holder
 * working, conflict, holder live, holder stopped, pending (to a role or to the user),
 * trail-only; within a group, newest `since` first. The completed ones go apart, in
 * `toClean`.
 */
export function stripModel(
  tickets: readonly Ticket[],
  sessionAgents: Readonly<Record<string, number>>,
  statusOf: (agentId: number) => string | null,
  codeState?: CodeState,
): StripModel {
  const shown: StripTicket[] = [];
  for (const ticket of tickets) {
    const code = codeState?.tickets[ticket.id];
    const faces = involvedFaces(ticket.trail, sessionAgents);
    const h = isClosed(ticket) ? undefined : ticket.holder;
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
    const kind = kindOf(ticket, faces, holder, statusOf, code);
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
      since: timeOf(h?.since) || timeOf(ticket.completedAt) || timeOf(ticket.trail.at(-1)?.at),
      ...(code ? { code } : {}),
      ...(code?.attention ? { attention: code.attention } : {}),
    });
  }
  shown.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || b.since - a.since);
  return {
    shown: shown.filter((t) => t.kind !== 'cleanup'),
    toClean: shown.filter((t) => t.kind === 'cleanup'),
    unheld: tickets.filter((t) => t.stateType === 'started' && !t.holder),
    workingCount: shown.filter((t) => t.kind === 'working').length,
    heldCount: tickets.filter((t) => t.holder && !isClosed(t)).length,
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
    case 'cleanup':
      return 'done · to clean';
  }
}

/** What the strip says about the script's `attention`, beside the state label. */
export function attentionLabel(attention: CodeAttention): string {
  return attention === 'merged-open' ? 'merged, still open' : 'left to clean';
}

/** One of a ticket's code icons: which, how it reads (`ok` green, `active` blue, `warn`
 *  amber, `muted` grey), a number to print beside it, its one-line label, and a link. */
export interface CodeIcon {
  icon: 'gitBranch' | 'pullRequest' | 'merged' | 'check' | 'clean';
  tone: 'ok' | 'active' | 'warn' | 'muted';
  text?: string;
  label: string;
  href?: string;
}

/**
 * A ticket's code as small icons, in a fixed order: branch (only while one exists, local
 * or on origin; amber
 * when some local branch is not pushed), PR (only in repos that publish by PR, when there
 * is one), merged (green when everything is in main, amber when it is and the ticket is
 * still open, grey while not; none without code),
 * sessions done N/M, and clean (only once nothing is left).
 */
export function codeIcons(code: CodeTicket): CodeIcon[] {
  const icons: CodeIcon[] = [];
  const { branches } = code;
  // Only branches that still exist somewhere; one known only from its PR is gone.
  const existing = branches.filter((b) => b.local === true || b.remote === true);
  if (existing.length > 0) {
    const unpushed = existing.some((b) => b.pushed === false);
    const names = existing.map((b) => `${b.repo}/${b.name}`).join(', ');
    icons.push({
      icon: 'gitBranch',
      tone: unpushed ? 'warn' : 'active',
      ...(existing.length > 1 ? { text: String(existing.length) } : {}),
      label: unpushed ? `Branch not pushed: ${names}` : `Branch: ${names}`,
    });
  }
  const pr = branches.find((b) => b.pr)?.pr;
  if (pr) {
    const tone = pr.state === 'merged' ? 'ok' : pr.state === 'open' ? 'active' : 'muted';
    icons.push({
      icon: 'pullRequest',
      tone,
      label: `PR${pr.number !== undefined ? ` #${pr.number}` : ''} ${pr.state}`,
      ...(pr.url ? { href: pr.url } : {}),
    });
  }
  if (code.merged !== undefined) {
    // Merged while the ticket is still open: amber, there is something to close.
    const open = code.attention === 'merged-open';
    icons.push({
      icon: 'merged',
      tone: code.merged ? (open ? 'warn' : 'ok') : 'muted',
      label: code.merged
        ? open
          ? 'Merged into main, ticket still open'
          : 'Merged into main'
        : 'Not merged yet',
    });
  }
  if (code.sessions && code.sessions.total > 0) {
    const { done, total } = code.sessions;
    icons.push({
      icon: 'check',
      tone: done === total ? 'ok' : 'muted',
      text: `${done}/${total}`,
      label: `Sessions done: ${done} of ${total}`,
    });
  }
  if (code.clean) icons.push({ icon: 'clean', tone: 'ok', label: 'Clean: nothing left' });
  return icons;
}

/** What each `pending` word means in the tooltip. */
const PENDING_TEXT: Record<string, string> = {
  unmerged: 'merge',
  unpushed: 'push',
  worktree: 'remove the worktree',
  branch: 'delete the branch',
  'pr-open': 'close the PR',
  registry: 'close its feature-flow entry',
  sessions: 'mark the sessions done',
};

/** The code's tooltip: each branch (repo, name, where it is, pushed, merged, worktree, PR),
 *  the merge commit, the sessions, and what is left to be clean. */
export function codeTooltip(code: CodeTicket): string {
  const lines: string[] = [];
  for (const b of code.branches) {
    const where = [b.local ? 'local' : '', b.remote ? 'origin' : ''].filter(Boolean).join('+');
    const parts = [`${b.repo} · ${b.name}`];
    if (where) parts.push(where);
    else if (b.local === false && b.remote === false) parts.push('deleted');
    if (b.pushed === false) {
      parts.push(b.ahead ? `${b.ahead} commit(s) not pushed` : 'not pushed');
    }
    if (b.merged !== undefined) parts.push(b.merged ? 'merged' : 'not merged');
    lines.push(parts.join(' · '));
    if (b.worktree) lines.push(`  worktree ${b.worktree}`);
    if (b.pr) {
      lines.push(
        `  PR${b.pr.number !== undefined ? ` #${b.pr.number}` : ''} ${b.pr.state}${b.pr.url ? ` ${b.pr.url}` : ''}`,
      );
    }
  }
  if (code.branches.length === 0) {
    lines.push(code.mergeCommit ? 'No branch left' : 'No code yet');
  }
  if (code.mergeCommit) {
    const m = code.mergeCommit;
    lines.push(`Merge: ${m.repo} ${m.sha}${m.subject ? ` ${m.subject}` : ''}`);
  }
  if (code.registry?.status === 'parked') lines.push('Parked in feature-flow');
  if (code.sessions && code.sessions.total > 0) {
    lines.push(`Sessions done: ${code.sessions.done}/${code.sessions.total}`);
  }
  if (code.attention === 'merged-open') lines.push('Merged, but the ticket is still open');
  if (code.clean) lines.push('Clean');
  else if (code.pending && code.pending.length > 0) {
    lines.push(`Left: ${code.pending.map((p) => PENDING_TEXT[p] ?? p).join(', ')}`);
  }
  return lines.join('\n');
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
