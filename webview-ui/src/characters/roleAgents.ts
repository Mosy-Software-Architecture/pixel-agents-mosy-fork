/**
 * The agents with a role (the server's `roleAgentsLoaded`, config.json
 * `agents`): the launch roster shows them first, a launch from one carries its
 * agent setting, the cards name an agent's role, and the characters they wear
 * dress their copies by the hat (repeatClothes.ts `withRepeatHat`). Kept
 * outside React for useSyncExternalStore, like the session labels.
 */

import type { CharacterProfile } from '../../../core/src/characterProfiles.js';
import type { RoleAgent } from '../../../core/src/messages.js';
import { agentBaseName, roleAgentFor } from '../../../core/src/roleAgents.js';

let agents: readonly RoleAgent[] = [];
const listeners = new Set<() => void>();

/** Observe changes (React: the roster, the cards). Returns the unsubscribe. */
export function subscribeRoleAgents(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The list as the server last sent it (the same array until it changes). */
export function roleAgents(): readonly RoleAgent[] {
  return agents;
}

/** Take the server's list (useExtensionMessages). */
export function setRoleAgents(next: readonly RoleAgent[]): void {
  agents = next;
  for (const listener of listeners) listener();
}

/**
 * The character a role wears, as a palette index into `profiles`: the
 * profile with that id, else the first whose name matches (any case); -1
 * when none does (the entry is left out of the roster).
 */
export function roleCharacterIndex(
  profiles: readonly CharacterProfile[],
  character: string,
): number {
  const byId = profiles.findIndex((p) => p.id === character);
  if (byId >= 0) return byId;
  const name = character.toLowerCase();
  return profiles.findIndex((p) => p.name?.toLowerCase() === name);
}

/** A role the roster can launch: its entry and the character it wears. */
export interface RosterRole {
  role: RoleAgent;
  palette: number;
}

/** The roles whose character is in the cast, in the list's order. */
export function rosterRoles(
  list: readonly RoleAgent[],
  profiles: readonly CharacterProfile[],
): RosterRole[] {
  const out: RosterRole[] = [];
  for (const role of list) {
    const palette = roleCharacterIndex(profiles, role.character);
    if (palette >= 0) out.push({ role, palette });
  }
  return out;
}

/** The profile ids of the characters roles wear: their copies change only the hat. */
export function roleCharacterIds(
  list: readonly RoleAgent[],
  profiles: readonly CharacterProfile[],
): Set<string> {
  const ids = new Set<string>();
  for (const { palette } of rosterRoles(list, profiles)) {
    const id = profiles[palette]?.id;
    if (id) ids.add(id);
  }
  return ids;
}

/** What a session's agent setting is called on its card: the role's name
 *  when the list has it, else the agent's own name (one launched elsewhere,
 *  `agent bg lead`), undefined when it runs as no agent. */
export function roleLabel(
  list: readonly RoleAgent[],
  agentSetting: string | undefined,
): string | undefined {
  if (!agentSetting) return undefined;
  return roleAgentFor(list, agentSetting)?.name ?? agentBaseName(agentSetting);
}
