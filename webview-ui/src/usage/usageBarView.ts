/**
 * What the usage bars show, from the last `usageLimits` the server sent. Pure
 * (no DOM, no clock of its own), so the rules are Node-tested.
 *
 * Reports only arrive while a Claude Code session is open, so the numbers can
 * be old. Two things stay true anyway: a window past its reset time has reset
 * (full bar, whatever was last reported), and the age of the numbers is shown.
 */

import type {
  CliUsageEntry,
  UsageLimits,
  UsagePlanWindow,
  UsageWindow,
} from '../../../core/src/messages.js';
import { MONTHS } from '../components/ui/pixelFont.js';
import {
  USAGE_BAR_LOW_FRACTION,
  USAGE_BAR_WARN_FRACTION,
  USAGE_HEART_MAX_BPM,
} from '../constants.js';
import { type WeekPace, weekPace } from './weekPace.js';

/** How full a bar reads, which colour band it is in, and what it says. */
export interface UsageBarView {
  /** Share of the window LEFT, 0-1. Null when nothing is known. */
  remaining: number | null;
  level: 'ok' | 'warn' | 'low' | 'unknown';
  /** Shown beside the bar: "73%", or "--" when nothing is known. */
  percent: string;
  /** Shown on hover: "resets in 2h 14m", or why there is no time (empty
   *  when `detail` already says it). */
  reset: string;
  /** Shown on hover before the reset time and as the bar's tooltip: what else
   *  is known ("22% of the weekly budget used, 50% allowed"), or why the bar
   *  is empty. */
  detail?: string;
}

/** The share left of a window `usedPercentage` full, and its colour band. */
function shareLeft(usedPercentage: number): Pick<UsageBarView, 'remaining' | 'level' | 'percent'> {
  const remaining = Math.min(1, Math.max(0, (100 - usedPercentage) / 100));
  const level =
    remaining <= USAGE_BAR_LOW_FRACTION
      ? 'low'
      : remaining <= USAGE_BAR_WARN_FRACTION
        ? 'warn'
        : 'ok';
  return { remaining, level, percent: `${Math.round(remaining * 100)}%` };
}

/** One bar's view of a window at `nowMs`. */
export function usageBarView(window: UsageWindow | undefined, nowMs: number): UsageBarView {
  if (!window) return { remaining: null, level: 'unknown', percent: '--', reset: 'no data yet' };
  const resetAtMs = window.resetsAt * 1000;
  if (resetAtMs <= nowMs) {
    return { remaining: 1, level: 'ok', percent: '100%', reset: 'reset since the last report' };
  }
  return {
    ...shareLeft(window.usedPercentage),
    reset: `resets in ${formatDuration(resetAtMs - nowMs)}`,
  };
}

/** A bar's view of an endpoint window at `nowMs`. */
function planWindowView(window: UsagePlanWindow, nowMs: number): UsageBarView {
  const { usedPercentage, resetsAt, usedPercentOfWeekly, allowancePercentOfWeekly } = window;
  const view =
    resetsAt !== undefined
      ? usageBarView({ usedPercentage, resetsAt }, nowMs)
      : { ...shareLeft(usedPercentage), reset: 'no reset time' };
  const notes = [
    usedPercentOfWeekly !== undefined && allowancePercentOfWeekly !== undefined
      ? `${Math.round(usedPercentOfWeekly)}% of the weekly budget used, ${Math.round(allowancePercentOfWeekly)}% allowed`
      : undefined,
    window.group === 'overage' ? `${Math.round(usedPercentage)}% of extra usage spent` : undefined,
    window.locked ? 'locked' : undefined,
  ].filter((note): note is string => note !== undefined);
  return notes.length > 0 ? { ...view, detail: notes.join(', ') } : view;
}

/** One bar to draw: the weekly or 5-hour one (beside the heart), or an extra
 *  one under them (a model's share of the weekly budget, extra usage). */
export interface UsageBarSpec {
  key: string;
  /** Its name: before its reset time on hover, and left of an extra bar. */
  name: string;
  kind: 'weekly' | 'fiveHour' | 'extra';
  view: UsageBarView;
  /** The weekly bar and a model's share of it: the days and the pace marker
   *  (weekPace.ts). Absent for the 5-hour and extra-usage bars, and once the
   *  window has reset. */
  pace?: WeekPace;
  /** Another CLI's bar: when its numbers were recorded, said on hover
   *  ("read 14:20, 2h ago"). */
  readAt?: string;
  /** Another CLI's bar: what else it says, or why there is no number (the
   *  bar's tooltip). */
  note?: string;
}

/** The pace of a weekly or scoped window, with its recorded days. */
function paceOf(
  window: { usedPercentage: number; resetsAt?: number } | undefined,
  daily: UsagePlanWindow | undefined,
  nowMs: number,
): WeekPace | undefined {
  if (window?.resetsAt === undefined) return undefined;
  const history =
    daily?.daily && daily.resetsAt !== undefined
      ? { history: daily.daily, resetsAt: daily.resetsAt }
      : undefined;
  return (
    weekPace(
      { usedPercentage: window.usedPercentage, resetsAt: window.resetsAt },
      nowMs,
      history,
    ) ?? undefined
  );
}

/**
 * The bars to draw, only for the windows the account reports: the weekly bar,
 * the 5-hour bar (none on a plan without that window), then one per scoped or
 * extra-usage window the usage endpoint listed, in its order. The weekly and
 * 5-hour numbers are the freshest of both sources (`sevenDay`/`fiveHour`).
 * The weekly bar and each model's share carry their pace (days and marker).
 * With nothing known yet at all, an empty weekly bar ("--") stands in.
 */
