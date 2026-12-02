/**
 * The goals panel's data: ~/.pixel-agents/goals.json, written by another tool (the
 * toolkit's goals skill, from Linear) and only read by the office.
 *
 * The file, version 1:
 *
 *   { version: 1, title, updatedAt (ISO 8601), objectives: [...],
 *     period?: { label, start?, end? }, source?: { label?, url }, week?: { label, done?,
 *     total?, url? } }
 *   objective: { id, title, lever?, progress?, currentText?, keyResults?: [...] }
 *   key result: { id, title, progress?, current?, target?, unit?, currentText? }
 *
 * `progress` is 0..1, or null (or absent) while there is no number yet. Unknown fields are
 * ignored. Pure data and validation, safe on both sides of the wire.
 */

import { isRecord } from './isRecord.js';
import type {
  GoalKeyResult,
  GoalObjective,
  Goals,
  GoalsPeriod,
  GoalsSource,
  GoalsWeek,
} from './messages.js';

export type { Goals };

/** The only goals.json version this office reads. */
export const GOALS_FILE_VERSION = 1;
/** Bounds, so a runaway file can't flood the panel. */
export const MAX_GOAL_OBJECTIVES = 20;
export const MAX_GOAL_KEY_RESULTS = 20;
const MAX_TEXT_CHARS = 300;
const MAX_URL_CHARS = 2048;

/** Why a file was refused, for the server's log line. */
export class GoalsFileError extends Error {}

function fail(reason: string): never {
  throw new GoalsFileError(reason);
}

/** A required, non-empty string (trimmed, capped). */
function requiredText(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(`${where} must be a non-empty string`);
  return value.trim().slice(0, MAX_TEXT_CHARS);
}

/** An optional string: anything but a non-empty string is left out. */
function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== ''
    ? value.trim().slice(0, MAX_TEXT_CHARS)
    : undefined;
}

/** An optional finite number: anything else is left out. */
function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** An http(s) link, or nothing: the panel opens it, so no other scheme gets through. */
function safeLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_URL_CHARS) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** `progress`: a number clamped to 0..1, absent for null or missing; any other type refuses
 *  the file (a writer that sends "40%" should hear about it, not show an empty bar). */
function progressOf(value: unknown, where: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`${where}.progress must be a number between 0 and 1, or null`);
  }
  return Math.min(1, Math.max(0, value));
}

/** Copy the defined entries only, so the wire never carries `undefined`. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function parseKeyResult(value: unknown, where: string): GoalKeyResult {
  if (!isRecord(value)) fail(`${where} must be an object`);
  return defined({
    id: requiredText(value.id, `${where}.id`),
    title: requiredText(value.title, `${where}.title`),
    progress: progressOf(value.progress, where),
    current: optionalNumber(value.current),
    target: optionalNumber(value.target),
    unit: optionalText(value.unit),
    currentText: optionalText(value.currentText),
  });
}

function parseObjective(value: unknown, where: string): GoalObjective {
  if (!isRecord(value)) fail(`${where} must be an object`);
  let keyResults: GoalKeyResult[] | undefined;
  if (value.keyResults !== undefined && value.keyResults !== null) {
    if (!Array.isArray(value.keyResults)) fail(`${where}.keyResults must be an array`);
    keyResults = value.keyResults
      .slice(0, MAX_GOAL_KEY_RESULTS)
      .map((kr, i) => parseKeyResult(kr, `${where}.keyResults[${i}]`));
  }
  return defined({
    id: requiredText(value.id, `${where}.id`),
    title: requiredText(value.title, `${where}.title`),
    lever: optionalText(value.lever),
    progress: progressOf(value.progress, where),
    currentText: optionalText(value.currentText),
    keyResults,
  });
}

function parsePeriod(value: unknown): GoalsPeriod | undefined {
  if (!isRecord(value)) return undefined;
  const label = optionalText(value.label);
  if (!label) return undefined;
  return defined({ label, start: optionalText(value.start), end: optionalText(value.end) });
}

function parseSource(value: unknown): GoalsSource | undefined {
  if (!isRecord(value)) return undefined;
  const url = safeLink(value.url);
  if (!url) return undefined;
  return defined({ label: optionalText(value.label), url });
}

function parseWeek(value: unknown): GoalsWeek | undefined {
  if (!isRecord(value)) return undefined;
  const label = optionalText(value.label);
  if (!label) return undefined;
  return defined({
    label,
    done: optionalNumber(value.done),
    total: optionalNumber(value.total),
    url: safeLink(value.url),
  });
}

/**
 * goals.json's content as the panel shows it, or a GoalsFileError saying why the file is
 * refused. Required: `version` 1, `title`, `updatedAt` (a date), `objectives` (an array),
 * and every objective's and key result's `id` and `title`. An optional field of the wrong
 * type is left out; unknown fields are dropped.
 */
export function parseGoalsOrThrow(value: unknown): Goals {
  if (!isRecord(value)) fail('the file must hold a JSON object');
  if (value.version !== GOALS_FILE_VERSION) {
    fail(`version must be ${GOALS_FILE_VERSION} (found ${JSON.stringify(value.version)})`);
  }
  const title = requiredText(value.title, 'title');
  if (typeof value.updatedAt !== 'string' || Number.isNaN(Date.parse(value.updatedAt))) {
    fail('updatedAt must be an ISO 8601 date-time');
  }
  if (!Array.isArray(value.objectives)) fail('objectives must be an array');
  const objectives = value.objectives
    .slice(0, MAX_GOAL_OBJECTIVES)
    .map((objective, i) => parseObjective(objective, `objectives[${i}]`));
  return defined({
    title,
    period: parsePeriod(value.period),
    source: parseSource(value.source),
    updatedAt: value.updatedAt,
    week: parseWeek(value.week),
    objectives,
  });
}
