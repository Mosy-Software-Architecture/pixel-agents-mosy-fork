/**
 * Agents whose session runs in the CLI's background service (Claude Code's
 * `claude --bg`): which ones (the cards that offer to stop the session) and
 * stopping one (`claude stop <short id>`). Only a session the CLI lists as
 * background is ever stopped: a process in another terminal is not the
 * office's to end.
 */

import type { AgentBackgroundSessions } from '../../core/src/messages.js';
import type { HookProvider } from '../../core/src/provider.js';
import type { AgentRuntime } from './agentRuntime.js';
import type { AgentStateStore } from './agentStateStore.js';
import type { RemoteHost } from './configPersistence.js';
import { BACKGROUND_SESSION_AGENTS_CHECK_MS } from './constants.js';
import { backgroundIdOf } from './conversations.js';
import {
  configuredRemoteHosts,
  refreshRemoteHosts,
  remoteSessionBackground,
} from './remoteHosts.js';
import { forgetRemoteOpen } from './remoteOpens.js';
import { stopRemoteSession } from './remoteSessionControl.js';
import type { TerminalSessions } from './terminal/terminalSessions.js';

/**
 * Each main agent whose session the CLI lists in its background service
 * (HookProvider.liveSessions, from its last answer), by agent id (as a
 * string, the wire's map key): its session's short id. Sub-agents and
 * Teammates have no card, so none of them.
 */
export function backgroundSessionAgents(
  store: AgentStateStore,
  provider: HookProvider,
): Record<string, string> {
  const bySession = new Map<string, string>();
  for (const session of provider.liveSessions?.() ?? []) {
    if (session.kind === 'background' && session.backgroundId) {
      bySession.set(session.sessionId, session.backgroundId);
    }
  }
  const agents: Record<string, string> = {};
  for (const [id, agent] of store) {
    if (agent.spawnToolUseId || agent.leadAgentId !== undefined) continue;
    const backgroundId = agent.remoteHost
      ? remoteBackgroundOf(agent.remoteHost, agent)
      : bySession.get(agent.sessionId);
    if (backgroundId) agents[String(id)] = backgroundId;
  }
  return agents;
}

/** A remote agent's background job on its host (MOS-1170): the one it was
 *  opened on, else the one its host's last listing names. Never a service's:
 *  the office does not stop those. */
function remoteBackgroundOf(
  hostName: string,
  agent: { sessionId: string; remoteService?: boolean; remoteBackground?: string },
): string | undefined {
  if (agent.remoteService) return undefined;
  return agent.remoteBackground ?? remoteSessionBackground(hostName, agent.sessionId);
}

export function agentBackgroundSessionsMessage(
  store: AgentStateStore,
  provider: HookProvider,
): AgentBackgroundSessions {
  return { type: 'agentBackgroundSessions', agents: backgroundSessionAgents(store, provider) };
}

/**
 * Broadcast agentBackgroundSessions whenever it changes: checked when an
 * agent comes or goes (after asking the CLI anew: a new agent's session may
 * not be in the last answer) and every BACKGROUND_SESSION_AGENTS_CHECK_MS
 * while the office has agents (a read of the cached list, which asks the CLI
 * again once it is old). Returns the stop.
 */
export function watchBackgroundSessionAgents(
  store: AgentStateStore,
  provider: HookProvider,
  intervalMs: number = BACKGROUND_SESSION_AGENTS_CHECK_MS,
): () => void {
  let last = JSON.stringify(backgroundSessionAgents(store, provider));
  const check = () => {
    const message = agentBackgroundSessionsMessage(store, provider);
    const now = JSON.stringify(message.agents);
    if (now === last) return;
    last = now;
    store.broadcast({ ...message });
  };
  const onChange = () => {
    check();
    void provider.refreshLiveSessions?.().then(check);
  };
  store.on('agentAdded', onChange);
  store.on('agentRemoved', onChange);
  const timer = setInterval(() => {
    if (store.size > 0) check();
  }, intervalMs);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    store.off('agentAdded', onChange);
    store.off('agentRemoved', onChange);
  };
}

