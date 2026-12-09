import { spawn } from 'child_process';

import type { RemoteHost } from '../configPersistence.js';
import { REMOTE_SSH_CONNECT_TIMEOUT_S } from '../constants.js';
import { SESSION_ID_PATTERN } from '../conversations.js';
import { parseAgentsList } from '../providers/hook/claude/backgroundSessions.js';
import {
  CLAUDE_BACKGROUND_LOOKUP_ATTEMPTS,
  CLAUDE_BACKGROUND_LOOKUP_INTERVAL_MS,
  REMOTE_SERVICE_NAME_PREFIX,
} from '../providers/hook/claude/constants.js';
import { backgroundIdOf, type RemoteSession } from '../providers/hook/claude/remoteListing.js';
import { shellQuote } from '../remoteHosts.js';

/**
 * A new session on a remote host, started from the office's + (MOS-1043): in
 * the host's background service, as the laptop's are (`claude --bg`), then
 * attached to over ssh (`claude attach`, remoteAttachArgs).
 *
 * The CLI starts that service itself when none runs, as a child of the
 * command that asked. Over ssh that child dies with the ssh session (checked
 * on casita, CLI 2.1.333: once ssh logged out the service and its session
 * were gone), so the start runs under `systemd-run --user --scope`, which
 * moves it out of the ssh session; a host without systemd gets a plain start.
 */

/** How long the start's ssh may take: the CLI starts its service and a worker. */
export const REMOTE_START_TIMEOUT_MS = 45_000;

/** The start script's marker lines, before the CLI's own output. */
const CWD_MARK = 'pixel-agents-cwd=';
const CONFIG_MARK = 'pixel-agents-config=';

/** `directory` as the remote shell's `cd` argument: quoted, with `~` read as
 *  the remote home (a quoted `~` is not expanded). */
export function remoteDirectoryWord(directory: string): string {
  if (directory === '~') return '"$HOME"';
  if (directory.startsWith('~/')) return `"$HOME"/${shellQuote(directory.slice(2))}`;
  return shellQuote(directory);
}

/** `--agent <name>`, refusing a name the remote CLI could read as an option. */
function agentWords(agent: string | undefined): string {
  if (agent === undefined) return '';
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/.test(agent)) {
    throw new Error(`Not an agent name: ${JSON.stringify(agent)}`);
  }
  return ` --agent ${shellQuote(agent)}`;
}

/** `--name <name>` (a standing role's, MOS-1103), refusing a name the remote
 *  CLI could read as an option or the shell could split. */
function nameWords(name: string | undefined): string {
  if (name === undefined) return '';
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/.test(name)) {
    throw new Error(`Not a session name: ${JSON.stringify(name)}`);
  }
  // A service's name: the office never starts one (its supervisor does).
  if (name.startsWith(REMOTE_SERVICE_NAME_PREFIX)) {
    throw new Error(`Not a name the office starts: ${JSON.stringify(name)}`);
  }
  return ` --name ${shellQuote(name)}`;
}

/** `--resume <id>`, refusing anything but a session UUID. */
function resumeWords(sessionId: string): string {
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new Error(`Not a session id: ${JSON.stringify(sessionId)}`);
  }
  return ` --resume ${sessionId}`;
}

/**
 * The POSIX shell script the host's login shell runs (on stdin) to start the
 * session: into the folder (or fail), say where it is and where the CLI keeps
 * its transcripts, then `claude --bg [--agent <agent>] [--name <name>]` out of
 * the ssh session. With `resume`, a past session instead: `claude --bg
 * --resume <id>` and no other flag (any flag makes the CLI start a copy of a
 * session that ran in the background before, as on the laptop).
 */
export function remoteStartScript(
  directory: string,
  agent?: string,
  name?: string,
  resume?: string,
): string {
  const claude =
    resume !== undefined
      ? `claude --bg${resumeWords(resume)}`
      : `claude --bg${agentWords(agent)}${nameWords(name)}`;
  return [
    `cd ${remoteDirectoryWord(directory)} || exit 3`,
    `printf '${CWD_MARK}%s\\n' "$(pwd -P)"`,
    `printf '${CONFIG_MARK}%s\\n' "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"`,
    'if command -v systemd-run >/dev/null 2>&1; then',
    `  systemd-run --user --scope --quiet -- ${claude} 2>&1`,
    'else',
    `  ${claude} 2>&1`,
    'fi',
    '',
  ].join('\n');
}

/** What the start printed: where the session runs, where its transcripts go
 *  and its short id; null when the CLI printed no id (it refused). */
export function parseRemoteStart(
  stdout: string,
): { cwd: string; configDir: string; backgroundId: string } | null {
  const line = (mark: string) =>
    stdout
      .split('\n')
      .find((l) => l.startsWith(mark))
      ?.slice(mark.length)
      .trim();
  const cwd = line(CWD_MARK);
  const configDir = line(CONFIG_MARK);
  const backgroundId = backgroundIdOf(/backgrounded\s*·\s*([0-9a-f]{8})/.exec(stdout)?.[1]);
  if (!cwd || !configDir || !backgroundId) return null;
  return { cwd, configDir, backgroundId };
}

/** Where the host's CLI writes a session's transcript: the projects folder
 *  named after its working directory, non-alphanumerics as `-`. */
