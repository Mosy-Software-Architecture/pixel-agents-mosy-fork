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
  /** A parent with its sub-tickets (MOS-1136): the group card's rows and progress. */
  group?: StripGroupInfo;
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

/** One ticket as the strip reads it, whether it shows or not (`kind` undefined: it does
 *  not show on its own). */
function ticketItem(
  ticket: Ticket,
  sessionAgents: Readonly<Record<string, number>>,
  statusOf: (agentId: number) => string | null,
  code: CodeTicket | undefined,
): Omit<StripTicket, 'kind'> & { kind: TicketKind | undefined } {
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
    holderIndex = placeHolder(faces, holder);
  }
  const conflict = h?.conflictWith;
  return {
    ticket,
    kind: kindOf(ticket, faces, holder, statusOf, code),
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
  };
}

/** Put the holder among `faces` (its role's face, else a new one at the end) and make that
 *  face live only through the holder's own session. Returns its index. */
function placeHolder(faces: StripFace[], holder: StripHolder): number {
  let index = faces.findIndex((f) => roleKey(f.agent) === roleKey(holder.agent));
  if (index < 0) {
    index = faces.length;
    faces.push({ agent: holder.agent, sessionIds: holder.sessionId ? [holder.sessionId] : [] });
  }
  const base = faces[index];
  faces[index] = {
    agent: base.agent,
    sessionIds: base.sessionIds,
    ...(holder.agentId !== undefined ? { agentId: holder.agentId } : {}),
  };
  return index;
}

/** The code of several tickets as one entry: every branch, merged only when all are (and
 *  none known: absent), sessions summed, clean only when all are, the attention of any
 *  (merged-open first), what is left from all. */
export function sumCode(entries: readonly CodeTicket[]): CodeTicket | undefined {
  if (entries.length === 0) return undefined;
  const merged = entries.map((e) => e.merged).filter((m): m is boolean => m !== undefined);
  const sessions = entries.reduce(
    (acc, e) =>
      e.sessions ? { total: acc.total + e.sessions.total, done: acc.done + e.sessions.done } : acc,
    { total: 0, done: 0 },
  );
  const pending = [...new Set(entries.flatMap((e) => e.pending ?? []))];
  const attention = entries.some((e) => e.attention === 'merged-open')
    ? 'merged-open'
    : entries.find((e) => e.attention)?.attention;
  return {
    branches: entries.flatMap((e) => e.branches),
    ...(merged.length > 0 ? { merged: merged.every(Boolean) } : {}),
    ...(sessions.total > 0 ? { sessions } : {}),
    clean: entries.every((e) => e.clean === true),
    pending,
    ...(attention ? { attention } : {}),
  };
}

/** One segment of a group's progress bar, per sub-ticket: done (completed, nothing left),
 *  attn (something to close: merged and open, or completed and not clean), wip (open and
 *  someone on it), todo (open, nobody on it, or not in the file). */
export type ProgressSegment = 'done' | 'attn' | 'wip' | 'todo';

/** One row of a group card: a sub-ticket, by its position among the parent's children. */
export interface StripRow {
  id: string;
  /** The sub-ticket as the strip reads it; none when it is not in the file. */
  item?: StripTicket;
  /** The row's state word: the strip's kind, or "done" / "done · to clean" / "open". */
  label: string;
  segment: ProgressSegment;
}

export interface StripGroupInfo {
  rows: StripRow[];
  /** How many sub-tickets, and how many completed (the tracker's count when it has one). */
  total: number;
  done: number;
  /** One per sub-ticket, in their order. */
  progress: ProgressSegment[];
}