export interface StopBackgroundAgentDeps {
  store: AgentStateStore;
  runtime: AgentRuntime;
  ptyManager: TerminalSessions;
  provider: HookProvider;
  /** A remote agent's host and its stop (tests): the configured hosts, and
   *  `claude stop` over ssh (stopRemoteSession). */
  remote?: {
    hosts?: () => RemoteHost[];
    stop?: (host: RemoteHost, sessionId: string) => Promise<string | null>;
    /** Ask the host for a new listing (refreshRemoteHosts). */
    refresh?: (hosts: readonly RemoteHost[]) => Promise<void> | null;
  };
}

/**
 * Stop agent `id`'s background session (the card's skull) and close the agent
 * as a final × would: the office's terminal on it (an attach client) goes,
 * and so do the agent, its Teammates and Sub-agents. The CLI is asked anew
 * first, and only a session it lists in its background service is stopped.
 * Resolves null when stopped (or the agent was gone already), else the reason
 * it was not, with the agent left as it was.
 */
export async function stopBackgroundAgent(
  deps: StopBackgroundAgentDeps,
  id: number,
): Promise<string | null> {
  const { store, runtime, ptyManager, provider } = deps;
  const agent = store.get(id);
  if (!agent) return null;
  if (agent.remoteHost !== undefined) return stopRemoteAgent(deps, id, agent.remoteHost);
  if (!provider.stopBackgroundSession) return 'This office cannot stop sessions';
  await provider.refreshLiveSessions?.();
  const backgroundId = backgroundIdOf(provider, agent.sessionId);
  if (!backgroundId) {
    console.warn(
      `[Pixel Agents] Background: Agent ${id} - not stopped: its session does not run in the background`,
    );
    return 'Its session does not run in the background';
  }
  try {
    await provider.stopBackgroundSession(backgroundId);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.error(`[Pixel Agents] Background: claude stop ${backgroundId} failed: ${reason}`);
    return reason || 'claude stop failed';
  }
  console.log(
    `[Pixel Agents] Background: Agent ${id} - stopped background session ${backgroundId}`,
  );
  // The next conversation list must not still say "Background".
  await provider.refreshLiveSessions?.();
  // Its terminal may have exited with the session and closed it already.
  if (store.get(id) !== agent) return null;
  ptyManager.dispose(id);
  runtime.unregisterAgent(agent.sessionId);
  runtime.closeAgent(id);
  return null;
}

/**
 * The skull on a remote agent (MOS-1170): `claude stop` on its host, over
 * ssh, only for a job the host's CLI lists as background when asked anew and
 * never a service (stopRemoteSession checks both). Then as on the laptop: the
 * office's terminal on it (a `claude attach`) and the agent close, and the
 * office stops opening it again after a restart.
 */
async function stopRemoteAgent(
  deps: StopBackgroundAgentDeps,
  id: number,
  hostName: string,
): Promise<string | null> {
  const { store, runtime, ptyManager } = deps;
  const agent = store.get(id);
  if (!agent) return null;
  if (agent.remoteService) {
    console.warn(`[Pixel Agents] Remote: Agent ${id} - not stopped: a service`);
    return 'A service is not stopped from the office';
  }
  const host = (deps.remote?.hosts ?? configuredRemoteHosts)().find((h) => h.name === hostName);
  if (!host) return `${hostName} is not a configured host`;
  const reason = await (deps.remote?.stop ?? stopRemoteSession)(host, agent.sessionId);
  if (reason !== null) {
    console.warn(
      `[Pixel Agents] Remote: Agent ${id} - session ${agent.sessionId.slice(0, 8)} on ${hostName} not stopped: ${reason}`,
    );
    return reason;
  }
  // Done with it: not opened again, and the next listing must not say it runs.
  forgetRemoteOpen(hostName, agent.sessionId);
  void (deps.remote?.refresh ?? ((h) => refreshRemoteHosts(h, 0)))([host]);
  if (store.get(id) !== agent) return null;
  ptyManager.dispose(id);
  runtime.unregisterAgent(agent.sessionId);
  runtime.closeAgent(id);
  return null;
}
