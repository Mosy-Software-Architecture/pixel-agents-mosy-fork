/**
 * Where the + launches (MOS-1043): this machine, or a remote host the server
 * says can be launched into (`remoteLaunchHostsLoaded`, config.json
 * `remoteHosts[].directories`). The roster's host picker sets it, and the
 * launch drawer lists the chosen host's folders. Outside React for
 * useSyncExternalStore; the choice is remembered per browser.
 */

import type { Directory, RemoteLaunchHost } from '../../../core/src/messages.js';

const STORAGE_KEY = 'pixel-agents.launchHost';

let hosts: readonly RemoteLaunchHost[] = [];
let chosen: string | null = readStored();
const listeners = new Set<() => void>();

function readStored(): string | null {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

function changed(): void {
  for (const listener of listeners) listener();
}

/** Observe changes (React: the host picker, the drawer). Returns the unsubscribe. */
export function subscribeLaunchHosts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The remote hosts the + can launch into (the same array until it changes). */
export function launchHosts(): readonly RemoteLaunchHost[] {
  return hosts;
}

/** Take the server's list (useExtensionMessages). */
export function setLaunchHosts(next: readonly RemoteLaunchHost[]): void {
  hosts = next;
  changed();
}

/** The chosen remote host's name, or null for this machine. A remembered
 *  host the server no longer offers reads as this machine. */
export function chosenLaunchHost(): string | null {
  return chosen !== null && hosts.some((h) => h.name === chosen) ? chosen : null;
}

/** Choose where the + launches: a remote host's name, or null for this machine. */
export function chooseLaunchHost(name: string | null): void {
  chosen = name;
  try {
    if (name === null) globalThis.localStorage?.removeItem(STORAGE_KEY);
    else globalThis.localStorage?.setItem(STORAGE_KEY, name);
  } catch {
    /* not remembered: still chosen for this page */
  }
  changed();
}

/** A remote host's Directory as a drawer row: the Directory the server
 *  stored for it (name, the host's path, default characters), and the host
 *  it is on. */
export type RemoteDirectory = Directory & { host: string };

export function remoteDirectories(host: RemoteLaunchHost): RemoteDirectory[] {
  return host.directories.map((directory) => ({ ...directory, host: host.name }));
}

/** The host a drawer row is on, or undefined for this machine's. */
export function remoteHostOf(directory: Directory): string | undefined {
  const host = (directory as Partial<RemoteDirectory>).host;
  return typeof host === 'string' ? host : undefined;
}

/** The chosen machine's rows: this machine's Directories (as the drawer gets
 *  them), or the chosen remote host's. */
export function launchRows(
  localDirectories: Directory[],
  hostList: readonly RemoteLaunchHost[],
  hostName: string | null,
): Directory[] {
  const host = hostName === null ? undefined : hostList.find((h) => h.name === hostName);
  return host ? remoteDirectories(host) : localDirectories;
}

// ── The last folder used, per machine (MOS-1057) ──────────────────────────
// Remembered per browser like the machine: a pick from the roster launches
// straight into it, without the drawer's question.

const DIRECTORY_STORAGE_KEY = 'pixel-agents.launchDirectory';

/** Machine ('' = this one, else a remote host's name) → the folder's path. */
let marked: Readonly<Record<string, string>> = readMarked();

function readMarked(): Record<string, string> {
  try {
    const raw = JSON.parse(
      globalThis.localStorage?.getItem(DIRECTORY_STORAGE_KEY) ?? '{}',
    ) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(
      Object.entries(raw).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    return {};
  }
}

/** Every machine's marked folder (the same object until one changes). */
export function markedLaunchDirectories(): Readonly<Record<string, string>> {
  return marked;
}

/** Mark the folder `path` on a machine (null: this one), or unmark it
 *  (`path` null): then a roster pick asks again. */
export function markLaunchDirectory(host: string | null, path: string | null): void {
  const key = host ?? '';
  if ((marked[key] ?? null) === path) return;
  const next = { ...marked };
  if (path === null) delete next[key];
  else next[key] = path;
  marked = next;
  try {
    globalThis.localStorage?.setItem(DIRECTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* not remembered: still marked for this page */
  }
  changed();
}

/** The marked folder among a machine's rows, or undefined when none is marked
 *  or the marked one is no longer among them (the drawer asks then). */
export function markedDirectoryIn(
  rows: readonly Directory[],
  markedPaths: Readonly<Record<string, string>>,
  host: string | null,
): Directory | undefined {
  const path = markedPaths[host ?? ''];
  return path === undefined ? undefined : rows.find((row) => row.path === path);
}
