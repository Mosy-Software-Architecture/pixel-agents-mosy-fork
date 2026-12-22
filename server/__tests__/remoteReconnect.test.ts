import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AgentRuntime } from '../src/agentRuntime.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import type { RemoteHost } from '../src/configPersistence.js';
import { PIXEL_AGENTS_DIR, REMOTE_OPENS_FILE_NAME } from '../src/constants.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import type { RemoteSession } from '../src/providers/hook/claude/remoteListing.js';
import {
  connectionLost,
  forgetRemoteOpen,
  holdRemoteOpens,
  readRemoteOpens,
  releaseRemoteOpens,
  rememberRemoteOpen,
  remoteTerminalEnded,
} from '../src/remoteOpens.js';
import { type ReopenDeps, reopenRemoteAgents } from '../src/remoteReconnect.js';
import type { IPty, PtyModule } from '../src/terminal/ptyModule.js';
import { PtySessionManager } from '../src/terminal/ptySessionManager.js';

/**
 * The remote sessions the office had open come back (MOS-1144): after a
 * restart, and after the connection to their host was lost. The listing and
 * the ssh are stand-ins; the PTY is fake.
 */

class FakePty implements IPty {
  readonly pid = 4344;
  onData(): void {}
  onExit(): void {}
  write(): void {}
  resize(): void {}
  kill(): void {}
}

const casita: RemoteHost = { name: 'casita', ssh: 'minipc' };
const ID = '5c849872-d975-4bda-8c86-64d926e54fa6';
const GONE = '0e1d2c3b-4a59-4687-9a6b-5c4d3e2f1a00';

const listed = (over: Partial<RemoteSession> = {}): RemoteSession => ({
  sessionId: ID,
  transcript: '/home/u/.claude/projects/-home-u-dev/x.jsonl',
  cwd: '/home/u/dev',
  updatedAt: 1_000,
  title: 'outreach',
  labelLines: [],
  tmux: 'outreach',
  live: { status: 'idle' },
  ...over,
});

function opensFile(): string {
  return path.join(os.homedir(), PIXEL_AGENTS_DIR, REMOTE_OPENS_FILE_NAME);
}

