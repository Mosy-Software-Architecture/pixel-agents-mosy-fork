import { useSyncExternalStore } from 'react';

import {
  chosenLaunchHost,
  launchHosts,
  launchRows,
  markedDirectoryIn,
  markedLaunchDirectories,
  subscribeLaunchHosts,
} from './launchHosts.js';
import type { Directory } from './useExtensionMessages.js';

/**
 * Where a launch goes (MOS-1043, MOS-1057): the chosen machine (`host`, null
 * for this one), its rows (this machine's Directories as the drawer gets
 * them, or the remote host's), and the marked one among them, which a roster
 * pick launches into without asking.
 */
export function useLaunchTarget(localDirectories: Directory[]) {
  const hosts = useSyncExternalStore(subscribeLaunchHosts, launchHosts);
  const host = useSyncExternalStore(subscribeLaunchHosts, chosenLaunchHost);
  const markedPaths = useSyncExternalStore(subscribeLaunchHosts, markedLaunchDirectories);
  const rows = launchRows(localDirectories, hosts, host);
  return { host, rows, marked: markedDirectoryIn(rows, markedPaths, host) };
}