export function usageBarSpecs(limits: UsageLimits | undefined, nowMs: number): UsageBarSpec[] {
  const windows = limits?.windows;
  const listed = (group: UsagePlanWindow['group']) => windows?.find((w) => w.group === group);
  const main = (reported: UsageWindow | undefined, listedWindow: UsagePlanWindow | undefined) =>
    reported || !listedWindow ? usageBarView(reported, nowMs) : planWindowView(listedWindow, nowMs);

  const bars: UsageBarSpec[] = [];
  const weekly = listed('weekly');
  const session = listed('session');
  const nothingKnown = !limits?.sevenDay && !limits?.fiveHour && !windows;
  if (limits?.sevenDay || weekly || nothingKnown) {
    const pace = paceOf(limits?.sevenDay ?? weekly, weekly, nowMs);
    bars.push({
      key: 'weekly',
      name: 'Weekly',
      kind: 'weekly',
      view: main(limits?.sevenDay, weekly),
      ...(pace ? { pace } : {}),
    });
  }
  if (limits?.fiveHour || session) {
    bars.push({
      key: 'fiveHour',
      name: '5-hour',
      kind: 'fiveHour',
      view: main(limits?.fiveHour, session),
    });
  }
  for (const w of windows ?? []) {
    if (w.group !== 'scoped' && w.group !== 'overage') continue;
    const pace = w.group === 'scoped' ? paceOf(w, w, nowMs) : undefined;
    bars.push({
      key: w.key,
      name: w.label,
      kind: 'extra',
      view: planWindowView(w, nowMs),
      ...(pace ? { pace } : {}),
    });
  }
  return bars;
}

/** Seconds per heartbeat for a share left: the pace is proportional to it
 *  (a full plan beats at USAGE_HEART_MAX_BPM), and an empty or unknown plan
 *  has no beat at all (null). */
export function heartBeatPeriodSec(remaining: number | null): number | null {
  if (remaining === null || remaining <= 0) return null;
  return 60 / (USAGE_HEART_MAX_BPM * remaining);
}

/** "3d 4h", "2h 14m", "9m", "<1m" — the two largest units. */
export function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return '<1m';
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

/** "updated just now" / "updated 12m ago", or the hint for no report at all
 *  (`providerName`: whose sessions report it). */
export function freshnessLabel(
  updatedAtMs: number | undefined,
  nowMs: number,
  providerName: string,
): string {
  if (updatedAtMs === undefined) return `Updates once a ${providerName} session replies`;
  const age = nowMs - updatedAtMs;
  return age < 60_000 ? 'Updated just now' : `Updated ${formatDuration(age)} ago`;
}

/** Why the account usage endpoint did not answer last time, or undefined
 *  when it did (or was never asked). */
export function endpointNote(
  limits: UsageLimits | undefined,
  providerName: string,
): string | undefined {
  if (limits?.endpointStatus === 'unauthorized') {
    return `Account usage unavailable: sign in to ${providerName} again`;
  }
  if (limits?.endpointStatus === 'offline') return 'Account usage unreachable';
  return undefined;
}

/** A time of day as "14:20", and before today "NOV 28 14:20". */
function clockTime(atMs: number, nowMs: number): string {
  const at = new Date(atMs);
  const now = new Date(nowMs);
  const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const sameDay =
    at.getFullYear() === now.getFullYear() &&
    at.getMonth() === now.getMonth() &&
    at.getDate() === now.getDate();
  return sameDay ? hhmm : `${MONTHS[at.getMonth()]} ${at.getDate()} ${hhmm}`;
}

/** "read 14:20, 2h ago" / "read 14:20, just now": when a CLI recorded its numbers. */
export function readAtLabel(readAtMs: number, nowMs: number): string {
  const age = nowMs - readAtMs;
  const ago = age < 60_000 ? 'just now' : `${formatDuration(age)} ago`;
  return `read ${clockTime(readAtMs, nowMs)}, ${ago}`;
}

/**
 * Another CLI's bars (Codex, Antigravity): the weekly window over the 5-hour
 * one, like Claude's, then any other window it lists; each named after the CLI
 * ("Codex weekly"), with when the CLI recorded it. A CLI that records no
 * number gets one empty bar ("--") whose hover text says why (its note).
 * Weekly bars carry their pace (days and marker), counted from their own reset
 * like Claude's: each CLI's week ends at its own time.
 */
export function cliUsageBarSpecs(entry: CliUsageEntry, nowMs: number): UsageBarSpec[] {
  const readAt = entry.readAt !== undefined ? readAtLabel(entry.readAt, nowMs) : undefined;
  const extras = {
    ...(readAt ? { readAt } : {}),
    ...(entry.note ? { note: entry.note } : {}),
  };
  const windows = entry.windows ?? [];
  if (windows.length === 0) {
    return [
      {
        key: `${entry.id}:none`,
        name: entry.name,
        kind: 'weekly',
        view: {
          remaining: null,
          level: 'unknown',
          percent: '--',
          reset: entry.note ?? 'no number',
        },
        ...extras,
      },
    ];
  }
  const order = (w: UsagePlanWindow) => (w.group === 'weekly' ? 0 : w.group === 'session' ? 1 : 2);
  return [...windows]
    .sort((a, b) => order(a) - order(b))
    .map((w): UsageBarSpec => {
      const pace = w.group === 'weekly' ? paceOf(w, w, nowMs) : undefined;
      return {
        key: `${entry.id}:${w.key}`,
        name: `${entry.name} ${w.label === 'Weekly' ? 'weekly' : w.label}`,
        kind: w.group === 'session' ? 'fiveHour' : 'weekly',
        view: planWindowView(w, nowMs),
        ...(pace ? { pace } : {}),
        ...extras,
      };
    });
}
