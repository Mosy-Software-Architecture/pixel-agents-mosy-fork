/**
 * When the user last prompted each agent and when the agent last did
 * something (`agentRecency`, read by the server off the transcript), outside
 * React for useSyncExternalStore. An idle card's status dot opacity and the
 * age after its "Idle" are read from them at render time; the card list
 * already re-renders every CARD_ACTIVITY_REFRESH_MS, so nothing here keeps a
 * timer. The readings (recencyLevel, idleDotOpacity, idleAgeText,
 * withIdleAge) are pure.
 */

import {
  RECENCY_DOT_MIN_OPACITY,
  RECENCY_HORIZON_MS,
  RECENCY_LEVELS,
  RECENCY_SCALE_MS,
} from '../constants.js';
import { IDLE_TEXT } from './activityText.js';

export interface AgentRecency {
  /** The user's newest prompt (ms since the epoch). */
  promptAt?: number;
  /** The agent's newest activity (ms since the epoch). */
  activityAt?: number;
}

const byId = new Map<number, AgentRecency>();
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version++;
  for (const listener of listeners) listener();
}

export function subscribeAgentRecency(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Counts the changes, for useSyncExternalStore. */
export function agentRecencyVersion(): number {
  return version;
}

/** Record an agentRecency (useExtensionMessages): the agent's whole state. */
export function setAgentRecency(id: number, recency: AgentRecency): void {
  const next: AgentRecency = {
    ...(isTime(recency.promptAt) ? { promptAt: recency.promptAt } : {}),
    ...(isTime(recency.activityAt) ? { activityAt: recency.activityAt } : {}),
  };
  if (next.promptAt === undefined && next.activityAt === undefined) byId.delete(id);
  else byId.set(id, next);
  changed();
}

/** Forget a closed agent's. */
export function clearAgentRecency(id: number): void {
  if (byId.delete(id)) changed();
}

export function agentRecency(id: number): AgentRecency | undefined {
  return byId.get(id);
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * How recent the user's last prompt is, in whole steps of 1/RECENCY_LEVELS:
 * 1 - ln(1 + t/scale) / ln(1 + horizon/scale), rounded to the nearest step
 * but never below the first one before the horizon, 0 at or past it, or with
 * no prompt known. A time in the future (another clock) reads as now.
 */
export function recencyLevel(sincePromptMs: number | undefined): number {
  if (sincePromptMs === undefined || !Number.isFinite(sincePromptMs)) return 0;
  const t = Math.max(0, sincePromptMs);
  if (t >= RECENCY_HORIZON_MS) return 0;
  const strength =
    1 - Math.log1p(t / RECENCY_SCALE_MS) / Math.log1p(RECENCY_HORIZON_MS / RECENCY_SCALE_MS);
  return Math.max(1, Math.round(strength * RECENCY_LEVELS));
}

/**
 * An idle card's status dot opacity for the time since the user's last
 * prompt: recencyLevel's strength, never below RECENCY_DOT_MIN_OPACITY (the
 * agent is still alive, however long ago it was spoken to). With no prompt
 * known it is full, as the dot was before recency, so a card does not dim
 * while its first agentRecency is on its way.
 */
export function idleDotOpacity(sincePromptMs: number | undefined): number {
  if (sincePromptMs === undefined || !Number.isFinite(sincePromptMs)) return 1;
  return Math.max(RECENCY_DOT_MIN_OPACITY, recencyLevel(sincePromptMs) / RECENCY_LEVELS);
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How long ago, for the card: whole minutes under an hour ("0m", "25m"),
 *  whole hours under a day ("2h"), whole days past it ("1d"). Never seconds. */
export function idleAgeText(ageMs: number): string {
  const t = Math.max(0, ageMs);
  if (t < HOUR_MS) return `${Math.floor(t / MINUTE_MS)}m`;
  if (t < DAY_MS) return `${Math.floor(t / HOUR_MS)}h`;
  return `${Math.floor(t / DAY_MS)}d`;
}

/** The activity line with the agent's idle age: "Idle · 25m" for an idle
 *  agent whose last activity is known; any other line as it is. */
export function withIdleAge(activity: string, activityAt: number | undefined, now: number): string {
  if (activity !== IDLE_TEXT || activityAt === undefined) return activity;
  return `${IDLE_TEXT} · ${idleAgeText(now - activityAt)}`;
}
