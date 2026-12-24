import type { ReactNode } from 'react';

import { TERMINAL_SIDEBAR_WIDTH_PX } from '../constants.js';
import type { AgentAppearance, TabStatus } from './AgentCard.js';
import { AgentCardList } from './AgentCardList.js';
import type { Card } from './cardBar.js';

interface AgentCardBarProps {
  /** The cards (agents' and PC shells'), in the shared card order. */
  cards: Card[];
  /** The agent whose terminal pane is showing (standalone). Its card gets the
   *  accent border. */
  activeAgentId?: number | null;
  /** The agent whose character is selected in the office. Its card gets the
   *  active background; `activeAgentId` wins when both name the same agent. */
  focusedAgentId?: number | null;
  getAppearance: (agentId: number) => AgentAppearance;
  statusFor: (agentId: number) => TabStatus | null;
  /** Each card's activity line, left of its mug shot. */
  activityFor: (agentId: number) => string;
  onSelect: (card: Card) => void;
  onClose: (card: Card) => void;
  /** Stop an agent's background session (the card's skull); absent where
   *  this office may not (read-only, VS Code). */
  onStopSession?: (agentId: number) => void;
  /** Mark an agent's session done or not (the card's check); absent where
   *  this office may not (read-only, VS Code). */
  onMarkDone?: (sessionId: string, done: boolean) => void;
  /** Persist a dragged order; absent in a read-only office. */
  onReorder?: (order: number[]) => void;
  /** Drawn right below the cards (the terminal's hide ribbon). */
  trailing?: ReactNode;
}

/**
 * The column of agent cards along the office's right edge — the desktop
 * wrapping of AgentCardList, shared by both desktop hosts. The phone shows
 * the same cards, in the same order, as a row (MobileAgentBar).
 *
 * A column of its own right of the office, which gives up its width as it
 * does for the terminal drawer: each card is a row, the session's name and
 * what the agent is doing (AgentCardLabel) left of its mug shot. Drag a card
 * to reorder.
 *
 * In standalone the cards double as the terminal panel's tabs (the panel
 * opens to the bar's right). In VS Code a card click raises that agent's
 * editor terminal via focusAgent.
 */
export function AgentCardBar({
  cards,
  activeAgentId = null,
  focusedAgentId = null,
  getAppearance,
  statusFor,
  activityFor,
  onSelect,
  onClose,
  onStopSession,
  onMarkDone,
  onReorder,
  trailing,
}: AgentCardBarProps) {
  return (
    <AgentCardList
      cards={cards}
      axis="y"
      className="relative z-30 h-full shrink-0 flex flex-col items-center gap-4 pt-4 overflow-y-auto bg-bg-dark"
      style={{ width: TERMINAL_SIDEBAR_WIDTH_PX }}
      onReorder={onReorder}
      activeAgentId={activeAgentId}
      focusedAgentId={focusedAgentId}
      getAppearance={getAppearance}
      statusFor={statusFor}
      activityFor={activityFor}
      showLabels
      onSelect={onSelect}
      onClose={onClose}
      onStopSession={onStopSession}
      onMarkDone={onMarkDone}
      trailing={trailing}
    />
  );
}
