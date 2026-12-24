/**
 * Server-side look assignment.
 *
 * Gives agents their look (palette + repeat, core chooseLook) when they're
 * created, so every connected client draws the same character.
 */

import type { Directory } from '../../core/src/messages.js';
import { chooseLook, rosterPick } from '../../core/src/paletteUtils.js';
import {
  defaultRole,
  roleCharacterIndex,
  roleCharacterPalettes,
} from '../../core/src/roleAgents.js';
import type { AgentStateStore } from './agentStateStore.js';
import { getCharacterProfiles } from './characterProfilesStore.js';
import { readConfig } from './configPersistence.js';
import type { AgentState } from './types.js';

/**
 * Palettes are the character profiles (characters.json, owned by
 * characterProfilesStore) followed by any char_N.png sprites from external asset
 * directories, so the count moves when either changes. The external count mirrors the
 * setHookProvider / setTeamSwitch module-level setter pattern in transcriptParser.ts.
 */
let externalCount = 0;

/** Set after the external assets are scanned for character sprites. */
export function setExternalCharacterCount(count: number): void {
  externalCount = Math.max(0, Math.floor(count));
}

/** Palettes an agent can wear (at least one: the profile list is never empty). */
export function getPaletteCount(): number {
  return getCharacterProfiles().length + externalCount;
}

/** Every character some Directory claims as a default: left for its own
 *  launches when another agent needs a character (see pickRandomPalette). */
function directoryDefaults(): Set<number> {
  const reserved = new Set<number>();
  const cfg = readConfig();
  const remote = cfg.remoteHosts.flatMap((host) => host.directories ?? []);
  for (const directory of [...cfg.directories, ...remote, ...(cfg.hostDirectoryDefaults ?? [])]) {
    for (const palette of directory.characters ?? []) reserved.add(palette);
  }
  return reserved;
}

/** What a launch asks of a new agent's look. */
export interface LaunchLook {
  /** A character picked from the roster (a palette index). */
  picked?: number;
  /** The Directory launched into: its default characters. */
  directory?: Directory;
  /** Skip the default role's character and pick at random (a session that runs as an
   *  agent the list does not name: it shows that it is not configured, MOS-1053). */
  random?: boolean;
}

/** The default role's character as a palette (config.json `agents`, MOS-1053), or
 *  undefined when there is none or its character is not in the cast. */
export function defaultRolePalette(): number | undefined {
  const role = defaultRole(readConfig().agents);
  if (!role) return undefined;
  const palette = roleCharacterIndex(getCharacterProfiles(), role.character);
  return palette >= 0 ? palette : undefined;
}

/**
 * Give an agent its look (core chooseLook: the roster pick, else a Directory
 * default no one wears, else the default role's character, else a random
 * character no one wears; a character already in the office as its next
 * repeat). A no-op for an agent that already has one (restored, or a teammate
 * that copied its lead's). A look nothing asked for (the default role's or a
 * random one) is provisional: the role its session runs as may still change it
 * (AgentState.randomLook, roleLook.ts).
 */
export function assignPaletteIfNeeded(
  agent: AgentState,
  store: AgentStateStore,
  launch: LaunchLook = {},
): void {
  if (agent.palette !== undefined) return;
  const paletteCount = getPaletteCount();
  const cfg = readConfig();
  const look = chooseLook({
    paletteCount,
    worn: [...store.values()].filter((existing) => existing.id !== agent.id),
    picked: launch.picked,
    directory: launch.directory,
    reserved: directoryDefaults(),
    // The roles' characters are their faces: never handed out at random.
    kept: roleCharacterPalettes(cfg.agents, getCharacterProfiles()),
    fallback: launch.random ? undefined : defaultRolePalette(),
  });
  agent.palette = look.palette;
  agent.repeat = look.repeat;
  agent.randomLook =
    !launch.random &&
    rosterPick(launch.picked, paletteCount) === undefined &&
    !(launch.directory?.characters ?? []).includes(look.palette);
}
