/**
 * A remote host's Directories (MOS-1057): added, edited and removed from the
 * office as this machine's are (the launch drawer's `+ Directory` and pencil,
 * with `host` on the message), stored in that host's config.json entry
 * (`remoteHosts[].directories`, configPersistence.ts reads a bare path or a
 * Directory object). The path is the host's: it is checked there over ssh
 * before it is saved, and the modal's suggestions are the working
 * directories of the host's own past sessions.
 *
 * A path under the host's home is stored as `~/…` (the check prints the
 * home), so `/home/me/work` and `~/work` are one Directory, and the config
 * reads the same whichever way it was typed.
 */

import type { Directory, RemoteLaunchHost } from '../../core/src/messages.js';
import {
  normalizeRemoteDirectoryPath,
  readConfig,
  remoteDirectoryDefaultName,
  type RemoteHost,
  type UserDirectory,
  withDirectoryCharacters,
  writeConfig,
} from './configPersistence.js';
import {
  DIRECTORY_SUGGESTION_LIMIT,
  DIRECTORY_WRITE_FAILED_REASON,
  REMOTE_DIRECTORY_CHECK_TIMEOUT_MS,
  REMOTE_DIRECTORY_SUGGESTION_DAYS,
  REMOTE_DIRECTORY_SUGGESTIONS_TIMEOUT_MS,
} from './constants.js';
import type { DirectoryRemoveResult, DirectoryStoreResult } from './directories.js';
import { remoteDirectoryWord, type RemoteRunner, runOnHost } from './terminal/remoteLaunch.js';

/** The check's and the suggestions' marker lines. */
const HOME_MARK = 'pixel-agents-home=';
const DIR_MARK = 'pixel-agents-dir=';

/** POSIX sh on stdin: the remote shell can be anything (fish, zsh), `sh -s`
 *  reads the script the same everywhere. */
const SH_ON_STDIN = 'sh -s';

/** The script that says whether `path` is a directory on the host, and where
 *  its home is. */
export function remoteDirectoryCheckScript(path: string): string {
  return [
    `printf '${HOME_MARK}%s\\n' "$HOME"`,
    `if test -d ${remoteDirectoryWord(path)}; then echo ${DIR_MARK}yes; else echo ${DIR_MARK}no; fi`,
    '',
  ].join('\n');
}

/** What the check printed, or null when it printed neither line. */
export function parseRemoteDirectoryCheck(
  stdout: string,
): { home: string; exists: boolean } | null {
  const line = (mark: string) =>
    stdout
      .split('\n')
      .find((l) => l.startsWith(mark))
      ?.slice(mark.length)
      .trim();
  const home = line(HOME_MARK);
  const dir = line(DIR_MARK);
  if (home === undefined || (dir !== 'yes' && dir !== 'no')) return null;
  return { home, exists: dir === 'yes' };
}

/** `path` with the host's home written `~`: `/home/me` → `~`, `/home/me/w` →
 *  `~/w`; anything else as it is. */
export function tildeForm(path: string, home: string): string {
  const base = home.replace(/\/+$/, '');
  if (!base.startsWith('/') || base === '') return path;
  if (path === base) return '~';
  if (path.startsWith(`${base}/`)) return `~/${path.slice(base.length + 1)}`;
  return path;
}

function hostNamed(name: string): RemoteHost | undefined {
  return readConfig().remoteHosts.find((host) => host.name === name);
}

/**
 * Add or edit one of a remote host's Directories. `previousPath` names the
 * entry being edited (an edit keeps its place in the list). The path is
 * checked on the host first: nothing is stored when it is not a directory
 * there, or when the host can't be reached.
 */