describe('remote sessions opened again', () => {
  let store: AgentStateStore;
  let runtime: AgentRuntime;
  let spawned: string[][];
  let manager: PtySessionManager;

  beforeEach(() => {
    fs.rmSync(opensFile(), { force: true });
    releaseRemoteOpens();
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider);
    spawned = [];
    const module: PtyModule = {
      spawn: (_file, args) => {
        spawned.push(Array.isArray(args) ? args : [args]);
        return new FakePty();
      },
    };
    manager = new PtySessionManager(() => ({ module, moduleId: 'fake-pty', reason: null }));
  });

  afterEach(() => {
    runtime.dispose();
    store.dispose();
    releaseRemoteOpens();
  });

  const deps = () => ({ store, runtime, ptyManager: manager, provider: claudeProvider });

  /** Hosts and listings as the office would have them; no ssh. */
  function world(listing: Record<string, RemoteSession[] | null>): ReopenDeps & {
    refreshed: string[][];
  } {
    const refreshed: string[][] = [];
    return {
      refreshed,
      hosts: () => [casita, { name: 'nas', ssh: 'nas' }],
      // Never a real ssh: the tail ends at once.
      tailCommand: 'true',
      refresh: (hosts) => {
        refreshed.push(hosts.map((h) => h.name));
        return Promise.resolve();
      },
      sessions: (hosts) =>
        hosts.flatMap((h) => {
          const sessions = listing[h.name];
          return sessions ? [{ host: h.name, sessions }] : [];
        }),
    };
  }

  it('reads back what it remembers; a broken file is an empty list', () => {
    rememberRemoteOpen({ host: 'casita', sessionId: ID, directoryName: 'charalanda' });
    rememberRemoteOpen({ host: 'casita', sessionId: ID });
    expect(readRemoteOpens()).toMatchObject([{ host: 'casita', sessionId: ID }]);
    forgetRemoteOpen('casita', ID);
    expect(readRemoteOpens()).toEqual([]);

    fs.writeFileSync(opensFile(), '{ not json');
    expect(readRemoteOpens()).toEqual([]);
    fs.writeFileSync(opensFile(), JSON.stringify([{ host: 1 }, { host: 'casita', sessionId: ID }]));
    expect(readRemoteOpens()).toEqual([{ host: 'casita', sessionId: ID, at: 0 }]);
  });

  it('keeps a session whose connection was lost, forgets one the user left, changes nothing while shutting down', () => {
    expect(connectionLost({ exitCode: 255 })).toBe(true);
    expect(connectionLost({ exitCode: 0, signal: 1 })).toBe(false);

    rememberRemoteOpen({ host: 'casita', sessionId: ID });
    remoteTerminalEnded('casita', ID, { exitCode: 255 });
    expect(readRemoteOpens()).toHaveLength(1);

    holdRemoteOpens();
    remoteTerminalEnded('casita', ID, { exitCode: 0 });
    expect(readRemoteOpens()).toHaveLength(1);

    releaseRemoteOpens();
    remoteTerminalEnded('casita', ID, { exitCode: 0 });
    expect(readRemoteOpens()).toEqual([]);

    // Closed with the card's × (forgotten first): the 255 of the killed ssh
    // brings nothing back.
    remoteTerminalEnded('casita', ID, { exitCode: 255 });
    expect(readRemoteOpens()).toEqual([]);
  });

  it('opens again a session its host still runs, with its seat and Directory name', async () => {
    rememberRemoteOpen({ host: 'casita', sessionId: ID, directoryName: 'charalanda' });
    fs.writeFileSync(
      path.join(os.homedir(), PIXEL_AGENTS_DIR, 'conversations.json'),
      JSON.stringify({ [ID]: { palette: 2, repeat: 0, seatId: 'chair-7', at: 1 } }),
    );
    const w = world({ casita: [listed()] });

    const ids = await reopenRemoteAgents(deps(), w);

    expect(ids).toHaveLength(1);
    expect(w.refreshed).toEqual([['casita']]);
    expect(spawned[0]).toContain('minipc');
    expect(store.get(ids[0])).toMatchObject({
      remoteHost: 'casita',
      sessionId: ID,
      directoryName: 'charalanda',
      seatId: 'chair-7',
      palette: 2,
    });
    // Open now: the next pass asks no host and opens nothing more.
    expect(await reopenRemoteAgents(deps(), w)).toEqual([]);
    expect(w.refreshed).toHaveLength(1);
  });

  it('waits while the host does not answer, and forgets what it no longer runs', async () => {
    rememberRemoteOpen({ host: 'casita', sessionId: ID });
    rememberRemoteOpen({ host: 'casita', sessionId: GONE });
    rememberRemoteOpen({ host: 'gone-host', sessionId: ID });

    // casita asleep: nothing opens, nothing is forgotten but the host no
    // longer configured.
    expect(await reopenRemoteAgents(deps(), world({ casita: null }))).toEqual([]);
    expect(readRemoteOpens().map((o) => `${o.host}/${o.sessionId}`)).toEqual([
      `casita/${ID}`,
      `casita/${GONE}`,
    ]);

    // casita back: ID still runs (opened), GONE is listed but no longer runs.
    const ids = await reopenRemoteAgents(
      deps(),
      world({ casita: [listed(), listed({ sessionId: GONE, live: undefined, tmux: undefined })] }),
    );
    expect(ids).toHaveLength(1);
    expect(readRemoteOpens().map((o) => o.sessionId)).toEqual([ID]);
  });

  it('asks no host when nothing waits', async () => {
    const w = world({ casita: [listed()] });
    expect(await reopenRemoteAgents(deps(), w)).toEqual([]);
    expect(w.refreshed).toEqual([]);
    expect(spawned).toEqual([]);
  });
});
