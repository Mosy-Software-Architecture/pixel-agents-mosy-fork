import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { isRecord } from '../../core/src/isRecord.js';
import {
  PIXEL_AGENTS_DIR,
  REMOTE_OPENS_FILE_NAME,
  SSH_CONNECTION_LOST_EXIT_CODE,
} from './constants.js';
import { writeJsonAtomic } from './jsonFileWatcher.js';
import type { TerminalExit } from './terminal/terminalSessions.js';

/**
 * The remote sessions the office has open (MOS-1144), in
 * ~/.pixel-agents/remote-agents.json: a remote host's session lives on in its
 * tmux or its background service when the office's ssh to it ends, so the
 * office keeps a list of what it had open and opens it again
 * (remoteReconnect.ts) after a restart or a lost connection. An entry is
 * added when a remote agent opens, and removed only when the user is done
 * with it: its terminal ended with anything but ssh's lost-connection status
 * (the card's ×, leaving tmux, detaching `claude attach`, the session
 * ending). A server shutting down keeps every entry (`holdRemoteOpens`).
 */

export interface RemoteOpen {
  host: string;
  sessionId: string;
  /** The agent's Directory name when it opened (a launch into one of the
   *  host's Directories wears its name), kept for the next open. */
  directoryName?: string;
  /** When it was opened (ms). */
  at: number;
}

function opensPath(): string {
  return path.join(os.homedir(), PIXEL_AGENTS_DIR, REMOTE_OPENS_FILE_NAME);
}

/** The saved list; a missing or broken file is an empty one. */
export function readRemoteOpens(): RemoteOpen[] {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(opensPath(), 'utf-8'));
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((entry): RemoteOpen[] => {
      if (!isRecord(entry)) return [];
      const { host, sessionId, directoryName, at } = entry;
      if (typeof host !== 'string' || typeof sessionId !== 'string') return [];
      return [
        {
          host,
          sessionId,
          ...(typeof directoryName === 'string' ? { directoryName } : {}),
          at: typeof at === 'number' ? at : 0,
        },
      ];
    });
  } catch {
    return [];
  }
}

function writeRemoteOpens(opens: readonly RemoteOpen[]): void {
  try {
    writeJsonAtomic(opensPath(), opens);
  } catch (err) {
    console.error('[Pixel Agents] Remote: failed to save the open remote sessions:', err);
  }
}

const same = (a: { host: string; sessionId: string }, host: string, sessionId: string) =>
  a.host === host && a.sessionId === sessionId;

/** Set while the server shuts down: its terminals end, and their sessions
 *  stay open for the next server. */
let held = false;

/** Keep every entry from here on (the server is shutting down). */
export function holdRemoteOpens(): void {
  held = true;
}

/** Let exits change the list again (tests). */
export function releaseRemoteOpens(): void {
  held = false;
}

/** Remember a remote session the office opened. */
export function rememberRemoteOpen(entry: Omit<RemoteOpen, 'at'>): void {
  const opens = readRemoteOpens().filter((o) => !same(o, entry.host, entry.sessionId));
  writeRemoteOpens([...opens, { ...entry, at: Date.now() }]);
}

/** Forget one: the user is done with it, or it ended on its host. */
export function forgetRemoteOpen(host: string, sessionId: string): void {
  const opens = readRemoteOpens();
  const kept = opens.filter((o) => !same(o, host, sessionId));
  if (kept.length !== opens.length) writeRemoteOpens(kept);
}

/** Whether a remote terminal's exit is a lost connection: ssh's own status,
 *  never the remote command's. */
export function connectionLost(exit: TerminalExit): boolean {
  return exit.exitCode === SSH_CONNECTION_LOST_EXIT_CODE;
}

/**
 * A remote agent's terminal ended: a lost connection keeps its entry, to be
 * opened again once the host answers; anything else means the user is done
 * with it. Nothing changes while the server shuts down.
 */
export function remoteTerminalEnded(host: string, sessionId: string, exit: TerminalExit): void {
  if (held) return;
  if (connectionLost(exit)) {
    // Closed by the user meanwhile (the card's ×, which forgets it first).
    if (!readRemoteOpens().some((o) => same(o, host, sessionId))) return;
    console.log(
      `[Pixel Agents] Remote: lost the connection to ${host} (session ${sessionId.slice(0, 8)}); opening it again once ${host} answers`,
    );
    return;
  }
  forgetRemoteOpen(host, sessionId);
}