/** A row's word and segment for a sub-ticket in the file. */
function rowState(
  item: Omit<StripTicket, 'kind'> & { kind: TicketKind | undefined },
  userLabel: string,
): { label: string; segment: ProgressSegment } {
  if (isClosed(item.ticket)) {
    return item.code?.clean === false
      ? { label: 'done · to clean', segment: 'attn' }
      : { label: 'done', segment: 'done' };
  }
  if (item.attention === 'merged-open') {
    return { label: item.kind ? kindLabel(item.kind, userLabel) : 'merged', segment: 'attn' };
  }
  if (!item.kind) return { label: 'open', segment: 'todo' };
  return {
    label: kindLabel(item.kind, userLabel),
    segment: item.kind === 'pending' || item.kind === 'user' ? 'todo' : 'wip',
  };
}

/** Ticket ids by number ("MOS-1134" < "MOS-1135"), else by text. */
function byNumber(a: string, b: string): number {
  const na = Number(a.match(/(\d+)$/)?.[1]);
  const nb = Number(b.match(/(\d+)$/)?.[1]);
  return Number.isNaN(na) || Number.isNaN(nb) ? a.localeCompare(b) : na - nb;
}

/**
 * The strip: the open tickets with a holder, those nobody holds with a session of their
 * trail running in the office or with their code already merged, and the completed ones
 * whose code is not clean yet (code-state.json; the sync sends Done tickets of the last
 * 7 days); ordered holder working, conflict, holder live, holder stopped, pending (to a
 * role or to the user), trail-only; within a group, newest `since` first. The completed
 * ones go apart, in `toClean`.
 *
 * A parent in the file with sub-tickets (MOS-1136) is one entry, a group card: its
 * `ticket` is the parent, `group` holds a row per sub-ticket and the progress, its faces
 * are the whole group's (each role once, in the order it first appeared), its holder the
 * one of the member that ranks first (the parent's on a tie), its code the sum of the
 * members'. Its sub-tickets never show on their own. It shows while any member would; one
 * whose members are all completed goes to `toClean` while any is not clean. A sub-ticket
 * whose parent is not in the file shows as a loose ticket.
 */
export function stripModel(
  tickets: readonly Ticket[],
  sessionAgents: Readonly<Record<string, number>>,
  statusOf: (agentId: number) => string | null,
  codeState?: CodeState,
  userLabel: string = 'You',
): StripModel {
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const childrenOf = new Map<string, Ticket[]>();
  for (const t of tickets) {
    if (!t.parent || !byId.has(t.parent) || t.parent === t.id) continue;
    const list = childrenOf.get(t.parent) ?? [];
    list.push(t);
    childrenOf.set(t.parent, list);
  }
  const hasChildren = (t: Ticket) =>
    childrenOf.has(t.id) || (t.children !== undefined && t.children.ids.length > 0);
  // One level of grouping: a ticket inside a group is never a group itself (its own
  // sub-tickets then show as loose tickets).
  const insideGroup = (t: Ticket): boolean => {
    const parent = t.parent ? byId.get(t.parent) : undefined;
    return parent !== undefined && parent !== t && hasChildren(parent) && !insideGroup(parent);
  };
  const isGroupParent = (t: Ticket) => hasChildren(t) && !insideGroup(t);
  const membersOf = new Map<string, Ticket[]>();
  for (const [parentId, list] of childrenOf) {
    const parent = byId.get(parentId);
    if (parent && isGroupParent(parent)) membersOf.set(parentId, list);
  }
  const grouped = new Set<string>();
  for (const list of membersOf.values()) for (const m of list) grouped.add(m.id);

  const itemOf = (t: Ticket) => ticketItem(t, sessionAgents, statusOf, codeState?.tickets[t.id]);
  const all: StripTicket[] = [];
  for (const ticket of tickets) {
    if (grouped.has(ticket.id)) continue;
    if (!isGroupParent(ticket)) {
      const item = itemOf(ticket);
      if (item.kind) all.push(item as StripTicket);
      continue;
    }
    const group = groupItem(
      ticket,
      membersOf.get(ticket.id) ?? [],
      itemOf,
      sessionAgents,
      userLabel,
    );
    if (group) all.push(group);
  }
  all.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || b.since - a.since);
  return {
    shown: all.filter((t) => t.kind !== 'cleanup'),
    toClean: all.filter((t) => t.kind === 'cleanup'),
    unheld: tickets.filter((t) => t.stateType === 'started' && !t.holder && !isGroupParent(t)),
    workingCount: all.filter((t) => t.kind === 'working').length,
    heldCount: tickets.filter((t) => t.holder && !isClosed(t)).length,
  };
}

