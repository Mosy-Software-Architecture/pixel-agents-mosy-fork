import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readConfig } from '../src/configPersistence.js';
import {
  handleRemoteDirectoryClientMessage,
  parseRemoteDirectoryCheck,
  parseRemoteSuggestions,
  remoteDirectoryCheckScript,
  remoteDirectorySuggestions,
  remoteLaunchHostsMessage,
  removeRemoteDirectory,
  saveRemoteDirectory,
  tildeForm,
} from '../src/remoteDirectories.js';
import { remoteDirectoryWord, type RemoteRunner } from '../src/terminal/remoteLaunch.js';
import { removeTempDir } from './helpers/removeTempDir.js';

/**
 * A remote host's Directories from the office (MOS-1057): checked on the host
 * over ssh, stored in its config.json entry. The ssh runs are stand-ins; the
 * config is the real file under a temp HOME.
 */

const HOME = '/home/moises';

/** A host where `dirs` exist (paths as the check script names them). */
function hostWith(dirs: string[]): RemoteRunner {
  return async (_host, command, stdin) => {
    if (command === 'python3 -') {
      return JSON.stringify({ home: HOME, cwds: dirs.map((d) => d.replace(/^~/, HOME)) });
    }
    // Either spelling of a folder: `~/x` or its absolute path under HOME.
    const exists = dirs.some(
      (d) =>
        stdin.includes(`test -d ${remoteDirectoryWord(d)};`) ||
        stdin.includes(`test -d ${remoteDirectoryWord(d.replace(/^~/, HOME))};`),
    );
    return `pixel-agents-home=${HOME}\npixel-agents-dir=${exists ? 'yes' : 'no'}\n`;
  };
}

