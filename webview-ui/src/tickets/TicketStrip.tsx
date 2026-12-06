import { useEffect, useState, useSyncExternalStore } from 'react';

import type { RoleAgent, Ticket } from '../../../core/src/messages.js';
import { useCast } from '../characters/castStore.js';
import { roleAgents, subscribeRoleAgents } from '../characters/roleAgents.js';
import type { AgentAppearance, TabStatus } from '../components/AgentCard.js';
import { CharacterMugShot } from '../components/CharacterMugShot.js';
import { STATUS_DOT } from '../components/statusDot.js';
import { PixelIcon } from '../components/ui/PixelIcon.js';
import { PixelText } from '../components/ui/PixelText.js';
import {
  MUGSHOT_CROP_SIDE_PX,
  TICKET_CHIP_WIDTH_PX,
  TICKET_CODE_ICON_SCALE,
  TICKET_GROUP_PROGRESS_HEIGHT_PX,
  TICKET_GROUP_ROW_COLUMNS,
  TICKET_GROUP_ROWS_MAX_HEIGHT_PX,
  TICKET_GROUP_WIDTH_PX,
  TICKET_HOLDER_FACE_ZOOM,
  TICKET_STRIP_DEFAULT_USER_LABEL,
  TICKET_STRIP_MAX_HEIGHT,
  TICKET_STRIP_SHUT_KEY,
  TICKET_STRIP_TO_CLEAN_KEY,
  TICKET_TRAIL_FACE_ZOOM,
  TICKETS_TICK_MS,
} from '../constants.js';
import { useTickets } from './ticketsStore.js';
import {
  attentionLabel,
  type CodeIcon,
  codeIcons,
  codeTooltip,
  cutTitle,
  isUser,
  kindLabel,
  type ProgressSegment,
  roleName,
  rolePalette,
  staleText,
  type StripFace,
  stripModel,
  type StripRow,
  type StripTicket,
  ticketChainText,
  type TicketKind,
} from './ticketStripView.js';

/**
 * The ticket strip (MOS-1121): under the office map on the desktop, who holds each
 * ticket (~/.pixel-agents/tickets.json, written by the toolkit's sync from Linear), the
 * faces of the sessions that passed it along, and who works on it right now (the server's
 * session → agent map). Nothing without tickets. Not on the phone.
 */

/** A chip's border and its state label's colour, by kind. */
const KIND_COLOR: Record<TicketKind, string> = {
  working: 'var(--color-accent-bright)',
  conflict: 'var(--color-status-error)',
  live: 'var(--color-status-success)',
  stopped: 'var(--color-border)',
  pending: 'var(--color-warning)',
  user: 'var(--color-accent)',
  trail: 'var(--color-border)',
  cleanup: 'var(--color-warning)',
};

/** A code icon's colour, by its tone. */
const TONE_CLASS: Record<CodeIcon['tone'], string> = {
  ok: 'text-status-success',
  active: 'text-accent-bright',
  warn: 'text-warning',
  muted: 'text-text-muted',
};

/** A flag remembered per browser ('1' or nothing). */
function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key: string, on: boolean): void {
  try {
    if (on) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch {
    // Not remembered; it still works for this page.
  }
}

/** The current time, re-read every `intervalMs` and whenever `key` changes. */
function useNow(intervalMs: number, key: string): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, key]);
  return now;
}

