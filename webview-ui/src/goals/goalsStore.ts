/**
 * The goals the server last sent (`goalsLoaded`, the whole state each time), outside
 * React like usage/usageStore.ts: GoalsPanel reads it with useGoals. None = no panel (the
 * file is absent or invalid, or this office is read-only and is never sent any).
 */

import { useSyncExternalStore } from 'react';

import type { Goals } from '../../../core/src/messages.js';

let goals: Goals | null = null;
const listeners = new Set<() => void>();

/** Take a goals message (useExtensionMessages). Returns whether it was one. The server
 *  validated the file; this only checks the shape the panel walks. */
export function handleGoalsMessage(msg: { type?: unknown; [key: string]: unknown }): boolean {
  if (msg.type !== 'goalsLoaded') return false;
  const next = msg.goals as Goals | undefined;
  goals = next && typeof next.title === 'string' && Array.isArray(next.objectives) ? next : null;
  for (const listener of listeners) listener();
  return true;
}

/** The goals as last sent; the same object until a message changes it. */
export function currentGoals(): Goals | null {
  return goals;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useGoals(): Goals | null {
  return useSyncExternalStore(subscribe, currentGoals);
}