describe('remote Directories', () => {
  let tempHome: string;
  let originalHome: string | undefined;

  function writeConfig(value: unknown): void {
    fs.mkdirSync(path.join(tempHome, '.pixel-agents'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, '.pixel-agents', 'config.json'), JSON.stringify(value));
  }
  function rawConfig(): Record<string, unknown> {
    return JSON.parse(
      fs.readFileSync(path.join(tempHome, '.pixel-agents', 'config.json'), 'utf8'),
    ) as Record<string, unknown>;
  }

  beforeEach(() => {
    tempHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-remote-dirs-')));
    originalHome = process.env.HOME;
    process.env.HOME = tempHome;
    writeConfig({
      remoteHosts: [{ name: 'casita', ssh: 'minipc', directories: ['~/dev/workspace'] }],
    });
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    removeTempDir(tempHome);
  });

  it('writes the home as ~ and reads the check', () => {
    expect(tildeForm('/home/moises', HOME)).toBe('~');
    expect(tildeForm('/home/moises/dev', `${HOME}/`)).toBe('~/dev');
    expect(tildeForm('/home/moisesx', HOME)).toBe('/home/moisesx');
    expect(tildeForm('/srv/app', HOME)).toBe('/srv/app');
    expect(remoteDirectoryCheckScript('~/a b')).toContain(`test -d "$HOME"/'a b'`);
    expect(parseRemoteDirectoryCheck('pixel-agents-home=/h\npixel-agents-dir=yes\n')).toEqual({
      home: '/h',
      exists: true,
    });
    expect(parseRemoteDirectoryCheck('bash: sh: not found')).toBeNull();
    expect(parseRemoteSuggestions('nope')).toBeNull();
  });

  it('adds a Directory with its name and characters, keeping the bare paths as written', async () => {
    const run = hostWith(['~/dev/workspace', '~/charalanda']);
    const result = await saveRemoteDirectory(
      { host: 'casita', name: 'Charalanda', path: '/home/moises/charalanda/', characters: [1] },
      run,
    );
    expect(result).toEqual({
      ok: true,
      directory: { name: 'Charalanda', path: '~/charalanda', characters: [1] },
    });
    expect(rawConfig().remoteHosts).toEqual([
      {
        name: 'casita',
        ssh: 'minipc',
        directories: [
          '~/dev/workspace',
          { name: 'Charalanda', path: '~/charalanda', characters: [1] },
        ],
      },
    ]);
  });

  it('edits in place, and an edit back to the defaults is a bare path again', async () => {
    const run = hostWith(['~/dev/workspace', '~/work']);
    await saveRemoteDirectory(
      {
        host: 'casita',
        name: 'Workspace',
        path: '~/dev/workspace',
        previousPath: '~/dev/workspace',
      },
      run,
    );
    await saveRemoteDirectory({ host: 'casita', name: '', path: '~/work' }, run);
    expect(readConfig().remoteHosts[0].directories).toEqual([
      { name: 'Workspace', path: '~/dev/workspace' },
      { name: 'work', path: '~/work' },
    ]);
    await saveRemoteDirectory(
      {
        host: 'casita',
        name: 'workspace',
        path: '~/dev/workspace',
        previousPath: '~/dev/workspace',
      },
      run,
    );
    expect((rawConfig().remoteHosts as { directories: unknown[] }[])[0].directories).toEqual([
      '~/dev/workspace',
      '~/work',
    ]);
  });

  it('refuses a path that is not there, a relative one and an unreachable host', async () => {
    const run = hostWith(['~/dev/workspace']);
    expect(await saveRemoteDirectory({ host: 'casita', name: '', path: '~/gone' }, run)).toEqual({
      ok: false,
      reason: 'No such directory on casita: ~/gone',
    });
    expect(
      (await saveRemoteDirectory({ host: 'casita', name: '', path: 'relative' }, run)).ok,
    ).toBe(false);
    expect(
      await saveRemoteDirectory({ host: 'casita', name: '', path: '~/x' }, async () => null),
    ).toEqual({ ok: false, reason: "Couldn't reach casita over ssh to check the path." });
    expect((await saveRemoteDirectory({ host: 'nope', name: '', path: '~' }, run)).ok).toBe(false);
    expect(readConfig().remoteHosts[0].directories).toEqual([
      { name: 'workspace', path: '~/dev/workspace' },
    ]);
  });

  it('removes one, and the host stays listed with none', () => {
    expect(removeRemoteDirectory('casita', '~/dev/workspace/')).toEqual({ ok: true });
    expect(rawConfig().remoteHosts).toEqual([{ name: 'casita', ssh: 'minipc' }]);
    expect(remoteLaunchHostsMessage()).toEqual({
      type: 'remoteLaunchHostsLoaded',
      hosts: [{ name: 'casita', directories: [] }],
    });
  });

  it('suggests the host’s past working directories under ~, less its Directories', async () => {
    const run = hostWith(['~/dev/workspace', '~/charalanda', '/srv/app']);
    expect(await remoteDirectorySuggestions('casita', run)).toEqual(['~/charalanda', '/srv/app']);
    expect(await remoteDirectorySuggestions('casita', async () => null)).toEqual([]);
  });

  it('answers the Directory messages that name a host, and leaves the rest', async () => {
    const run = hostWith(['~/dev/workspace', '~/charalanda']);
    const broadcasts: Record<string, unknown>[] = [];
    const replies: Record<string, unknown>[] = [];
    const deps = {
      broadcast: (m: Record<string, unknown>) => broadcasts.push(m),
      reply: (m: Record<string, unknown>) => replies.push(m),
      run,
    };
    expect(handleRemoteDirectoryClientMessage({ type: 'saveDirectory', path: '/x' }, deps)).toBe(
      false,
    );
    expect(
      handleRemoteDirectoryClientMessage(
        { type: 'saveDirectory', host: 'casita', name: '', path: '~/charalanda' },
        deps,
      ),
    ).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(broadcasts).toEqual([
      {
        type: 'remoteLaunchHostsLoaded',
        hosts: [
          {
            name: 'casita',
            directories: [
              { name: 'workspace', path: '~/dev/workspace', source: 'user', isRepo: false },
              { name: 'charalanda', path: '~/charalanda', source: 'user', isRepo: false },
            ],
          },
        ],
      },
    ]);
    expect(replies).toEqual([
      {
        type: 'directorySaved',
        directory: { name: 'charalanda', path: '~/charalanda', source: 'user', isRepo: false },
        host: 'casita',
      },
    ]);
  });
});
