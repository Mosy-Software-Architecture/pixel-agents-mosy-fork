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

/** What the default role is called when its entry gives no name. */
export const DEFAULT_ROLE_NAME = 'Development';

/**
 * The hand-written `agents` list: entries `{ agent, name?, character }`, and at
 * most one default role `{ name?, character, default: true }` with no `agent`
 * (MOS-1053): it dresses every session that runs as no agent, and its card
 * launches a plain session. An entry is left out when its agent could read as
 * an option (or is not a string), its character is missing, or an earlier entry
 * names the same agent (or, for a default, an earlier default exists). `name`
 * defaults to the agent's own name (the default role's to DEFAULT_ROLE_NAME).
 * An entry with an agent is never the default, whatever its `default` says.
 */
export function parseRoleAgents(raw: unknown): RoleAgent[] {
  if (!Array.isArray(raw)) return [];
  const out: RoleAgent[] = [];
  for (const entry of raw) {
    const { agent, name, character } = (entry ?? {}) as Record<string, unknown>;
    const isDefault = (entry as Record<string, unknown> | null)?.default === true;
    if (typeof character !== 'string' || character.trim() === '') continue;
    const label = typeof name === 'string' ? name.trim() : '';
    if (agent === undefined && isDefault) {
      if (out.some((known) => known.default)) continue;
      out.push({
        name: (label || DEFAULT_ROLE_NAME).slice(0, ROLE_AGENT_NAME_MAX),
        character: character.trim(),
        default: true,
      });
      continue;
    }
    if (typeof agent !== 'string' || !AGENT_PATTERN.test(agent)) continue;
    if (out.some((known) => known.agent === agent)) continue;
    out.push({
      agent,
      name: (label || agentBaseName(agent)).slice(0, ROLE_AGENT_NAME_MAX),
      character: character.trim(),
    });
  }
  return out;
}

/** A role that launches as an agent: every entry but the default role. */
export type AgentRole = RoleAgent & { agent: string };

/** The entries with an agent (the default role left out). */
export function agentRoles(list: readonly RoleAgent[]): AgentRole[] {
  return list.filter((role): role is AgentRole => typeof role.agent === 'string');
}

/** The default role, if the list has one. */
export function defaultRole(list: readonly RoleAgent[]): RoleAgent | undefined {
  return list.find((role) => role.default && role.agent === undefined);
}

/** The entry for an agent setting (a launch's, or one a transcript recorded);
 *  never the default role, which runs as no agent. */
export function roleAgentFor(
  agents: readonly RoleAgent[],
  agentSetting: string | undefined,
): AgentRole | undefined {
  if (!agentSetting) return undefined;
  const roles = agentRoles(agents);
  return (
    roles.find((role) => role.agent === agentSetting) ??
    roles.find((role) => sameAgent(role.agent, agentSetting))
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

/** The palettes the roles wear (their characters in the cast), the default
 *  role's included. */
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
