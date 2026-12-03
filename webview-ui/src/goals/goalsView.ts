/**
 * The goals panel's words and numbers, pure (Node-tested): what each bar prints, the week
 * line and the age warning. The panel itself is GoalsPanel.tsx.
 */

import type { GoalKeyResult, GoalObjective, GoalsWeek } from '../../../core/src/messages.js';
import { GOALS_STALE_MS } from '../constants.js';
import { timeAgo } from '../conversations/timeAgo.js';

/** What a bar prints inside: "40%", or "--" with no number yet. */
export function progressText(progress: number | undefined): string {
  return progress === undefined ? '--' : `${Math.round(progress * 100)}%`;
}

/** A bar's fill, 0..1 (none with no number yet). */
export function progressFill(progress: number | undefined): number {
  return progress === undefined ? 0 : Math.min(1, Math.max(0, progress));
}

/** A number as the pixel font draws it: whole, or one decimal. */
function numberText(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '');
}

/** A key result's numbers with its unit: "5 / 10 leads", "5 leads", "/ 10 leads", or none. */
function keyResultNumbers(kr: GoalKeyResult): string | undefined {
  const unit = kr.unit ? ` ${kr.unit}` : '';
  if (kr.current !== undefined && kr.target !== undefined) {
    return `${numberText(kr.current)} / ${numberText(kr.target)}${unit}`;
  }
  if (kr.current !== undefined) return `${numberText(kr.current)}${unit}`;
  if (kr.target !== undefined) return `/ ${numberText(kr.target)}${unit}`;
  return undefined;
}

/**
 * What a key result's bar prints inside: the writer's own words when it gave some
 * (`currentText`: "no", "pending"; the goals skill writes them only where a number would
 * not say it), else its numbers and share, "1 / 5 · 20%" ("240 / 250 € · 96%"); the share
 * alone with no numbers, "--" with nothing at all.
 */
export function keyResultBarText(kr: GoalKeyResult): string {
  if (kr.currentText) return kr.currentText;
  const share = kr.progress === undefined ? '' : progressText(kr.progress);
  const numbers = keyResultNumbers(kr);
  if (numbers) return share ? `${numbers} · ${share}` : numbers;
  return share || '--';
}

/** What an objective's bar shows with no number: its `currentText`, else "--". */
export function objectiveBarText(objective: GoalObjective): string {
  if (objective.progress === undefined && objective.currentText) return objective.currentText;
  return progressText(objective.progress);
}

/** The week line under the title: "Week of Dec 1 · 3 / 7". */
export function weekText(week: GoalsWeek): string {
  if (week.done === undefined || week.total === undefined) return week.label;
  return `${week.label} · ${numberText(week.done)} / ${numberText(week.total)}`;
}

/** The age of the numbers once it matters ("5h", "2d"): past GOALS_STALE_MS, else
 *  nothing. An unreadable date says nothing either (the server checked it parses). */
export function staleAge(updatedAt: string, now: number): string | undefined {
  const at = Date.parse(updatedAt);
  if (Number.isNaN(at) || now - at < GOALS_STALE_MS) return undefined;
  return timeAgo(at, now);
}

/** The panel's accessible summary of one objective: "Acquisition: 40%". */
export function objectiveLabel(objective: GoalObjective): string {
  return `${objective.title}: ${objectiveBarText(objective)}`;
}
