import type { RemoteHost } from './configPersistence.js';
import { REMOTE_RECONNECT_CHECK_MS } from './constants.js';
import { conversationLook } from './conversations.js';
import type { RemoteSession } from './providers/hook/claude/remoteListing.js';
import {
  cachedRemoteSessions,
  configuredRemoteHosts,
  refreshRemoteHosts,
  remoteAgentOf,
} from './remoteHosts.js';
import { forgetRemoteOpen, readRemoteOpens, type RemoteOpen } from './remoteOpens.js';
import { launchRemoteAgent } from './terminal/remoteAgentLauncher.js';
import type { LaunchStandaloneAgentDeps } from './terminal/standaloneAgentLauncher.js';

/**
 * Open again the remote sessions the office had open (remoteOpens.ts,
 * MOS-1144): after a restart, and after the connection to their host was
 * lost (the laptop slept). Only a session its host lists as running now is
 * opened, with the look and seat its agent had (conversations.json) and the
 * Directory name it wore; one its host no longer runs, or a host no longer
 * configured, is forgotten; a host that does not answer is asked again on the
 * next check.
 */

export interface ReopenDeps {
  hosts?: () => RemoteHost[];
  /** Ask the hosts for a fresh listing (refreshRemoteHosts). */
  refresh?: (hosts: readonly RemoteHost[]) => Promise<void> | null;
  /** Each host's listing that answered (cachedRemoteSessions). */
  sessions?: (
    hosts: readonly RemoteHost[],
  ) => { host: string; sessions: readonly RemoteSession[] }[];
  /** The transcript tail's command (launchRemoteAgent's; tests). */
  tailCommand?: string;
  /** Open one (launchRemoteAgent). */
  open?: (host: RemoteHost, session: RemoteSession, entry: RemoteOpen) => number | null | undefined;
}

/** Whether its host runs it now (its registry, or its background service). */
function running(session: RemoteSession): boolean {
  return session.live !== undefined || session.background !== undefined;
}

/** One pass: the ids of the agents opened. */
export async function reopenRemoteAgents(
  deps: LaunchStandaloneAgentDeps,
  options: ReopenDeps = {},
): Promise<number[]> {
  const { store } = deps;
  const waiting = readRemoteOpens().filter(
    (entry) => remoteAgentOf(store, entry.host, entry.sessionId) === undefined,
  );
  if (waiting.length === 0) return [];
  const hosts = (options.hosts ?? configuredRemoteHosts)();
  const byName = new Map(hosts.map((h) => [h.name, h]));
  for (const entry of waiting) {
    if (!byName.has(entry.host)) forgetRemoteOpen(entry.host, entry.sessionId);
  }
  const needed = hosts.filter((h) => waiting.some((e) => e.host === h.name));
  if (needed.length === 0) return [];
  // A listing at most a check old: the session's state now, not before the cut.
  await (options.refresh ?? ((h) => refreshRemoteHosts(h, REMOTE_RECONNECT_CHECK_MS / 2)))(needed);
  const online = new Map(
    (options.sessions ?? cachedRemoteSessions)(needed).map((l) => [l.host, l.sessions]),
  );
  const open =
    options.open ??
    ((host: RemoteHost, session: RemoteSession, entry: RemoteOpen) => {
      const look = conversationLook(session.sessionId);
      return launchRemoteAgent(
        deps,
        host,
        session,
        options.tailCommand ?? 'ssh',
        look ? { picked: look.palette } : {},
        { seatId: look?.seatId, directoryName: entry.directoryName },
      );
    });
  const opened: number[] = [];
  for (const entry of waiting) {
    const host = byName.get(entry.host);
    const sessions = online.get(entry.host);
    // Offline (or never answered): the next check asks again.
    if (!host || !sessions) continue;
    // Opened meanwhile (a press, or the previous pass).
    if (remoteAgentOf(store, entry.host, entry.sessionId) !== undefined) continue;
    const session = sessions.find((s) => s.sessionId === entry.sessionId);
    if (!session || !running(session)) {
      console.log(
        `[Pixel Agents] Remote: ${entry.host} no longer runs session ${entry.sessionId.slice(0, 8)}; not opening it again`,
      );
      forgetRemoteOpen(entry.host, entry.sessionId);
      continue;
    }
    const id = open(host, session, entry);
    if (typeof id === 'number') {
      console.log(
        `[Pixel Agents] Remote: opened session ${entry.sessionId.slice(0, 8)} on ${entry.host} again (Agent ${id})`,
      );
      opened.push(id);
    }
  }
  return opened;
}

/**
 * Check now and then every REMOTE_RECONNECT_CHECK_MS: asks a host only while
 * a session of it waits to be opened again. Returns the stop function.
 */
export function watchRemoteReconnects(
  deps: LaunchStandaloneAgentDeps,
  intervalMs = REMOTE_RECONNECT_CHECK_MS,
  options: ReopenDeps = {},
): () => void {
  let checking = false;
  let stopped = false;
  const check = () => {
    if (checking || stopped || !deps.ptyManager.isAvailable()) return;
    checking = true;
    void reopenRemoteAgents(deps, options)
      .catch((err) => console.error('[Pixel Agents] Remote: reopening failed:', err))
      .finally(() => (checking = false));
  };
  check();
  const timer = setInterval(check, intervalMs);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