/** A parent and its sub-tickets as one strip entry, or undefined when none of them shows. */
function groupItem(
  parent: Ticket,
  members: readonly Ticket[],
  itemOf: (t: Ticket) => Omit<StripTicket, 'kind'> & { kind: TicketKind | undefined },
  sessionAgents: Readonly<Record<string, number>>,
  userLabel: string,
): StripTicket | undefined {
  const parentItem = itemOf(parent);
  const memberItems = new Map(members.map((m) => [m.id, itemOf(m)]));
  const ids = parent.children?.ids.length
    ? [
        ...parent.children.ids,
        ...members.map((m) => m.id).filter((id) => !parent.children?.ids.includes(id)),
      ]
    : members.map((m) => m.id).sort(byNumber);
  const rows: StripRow[] = ids.map((id) => {
    const item = memberItems.get(id);
    if (!item) return { id, label: '', segment: 'todo' };
    const state = rowState(item, userLabel);
    return { id, item: { ...item, kind: item.kind ?? 'trail' }, ...state };
  });
  // Rows for ids not in the file: the tracker's done count says how many of them are done.
  const doneInFile = rows.filter((r) => r.item && isClosed(r.item.ticket)).length;
  let absentDone = Math.max(0, (parent.children?.done ?? doneInFile) - doneInFile);
  for (const row of rows) {
    if (row.item) continue;
    if (absentDone > 0) {
      row.segment = 'done';
      row.label = 'done';
      absentDone -= 1;
    } else {
      row.label = 'open';
    }
  }

  const everyone = [parentItem, ...memberItems.values()];
  const closedAll = isClosed(parent) && members.every(isClosed);
  const kinds = everyone.filter((i) => i.kind && i.kind !== 'cleanup');
  let kind: TicketKind | undefined;
  let lead = parentItem;
  if (closedAll) {
    kind = everyone.some((i) => i.kind === 'cleanup') ? 'cleanup' : undefined;
  } else if (kinds.length > 0) {
    lead = kinds.reduce((best, i) =>
      KIND_RANK[i.kind as TicketKind] < KIND_RANK[best.kind as TicketKind] ? i : best,
    );
    kind = lead.kind;
  } else if (everyone.some((i) => i.kind === 'cleanup')) {
    // Open parent, only completed members left to clean: still a group to look at.
    kind = 'trail';
  }
  if (!kind) return undefined;

  // The whole group's faces, each role once, in the order it first wrote a line.
  const trail = everyone
    .flatMap((i) => i.ticket.trail)
    .map((entry, order) => ({ entry, order }))
    .sort((a, b) => timeOf(a.entry.at) - timeOf(b.entry.at) || a.order - b.order)
    .map((x) => x.entry);
  const faces = involvedFaces(trail, sessionAgents);
  const holder = lead.holder;
  const holderIndex = holder ? placeHolder(faces, holder) : undefined;
  const code = sumCode(everyone.map((i) => i.code).filter((c): c is CodeTicket => c !== undefined));
  const total = parent.children?.total ?? rows.length;
  const done = parent.children?.done ?? rows.filter((r) => r.segment === 'done').length;
  return {
    ticket: parent,
    kind,
    faces,
    ...(holder ? { holder, holderIndex } : {}),
    ...(lead.conflictWith ? { conflictWith: lead.conflictWith } : {}),
    since: Math.max(...everyone.map((i) => i.since)),
    ...(code ? { code } : {}),
    ...(code?.attention ? { attention: code.attention } : {}),
    group: { rows, total, done, progress: rows.map((r) => r.segment) },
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
