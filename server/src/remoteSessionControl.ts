import type { RemoteHost } from './configPersistence.js';
import { SESSION_ID_PATTERN } from './conversations.js';
import { parseAgentsList } from './providers/hook/claude/backgroundSessions.js';
import { REMOTE_SERVICE_NAME_PREFIX } from './providers/hook/claude/constants.js';
import { backgroundIdOf } from './providers/hook/claude/remoteListing.js';
import { LOGIN_SHELL_ON_STDIN, type RemoteRunner, runOnHost } from './terminal/remoteLaunch.js';

/**
 * A remote host's sessions handled as the laptop's are (MOS-1170): stopping
 * one that runs in the host's background service (the card's skull,
 * `claude stop <id>`), and marking one done or not. Everything runs on the
 * host over ssh, through its login shell (the CLI lives under its home).
 *
 * The office never writes a host's session-marks.json itself: it runs the
 * host's own copy of the agent-grid's session-marks.py, the one writer of
 * that contract, installed there by the agent-grid installer.
 */

/** How long a `claude stop`, a marks write or an agents list may take. */
export const REMOTE_CONTROL_TIMEOUT_MS = 20_000;

/** The marker the control scripts print with their command's exit status. */
const EXIT_MARK = 'pixel-agents-exit=';
/** Printed instead when the host has no session-marks.py. */
const MISSING_MARK = 'pixel-agents-missing=';

/** The host's session-marks.py, as feature-flow finds it on a host. */
const SESSION_MARKS_SCRIPT = '"${AGENT_GRID_HOME:-$HOME/.config/agent-grid}/bin/session-marks.py"';

/** A command's output with its exit status, as the control scripts print
 *  them (`<output>\npixel-agents-exit=<n>`); null when the marker is missing
 *  (ssh failed, the host never ran it). */
export function parseControlOutput(stdout: string): { code: number; output: string } | null {
  const lines = stdout.trimEnd().split('\n');
  const last = lines.at(-1) ?? '';
  if (!last.startsWith(EXIT_MARK)) return null;
  const code = Number(last.slice(EXIT_MARK.length));
  if (!Number.isInteger(code)) return null;
  return { code, output: lines.slice(0, -1).join('\n').trim() };
}

/** `claude stop <id>` on the host, with its exit status printed (a failed stop
 *  still ends the ssh with 0, so its reason reaches the office). */
export function remoteStopScript(backgroundId: string): string {
  if (!backgroundIdOf(backgroundId)) {
    throw new Error(`Not a background session id: ${JSON.stringify(backgroundId)}`);
  }
  return `claude stop ${backgroundId} 2>&1\nprintf '${EXIT_MARK}%s\\n' "$?"\n`;
}

/** The host's session-marks.py `mark <id> --by office` or `unmark <id>`,
 *  never touching kitty (`--no-title`), with its exit status printed; a host
 *  without the script says so. */
export function remoteMarkScript(sessionId: string, done: boolean): string {
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new Error(`Not a session id: ${JSON.stringify(sessionId)}`);
  }
  const command = done
    ? `mark ${sessionId} --by office --no-title`
    : `unmark ${sessionId} --no-title`;
  return [
    `f=${SESSION_MARKS_SCRIPT}`,
    `if [ ! -f "$f" ]; then printf '${MISSING_MARK}%s\\n' "$f"; exit 0; fi`,
    `python3 "$f" ${command} 2>&1`,
    `printf '${EXIT_MARK}%s\\n' "$?"`,
    '',
  ].join('\n');
}

/** The background job running `sessionId` on the host, asked anew: its short
 *  id and name. Undefined when the host's CLI does not list it as background
 *  (an interactive process, a stopped job), null when the host did not answer. */
export async function remoteBackgroundJob(
  host: RemoteHost,
  sessionId: string,
  run: RemoteRunner = runOnHost,
): Promise<{ backgroundId: string; name?: string } | undefined | null> {
  const listed = await run(
    host,
    LOGIN_SHELL_ON_STDIN,
    'claude agents --json\n',
    REMOTE_CONTROL_TIMEOUT_MS,
  );
  if (listed === null) return null;
  const job = parseAgentsList(listed).find(
    (s) => s.kind === 'background' && s.sessionId === sessionId,
  );
  const backgroundId = backgroundIdOf(job?.backgroundId);
  if (!job || !backgroundId) return undefined;
  return { backgroundId, ...(job.name ? { name: job.name } : {}) };
}

/**
 * Stop `sessionId`'s background job on `host` (the card's skull): only a job
 * the host's CLI lists as background right now, never a service (`svc-`).
 * Resolves null when stopped, else the reason it was not.
 */
export async function stopRemoteSession(
  host: RemoteHost,
  sessionId: string,
  run: RemoteRunner = runOnHost,
): Promise<string | null> {
  const job = await remoteBackgroundJob(host, sessionId, run);
  if (job === null) return `${host.name} did not answer`;
  if (!job) return 'Its session does not run in the background';
  if (job.name?.startsWith(REMOTE_SERVICE_NAME_PREFIX)) {
    return 'A service is not stopped from the office';
  }
  const out = await run(
    host,
    LOGIN_SHELL_ON_STDIN,
    remoteStopScript(job.backgroundId),
    REMOTE_CONTROL_TIMEOUT_MS,
  );
  const result = out === null ? null : parseControlOutput(out);
  if (!result) return `${host.name} did not answer`;
  if (result.code !== 0) {
    return result.output.split('\n', 1)[0] || `claude stop failed (${result.code})`;
  }
  console.log(
    `[Pixel Agents] Remote: stopped background session ${job.backgroundId} on ${host.name}`,
  );
  return null;
}

/**
 * Mark `sessionId` done on `host`, or take its mark off, with the host's
 * session-marks.py. Resolves null when written, else the reason it was not
 * (the host has no script, no transcript for the session, no answer).
 */
export async function setRemoteSessionMark(
  host: RemoteHost,
  sessionId: string,
  done: boolean,
  run: RemoteRunner = runOnHost,
): Promise<string | null> {
  const out = await run(
    host,
    LOGIN_SHELL_ON_STDIN,
    remoteMarkScript(sessionId, done),
    REMOTE_CONTROL_TIMEOUT_MS,
  );
  if (out === null) return `${host.name} did not answer`;
  const missing = out.split('\n').find((line) => line.startsWith(MISSING_MARK));
  if (missing) return `${host.name} has no ${missing.slice(MISSING_MARK.length)}`;
  const result = parseControlOutput(out);
  if (!result) return `${host.name} did not answer`;
  if (result.code !== 0) {
    return result.output.split('\n', 1)[0] || `session-marks.py failed (${result.code})`;
  }
  return null;
}
