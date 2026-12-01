/**
 * Agents' session names and colours (agentSessionInfo), for the first line of
 * each agent's card (AgentCard) and the name panel over a hovered character
 * (ToolOverlay). Kept apart from the characters, like the
 * context gauges: the server re-sends them on every connect, possibly before
 * the layout has seated the agents they belong to.
 */

import { SESSION_COLORS } from '../constants.js';

export interface AgentSessionInfo {
  /** The session's name (the user's rename, else the CLI's title). */
  title?: string;
  /** The colour the user marked it with, as the CLI names it. */
  color?: string;
  /** The agent definition it runs as (`--agent`): its role, named first on
   *  the card and the name panel (roleLabel). */
  agentSetting?: string;
  /** The remote host the session runs on (the label says `@host`). */
  host?: string;
  /** Its remote session is a service there (the label says `svc @host`). */
  service?: boolean;
}

/** The session's name, `Agent <id>` until it has one, so it always says
 *  something (the card's first line, the name over a hovered character).
 *  With a `role` (the agent it runs as, roleLabel), the role comes first:
 *  `Lead · Fix the seats`, the role alone until the session has a title. */
export function sessionName(agentId: number, title: string | undefined, role?: string): string {
  if (role) return title ? `${role} · ${title}` : role;
  return title || `Agent ${agentId}`;
}

/** The label's line for a remote session (`@host`, `svc @host` for a
 *  service), or undefined for a local one. */
export function remoteHostLabel(info: AgentSessionInfo | undefined): string | undefined {
  if (!info?.host) return undefined;
  return info.service ? `svc @${info.host}` : `@${info.host}`;
}

const infoById = new Map<number, AgentSessionInfo>();
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version++;
  for (const listener of listeners) listener();
}

/** Observe changes to any agent's session info (React: the agent cards'
 *  titles, which name the session). Returns the unsubscribe. */
export function subscribeAgentSessionInfo(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Counts the changes, for useSyncExternalStore. */
export function agentSessionInfoVersion(): number {
  return version;
}

/** Record an agentSessionInfo (useExtensionMessages): each message is the
 *  agent's whole state, so absent fields are cleared. */
export function setAgentSessionInfo(id: number, info: AgentSessionInfo): void {
  const next: AgentSessionInfo = {
    ...(info.title ? { title: info.title } : {}),
    ...(info.color ? { color: info.color } : {}),
    ...(info.agentSetting ? { agentSetting: info.agentSetting } : {}),
    ...(info.host ? { host: info.host } : {}),
    ...(info.host && info.service ? { service: true } : {}),
  };
  if (Object.keys(next).length === 0) infoById.delete(id);
  else infoById.set(id, next);
  changed();
}

/** Forget a closed agent's (useExtensionMessages' closeAgent). */
export function clearAgentSessionInfo(id: number): void {
  if (infoById.delete(id)) changed();
}

/** An agent's session name and colour, if its session has any. */
export function agentSessionInfo(id: number): AgentSessionInfo | undefined {
  return infoById.get(id);
}

/** The text colour for a session colour name, or undefined for none or one
 *  the office doesn't know (the name then shows untinted). */
export function sessionColor(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const key = name.toLowerCase();
  return Object.hasOwn(SESSION_COLORS, key) ? SESSION_COLORS[key] : undefined;
}
