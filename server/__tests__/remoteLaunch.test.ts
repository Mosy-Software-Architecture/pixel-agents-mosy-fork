import { describe, expect, it } from 'vitest';

import { parseRemoteHosts, type RemoteHost } from '../src/configPersistence.js';
import { parseRemoteListing } from '../src/providers/hook/claude/remoteListing.js';
import { remoteAttachArgs } from '../src/remoteHosts.js';
import {
  parseRemoteStart,
  type RemoteRunner,
  remoteStartScript,
  remoteTranscriptPath,
  resumeRemoteSession,
  startRemoteSession,
} from '../src/terminal/remoteLaunch.js';

/** The agent terminal's ssh keepalive (remoteAttachArgs, MOS-1144). */
const ALIVE = ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3'];

/**
 * A new session on a remote host from the office's + (MOS-1043): started in
 * the host's background service out of the ssh session, found by its short
 * id, attached to over ssh. The ssh runs are stand-ins.
 */

const casita: RemoteHost = {
  name: 'casita',
  ssh: 'minipc',
  directories: [{ name: 'charalanda', path: '~/charalanda' }],
};
const SID = '1f40a2d1-6b8c-4d0e-9f3a-2b5c7d9e1f00';

describe('the folders a host can launch into', () => {
  it('keeps absolute and home folders, and drops the rest', () => {
    expect(
      parseRemoteHosts([
        {
          name: 'casita',
          ssh: 'minipc',
          directories: [
            '~/charalanda',
            '/srv/app',
            '~',
            'relative',
            '-rf',
            '~/x\ny',
            '/srv/app',
            3,
          ],
        },
        { name: 'other', ssh: 'other' },
      ]),
    ).toEqual([
      {
        name: 'casita',
        ssh: 'minipc',
        directories: [
          { name: 'charalanda', path: '~/charalanda' },
          { name: 'app', path: '/srv/app' },
          { name: '~', path: '~' },
        ],
      },
      { name: 'other', ssh: 'other' },
    ]);
  });

  it('reads a Directory object beside a bare path (MOS-1057)', () => {
    expect(
      parseRemoteHosts([
        {
          name: 'casita',
          ssh: 'minipc',
          directories: [
            '~/dev/workspace/',
            { name: ' Charalanda ', path: '~/charalanda', characters: [2, 0, 2] },
            { name: '', path: '/srv/app', characterOrder: 'random' },
            { name: 'dup', path: '~/dev/workspace' },
            { name: 'bad', path: 'relative' },
            { name: 'no path' },
          ],
        },
      ]),
    ).toEqual([
      {
        name: 'casita',
        ssh: 'minipc',
        directories: [
          { name: 'workspace', path: '~/dev/workspace' },
          { name: 'Charalanda', path: '~/charalanda', characters: [2, 0] },
          { name: 'app', path: '/srv/app' },
        ],
      },
    ]);
  });
});

describe('the start script', () => {
  it('goes into the folder, says where it is, and starts out of the ssh session', () => {
    const script = remoteStartScript('~/char landa', 'charalanda-finanzas:finanzas');
    expect(script).toContain(`cd "$HOME"/'char landa' || exit 3`);
    expect(script).toContain(
      `systemd-run --user --scope --quiet -- claude --bg --agent 'charalanda-finanzas:finanzas'`,
    );
    expect(remoteStartScript("/srv/a'b")).toContain(`cd '/srv/a'\\''b'`);
    expect(remoteStartScript('/srv/app')).not.toContain('--agent');
  });

  it("names a standing role's session with `--name` (MOS-1103)", () => {
    expect(remoteStartScript('/srv/app', 'shared-agent-platform:platform', 'platform-2')).toContain(
      `claude --bg --agent 'shared-agent-platform:platform' --name 'platform-2'`,
    );
    expect(remoteStartScript('/srv/app', 'lead')).not.toContain('--name');
    expect(() => remoteStartScript('/srv/app', 'lead', '--help')).toThrow();
    expect(() => remoteStartScript('/srv/app', 'lead', 'a b')).toThrow();
  });

  it('refuses an agent the remote CLI could read as an option', () => {
    expect(() => remoteStartScript('/srv/app', '--dangerously-skip-permissions')).toThrow();
  });

  it('reads where the session runs and its short id, and nothing when the CLI refused', () => {
    const out = [
      'pixel-agents-cwd=/home/moises/charalanda',
      'pixel-agents-config=/home/moises/.claude',
      'Starting background service…',
      'backgrounded · 1f40a2d1 (idle — send a prompt to start)',
    ].join('\n');
    expect(parseRemoteStart(out)).toEqual({
      cwd: '/home/moises/charalanda',
      configDir: '/home/moises/.claude',
      backgroundId: '1f40a2d1',
    });
    expect(
      parseRemoteStart('pixel-agents-cwd=/x\npixel-agents-config=/y\nWorkspace not trusted'),
    ).toBeNull();
    expect(remoteTranscriptPath('/home/m/.claude', '/home/m/char_landa', SID)).toBe(
      `/home/m/.claude/projects/-home-m-char-landa/${SID}.jsonl`,
    );
  });
});

