import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HookProvider, LiveCliSession } from '../../core/src/provider.js';
import type { AgentRuntime } from '../src/agentRuntime.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import {
  backgroundSessionAgents,
  stopBackgroundAgent,
  watchBackgroundSessionAgents,
} from '../src/backgroundSessionAgents.js';
import type { RemoteHost } from '../src/configPersistence.js';
import { clearRemoteListings, refreshRemoteHosts } from '../src/remoteHosts.js';
import { readRemoteOpens, rememberRemoteOpen } from '../src/remoteOpens.js';
import type { TerminalSessions } from '../src/terminal/terminalSessions.js';
import type { AgentState } from '../src/types.js';

/**
 * Which agents' cards may stop their session: only those the CLI lists in
 * its background service (`claude --bg`), never one in another terminal.
 */

function agent(id: number, sessionId: string, extra: Partial<AgentState> = {}): AgentState {
  return { id, sessionId, isExternal: true, ...extra } as AgentState;
}

/** A provider whose live sessions are whatever `sessions` holds right now. */
function providerWith(sessions: { current: LiveCliSession[] }): HookProvider {
  return {
    liveSessions: () => sessions.current,
    refreshLiveSessions: async () => false,
  } as unknown as HookProvider;
}

describe('backgroundSessionAgents', () => {
  it("maps each main agent running a background session to the session's short id", () => {
    const store = new AgentStateStore();
    store.set(1, agent(1, 'bg-session'));
    store.set(2, agent(2, 'terminal-session'));
    store.set(3, agent(3, 'past-session'));
    // A Teammate and a background spawn share or follow a Lead: no card, no skull.
    store.set(4, agent(4, 'bg-session', { leadAgentId: 1 }));
    store.set(5, agent(5, 'bg-session', { spawnToolUseId: 'toolu_1' }));
    const provider = providerWith({
      current: [
        { sessionId: 'bg-session', kind: 'background', backgroundId: '7fdcf719' },
        { sessionId: 'terminal-session', pid: 4242 },
      ],
    });

    expect(backgroundSessionAgents(store, provider)).toEqual({ 1: '7fdcf719' });
  });

  it('is empty for a provider with no live sessions', () => {
    const store = new AgentStateStore();
    store.set(1, agent(1, 'bg-session'));
    expect(backgroundSessionAgents(store, {} as HookProvider)).toEqual({});
  });
});

describe('watchBackgroundSessionAgents', () => {
  afterEach(() => vi.useRealTimers());

  it('broadcasts the map when an agent comes or goes, and when the CLI answers otherwise', async () => {
    vi.useFakeTimers();
    const store = new AgentStateStore();
    const sessions = {
      current: [
        { sessionId: 'bg-session', kind: 'background', backgroundId: '7fdcf719' },
      ] as LiveCliSession[],
    };
    const broadcasts: Array<Record<string, unknown>> = [];
    store.on('broadcast', (m) => broadcasts.push(m));
    const stop = watchBackgroundSessionAgents(store, providerWith(sessions), 1_000);

    store.set(1, agent(1, 'bg-session'));
    expect(broadcasts).toEqual([{ type: 'agentBackgroundSessions', agents: { 1: '7fdcf719' } }]);

    // Nothing changed: nothing sent.
    store.set(2, agent(2, 'terminal-session'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(broadcasts).toHaveLength(1);

    // The session ended in the background (the CLI's list says so).
    sessions.current = [];
    await vi.advanceTimersByTimeAsync(1_000);
    expect(broadcasts.at(-1)).toEqual({ type: 'agentBackgroundSessions', agents: {} });

    stop();
    sessions.current = [{ sessionId: 'bg-session', kind: 'background', backgroundId: 'x' }];
    await vi.advanceTimersByTimeAsync(5_000);
    store.delete(2);
    expect(broadcasts).toHaveLength(2);
  });
});

describe("a remote host's background sessions (MOS-1170)", () => {
  const casita: RemoteHost = { name: 'casita', ssh: 'minipc' };
  const SID = '1f40a2d1-6b8c-4d0e-9f3a-2b5c7d9e1f00';
  const LISTED = '5e6f7a8b-0000-4000-8000-000000000001';
  afterEach(() => clearRemoteListings());

  it('gives the skull to a remote agent on a background job, never to a service', async () => {
    // The host's listing names one job the agent was not opened on.
    await refreshRemoteHosts([casita], 0, async () =>
      JSON.stringify({
        live: [],
        agents: [{ sessionId: LISTED, id: '5e6f7a8b', kind: 'background', name: 'job', cwd: '/h' }],
        transcripts: [{ sessionId: LISTED, path: '/h/x.jsonl', mtime: 1, cwd: '/h', labels: [] }],
        tmux: [],
      }),
    );
    const store = new AgentStateStore();
    store.set(1, agent(1, SID, { remoteHost: 'casita', remoteBackground: '1f40a2d1' }));
    store.set(2, agent(2, LISTED, { remoteHost: 'casita' }));
    store.set(
      3,
      agent(3, 'svc', { remoteHost: 'casita', remoteService: true, remoteBackground: 'aaaaaaaa' }),
    );
    store.set(4, agent(4, 'tmux-one', { remoteHost: 'casita' }));
    expect(backgroundSessionAgents(store, {} as HookProvider)).toEqual({
      1: '1f40a2d1',
      2: '5e6f7a8b',
    });
  });

  function stopDeps(store: AgentStateStore, stop: () => Promise<string | null>) {
    const runtime = { unregisterAgent: vi.fn(), closeAgent: vi.fn() };
    const ptyManager = { dispose: vi.fn() };
    const refresh = vi.fn(() => null);
    return {
      deps: {
        store,
        runtime: runtime as unknown as AgentRuntime,
        ptyManager: ptyManager as unknown as TerminalSessions,
        provider: {} as HookProvider,
        remote: { hosts: () => [casita], stop: vi.fn(stop), refresh },
      },
      runtime,
      ptyManager,
      refresh,
    };
  }

  it('stops it on its host, then closes the agent and stops opening it again', async () => {
    const store = new AgentStateStore();
    store.set(1, agent(1, SID, { remoteHost: 'casita', remoteBackground: '1f40a2d1' }));
    rememberRemoteOpen({ host: 'casita', sessionId: SID });
    const { deps, runtime, ptyManager, refresh } = stopDeps(store, async () => null);

    expect(await stopBackgroundAgent(deps, 1)).toBeNull();
    expect(deps.remote.stop).toHaveBeenCalledWith(casita, SID);
    expect(ptyManager.dispose).toHaveBeenCalledWith(1);
    expect(runtime.unregisterAgent).toHaveBeenCalledWith(SID);
    expect(runtime.closeAgent).toHaveBeenCalledWith(1);
    expect(refresh).toHaveBeenCalledWith([casita]);
    expect(readRemoteOpens()).toEqual([]);
  });

  it('keeps the agent and says why when the host refused, and never asks it for a service', async () => {
    const store = new AgentStateStore();
    store.set(1, agent(1, SID, { remoteHost: 'casita', remoteBackground: '1f40a2d1' }));
    store.set(2, agent(2, LISTED, { remoteHost: 'casita', remoteService: true }));
    const { deps, runtime } = stopDeps(store, async () => "No job matching '1f40a2d1'");

    expect(await stopBackgroundAgent(deps, 1)).toBe("No job matching '1f40a2d1'");
    expect(await stopBackgroundAgent(deps, 2)).toBe('A service is not stopped from the office');
    expect(deps.remote.stop).toHaveBeenCalledTimes(1);
    expect(runtime.closeAgent).not.toHaveBeenCalled();
  });
});
