/**
 * The copies of a role's character (MOS-1059). A role's character is its face (config.json
 * `agents`), so of the agents wearing it, the oldest one alive is the original (repeat 0,
 * drawn as designed) and the rest are its copies (repeat 1, 2…, which the webview tells
 * apart by the colour of the piece worn on top). A repeat is handed out at launch (core
 * repeatFor: the lowest no one holds) and kept, so without this the original closing left
 * its copies numbered from 1, and a session that was the only one of its role still wore a
 * copy's look. Characters no role wears keep their numbers as they were handed out.
 */

import type { AgentLook } from '../../core/src/messages.js';
import { roleCharacterPalettes } from '../../core/src/roleAgents.js';
import { persistAgentLooks } from './agentCharacter.js';
import type { AgentStateStore } from './agentStateStore.js';
import { characterProfilesLoadedMessage } from './characterProfilesPersistence.js';
import { getCharacterProfiles } from './characterProfilesStore.js';
import { readConfig } from './configPersistence.js';
import type { AgentState } from './types.js';

/**
 * Renumber the copies of each character in `palettes` among the main agents wearing it
 * (Teammates and background spawns copy their Lead's look and follow it): the oldest (the
 * lowest id) takes repeat 0 when no one holds it, and an agent that shares its repeat with
 * an older one (two saved lists merged on a restore) takes the lowest one free. Every other
 * agent keeps its number, so a copy changes only when it has to. Returns the agents whose
 * look changed, Leads before their followers.
 */
export function settleRoleCopies(
  store: AgentStateStore,
  palettes: ReadonlySet<number>,
): AgentState[] {
  const changed: AgentState[] = [];
  for (const palette of palettes) {
    const wearers = [...store.values()]
      .filter((a) => a.leadAgentId === undefined && a.palette === palette)
      .sort((a, b) => a.id - b.id);
    if (wearers.length === 0) continue;
    const moved = new Set<AgentState>();
    if (!wearers.some((a) => (a.repeat ?? 0) === 0)) {
      wearers[0].repeat = 0;
      moved.add(wearers[0]);
    }
    const seen = new Set<number>();
    for (const agent of wearers) {
      const repeat = agent.repeat ?? 0;
      if (!seen.has(repeat)) {
        seen.add(repeat);
        continue;
      }
      const held = new Set(wearers.filter((a) => a !== agent).map((a) => a.repeat ?? 0));
      let free = 0;
      while (held.has(free)) free++;
      agent.repeat = free;
      seen.add(free);
      moved.add(agent);
    }
    for (const lead of moved) {
      changed.push(lead);
      for (const follower of store.values()) {
        if (follower.leadAgentId !== lead.id) continue;
        follower.palette = lead.palette;
        follower.repeat = lead.repeat;
        changed.push(follower);
      }
    }
  }
  return changed;
}

/** The characters the roles wear right now (config.json `agents`, read anew). */
function rolePalettes(): Set<number> {
  return roleCharacterPalettes(readConfig().agents, getCharacterProfiles());
}

/**
 * Settle the role copies now, persist the looks that moved and return them for the office
 * (empty when none did).
 */
export function applyRoleCopies(
  store: AgentStateStore,
  palettes: ReadonlySet<number> = rolePalettes(),
): AgentLook[] {
  const changed = settleRoleCopies(store, palettes);
  if (changed.length === 0) return [];
  persistAgentLooks(store, changed);
  return changed.map((a) => ({ id: a.id, palette: a.palette!, repeat: a.repeat ?? 0 }));
}

/**
 * Keep the role copies settled as agents come and go (both hosts): every office hears the
 * looks that moved the way it hears any look that moves (`characterProfilesLoaded.agentLooks`).
 * An agent being added is settled too, which covers a restore: the saved agents come back
 * with the numbers they had, and the last server may have closed the original. Settling waits
 * for the current turn of the event loop, so a restore that adds several agents is settled
 * once, after the last, and the office has heard of the agent before its look moves.
 * Returns the unsubscribe.
 */
export function watchRoleCopies(store: AgentStateStore): () => void {
  let pending: ReturnType<typeof setImmediate> | undefined;
  const settle = () => {
    pending = undefined;
    const looks = applyRoleCopies(store);
    if (looks.length > 0) {
      store.broadcast({
        ...characterProfilesLoadedMessage(undefined, undefined, undefined, looks),
      });
    }
  };
  const schedule = () => {
    pending ??= setImmediate(settle);
  };
  store.on('agentAdded', schedule);
  store.on('agentRemoved', schedule);
  schedule();
  return () => {
    if (pending) clearImmediate(pending);
    pending = undefined;
    store.off('agentAdded', schedule);
    store.off('agentRemoved', schedule);
  };
}