export async function saveRemoteDirectory(
  input: {
    host: string;
    name: string;
    path: string;
    previousPath?: string;
    characters?: unknown;
    characterOrder?: unknown;
  },
  run: RemoteRunner = runOnHost,
): Promise<DirectoryStoreResult> {
  const host = hostNamed(input.host);
  if (!host) return { ok: false, reason: `No remote host named ${input.host}.` };
  if (input.path.trim() === '') return { ok: false, reason: 'Enter a directory path.' };
  const typed = normalizeRemoteDirectoryPath(input.path);
  if (typed === null) {
    return {
      ok: false,
      reason: `Enter a path on ${host.name}: absolute, or under its home (~/…).`,
    };
  }
  const out = await run(
    host,
    SH_ON_STDIN,
    remoteDirectoryCheckScript(typed),
    REMOTE_DIRECTORY_CHECK_TIMEOUT_MS,
  );
  const check = out === null ? null : parseRemoteDirectoryCheck(out);
  if (!check) {
    return { ok: false, reason: `Couldn't reach ${host.name} over ssh to check the path.` };
  }
  if (!check.exists) return { ok: false, reason: `No such directory on ${host.name}: ${typed}` };
  const path = tildeForm(typed, check.home);
  const name = input.name.trim() || remoteDirectoryDefaultName(path);
  const stored = withDirectoryCharacters({ name, path }, input);
  const previous =
    input.previousPath === undefined ? null : normalizeRemoteDirectoryPath(input.previousPath);

  // Read again: the config may have changed while ssh answered.
  const cfg = readConfig();
  const entry = cfg.remoteHosts.find((h) => h.name === host.name);
  if (!entry) return { ok: false, reason: `No remote host named ${host.name}.` };
  const list = entry.directories ?? [];
  const replaced = (d: UserDirectory) =>
    d.path === path || (previous !== null && d.path === previous);
  const at = list.findIndex(replaced);
  const rest = list.filter((d) => !replaced(d));
  rest.splice(at < 0 ? rest.length : Math.min(at, rest.length), 0, stored);
  entry.directories = rest;
  if (!writeConfig(cfg)) return { ok: false, reason: DIRECTORY_WRITE_FAILED_REASON };
  return { ok: true, directory: stored };
}

/** Remove one of a remote host's Directories (bookkeeping only: sessions
 *  started in it run on). */
export function removeRemoteDirectory(hostName: string, rawPath: string): DirectoryRemoveResult {
  const cfg = readConfig();
  const entry = cfg.remoteHosts.find((h) => h.name === hostName);
  const path = normalizeRemoteDirectoryPath(rawPath);
  if (!entry || path === null) return { ok: true };
  const kept = (entry.directories ?? []).filter((d) => d.path !== path);
  if (kept.length === (entry.directories ?? []).length) return { ok: true };
  if (kept.length > 0) entry.directories = kept;
  else delete entry.directories;
  if (!writeConfig(cfg)) return { ok: false, reason: DIRECTORY_WRITE_FAILED_REASON };
  return { ok: true };
}

/**
 * python3 on the host: the working directories its sessions of the last
 * REMOTE_DIRECTORY_SUGGESTION_DAYS ran in (the first `cwd` in each project
 * folder's newest transcripts), newest first, only those still there, and
 * the home. The listing script's reading of the same files, minus the rest.
 */
export const REMOTE_DIRECTORY_SUGGESTIONS_SCRIPT = `
import glob, json, os, time
home = os.path.expanduser('~')
root = os.path.join(os.environ.get('CLAUDE_CONFIG_DIR') or os.path.join(home, '.claude'), 'projects')
cutoff = time.time() - ${REMOTE_DIRECTORY_SUGGESTION_DAYS} * 86400
found = {}
for folder in glob.glob(os.path.join(root, '*')):
    files = []
    for p in glob.glob(os.path.join(folder, '*.jsonl')):
        try:
            files.append((os.path.getmtime(p), p))
        except OSError:
            pass
    files.sort(reverse=True)
    if not files or files[0][0] < cutoff:
        continue
    for mtime, p in files[:5]:
        cwd = None
        try:
            with open(p, 'rb') as fh:
                head = fh.read(65536)
        except OSError:
            continue
        for line in head.split(b'\\n'):
            try:
                rec = json.loads(line)
            except Exception:
                continue
            if isinstance(rec, dict) and isinstance(rec.get('cwd'), str) and rec['cwd'].startswith('/'):
                cwd = rec['cwd']
                break
        if cwd:
            found[cwd] = max(found.get(cwd, 0), files[0][0])
            break
cwds = [c for c in sorted(found, key=lambda c: -found[c]) if os.path.isdir(c)]
print(json.dumps({'home': home, 'cwds': cwds}))
`;

/** The suggestions script's answer, or null when it is not one. */
export function parseRemoteSuggestions(stdout: string): { home: string; cwds: string[] } | null {
  try {
    const raw = JSON.parse(stdout) as { home?: unknown; cwds?: unknown };
    if (typeof raw.home !== 'string' || !Array.isArray(raw.cwds)) return null;
    return {
      home: raw.home,
      cwds: raw.cwds.filter((c): c is string => typeof c === 'string'),
    };
  } catch {
    return null;
  }
}

