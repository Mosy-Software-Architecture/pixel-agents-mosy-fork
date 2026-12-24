import * as fs from 'fs';
import * as path from 'path';

import { isRecord } from '../../../../../core/src/isRecord.js';
import {
  CLAUDE_PRINT_ENTRYPOINT,
  CLAUDE_REGISTRY_DERIVED_NAME,
  ENTRYPOINT_SCAN_MAX_BYTES,
} from './constants.js';
import { sessionInfo } from './conversationTitle.js';
import { linesFromEnd } from './linesFromEnd.js';
import { claudeSessionsDir } from './liveSessions.js';

/**
 * Whether a session is an unnamed `claude -p` run: a review, a plugin's test,
 * any run another session or a script starts and forgets. The office adopts
 * none of them (MOS-1381).
 *
 * The transcript decides: its newest `entrypoint` is `sdk-cli` (the newest, so
 * a run the user resumed in a terminal counts as that terminal's session), and
 * no `custom-title` names it. `claude -p --name X` writes that record first
 * thing. While the transcript has no entrypoint yet, the registry entry of the
 * running process answers; a name Claude Code derived from the folder there
 * (`nameSource: "derived"`) is nobody's name.
 */
export function isUnnamedRun(
  transcriptPath: string,
  sessionsDir: string = claudeSessionsDir(),
): boolean {
  const entrypoint = newestEntrypoint(transcriptPath);
  if (entrypoint !== undefined && entrypoint !== CLAUDE_PRINT_ENTRYPOINT) return false;
  if (sessionInfo(transcriptPath).titleIsUsers) return false;
  if (entrypoint !== undefined) return true;
  return registeredAsUnnamedRun(path.basename(transcriptPath, '.jsonl'), sessionsDir);
}

function newestEntrypoint(transcriptPath: string): string | undefined {
  for (const line of linesFromEnd(transcriptPath, ENTRYPOINT_SCAN_MAX_BYTES)) {
    if (!line.includes('"entrypoint"')) continue;
    const record = parse(line);
    if (typeof record?.entrypoint === 'string') return record.entrypoint;
  }
  return undefined;
}

function registeredAsUnnamedRun(sessionId: string, sessionsDir: string): boolean {
  let names: string[];
  try {
    names = fs.readdirSync(sessionsDir);
  } catch {
    return false;
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    let entry: Record<string, unknown> | null;
    try {
      entry = parse(fs.readFileSync(path.join(sessionsDir, name), 'utf-8'));
    } catch {
      continue; // Its process just ended.
    }
    if (entry?.sessionId !== sessionId) continue;
    return (
      entry.entrypoint === CLAUDE_PRINT_ENTRYPOINT &&
      (!entry.name || entry.nameSource === CLAUDE_REGISTRY_DERIVED_NAME)
    );
  }
  return false;
}

function parse(json: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(json);
    return isRecord(value) ? value : null;
  } catch {
    return null; // Cut by a window's edge, or caught mid-write.
  }
}