export function remoteTranscriptPath(configDir: string, cwd: string, sessionId: string): string {
  return `${configDir}/projects/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}/${sessionId}.jsonl`;
}

/** Run a command on the host over ssh, never asking for anything: its stdout,
 *  or null when ssh or the command failed or took too long. */
export type RemoteRunner = (
  host: RemoteHost,
  command: string,
  stdin: string,
  timeoutMs: number,
) => Promise<string | null>;

export const runOnHost: RemoteRunner = (host, command, stdin, timeoutMs) =>
  new Promise((resolve) => {
    const child = spawn(
      'ssh',
      [
        '-o',
        'BatchMode=yes',
        '-o',
        `ConnectTimeout=${REMOTE_SSH_CONNECT_TIMEOUT_S}`,
        host.ssh,
        command,
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => (out += chunk));
    child.stderr.on('data', (chunk: string) => (err += chunk));
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        console.warn(
          `[Pixel Agents] Remote: ${host.name} answered ${code}: ${(err || out).trim().split('\n')[0] ?? ''}`,
        );
      }
      resolve(code === 0 ? out : null);
    });
    child.stdin.on('error', () => {
      /* ssh gone before reading: its exit says so */
    });
    child.stdin.end(stdin);
  });

/** The host's login shell, reading a script on stdin (it puts the CLI, under
 *  the remote home, on the PATH: remoteResumeCommand says why that matters). */
export const LOGIN_SHELL_ON_STDIN = 'exec "${SHELL:-/bin/sh}" -l -s';

/**
 * Start a new session on `host` in `directory` (one of its configured
 * folders), as `agent` and named `name` when given, and find its session
 * id. Resolves the session as the office opens remote ones, or null when the
 * host refused or never listed it.
 */
export async function startRemoteSession(
  host: RemoteHost,
  directory: string,
  agent: string | undefined,
  name: string | undefined,
  run: RemoteRunner = runOnHost,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<RemoteSession | null> {
  const started = await startInBackground(
    host,
    directory,
    remoteStartScript(directory, agent, name),
    run,
    sleep,
  );
  if (!started) return null;
  if (/no agent named/.test(started.out)) {
    console.warn(
      `[Pixel Agents] Remote: ${host.name} has no agent ${agent}; the session runs without one`,
    );
  }
  return {
    sessionId: started.sessionId,
    transcript: remoteTranscriptPath(started.configDir, started.cwd, started.sessionId),
    cwd: started.cwd,
    updatedAt: Date.now(),
    title: '',
    labelLines: [],
    live: { status: started.status },
    background: started.backgroundId,
  };
}

/**
 * Resume a past session of `host` (one nothing runs there) in the host's
 * background service, where it started (`claude --bg --resume <id>`), as the
 * laptop resumes one (MOS-1143): it then outlives the office and every
 * terminal on it. Resolves the session to attach to, or null when the host
 * refused (an older CLI, a folder not trusted) or listed it under another id
 * (the caller then resumes it as before, in tmux).
 */
export async function resumeRemoteSession(
  host: RemoteHost,
  session: RemoteSession,
  run: RemoteRunner = runOnHost,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<RemoteSession | null> {
  if (session.service) return null;
  const started = await startInBackground(
    host,
    session.cwd,
    remoteStartScript(session.cwd, undefined, undefined, session.sessionId),
    run,
    sleep,
  );
  if (!started) return null;
  if (started.sessionId !== session.sessionId) {
    console.warn(
      `[Pixel Agents] Remote: ${host.name} resumed ${session.sessionId.slice(0, 8)} as ${started.sessionId.slice(0, 8)}; not opening the copy`,
    );
    return null;
  }
  return {
    ...session,
    live: { ...session.live, status: started.status },
    background: started.backgroundId,
  };
}

/** Run a start script and find the job it printed in the host's
 *  `claude agents --json` (asked again a few times: it may not be listed
 *  yet). Null when the host refused or never listed it. */
async function startInBackground(
  host: RemoteHost,
  directory: string,
  script: string,
  run: RemoteRunner,
  sleep: (ms: number) => Promise<void>,
): Promise<{
  out: string;
  cwd: string;
  configDir: string;
  backgroundId: string;
  sessionId: string;
  status: string;
} | null> {
  const out = await run(host, LOGIN_SHELL_ON_STDIN, script, REMOTE_START_TIMEOUT_MS);
  const started = out === null ? null : parseRemoteStart(out);
  if (!out || !started) {
    console.warn(
      `[Pixel Agents] Remote: ${host.name} did not start a session in ${directory}: ${(out ?? '').trim().split('\n').pop() ?? ''}`,
    );
    return null;
  }
  for (let attempt = 0; attempt < CLAUDE_BACKGROUND_LOOKUP_ATTEMPTS; attempt++) {
    const listed = await run(host, LOGIN_SHELL_ON_STDIN, 'claude agents --json\n', 15_000);
    const found = parseAgentsList(listed ?? '').find(
      (s) => s.kind === 'background' && s.backgroundId === started.backgroundId,
    );
    if (found) {
      return { ...started, out, sessionId: found.sessionId, status: found.status ?? 'idle' };
    }
    await sleep(CLAUDE_BACKGROUND_LOOKUP_INTERVAL_MS);
  }
  console.warn(
    `[Pixel Agents] Remote: ${host.name} started ${started.backgroundId} but never listed it`,
  );
  return null;
}
