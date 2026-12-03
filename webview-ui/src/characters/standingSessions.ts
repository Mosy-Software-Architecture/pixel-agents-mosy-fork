/**
 * The standing roles' live sessions (the server's `standingSessionsLoaded`,
 * MOS-1088): a role marked `standing` keeps one live session, and its roster
 * card opens that session instead of launching another. Kept outside React
 * like the role list, for useSyncExternalStore.
 */

import type { StandingSession } from '../../../core/src/messages.js';
import { transport } from '../transport/index.js';

let sessions: readonly StandingSession[] = [];
let standing: readonly string[] = [];
const listeners = new Set<() => void>();

/** Observe changes (React: the role cards). Returns the unsubscribe. */
export function subscribeStandingSessions(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The list as the server last sent it (the same array until it changes). */
export function standingSessions(): readonly StandingSession[] {
  return sessions;
}

/** The roles that are standing (standing-agents.conf), by their agent. */
export function standingAgents(): readonly string[] {
  return standing;
}

/** Take the server's answer (useExtensionMessages). */
export function setStandingSessions(
  nextStanding: readonly string[],
  nextSessions: readonly StandingSession[],
): void {
  standing = nextStanding;
  sessions = nextSessions;
  for (const listener of listeners) listener();
}

/** The live session a standing role's card opens, if it runs. */
export function standingSessionOf(
  list: readonly StandingSession[],
  agent: string,
): StandingSession | undefined {
  return list.find((session) => session.agent === agent);
}

/** Ask the server which standing roles run now (the roster, while open). */
export function requestStandingSessions(): void {
  transport.send({ type: 'requestStandingSessions' });
}

/** Where a standing role's session runs, for its card's tooltip: its name
 *  (else its id's first characters), the host, what it is doing. */
export function standingSessionText(session: StandingSession): string {
  const name = session.title ? `"${session.title}"` : session.sessionId.slice(0, 8);
  const where = session.host ? ` on ${session.host}` : session.agentId !== undefined ? ' here' : '';
  const status = session.status ? ` · ${session.status}` : '';
  return `running as ${name}${where}${status}`;
}