/**
 * Paths to offer in the Directory modal for a remote host: where its past
 * sessions ran, under its home written `~/…`, less its Directories, capped
 * like this machine's. Empty when the host can't be reached: suggestions are
 * a convenience.
 */
export async function remoteDirectorySuggestions(
  hostName: string,
  run: RemoteRunner = runOnHost,
): Promise<string[]> {
  const host = hostNamed(hostName);
  if (!host) return [];
  const out = await run(
    host,
    'python3 -',
    REMOTE_DIRECTORY_SUGGESTIONS_SCRIPT,
    REMOTE_DIRECTORY_SUGGESTIONS_TIMEOUT_MS,
  );
  const answer = out === null ? null : parseRemoteSuggestions(out);
  if (!answer) return [];
  const known = new Set(
    (hostNamed(hostName)?.directories ?? []).map((d) => tildeForm(d.path, answer.home)),
  );
  const paths: string[] = [];
  for (const cwd of answer.cwds) {
    const path = normalizeRemoteDirectoryPath(tildeForm(cwd, answer.home));
    if (path === null || known.has(path) || paths.includes(path)) continue;
    paths.push(path);
  }
  return paths.slice(0, DIRECTORY_SUGGESTION_LIMIT);
}

/** A remote host's stored Directory as the office sees it (always editable;
 *  never offered a Worktree launch: the host's git is not this machine's). */
function asDirectory(directory: UserDirectory): Directory {
  return { ...directory, source: 'user', isRepo: false };
}

/** `remoteLaunchHostsLoaded`: every remote host, with its Directories (none
 *  yet is still a host: its `+ Directory` adds the first). */
export function remoteLaunchHostsMessage(): {
  type: 'remoteLaunchHostsLoaded';
  hosts: RemoteLaunchHost[];
} {
  return {
    type: 'remoteLaunchHostsLoaded',
    hosts: readConfig().remoteHosts.map((host) => ({
      name: host.name,
      directories: (host.directories ?? []).map(asDirectory),
    })),
  };
}

/** What the Directory messages with `host` need from the server. */
export interface RemoteDirectoryMessageDeps {
  /** To every office: a host's Directories changed. */
  broadcast: (message: Record<string, unknown>) => void;
  /** To the office that asked: an ack, a refusal, its suggestions. */
  reply: (message: Record<string, unknown>) => void;
  run?: RemoteRunner;
}

/**
 * The Directory messages that name a remote host (`host`): the same answers
 * as this machine's (directories.ts), with `remoteLaunchHostsLoaded` as the
 * list that is sent again. Returns false for a message without `host`.
 */
export function handleRemoteDirectoryClientMessage(
  msg: Record<string, unknown>,
  deps: RemoteDirectoryMessageDeps,
): boolean {
  if (typeof msg.host !== 'string') return false;
  const host = msg.host;
  switch (msg.type) {
    case 'saveDirectory': {
      const submitted = typeof msg.path === 'string' ? msg.path : '';
      void saveRemoteDirectory(
        {
          host,
          name: typeof msg.name === 'string' ? msg.name : '',
          path: submitted,
          previousPath: typeof msg.previousPath === 'string' ? msg.previousPath : undefined,
          characters: msg.characters,
          characterOrder: msg.characterOrder,
        },
        deps.run,
      ).then((result) => {
        if (!result.ok) {
          deps.reply({ type: 'directoryRejected', path: submitted, reason: result.reason });
          return;
        }
        deps.broadcast(remoteLaunchHostsMessage());
        deps.reply({ type: 'directorySaved', directory: asDirectory(result.directory), host });
      });
      return true;
    }
    case 'removeDirectory': {
      if (typeof msg.path !== 'string') return true;
      const result = removeRemoteDirectory(host, msg.path);
      if (!result.ok) {
        deps.reply({ type: 'directoryRejected', path: msg.path, reason: result.reason });
        return true;
      }
      deps.broadcast(remoteLaunchHostsMessage());
      return true;
    }
    case 'requestDirectorySuggestions':
      void remoteDirectorySuggestions(host, deps.run).then((paths) =>
        deps.reply({ type: 'directorySuggestions', paths, host }),
      );
      return true;
    default:
      return false;
  }
}
