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
  remoteDirectories,
  remoteHostOf,
  setLaunchHosts,
} from '../src/hooks/launchHosts.js';

describe('the launch host', () => {
  it('is this machine until a host the server offers is chosen', () => {
    setLaunchHosts([{ name: 'casita', directories: ['~/charalanda'] }]);
    chooseLaunchHost(null);
    expect(chosenLaunchHost()).toBeNull();
    chooseLaunchHost('casita');
    expect(chosenLaunchHost()).toBe('casita');
    // The server stops offering it: this machine again.
    setLaunchHosts([]);
    expect(chosenLaunchHost()).toBeNull();
    chooseLaunchHost(null);
  });

  it("turns a host's folders into drawer rows that remember the host", () => {
    const rows = remoteDirectories({
      name: 'casita',
      directories: ['~/charalanda', '/srv/app/', '~'],
    });
    expect(rows.map((r) => r.name)).toEqual(['charalanda', 'app', '~']);
    expect(rows.map((r) => remoteHostOf(r))).toEqual(['casita', 'casita', 'casita']);
    expect(remoteHostOf({ name: 'w', path: '/w', source: 'user' })).toBeUndefined();
  });
});
