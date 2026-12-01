/**
 * Agents with a role (config.json `agents`, written by hand): the launch
 * roster offers them first, each one launching a session with that agent
 * setting (Claude: `claude --agent <agent>`) and wearing its character. The
 * one reading of the list for the server and the webview alike.
 */

import type { RoleAgent } from './messages.js';

/** What the CLI takes as an agent (`lead`, `<plugin>:<agent>`): it becomes a
 *  command-line argument, so it can never start like an option. */
const AGENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/;

/** At most this many characters of a name are kept (the roster's label). */
export const ROLE_AGENT_NAME_MAX = 40;

/** An agent's own name, without its plugin: `mosy-orchestration:lead` → `lead`. */
export function agentBaseName(agent: string): string {
  return agent.slice(agent.lastIndexOf(':') + 1);
}

/**
 * Whether two agent settings name the same agent: equal, or one is the
 * other's name without its plugin. The CLI records what it resolved
 * (`mosy-orchestration:lead`) while the list may say `lead`, and the other
 * way round.
 */
export function sameAgent(a: string, b: string): boolean {
  if (a === b) return true;
  const plainA = !a.includes(':');
  const plainB = !b.includes(':');
  if (plainA === plainB) return false;
  return agentBaseName(a) === agentBaseName(b);
}

/**
 * The hand-written `agents` list: entries `{ agent, name?, character }`.
 * An entry is left out when its agent could read as an option (or is not a
 * string), its character is missing, or an earlier entry names the same
 * agent. `name` defaults to the agent's own name.
 */
export function parseRoleAgents(raw: unknown): RoleAgent[] {
  if (!Array.isArray(raw)) return [];
  const out: RoleAgent[] = [];
  for (const entry of raw) {
    const { agent, name, character } = (entry ?? {}) as Record<string, unknown>;
    if (typeof agent !== 'string' || !AGENT_PATTERN.test(agent)) continue;
    if (typeof character !== 'string' || character.trim() === '') continue;
    if (out.some((known) => known.agent === agent)) continue;
    const label = typeof name === 'string' ? name.trim() : '';
    out.push({
      agent,
      name: (label || agentBaseName(agent)).slice(0, ROLE_AGENT_NAME_MAX),
      character: character.trim(),
    });
  }
  return out;
}

/** The entry for an agent setting (a launch's, or one a transcript recorded). */
export function roleAgentFor(
  agents: readonly RoleAgent[],
  agentSetting: string | undefined,
): RoleAgent | undefined {
  if (!agentSetting) return undefined;
  return (
    agents.find((role) => role.agent === agentSetting) ??
    agents.find((role) => sameAgent(role.agent, agentSetting))
  );
}

/**
 * The character a role wears, as a palette index into `profiles`: the
 * profile with that id, else the first whose name matches (any case); -1
 * when none does.
 */
export function roleCharacterIndex(
  profiles: readonly { id?: string; name?: string }[],
  character: string,
): number {
  const byId = profiles.findIndex((p) => p.id === character);
  if (byId >= 0) return byId;
  const name = character.toLowerCase();
  return profiles.findIndex((p) => p.name?.toLowerCase() === name);
}

/** The palettes the roles wear (their characters in the cast). */
export function roleCharacterPalettes(
  agents: readonly RoleAgent[],
  profiles: readonly { id?: string; name?: string }[],
): Set<number> {
  const palettes = new Set<number>();
  for (const role of agents) {
    const palette = roleCharacterIndex(profiles, role.character);
    if (palette >= 0) palettes.add(palette);
  }
  return palettes;
}
