/**
 * A session that runs as a role wears the role's character (MOS-1073), wherever it was
 * launched: a role card in the office already picks it, but a session started outside
 * (`agent bg`, `claude --agent` in a terminal, a remote host) came in wearing a random
 * character. Its transcript says which agent it runs as (`agentSetting`, the session info),
 * usually on its first line, but the look is chosen when the agent is created, before the
 * transcript is read: so a look nothing asked for (AgentState.randomLook) is changed to the
 * role's character once the role is known, the way the roster's Wear would (as a copy when
 * another agent of the role is in the office). A look someone chose (a roster pick, Wear, a
 * Directory default, a resumed conversation's) is never changed.
 */

import type { AgentLook } from '../../core/src/messages.js';
import { roleAgentFor, roleCharacterIndex } from '../../core/src/roleAgents.js';
import { wearCharacter } from './agentCharacter.js';
import type { AgentStateStore } from './agentStateStore.js';
import { getCharacterProfiles } from './characterProfilesStore.js';
import { readConfig } from './configPersistence.js';
import type { AgentState } from './types.js';

/**
 * Dress `agent` in the character of the role its session runs as, when its look was chosen
 * at random. Returns the looks that changed (the agent first, then its followers), or null
 * when nothing did: a look someone chose, a follower (it wears its Lead's), no agent
 * setting, one that names no role, or a role whose character is not in the cast.
 */
export function dressForRole(store: AgentStateStore, agent: AgentState): AgentLook[] | null {
  if (!agent.randomLook || agent.leadAgentId !== undefined) return null;
  const role = roleAgentFor(readConfig().agents, agent.sessionInfo?.agentSetting);
  if (!role) return null;
  const palette = roleCharacterIndex(getCharacterProfiles(), role.character);
  if (palette < 0) return null;
  if (palette === agent.palette) {
    agent.randomLook = false;
    return null;
  }
  return wearCharacter(store, agent, palette);
}
