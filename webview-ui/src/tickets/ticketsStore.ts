/**
 * The ticket strip's data as the server last sent it (`ticketsLoaded`, the whole state
 * each time), outside React like goals/goalsStore.ts: TicketStrip reads it with useTickets.
 * No tickets = no strip (the file is absent or invalid, or this office is read-only and is
 * never sent any).
 */

import { useSyncExternalStore } from 'react';

import type { CodeState, Tickets } from '../../../core/src/messages.js';

export interface TicketsState {
  tickets: Tickets;
  /** Session id → the office agent running it (the server joins them, never by name). */
  sessionAgents: Readonly<Record<string, number>>;
  /** config.json `ticketStrip.userLabel`, when set. */
  userLabel?: string;
  /** code-state.json (MOS-1128): each ticket's code, for the icons. None: no icons. */
  code?: CodeState;
}

let state: TicketsState | null = null;
const listeners = new Set<() => void>();

function sessionMapOf(value: unknown): Record<string, number> {
  if (typeof value !== 'object' || value === null) return {};
  const map: Record<string, number> = {};
  for (const [session, id] of Object.entries(value as Record<string, unknown>)) {
    if (typeof id === 'number' && Number.isInteger(id)) map[session] = id;
  }
  return map;
}

/** The code state when it has the shape the strip walks (the server validated it). */
function codeStateOf(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const tickets = (value as { tickets?: unknown }).tickets;
  return typeof tickets === 'object' && tickets !== null && !Array.isArray(tickets);
}

/** Take a tickets message (useExtensionMessages). Returns whether it was one. The server
 *  validated the file; this only checks the shape the strip walks. */
export function handleTicketsMessage(msg: { type?: unknown; [key: string]: unknown }): boolean {
  if (msg.type !== 'ticketsLoaded') return false;
  const tickets = msg.tickets as Tickets | undefined;
  state =
    tickets && typeof tickets.updatedAt === 'string' && Array.isArray(tickets.tickets)
      ? {
          tickets,
          sessionAgents: sessionMapOf(msg.sessionAgents),
          ...(typeof msg.userLabel === 'string' && msg.userLabel
            ? { userLabel: msg.userLabel }
            : {}),
          ...(codeStateOf(msg.code) ? { code: msg.code as CodeState } : {}),
        }
      : null;
  for (const listener of listeners) listener();
  return true;
}

/** The state as last sent; the same object until a message changes it. */
export function currentTickets(): TicketsState | null {
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTickets(): TicketsState | null {
  return useSyncExternalStore(subscribe, currentTickets);
}
