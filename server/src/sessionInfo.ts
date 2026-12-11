import * as fs from 'fs';

import type { HookProvider, SessionInfo } from '../../core/src/provider.js';
import type { AgentStateStore } from './agentStateStore.js';
import { characterProfilesLoadedMessage } from './characterProfilesPersistence.js';
import { dressForRole } from './roleLook.js';
import type { AgentState } from './types.js';

/**
 * An agent's session name, colour and agent setting: what the label over its
 * character shows besides its activity. The CLI records them in the
 * transcript (the provider reads them), so they reach every agent with one,
 * adopted and headless ones included.
 *
 * Seeded from the transcript when watching starts (an agent adopted or
 * resumed mid-session is read from its end, so streaming alone would leave it
 * nameless), then kept current record by record.
 *
 * Before the transcript exists (the CLI writes none until the session's first
 * message) the agent setting has a stand-in (MOS-1196): the agent the office
 * launched the session with, else the one the CLI's registry names, so the
 * card's group and the character are right from the start. The transcript's
 * first lines replace it (settleSessionInfo).
 */

/** The `agentSessionInfo` message for an agent; `host`: the remote host its
 *  session runs on (AgentState.remoteHost) and `remoteKind` whether it is a
 *  service there, both absent for a local one. */
export function sessionInfoMessage(
  id: number,
  info: SessionInfo,
  remote: Pick<AgentState, 'remoteHost' | 'remoteService'> = {},
): Record<string, unknown> {
  return {
    type: 'agentSessionInfo',
    id,
    title: info.title,
    color: info.color,
    agentSetting: info.agentSetting,
    host: remote.remoteHost,
    remoteKind: remote.remoteHost ? (remote.remoteService ? 'service' : 'work') : undefined,
  };
}

/** Whether two readings would show the same (the office sees no difference
 *  in `titleIsUsers`, it only decides what a later title may replace). */
function sameInfo(a: SessionInfo | undefined, b: SessionInfo): boolean {
  return (
    (a?.title ?? undefined) === b.title &&
    (a?.color ?? undefined) === b.color &&
    (a?.agentSetting ?? undefined) === b.agentSetting
  );
}

function setSessionInfo(
  agentId: number,
  agent: AgentState,
  agents: AgentStateStore,
  info: SessionInfo,
): void {
  const changed = !sameInfo(agent.sessionInfo, info);
  agent.sessionInfo = info;
  if (changed) agents.broadcast(sessionInfoMessage(agentId, info, agent));
  // A session that turns out to run as a role wears the role's character (roleLook.ts).
  if (info.agentSetting && agent.randomLook && agents.get(agentId) === agent) {
    const looks = dressForRole(agents, agent);
    if (looks) {
      agents.broadcast(characterProfilesLoadedMessage(undefined, undefined, undefined, looks));
    }
  }
}

/**
 * Read the agent's session info off its transcript, replacing what it had
 * (watching starts on a new file after /clear too). An agent with nothing to
 * show tells the office only when it had something before.
 */
export function seedSessionInfo(
  agentId: number,
  agents: AgentStateStore,
  provider?: HookProvider | null,
): void {
  const agent = agents.get(agentId);
  if (!agent?.jsonlFile || !provider?.sessionInfo) return;
  const first = agent.sessionInfo === undefined;
  let info = provider.sessionInfo(agent.jsonlFile);
  // A stand-in stays until the transcript's lines are read (settleSessionInfo).
  const before = agent.sessionInfo;
  if (!info.agentSetting && before?.agentSettingProvisional) {
    info = { ...info, agentSetting: before.agentSetting, agentSettingProvisional: true };
  }
  setSessionInfo(agentId, agent, agents, info);
  // A remote agent always has its host to show (`@casita`), even a session
  // just started there with no transcript yet: tell the office at once.
  if (first && agent.remoteHost && sameInfo(undefined, info)) {
    agents.broadcast(sessionInfoMessage(agentId, info, agent));
  }
}

/** Fold one freshly read transcript record into the agent's session info. */
export function updateSessionInfo(
  agentId: number,
  agent: AgentState,
  agents: AgentStateStore,
  record: unknown,
  provider?: HookProvider | null,
): void {
  const news = provider?.sessionInfoFromRecord?.(record);
  if (!news) return;
  const info: SessionInfo = { ...agent.sessionInfo };
  switch (news.kind) {
    case 'title':
      // A generated title never replaces the user's own name.
      if (!news.byUser && info.titleIsUsers) return;
      info.title = news.title;
      if (news.byUser) info.titleIsUsers = true;
      break;
    case 'color':
      info.color = news.color;
      break;
    case 'agentSetting':
      info.agentSetting = news.agentSetting;
      delete info.agentSettingProvisional;
      break;
  }
  setSessionInfo(agentId, agent, agents, info);
}

/**
 * Give an agent whose session has no transcript yet a stand-in agent setting
 * (MOS-1196): `launched`, the agent the office launched the session with,
 * else the one the CLI's registry says the session runs as (trusted less: it
 * once named another role). Nothing when the transcript already has lines (it
 * says, or not, on its own), when the agent setting is already known, or when
 * neither names an agent. Set before the transcript is watched, kept by
 * seedSessionInfo, replaced by the transcript's own (updateSessionInfo) and
 * dropped by settleSessionInfo when the transcript names none.
 */
export function seedProvisionalAgentSetting(
  agentId: number,
  agents: AgentStateStore,
  provider: HookProvider | null | undefined,
  launched?: string,
): void {
  const agent = agents.get(agentId);
  if (!agent || agent.sessionInfo?.agentSetting) return;
  if (!agent.remoteHost && transcriptHasLines(agent.jsonlFile)) return;
  const agentSetting = launched ?? registryAgentOf(provider, agent.sessionId);
  if (!agentSetting) return;
  setSessionInfo(agentId, agent, agents, {
    ...agent.sessionInfo,
    agentSetting,
    agentSettingProvisional: true,
  });
}

/**
 * After a transcript poll read lines: a stand-in agent setting the transcript
 * did not replace goes, since the transcript is what says (MOS-1196). Its
 * first write carries the agent setting with the session's other header
 * records, so by the end of that batch a session run as an agent has it.
 */
export function settleSessionInfo(
  agentId: number,
  agent: AgentState,
  agents: AgentStateStore,
): void {
  if (!agent.sessionInfo?.agentSettingProvisional) return;
  const info: SessionInfo = { ...agent.sessionInfo };
  delete info.agentSetting;
  delete info.agentSettingProvisional;
  setSessionInfo(agentId, agent, agents, info);
}

/** Whether the transcript file exists with something in it. */
function transcriptHasLines(file: string | undefined): boolean {
  if (!file) return false;
  try {
    return fs.statSync(file).size > 0;
  } catch {
    return false;
  }
}

/** The agent the CLI's registry says `sessionId` runs as, if it is running. */
function registryAgentOf(
  provider: HookProvider | null | undefined,
  sessionId: string | undefined,
): string | undefined {
  if (!sessionId) return undefined;
  return provider?.liveSessions?.().find((s) => s.sessionId === sessionId && s.agent)?.agent;
}