function formatAt(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

interface FaceContext {
  roles: readonly RoleAgent[];
  profiles: readonly { id?: string; name?: string }[];
  userLabel: string;
  statusFor: (agentId: number) => TabStatus | null;
  getAppearance: (agentId: number) => AgentAppearance;
  onFocusAgent: (agentId: number) => void;
}

/** One face: the live agent's own look, else the role's character, else a silhouette
 *  with the role's name; the user a square with their initial. A face whose session runs
 *  in the office focuses its agent when pressed; only the holder's carries the activity
 *  dot, and only while that session works (`dot`). */
function TicketFace({
  face,
  zoom,
  dim = false,
  dot = false,
  ctx,
}: {
  face: StripFace;
  zoom: number;
  dim?: boolean;
  dot?: boolean;
  ctx: FaceContext;
}) {
  const name = roleName(face.agent, ctx.roles, ctx.userLabel);
  const side = MUGSHOT_CROP_SIDE_PX * zoom;
  const live = face.agentId;
  let picture;
  if (isUser(face.agent)) {
    picture = (
      <span
        className="flex items-center justify-center text-text-on-accent bg-accent"
        style={{ width: side, height: side, fontSize: Math.max(12, side * 0.55) }}
        data-testid="ticket-face-user"
      >
        {[...name][0]?.toUpperCase() ?? '?'}
      </span>
    );
  } else {
    const look =
      live !== undefined
        ? ctx.getAppearance(live)
        : { palette: rolePalette(face.agent, ctx.roles, ctx.profiles), repeat: 0 };
    picture =
      look.palette >= 0 ? (
        <CharacterMugShot palette={look.palette} repeat={look.repeat} zoom={zoom} />
      ) : (
        <span
          className="flex items-end justify-center bg-bg-dark border border-border text-text-muted overflow-hidden"
          style={{ width: side, height: side, fontSize: 9, lineHeight: 1 }}
          data-testid="ticket-face-unknown"
        >
          {name.slice(0, 4)}
        </span>
      );
  }
  const status = live !== undefined ? ctx.statusFor(live) : null;
  const body = (
    <span className="relative flex" style={{ opacity: dim ? 0.45 : 1 }}>
      {picture}
      {live !== undefined && dot && (
        <span
          className={`absolute -top-2 -right-2 flex bg-bg-dark ${status ? STATUS_DOT[status] : 'text-text-muted'}`}
          data-testid="ticket-face-now"
          data-status={status ?? ''}
        >
          <PixelIcon name="dot" scale={1} />
        </span>
      )}
    </span>
  );
  const common = {
    'data-testid': 'ticket-face',
    'data-agent': face.agent,
    'data-agent-id': live,
  };
  if (live === undefined) {
    return (
      <span {...common} className="flex shrink-0" title={name} aria-label={name}>
        {body}
      </span>
    );
  }
  return (
    <button
      type="button"
      {...common}
      className="flex shrink-0 bg-transparent border-0 p-0 cursor-pointer"
      title={`${name} · show its agent`}
      aria-label={`${name}, show its agent`}
      onClick={(e) => {
        e.stopPropagation();
        ctx.onFocusAgent(live);
      }}
    >
      {body}
    </button>
  );
}

function TicketChip({ item, ctx }: { item: StripTicket; ctx: FaceContext }) {
  const { ticket, kind, faces, holder, holderIndex, conflictWith } = item;
  const color = KIND_COLOR[kind];
  const chain = ticketChainText(ticket, ctx.roles, ctx.userLabel, formatAt);
  const holderName = holder ? roleName(holder.agent, ctx.roles, ctx.userLabel) : undefined;
  const holderWorking =
    holder?.agentId !== undefined && ctx.statusFor(holder.agentId) === 'working';
  const since = item.since ? formatAt(item.since) : '';
  const { code, attention } = item;
  // Code merged on a ticket still open: the state says so too, in amber.
  const mergedOpen = attention === 'merged-open';
  const pillColor = mergedOpen ? 'var(--color-warning)' : color;
  const pillText = kindLabel(kind, ctx.userLabel);
  return (
    <li
      className="shrink-0 box-border flex flex-col gap-4 p-6 bg-bg-dark border-2 shadow-pixel min-w-0"
      style={{
        width: TICKET_CHIP_WIDTH_PX,
        borderColor: color,
        borderStyle: kind === 'pending' ? 'dashed' : 'solid',
        // Code merged on an open ticket, or a Done one left to clean: it stands out.
        ...(attention ? { outline: '2px solid var(--color-warning)', outlineOffset: 2 } : {}),
      }}
      title={chain}
      data-testid="ticket-chip"
      data-ticket-id={ticket.id}
      data-kind={kind}
      data-attention={attention}
    >
      {/* First row: the id (a link to the ticket) and the code icons (MOS-1128), alone so
          they always fit. Second row: the title, cut with an ellipsis, and the state, which
          keeps its whole width at any length. */}
      <span className="flex items-center gap-6 min-w-0">
        <a
          href={ticket.url}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 text-xs text-accent-bright no-underline hover:text-text"
          data-testid="ticket-link"
        >
          <PixelText text={ticket.id} />
        </a>
        {code && <CodeIcons code={code} />}
      </span>
      <span className="flex items-center gap-6 min-w-0">
        <a
          href={ticket.url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex-1 min-w-0 text-sm whitespace-nowrap overflow-hidden text-ellipsis no-underline text-text hover:text-accent-bright"
          data-testid="ticket-title"
        >
          {cutTitle(ticket.title)}
        </a>
        <span
          className="shrink-0 text-2xs px-4 whitespace-nowrap"
          style={{ color: pillColor, border: `1px solid ${pillColor}` }}
          title={mergedOpen ? attentionLabel(attention) : undefined}
          data-testid="ticket-kind"
        >
          {pillText}
        </span>
      </span>
      {/* The agents involved, once each, in the order they first appeared; the holder's
          face ringed and larger where it falls. The chain is the chip's tooltip. */}
      <span className="flex items-center gap-4 min-h-0" data-testid="ticket-faces">
        {faces.map((f, i) =>
          holder && i === holderIndex ? (
            <span key={`${f.agent}-${i}`} className="flex items-center gap-2">
              <span
                className="flex p-1 border-2"
                style={{ borderColor: color, borderStyle: holder.pending ? 'dashed' : 'solid' }}
                data-testid="ticket-holder"
                data-pending={holder.pending || undefined}
              >
                <TicketFace
                  face={f}
                  zoom={TICKET_HOLDER_FACE_ZOOM}
                  dim={holder.pending && !isUser(holder.agent)}
                  dot={holderWorking}
                  ctx={ctx}
                />
              </span>
              {conflictWith && (
                <span
                  className="flex p-1 border-2"
                  style={{ borderColor: color }}
                  data-testid="ticket-conflict-with"
                >
                  <TicketFace face={conflictWith} zoom={TICKET_TRAIL_FACE_ZOOM} ctx={ctx} />
                </span>
              )}
            </span>
          ) : (
            <TicketFace key={`${f.agent}-${i}`} face={f} zoom={TICKET_TRAIL_FACE_ZOOM} ctx={ctx} />
          ),
        )}
        {holder && (
          <span className="flex flex-col min-w-0 leading-tight ml-2">
            <span className="text-xs text-text whitespace-nowrap overflow-hidden">
              {holderName}
            </span>
            {since && <span className="text-2xs text-text-muted whitespace-nowrap">{since}</span>}
          </span>
        )}
      </span>
    </li>
  );
}

/** The ticket's code as icons on the chip's first row, its detail in their tooltip; the
 *  PR icon links to the PR. */
function CodeIcons({
  code,
  scale = TICKET_CODE_ICON_SCALE,
}: {
  code: NonNullable<StripTicket['code']>;
  scale?: number;
}) {
  const icons = codeIcons(code);
  if (icons.length === 0) return null;
  return (
    <span
      className="flex items-center gap-4 min-w-0"
      title={codeTooltip(code)}
      data-testid="ticket-code"
    >
      {icons.map((icon) => (
        <CodeIconView key={icon.icon} icon={icon} scale={scale} />
      ))}
    </span>
  );
}

function CodeIconView({ icon, scale }: { icon: CodeIcon; scale: number }) {
  const body = (
    <>
      <PixelIcon name={icon.icon} scale={scale} />
      {icon.text && <PixelText text={icon.text} smaller className="text-2xs" />}
    </>
  );
  const common = {
    className: `flex shrink-0 items-center gap-1 ${TONE_CLASS[icon.tone]}`,
    'aria-label': icon.label,
    'data-testid': 'ticket-code-icon',
    'data-icon': icon.icon,
    'data-tone': icon.tone,
  };
  return icon.href ? (
    <a {...common} href={icon.href} target="_blank" rel="noopener noreferrer">
      {body}
    </a>
  ) : (
    <span {...common}>{body}</span>
  );
}

/** A progress segment's colour. */
const SEGMENT_COLOR: Record<ProgressSegment, string> = {
  done: 'var(--color-status-success)',
  attn: 'var(--color-warning)',
  wip: 'var(--color-accent-bright)',
  todo: 'var(--color-border)',
};

/** A sub-ticket's row: id, code icons, title, state, and its holder small with the
 *  activity dot while that session works. Absent from the file: the id alone. */
function GroupRow({ row, ctx }: { row: StripRow; ctx: FaceContext }) {
  const item = row.item;
  const holder = item?.holder;
  const holderFace = item && holder !== undefined ? item.faces[item.holderIndex ?? -1] : undefined;
  const working = holder?.agentId !== undefined && ctx.statusFor(holder.agentId) === 'working';
  const attn = row.segment === 'attn';
  return (
    <li
      className="grid items-center gap-8 px-4 py-1 bg-bg"
      style={{
        gridTemplateColumns: TICKET_GROUP_ROW_COLUMNS,
        boxShadow: attn ? 'inset 3px 0 0 var(--color-warning)' : undefined,
      }}
      title={item ? ticketChainText(item.ticket, ctx.roles, ctx.userLabel, formatAt) : row.id}
      data-testid="ticket-group-row"
      data-ticket-id={row.id}
      data-segment={row.segment}
    >
      {item ? (
        <a
          href={item.ticket.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-accent-bright no-underline hover:text-text"
        >
          <PixelText text={row.id} />
        </a>
      ) : (
        <span className="text-xs text-text-muted">
          <PixelText text={row.id} />
        </span>
      )}
      <span className="flex min-w-0 overflow-hidden">
        {item?.code && <CodeIcons code={item.code} scale={1} />}
      </span>
      {item ? (
        <a
          href={item.ticket.url}
          target="_blank"
          rel="noopener noreferrer"
          className={`min-w-0 text-xs whitespace-nowrap overflow-hidden text-ellipsis no-underline hover:text-accent-bright ${row.segment === 'done' ? 'text-text-muted' : 'text-text'}`}
        >
          {item.ticket.title}
        </a>
      ) : (
        <span className="text-xs text-text-muted">not in the strip</span>
      )}
      <span
        className="text-2xs whitespace-nowrap overflow-hidden text-ellipsis text-right"
        style={{ color: attn ? 'var(--color-warning)' : undefined }}
        data-testid="ticket-group-row-state"
      >
        {row.label}
      </span>
      <span className="flex justify-end">
        {holderFace && holder && (
          <TicketFace
            face={holderFace}
            zoom={TICKET_TRAIL_FACE_ZOOM}
            dim={holder.pending && !isUser(holder.agent)}
            dot={working}
            ctx={ctx}
          />
        )}
      </span>
    </li>
  );
}

/** A parent with its sub-tickets (MOS-1136): the parent on top (id, the group's code
 *  icons summed, title, state, the whole group's faces with the holder ringed), the
 *  progress bar, then a row per sub-ticket. */
function GroupCard({ item, ctx }: { item: StripTicket; ctx: FaceContext }) {
  const group = item.group;
  if (!group) return null;
  const { ticket, kind, faces, holder, holderIndex, conflictWith, code, attention } = item;
  const color = KIND_COLOR[kind];
  const holderWorking =
    holder?.agentId !== undefined && ctx.statusFor(holder.agentId) === 'working';
  const mergedOpen = attention === 'merged-open';
  const pillColor = mergedOpen ? 'var(--color-warning)' : color;
  const inProgress = group.progress.filter((s) => s === 'wip').length;
  return (
    <li
      className="shrink-0 box-border flex flex-col gap-4 p-6 bg-bg-dark border-2 shadow-pixel min-w-0"
      style={{
        width: TICKET_GROUP_WIDTH_PX,
        borderColor: color,
        borderStyle: kind === 'pending' ? 'dashed' : 'solid',
        ...(attention ? { outline: '2px solid var(--color-warning)', outlineOffset: 2 } : {}),
      }}
      title={ticketChainText(ticket, ctx.roles, ctx.userLabel, formatAt)}
      data-testid="ticket-group"
      data-ticket-id={ticket.id}
      data-kind={kind}
      data-attention={attention}
    >
      <span className="flex items-center gap-6 min-w-0">
        <a
          href={ticket.url}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 text-xs text-accent-bright no-underline hover:text-text"
          data-testid="ticket-link"
        >
          <PixelText text={ticket.id} />
        </a>
        {code && <CodeIcons code={code} />}
        <a
          href={ticket.url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex-1 min-w-0 text-sm whitespace-nowrap overflow-hidden text-ellipsis no-underline text-text hover:text-accent-bright"
          data-testid="ticket-title"
        >
          {ticket.title}
        </a>
        <span
          className="shrink-0 text-2xs px-4 whitespace-nowrap"
          style={{ color: pillColor, border: `1px solid ${pillColor}` }}
          title={mergedOpen ? attentionLabel('merged-open') : undefined}
          data-testid="ticket-kind"
        >
          {kindLabel(kind, ctx.userLabel)}
        </span>
      </span>
      <span className="flex items-center gap-4 min-h-0" data-testid="ticket-faces">
        {faces.map((f, i) =>
          holder && i === holderIndex ? (
            <span key={`${f.agent}-${i}`} className="flex items-center gap-2">
              <span
                className="flex p-1 border-2"
                style={{ borderColor: color, borderStyle: holder.pending ? 'dashed' : 'solid' }}
                data-testid="ticket-holder"
                data-pending={holder.pending || undefined}
              >
                <TicketFace
                  face={f}
                  zoom={TICKET_HOLDER_FACE_ZOOM}
                  dim={holder.pending && !isUser(holder.agent)}
                  dot={holderWorking}
                  ctx={ctx}
                />
              </span>
              {conflictWith && (
                <span className="flex p-1 border-2" style={{ borderColor: color }}>
                  <TicketFace face={conflictWith} zoom={TICKET_TRAIL_FACE_ZOOM} ctx={ctx} />
                </span>
              )}
            </span>
          ) : (
            <TicketFace key={`${f.agent}-${i}`} face={f} zoom={TICKET_TRAIL_FACE_ZOOM} ctx={ctx} />
          ),
        )}
        <span
          className="ml-4 text-2xs text-text-muted whitespace-nowrap"
          data-testid="ticket-group-count"
        >
          <PixelText text={`${group.total}`} smaller /> sub-tickets:{' '}
          <PixelText text={`${group.done}`} smaller /> done,{' '}
          <PixelText text={`${inProgress}`} smaller /> in progress
          {holder && ` · ${roleName(holder.agent, ctx.roles, ctx.userLabel)}`}
        </span>
      </span>
      <span className="flex gap-1" aria-hidden="true" data-testid="ticket-group-progress">
        {group.progress.map((segment, i) => (
          <span
            key={i}
            className="flex-1"
            style={{ height: TICKET_GROUP_PROGRESS_HEIGHT_PX, background: SEGMENT_COLOR[segment] }}
            data-segment={segment}
          />
        ))}
      </span>
      {/* A long group scrolls its rows, so it never makes the strip tall. */}
      <ul
        className="list-none m-0 p-0 flex flex-col gap-1 overflow-y-auto"
        style={{ maxHeight: TICKET_GROUP_ROWS_MAX_HEIGHT_PX }}
        data-testid="ticket-group-rows"
      >
        {group.rows.map((row) => (
          <GroupRow key={row.id} row={row} ctx={ctx} />
        ))}
      </ul>
    </li>
  );
}

/** A strip entry: a group card, or a single ticket's chip. */
function StripEntryView({ item, ctx }: { item: StripTicket; ctx: FaceContext }) {
  return item.group ? <GroupCard item={item} ctx={ctx} /> : <TicketChip item={item} ctx={ctx} />;
}

/** The folded counter's list: In Progress tickets nobody holds. */
function UnheldList({ tickets }: { tickets: readonly Ticket[] }) {
  return (
    <ul
      className="shrink-0 list-none m-0 p-6 flex flex-col gap-2 bg-bg-dark border-2 border-border max-h-[120px] overflow-y-auto"
      data-testid="ticket-unheld-list"
    >
      {tickets.map((t) => (
        <li key={t.id} className="flex gap-6 text-xs min-w-0">
          <a
            href={t.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent-bright no-underline shrink-0"
          >
            <PixelText text={t.id} />
          </a>
          <span className="text-text whitespace-nowrap overflow-hidden text-ellipsis">
            {t.title}
          </span>
        </li>
      ))}
    </ul>
  );
}

export interface TicketStripProps {
  statusFor: (agentId: number) => TabStatus | null;
  getAppearance: (agentId: number) => AgentAppearance;
  /** A live face pressed: the agent's card's own action. */
  onFocusAgent: (agentId: number) => void;
}

/** Desktop: the strip at the foot of the office region. Nothing without tickets. */
export function TicketStrip({ statusFor, getAppearance, onFocusAgent }: TicketStripProps) {
  const data = useTickets();
  const roles = useSyncExternalStore(subscribeRoleAgents, roleAgents);
  const cast = useCast();
  const [shut, setShut] = useState(() => readFlag(TICKET_STRIP_SHUT_KEY));
  const [unheldOpen, setUnheldOpen] = useState(false);
  const [toCleanOpen, setToCleanOpen] = useState(() => readFlag(TICKET_STRIP_TO_CLEAN_KEY));
  const now = useNow(TICKETS_TICK_MS, data?.tickets.updatedAt ?? '');
  if (!data) return null;
  const userLabel = data.userLabel ?? TICKET_STRIP_DEFAULT_USER_LABEL;
  const model = stripModel(
    data.tickets.tickets,
    data.sessionAgents,
    statusFor,
    data.code,
    userLabel,
  );
  const stale = staleText(data.tickets.updatedAt, now);
  const ctx: FaceContext = {
    roles,
    profiles: cast.profiles,
    userLabel,
    statusFor,
    getAppearance,
    onFocusAgent,
  };
  const toggleShut = () => {
    writeFlag(TICKET_STRIP_SHUT_KEY, !shut);
    setShut(!shut);
  };
  const toggleToClean = () => {
    writeFlag(TICKET_STRIP_TO_CLEAN_KEY, !toCleanOpen);
    setToCleanOpen(!toCleanOpen);
  };
  return (
    <section
      aria-label="Tickets"
      data-testid="ticket-strip"
      data-state={shut ? 'shut' : 'open'}
      className="shrink-0 flex flex-col gap-6 px-8 py-6 bg-bg border-t-2 border-border overflow-y-auto"
      // Never more than part of the office region: the map stays in view.
      style={{ maxHeight: TICKET_STRIP_MAX_HEIGHT }}
    >
      <header className="shrink-0 flex flex-wrap items-center gap-8">
        <span className="text-sm text-text">Tickets</span>
        {model.workingCount > 0 && (
          <span
            className="flex items-center gap-4 text-2xs text-accent-bright"
            data-testid="ticket-working-count"
          >
            <PixelIcon name="dot" scale={1} />
            <PixelText text={`${model.workingCount}`} smaller /> working now
          </span>
        )}
        <span className="text-2xs text-text-muted" data-testid="ticket-held-count">
          <PixelText text={`${model.heldCount}`} smaller /> held
        </span>
        {model.unheld.length > 0 && (
          <button
            type="button"
            className="text-2xs bg-btn-bg border-0 shadow-pixel px-6 py-1 cursor-pointer text-text hover:bg-btn-hover"
            aria-expanded={unheldOpen}
            data-testid="ticket-unheld"
            onClick={() => setUnheldOpen(!unheldOpen)}
          >
            No holder (<PixelText text={`${model.unheld.length}`} smaller />)
          </button>
        )}
        {model.toClean.length > 0 && (
          <button
            type="button"
            className="text-2xs bg-btn-bg border-0 shadow-pixel px-6 py-1 cursor-pointer text-warning hover:bg-btn-hover"
            aria-expanded={toCleanOpen}
            title="Done tickets of the last 7 days with code or sessions left to clean"
            data-testid="ticket-to-clean"
            onClick={toggleToClean}
          >
            To clean (<PixelText text={`${model.toClean.length}`} smaller />)
          </button>
        )}
        {stale && (
          <span
            className="text-2xs"
            style={{ color: 'var(--color-warning)' }}
            data-testid="ticket-stale"
            title={`Written ${new Date(data.tickets.updatedAt).toLocaleString()}`}
          >
            Data from {stale} ago
          </span>
        )}
        <button
          type="button"
          className="ml-auto bg-transparent border-0 p-2 cursor-pointer text-text-muted hover:text-text"
          aria-label={shut ? 'Show tickets' : 'Hide tickets'}
          aria-expanded={!shut}
          data-testid="ticket-strip-toggle"
          onClick={toggleShut}
        >
          <PixelIcon name={shut ? 'next' : 'down'} scale={1} />
        </button>
      </header>
      {!shut && unheldOpen && model.unheld.length > 0 && <UnheldList tickets={model.unheld} />}
      {!shut && model.shown.length > 0 && (
        <ul
          className="shrink-0 list-none m-0 p-0 pb-2 flex items-start gap-8 overflow-x-auto"
          data-testid="ticket-list"
        >
          {model.shown.map((item) => (
            <StripEntryView key={item.ticket.id} item={item} ctx={ctx} />
          ))}
        </ul>
      )}
      {/* To clean, unfolded: a row of its own under the strip (MOS-1136), never at the far
          end of the row above where it could not be seen. */}
      {!shut && toCleanOpen && model.toClean.length > 0 && (
        <div
          className="shrink-0 flex flex-col gap-4 pt-6 border-t-2 border-dashed border-border"
          data-testid="ticket-to-clean-row"
        >
          <span className="text-2xs text-warning">
            To clean · Done in the last 7 days with something left
          </span>
          <ul
            className="shrink-0 list-none m-0 p-0 pb-2 flex items-start gap-8 overflow-x-auto"
            data-testid="ticket-to-clean-list"
          >
            {model.toClean.map((item) => (
              <StripEntryView key={item.ticket.id} item={item} ctx={ctx} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
