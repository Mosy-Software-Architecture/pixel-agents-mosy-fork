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

/** A remote host's folder as a drawer row: its last folder's name (`~` for
 *  the home), the path the server knows it by, and the host it is on. */
export type RemoteDirectory = Directory & { host: string };

export function remoteDirectories(host: RemoteLaunchHost): RemoteDirectory[] {
  return host.directories.map((path) => ({
    name: path === '~' ? '~' : (path.replace(/\/+$/, '').split('/').pop() ?? path),
    path,
    source: 'host' as const,
    host: host.name,
  }));
}

/** The host a drawer row is on, or undefined for this machine's. */
export function remoteHostOf(directory: Directory): string | undefined {
  const host = (directory as Partial<RemoteDirectory>).host;
  return typeof host === 'string' ? host : undefined;
}
