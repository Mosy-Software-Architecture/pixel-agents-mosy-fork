import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { type Goals, GoalsFileError, parseGoalsOrThrow } from '../../core/src/goals.js';
import type { GoalsLoaded } from '../../core/src/messages.js';
import { GOALS_FILE_NAME, PIXEL_AGENTS_DIR } from './constants.js';
import { type JsonFileWatcher, watchJsonFile } from './jsonFileWatcher.js';

/**
 * ~/.pixel-agents/goals.json: the objectives the goals panel shows (MOS-1065). Another tool
 * writes it (the toolkit's goals skill, from Linear); the office only reads it, so there is
 * no save path. Absent = no panel. One that doesn't parse or validate = no panel either,
 * and a warning in the log saying why, so whoever writes it can tell.
 *
 * The file is read at most once per change: the watcher keeps the last answer, and the
 * handshake of every privileged office sends it.
 */

let cache: { filePath: string; goals: Goals | null } | null = null;

export function goalsFilePath(): string {
  return path.join(os.homedir(), PIXEL_AGENTS_DIR, GOALS_FILE_NAME);
}

/** Validate a goals.json value; null (and a warning) when it is refused. */
function goalsFrom(value: unknown): Goals | null {
  try {
    return parseGoalsOrThrow(value);
  } catch (err) {
    if (!(err instanceof GoalsFileError)) throw err;
    console.warn(`[Pixel Agents] Ignoring invalid ${GOALS_FILE_NAME}: ${err.message}`);
    return null;
  }
}

function readGoalsFile(filePath: string): Goals | null {
  if (!fs.existsSync(filePath)) return null;
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch (err) {
    console.warn(
      `[Pixel Agents] Ignoring unreadable ${GOALS_FILE_NAME}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
  return goalsFrom(value);
}

/** The goals on disk (validated), or null for no panel. Read once per path, then cached. */
export function getGoals(): Goals | null {
  const filePath = goalsFilePath();
  if (cache?.filePath !== filePath) cache = { filePath, goals: readGoalsFile(filePath) };
  return cache.goals;
}

/** The `goalsLoaded` message: the goals, or none (no panel). */
export function goalsLoadedMessage(goals: Goals | null = getGoals()): GoalsLoaded {
  return { type: 'goalsLoaded', ...(goals && { goals }) };
}

/**
 * Follow goals.json: every change (written, replaced by rename, removed, made invalid) is
 * read again and handed to `broadcast` as the whole state. Dispose on shutdown.
 */
export function watchGoals(broadcast: (message: GoalsLoaded) => void): JsonFileWatcher {
  const filePath = goalsFilePath();
  getGoals(); // the baseline the watcher compares against
  const update = (goals: Goals | null) => {
    cache = { filePath, goals };
    broadcast(goalsLoadedMessage(goals));
  };
  return watchJsonFile(filePath, 'goals', (value) => update(goalsFrom(value)), undefined, {
    onRemoved: () => update(null),
    onUnparseable: (err) => {
      console.warn(
        `[Pixel Agents] Ignoring unreadable ${GOALS_FILE_NAME}: ${err instanceof Error ? err.message : String(err)}`,
      );
      update(null);
    },
  });
}
