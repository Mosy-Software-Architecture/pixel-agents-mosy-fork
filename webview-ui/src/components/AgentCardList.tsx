import type { CSSProperties, ReactNode } from 'react';
import { Fragment, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import { roleAgents, subscribeRoleAgents } from '../characters/roleAgents.js';
import { standingAgents, subscribeStandingSessions } from '../characters/standingSessions.js';
import { CARD_ACTIVITY_REFRESH_MS, CARD_SCROLL_INTO_VIEW_MARGIN_PX } from '../constants.js';
import {
  agentRecency,
  agentRecencyVersion,
  idleDotOpacity,
  subscribeAgentRecency,
  withIdleAge,
} from '../office/agentRecency.js';
import {
  agentSessionInfo,
  agentSessionInfoVersion,
  subscribeAgentSessionInfo,
} from '../office/sessionLabel.js';
import type { AgentAppearance, TabStatus } from './AgentCard.js';
import { AgentCard } from './AgentCard.js';
import { type Card, cardVariant, closeMode } from './cardBar.js';
import type { CardGroupKind, CardPlace } from './cardGroups.js';
import { CARD_GROUP_TITLES, cardPlaceOf, flattenGroups, groupCards } from './cardGroups.js';
import { PcShellCard } from './PcShellCard.js';
import type { CardAxis } from './useCardReorder.js';
import { useCardReorder } from './useCardReorder.js';

interface AgentCardListProps {
  /** The cards, in the shared order (useExtensionMessages' cards): agents'
   *  (AgentCard) and PC shells' (PcShellCard), by kind. */
  cards: Card[];
  /** A row (phone) or a column (desktop). */
  axis: CardAxis;
  /** The scroller's own classes and style: everything that differs per shell. */
  className: string;
  style?: CSSProperties;
  /** Persist a dragged order; absent where reordering is off (read-only office). */
  onReorder?: (order: number[]) => void;
  /** A touch tap on a card, with its touchend (see useCardReorder). */
  onTouchTap?: (agentId: number, e: TouchEvent) => void;
  /** The agent whose terminal pane is showing: accent border. */
  activeAgentId: number | null;
  /** The agent whose character is selected in the office: tinted. */
  focusedAgentId: number | null;
  /** Show the × only on the active card (phone), else on hover (cardBar.ts `closeMode`). */
  closeOnlyWhenActive?: boolean;
  getAppearance: (agentId: number) => AgentAppearance;
  statusFor: (agentId: number) => TabStatus | null;
  /** Each card's activity line: its label (desktop) and its tooltip. */
  activityFor: (agentId: number) => string;
  /** Draw the session's name and activity left of each mug shot (desktop). */
  showLabels?: boolean;
  onSelect: (card: Card) => void;
  onClose: (card: Card) => void;
  /** Stop an agent's background session (the card's skull); absent where
   *  this office may not (read-only, VS Code). */
  onStopSession?: (agentId: number) => void;
  /** Mark an agent's session done or not (the card's check); absent where
   *  this office may not (read-only, VS Code). */
  onMarkDone?: (sessionId: string, done: boolean) => void;
  /** Drawn after the cards, in the same scroller (the desktop terminal's hide ribbon). */
  trailing?: ReactNode;
}

/**
 * The agent cards themselves, for both shells: the same cards in the same
 * (server-owned) order with the same reorder and the same highlight rules.
 * The phone lays them out as a row in its bottom bar, the desktop as a column
 * along the office's right edge; that layout is all the two wrappers add.
 *
 * The cards come in groups (cardGroups.ts, MOS-1104, MOS-1109): the
 * specialists (the standing roles' sessions, then the other roles'), then
 * every other session, each in the shared order. The column heads each group
 * with a small title, the row divides them with a line. A drag reorders a
 * card within its group.
 */
export function AgentCardList({
  cards,
  axis,
  className,
  style,
  onReorder,
  onTouchTap,
  activeAgentId,
  focusedAgentId,
  closeOnlyWhenActive = false,
  getAppearance,
  statusFor,
  activityFor,
  showLabels = false,
  onSelect,
  onClose,
  onStopSession,
  onMarkDone,
  trailing,
}: AgentCardListProps) {
  const ids = useMemo(() => cards.map((card) => card.id), [cards]);
  const byId = useMemo(() => new Map(cards.map((card) => [card.id, card])), [cards]);
  // Each card's group follows the agent its session runs as, the standing
  // roles and the role list, all of which can arrive or change after the card
  // does. A PC shell's card sits with the other sessions.
  useSyncExternalStore(subscribeAgentSessionInfo, agentSessionInfoVersion);
  const standing = useSyncExternalStore(subscribeStandingSessions, standingAgents);
  const roles = useSyncExternalStore(subscribeRoleAgents, roleAgents);
  const placeOf = (id: number): CardPlace =>
    cardPlaceOf(
      byId.get(id)?.kind === 'pcShell' ? undefined : agentSessionInfo(id)?.agentSetting,
      standing,
      roles,
    );
  const grouped = (list: readonly number[]) => groupCards(list, placeOf);

  const reorder = useCardReorder({
    ids: flattenGroups(grouped(ids)),
    axis,
    enabled: onReorder !== undefined,
    // A card dragged past its group's edge stays in its group.
    onCommit: (order) => onReorder?.(flattenGroups(grouped(order))),
    onTouchTap,
  });
  const { container, cardElement } = reorder;

  // The activity line also follows what no message announces (a finished
  // turn's bubble fading, the idle age, the idle dot fading), so the
  // cards re-read it on a timer.
  const [now, setNow] = useState(() => Date.now());
  useSyncExternalStore(subscribeAgentRecency, agentRecencyVersion);
  useEffect(() => {
    if (cards.length === 0) return;
    const timer = setInterval(() => setNow(Date.now()), CARD_ACTIVITY_REFRESH_MS);
    return () => clearInterval(timer);
  }, [cards.length]);

  // Selecting a character on the canvas focuses an agent whose card may sit
  // outside the scroller: bring it fully into view.
  useEffect(() => {
    if (focusedAgentId === null) return;
    const card = cardElement(focusedAgentId);
    if (container && card) scrollIntoBar(container, card, axis);
  }, [focusedAgentId, axis, container, cardElement]);

  if (cards.length === 0) return null;

  return (
    <div ref={reorder.containerRef} className={className} style={style}>
      {grouped(reorder.displayIds).map((group, index) => (
        <Fragment key={group.kind}>
          <GroupMark kind={group.kind} axis={axis} first={index === 0} />
          {group.ids.map((agentId) => {
            const card = byId.get(agentId);
            if (!card) return null;
            const variant = cardVariant(agentId, {
              activeId: activeAgentId,
              focusedId: focusedAgentId,
            });
            const close = closeMode(variant, closeOnlyWhenActive);
            const lifted = reorder.draggingId === agentId;
            const recency = agentRecency(agentId);
            return (
              <div
                key={agentId}
                ref={reorder.cardRef(agentId)}
                onTouchStart={reorder.onTouchStart(agentId)}
                onMouseDown={reorder.onMouseDown(agentId)}
                className={`shrink-0 flex items-stretch transition-transform ${
                  lifted ? `relative z-10 opacity-70 ${LIFT[axis]}` : ''
                }`}
              >
                {card.kind === 'pcShell' ? (
                  <PcShellCard
                    shell={card.shell}
                    variant={variant}
                    close={close}
                    onSelect={() => onSelect(card)}
                    onClose={() => onClose(card)}
                  />
                ) : (
                  <AgentCard
                    agentId={agentId}
                    variant={variant}
                    appearance={getAppearance(agentId)}
                    status={statusFor(agentId)}
                    activity={withIdleAge(activityFor(agentId), recency?.activityAt, now)}
                    idleDotOpacity={idleDotOpacity(
                      recency?.promptAt === undefined ? undefined : now - recency.promptAt,
                    )}
                    showLabel={showLabels}
                    close={close}
                    onSelect={() => onSelect(card)}
                    onClose={() => onClose(card)}
                    onStopSession={onStopSession}
                    onMarkDone={onMarkDone}
                  />
                )}
              </div>
            );
          })}
        </Fragment>
      ))}
      {trailing}
    </div>
  );
}

/** Where a group starts: a small title over it in the column, a line before
 *  it in the row (none before the row's first group). */
function GroupMark({ kind, axis, first }: { kind: CardGroupKind; axis: CardAxis; first: boolean }) {
  if (axis === 'x') {
    if (first) return null;
    return (
      <div
        className="shrink-0 self-stretch w-2 my-4 bg-border"
        aria-hidden="true"
        data-testid="card-group-divider"
      />
    );
  }
  // The column's gap is tightened under the title, so it costs little height.
  return (
    <h3
      className={`shrink-0 self-stretch m-0 px-8 ${first ? '-mt-2' : ''} -mb-3 text-2xs font-normal leading-none tracking-wider uppercase text-text-muted`}
      data-testid="card-group-title"
      data-group={kind}
    >
      {CARD_GROUP_TITLES[kind]}
    </h3>
  );
}

/** A lifted card steps out of the bar, toward the office. */
const LIFT: Record<CardAxis, string> = { x: '-translate-y-4', y: '-translate-x-4' };

/** Scroll the bar just enough to show the whole card, plus a margin. */
function scrollIntoBar(scroller: HTMLElement, card: HTMLElement, axis: CardAxis): void {
  const bar = scroller.getBoundingClientRect();
  const rect = card.getBoundingClientRect();
  const [start, end, barStart, barEnd] =
    axis === 'x'
      ? [rect.left, rect.right, bar.left, bar.right]
      : [rect.top, rect.bottom, bar.top, bar.bottom];
  const before = barStart + CARD_SCROLL_INTO_VIEW_MARGIN_PX - start;
  const after = end - (barEnd - CARD_SCROLL_INTO_VIEW_MARGIN_PX);
  const delta = before > 0 ? -before : after > 0 ? after : 0;
  if (delta === 0) return;
  scroller.scrollBy(
    axis === 'x' ? { left: delta, behavior: 'smooth' } : { top: delta, behavior: 'smooth' },
  );
}
