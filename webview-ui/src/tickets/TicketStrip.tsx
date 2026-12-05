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
  TICKET_HOLDER_FACE_ZOOM,
  TICKET_STRIP_DEFAULT_USER_LABEL,
  TICKET_STRIP_SHUT_KEY,
  TICKET_TRAIL_FACE_ZOOM,
  TICKETS_TICK_MS,
} from '../constants.js';
import { useTickets } from './ticketsStore.js';
import {
  cutTitle,
  isUser,
  kindLabel,
  roleName,
  rolePalette,
  staleText,
  type StripFace,
  stripModel,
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
};

function readShut(): boolean {
  try {
    return localStorage.getItem(TICKET_STRIP_SHUT_KEY) === '1';
  } catch {
    return false;
  }
}

function writeShut(shut: boolean): void {
  try {
    if (shut) localStorage.setItem(TICKET_STRIP_SHUT_KEY, '1');
    else localStorage.removeItem(TICKET_STRIP_SHUT_KEY);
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
  return (
    <li
      className="shrink-0 box-border flex flex-col gap-4 p-6 bg-bg-dark border-2 shadow-pixel min-w-0"
      style={{
        width: TICKET_CHIP_WIDTH_PX,
        borderColor: color,
        borderStyle: kind === 'pending' ? 'dashed' : 'solid',
      }}
      title={chain}
      data-testid="ticket-chip"
      data-ticket-id={ticket.id}
      data-kind={kind}
    >
      <a
        href={ticket.url}
        target="_blank"
        rel="noopener noreferrer"
        className="flex flex-col gap-2 no-underline text-text hover:text-accent-bright min-w-0"
        data-testid="ticket-link"
      >
        <span className="flex items-center gap-6">
          <span className="text-xs text-accent-bright">
            <PixelText text={ticket.id} />
          </span>
          <span
            className="ml-auto text-2xs px-4 whitespace-nowrap"
            style={{ color, border: `1px solid ${color}` }}
            data-testid="ticket-kind"
          >
            {kindLabel(kind, ctx.userLabel)}
          </span>
        </span>
        <span className="text-sm whitespace-nowrap overflow-hidden" data-testid="ticket-title">
          {cutTitle(ticket.title)}
        </span>
      </a>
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

/** The folded counter's list: In Progress tickets nobody holds. */
function UnheldList({ tickets }: { tickets: readonly Ticket[] }) {
  return (
    <ul
      className="list-none m-0 p-6 flex flex-col gap-2 bg-bg-dark border-2 border-border max-h-[120px] overflow-y-auto"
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
  const [shut, setShut] = useState(readShut);
  const [unheldOpen, setUnheldOpen] = useState(false);
  const now = useNow(TICKETS_TICK_MS, data?.tickets.updatedAt ?? '');
  if (!data) return null;
  const userLabel = data.userLabel ?? TICKET_STRIP_DEFAULT_USER_LABEL;
  const model = stripModel(data.tickets.tickets, data.sessionAgents, statusFor);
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
    writeShut(!shut);
    setShut(!shut);
  };
  return (
    <section
      aria-label="Tickets"
      data-testid="ticket-strip"
      data-state={shut ? 'shut' : 'open'}
      className="shrink-0 flex flex-col gap-6 px-8 py-6 bg-bg border-t-2 border-border"
    >
      <header className="flex flex-wrap items-center gap-8">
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
        <ul className="list-none m-0 p-0 pb-2 flex gap-8 overflow-x-auto" data-testid="ticket-list">
          {model.shown.map((item) => (
            <TicketChip key={item.ticket.id} item={item} ctx={ctx} />
          ))}
        </ul>
      )}
    </section>
  );
}