describe('starting a session on a host', () => {
  it('starts it, finds its id in the host list and opens it by attaching', async () => {
    const runs: string[] = [];
    let lists = 0;
    const run: RemoteRunner = async (_host, _command, stdin) => {
      runs.push(stdin);
      if (stdin.startsWith('cd ')) {
        return 'pixel-agents-cwd=/home/moises/charalanda\npixel-agents-config=/home/moises/.claude\nbackgrounded · 1f40a2d1 (idle)\n';
      }
      // Not listed on the first ask: it is asked again.
      lists++;
      return lists < 2
        ? '[]'
        : JSON.stringify([{ id: '1f40a2d1', kind: 'background', sessionId: SID, status: 'idle' }]);
    };
    const session = await startRemoteSession(
      casita,
      '~/charalanda',
      'lead',
      undefined,
      run,
      async () => {},
    );
    expect(session).toMatchObject({
      sessionId: SID,
      cwd: '/home/moises/charalanda',
      transcript: `/home/moises/.claude/projects/-home-moises-charalanda/${SID}.jsonl`,
      background: '1f40a2d1',
    });
    expect(runs[0]).toContain(`--agent 'lead'`);
    expect(remoteAttachArgs(casita, session!)).toEqual([
      '-t',
      ...ALIVE,
      'minipc',
      'exec "${SHELL:-/bin/sh}" -lc "claude attach 1f40a2d1"',
    ]);
  });

  it('gives up when the host refuses or never lists the session', async () => {
    expect(
      await startRemoteSession(casita, '~/charalanda', undefined, undefined, async () => null),
    ).toBeNull();
    const never: RemoteRunner = async (_h, _c, stdin) =>
      stdin.startsWith('cd ')
        ? 'pixel-agents-cwd=/a\npixel-agents-config=/b\nbackgrounded · 1f40a2d1\n'
        : '[]';
    expect(
      await startRemoteSession(casita, '~/charalanda', undefined, undefined, never, async () => {}),
    ).toBeNull();
  });
});

describe('a background session in the host listing', () => {
  it('is attached to, never resumed, and its row does not ask first', () => {
    const listing = JSON.stringify({
      live: [
        {
          sessionId: SID,
          name: '1f40a2d1',
          status: 'idle',
          cwd: '/home/m/c',
          kind: 'bg',
          jobId: '1f40a2d1',
        },
      ],
      transcripts: [
        {
          sessionId: SID,
          path: `/home/m/.claude/projects/x/${SID}.jsonl`,
          mtime: 5,
          cwd: '/home/m/c',
          labels: [],
        },
      ],
      tmux: [],
    });
    const [session] = parseRemoteListing(listing)!;
    expect(session.background).toBe('1f40a2d1');
    expect(remoteAttachArgs(casita, session).at(-1)).toContain('claude attach 1f40a2d1');
  });
});

describe('a past session of a host, resumed in its background service (MOS-1170)', () => {
  const past = {
    sessionId: SID,
    transcript: `/home/moises/.claude/projects/-home-moises-charalanda/${SID}.jsonl`,
    cwd: '/home/moises/charalanda',
    updatedAt: 1,
    title: 'Past work',
    labelLines: [],
  };

  it('runs `claude --bg --resume <id>` in its folder, with no other flag', () => {
    const script = remoteStartScript(past.cwd, undefined, undefined, SID);
    expect(script).toContain(`claude --bg --resume ${SID} 2>&1`);
    expect(script).not.toMatch(/--agent|--name|--dangerously/);
    expect(script.split('\n')[0]).toBe(`cd '/home/moises/charalanda' || exit 3`);
    expect(() => remoteStartScript(past.cwd, undefined, undefined, '-rf')).toThrow();
  });

  it('is attached to under the same id once the host lists the job', async () => {
    const run: RemoteRunner = async (_h, _c, stdin) =>
      stdin.startsWith('cd ')
        ? 'pixel-agents-cwd=/home/moises/charalanda\npixel-agents-config=/home/moises/.claude\nbackgrounded · 5e6f7a8b\n'
        : JSON.stringify([{ id: '5e6f7a8b', kind: 'background', sessionId: SID, status: 'busy' }]);
    expect(await resumeRemoteSession(casita, past, run, async () => {})).toEqual({
      ...past,
      live: { status: 'busy' },
      background: '5e6f7a8b',
    });
  });

  it('gives up (the tmux resume follows) when the host refuses or lists another session', async () => {
    expect(
      await resumeRemoteSession(
        casita,
        past,
        async () => null,
        async () => {},
      ),
    ).toBeNull();
    const copy: RemoteRunner = async (_h, _c, stdin) =>
      stdin.startsWith('cd ')
        ? 'pixel-agents-cwd=/a\npixel-agents-config=/b\nbackgrounded · 5e6f7a8b\n'
        : JSON.stringify([
            {
              id: '5e6f7a8b',
              kind: 'background',
              sessionId: '00000000-0000-4000-8000-000000000000',
            },
          ]);
    expect(await resumeRemoteSession(casita, past, copy, async () => {})).toBeNull();
  });

  it('never starts a service, nor a session named like one', async () => {
    const run: RemoteRunner = async () => {
      throw new Error('ran');
    };
    expect(
      await resumeRemoteSession(casita, { ...past, service: true }, run, async () => {}),
    ).toBeNull();
    expect(() => remoteStartScript('~', undefined, 'svc-charalanda')).toThrow();
  });
});
