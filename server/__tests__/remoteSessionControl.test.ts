import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import type { RemoteHost } from '../src/configPersistence.js';
import {
  parseControlOutput,
  remoteMarkScript,
  remoteStopScript,
  setRemoteSessionMark,
  stopRemoteSession,
} from '../src/remoteSessionControl.js';
import type { RemoteRunner } from '../src/terminal/remoteLaunch.js';
import { removeTempDir } from './helpers/removeTempDir.js';

/**
 * A remote host's sessions handled as the laptop's (MOS-1170): the skull's
 * `claude stop` and the done mark, both run on the host over ssh. The ssh
 * runs are stand-ins that record what the host would have run.
 */

const casita: RemoteHost = { name: 'casita', ssh: 'minipc' };
const SID = '1f40a2d1-6b8c-4d0e-9f3a-2b5c7d9e1f00';

/** A host whose `claude agents --json` lists `rows`, and whose other
 *  scripts answer `answer(script)`. */
function host(rows: unknown[], answer: (script: string) => string | null = () => null) {
  const scripts: string[] = [];
  const run: RemoteRunner = async (_h, _c, stdin) => {
    scripts.push(stdin);
    return stdin === 'claude agents --json\n' ? JSON.stringify(rows) : answer(stdin);
  };
  return { run, scripts };
}

describe('the control scripts', () => {
  it('print the command exit status after its output', () => {
    expect(parseControlOutput('No job matching\npixel-agents-exit=1\n')).toEqual({
      code: 1,
      output: 'No job matching',
    });
    expect(parseControlOutput('pixel-agents-exit=0')).toEqual({ code: 0, output: '' });
    expect(parseControlOutput('ssh: connect failed')).toBeNull();
  });

  it('stop only a short id, and mark only a session id, with the host session-marks.py', () => {
    expect(remoteStopScript('1f40a2d1')).toContain('claude stop 1f40a2d1 2>&1');
    expect(() => remoteStopScript('--all')).toThrow();
    const mark = remoteMarkScript(SID, true);
    expect(mark).toContain('${AGENT_GRID_HOME:-$HOME/.config/agent-grid}/bin/session-marks.py');
    expect(mark).toContain(`python3 "$f" mark ${SID} --by office --no-title`);
    expect(remoteMarkScript(SID, false)).toContain(`python3 "$f" unmark ${SID} --no-title`);
    expect(() => remoteMarkScript('x; rm -rf ~', true)).toThrow();
  });
});

describe('stopping a remote session (the skull)', () => {
  it('runs claude stop on the job the host lists as background right now', async () => {
    const { run, scripts } = host(
      [{ sessionId: SID, id: '1f40a2d1', kind: 'background', name: 'work' }],
      () => 'pixel-agents-exit=0\n',
    );
    expect(await stopRemoteSession(casita, SID, run)).toBeNull();
    expect(scripts).toEqual(['claude agents --json\n', remoteStopScript('1f40a2d1')]);
  });

  it('stops nothing that is not a background job, nor a service', async () => {
    const tty = host([{ sessionId: SID, kind: 'interactive', name: 'work' }]);
    expect(await stopRemoteSession(casita, SID, tty.run)).toBe(
      'Its session does not run in the background',
    );
    const svc = host([{ sessionId: SID, id: '1f40a2d1', kind: 'background', name: 'svc-bot' }]);
    expect(await stopRemoteSession(casita, SID, svc.run)).toBe(
      'A service is not stopped from the office',
    );
    for (const h of [tty, svc]) expect(h.scripts).toEqual(['claude agents --json\n']);
    expect(await stopRemoteSession(casita, SID, async () => null)).toBe('casita did not answer');
  });

  it("says the CLI's reason when claude stop fails", async () => {
    const { run } = host(
      [{ sessionId: SID, id: '1f40a2d1', kind: 'background' }],
      () => "No job matching '1f40a2d1'\npixel-agents-exit=1\n",
    );
    expect(await stopRemoteSession(casita, SID, run)).toBe("No job matching '1f40a2d1'");
  });
});

describe('marking a remote session done', () => {
  it('runs the host session-marks.py and reports its refusal', async () => {
    const ok = host([], () => `marked ${SID} done\npixel-agents-exit=0\n`);
    expect(await setRemoteSessionMark(casita, SID, true, ok.run)).toBeNull();
    expect(ok.scripts).toEqual([remoteMarkScript(SID, true)]);
    const none = host([], () => `session-marks: no transcript for ${SID}\npixel-agents-exit=2\n`);
    expect(await setRemoteSessionMark(casita, SID, true, none.run)).toBe(
      `session-marks: no transcript for ${SID}`,
    );
  });

  it('says so when the host has no session-marks.py', async () => {
    const { run } = host(
      [],
      () => 'pixel-agents-missing=/home/moises/.config/agent-grid/bin/session-marks.py\n',
    );
    expect(await setRemoteSessionMark(casita, SID, false, run)).toBe(
      'casita has no /home/moises/.config/agent-grid/bin/session-marks.py',
    );
  });
});

describe.skipIf(process.platform === 'win32')('the mark script in a real shell', () => {
  /** What the host shell prints for `script`, with HOME at `home`. */
  const sh = (script: string, home: string) =>
    execFileSync('/bin/sh', ['-s'], {
      input: script,
      env: { PATH: process.env.PATH ?? '', HOME: home },
    }).toString();

  it('finds session-marks.py under the home, passes its arguments and its status', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-marks-'));
    try {
      expect(sh(remoteMarkScript(SID, true), home)).toBe(
        `pixel-agents-missing=${home}/.config/agent-grid/bin/session-marks.py\n`,
      );
      const bin = path.join(home, '.config', 'agent-grid', 'bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(
        path.join(bin, 'session-marks.py'),
        'import sys\nprint(" ".join(sys.argv[1:]))\nsys.exit(2)\n',
      );
      expect(parseControlOutput(sh(remoteMarkScript(SID, true), home))).toEqual({
        code: 2,
        output: `mark ${SID} --by office --no-title`,
      });
    } finally {
      removeTempDir(home);
    }
  });
});
