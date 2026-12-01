/**
 * Files of the other coding CLIs (Codex, Antigravity): is the CLI on this
 * machine (its executable on the PATH or in the usual install folders, for a
 * server started without the user's shell PATH), does a file exist, and the
 * end of a log.
 * A session file is only ever stat-ed, never read.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** Folders under the home that CLIs install into and that a launchd- or
 *  IDE-started server's PATH often lacks (installers' and uv's ~/.local/bin,
 *  a user npm prefix). */
function fallbackDirs(home: string): string[] {
  return [path.join(home, '.local', 'bin'), path.join(home, '.npm-global', 'bin')];
}

function isExecutableFile(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The path of executable `name` on `envPath` or in the usual install
 *  folders under `home`, or null when there is none. */
export function findExecutable(
  name: string,
  envPath: string | undefined = process.env.PATH,
  home: string = os.homedir(),
): string | null {
  const dirs = [...(envPath ?? '').split(path.delimiter).filter(Boolean), ...fallbackDirs(home)];
  const names =
    process.platform === 'win32' ? [name, `${name}.cmd`, `${name}.exe`, `${name}.ps1`] : [name];
  for (const dir of dirs) {
    for (const n of names) {
      const file = path.join(dir, n);
      if (isExecutableFile(file)) return file;
    }
  }
  return null;
}

/** Whether `name` is an executable on `envPath` or in the usual install
 *  folders under `home`. */
export function hasExecutable(
  name: string,
  envPath: string | undefined = process.env.PATH,
  home: string = os.homedir(),
): boolean {
  return findExecutable(name, envPath, home) !== null;
}

/** Whether a file exists, without opening it (a CLI's session file: its
 *  content is a credential and is never read). */
export function fileExists(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The last `maxBytes` of a file as text, without the partial first line a
 *  cut through the middle leaves (the whole file when it is small enough). */
export function readFileTail(file: string, maxBytes: number): string {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    let read = 0;
    while (read < buffer.length) {
      const n = fs.readSync(fd, buffer, read, buffer.length - read, start + read);
      if (n === 0) break;
      read += n;
    }
    const text = buffer.subarray(0, read).toString('utf-8');
    if (start === 0) return text;
    const firstBreak = text.indexOf('\n');
    return firstBreak === -1 ? '' : text.slice(firstBreak + 1);
  } finally {
    fs.closeSync(fd);
  }
}
