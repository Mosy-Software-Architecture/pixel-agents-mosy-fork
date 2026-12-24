/**
 * Where the + launches (MOS-1043): this machine or a remote host the server
 * offers, and that host's folders as the drawer's rows.
 *
 * Run with: npm test
 */

import { describe, expect, it } from 'vitest';

import {
  chooseLaunchHost,
  chosenLaunchHost,
  launchRows,
  markedDirectoryIn,
  markedLaunchDirectories,
  markLaunchDirectory,
  remoteDirectories,
  remoteHostOf,
  setLaunchHosts,
} from '../src/hooks/launchHosts.js';

const dir = (path: string, name = path.split('/').pop() ?? path) => ({
  name,
  path,
  source: 'user' as const,
  isRepo: false,
});

describe('the launch host', () => {
  it('is this machine until a host the server offers is chosen', () => {
    setLaunchHosts([{ name: 'casita', directories: [dir('~/charalanda')] }]);
    chooseLaunchHost(null);
    expect(chosenLaunchHost()).toBeNull();
    chooseLaunchHost('casita');
    expect(chosenLaunchHost()).toBe('casita');
    // The server stops offering it: this machine again.
    setLaunchHosts([]);
    expect(chosenLaunchHost()).toBeNull();
    chooseLaunchHost(null);
  });

  it("turns a host's Directories into drawer rows that remember the host", () => {
    const rows = remoteDirectories({
      name: 'casita',
      directories: [dir('~/charalanda', 'Charalanda'), dir('/srv/app'), dir('~')],
    });
    expect(rows.map((r) => r.name)).toEqual(['Charalanda', 'app', '~']);
    expect(rows.map((r) => remoteHostOf(r))).toEqual(['casita', 'casita', 'casita']);
    expect(remoteHostOf({ name: 'w', path: '/w', source: 'user', isRepo: false })).toBeUndefined();
  });
});

describe('the marked folder (MOS-1057)', () => {
  const local = [dir('/w/web'), dir('/w/api')];
  const hosts = [{ name: 'casita', directories: [dir('~/dev/workspace')] }];

  it("lists the chosen machine's rows", () => {
    expect(launchRows(local, hosts, null)).toBe(local);
    expect(launchRows(local, hosts, 'casita').map((r) => r.path)).toEqual(['~/dev/workspace']);
    expect(launchRows(local, hosts, 'gone')).toBe(local);
  });

  it('is remembered per machine, and is none once it is no longer a Directory', () => {
    markLaunchDirectory(null, '/w/api');
    markLaunchDirectory('casita', '~/dev/workspace');
    const marked = markedLaunchDirectories();
    expect(markedDirectoryIn(local, marked, null)?.path).toBe('/w/api');
    expect(markedDirectoryIn(launchRows(local, hosts, 'casita'), marked, 'casita')?.name).toBe(
      'workspace',
    );
    expect(markedDirectoryIn([dir('/w/web')], marked, null)).toBeUndefined();
    // Taking the mark off: the drawer asks again.
    markLaunchDirectory(null, null);
    expect(markedDirectoryIn(local, markedLaunchDirectories(), null)).toBeUndefined();
    markLaunchDirectory('casita', null);
  });
});
