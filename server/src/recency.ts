import type { HookProvider, TranscriptRecency } from '../../core/src/provider.js';
import type { AgentStateStore } from './agentStateStore.js';
import { RECENCY_SEND_MIN_GAP_MS } from './constants.js';
import type { AgentState } from './types.js';

/**
 * When the user last prompted each agent's session and when the agent last
 * did something (the provider reads both off the transcript): the card's
 * ring, by how recently the user spoke to it, and the age after its "Idle".
 *
 * Seeded from the transcript when watching starts (an agent adopted or
 * restored mid-session is read from its end), then moved record by record.
 * Each time only moves forward, so a `/clear`'s new transcript keeps the old
 * one's times until it has newer ones.
 *
 * The office is told by flushRecency, from the agent's transcript poll: a
 * new prompt at once, the agent's activity at once while no turn is running
 * and at most every RECENCY_SEND_MIN_GAP_MS during one (the card shows what
 * the agent is doing then, not how long it has been idle).
 */

/** The `agentRecency` message for an agent. */
export function recencyMessage(id: number, recency: TranscriptRecency): Record<string, unknown> {
  return {
    type: 'agentRecency',
    id,
    promptAt: recency.promptAt,
    activityAt: recency.activityAt,
  };
}

/** The later of two readings, field by field. */
export function laterRecency(
  a: TranscriptRecency | undefined,
  b: TranscriptRecency | null | undefined,
): TranscriptRecency {
  const later = (x?: number, y?: number) =>
    x === undefined ? y : y === undefined ? x : Math.max(x, y);
  const promptAt = later(a?.promptAt, b?.promptAt);
  const activityAt = later(a?.activityAt, b?.activityAt);
  return {
    ...(promptAt !== undefined ? { promptAt } : {}),
    ...(activityAt !== undefined ? { activityAt } : {}),
  };
}

/** Read the agent's times off its transcript (merged with what it had), and
 *  tell the office. */
export function seedRecency(
  agentId: number,
  agents: AgentStateStore,
  provider?: HookProvider | null,
): void {
  const agent = agents.get(agentId);
  if (!agent?.jsonlFile || !provider?.transcriptRecency) return;
  agent.recency = laterRecency(agent.recency, provider.transcriptRecency(agent.jsonlFile));
  flushRecency(agentId, agent, agents);
}

/** Fold one freshly read transcript record into the agent's times. Sent
 *  later, by flushRecency. */
export function updateRecency(
  agent: AgentState,
  record: unknown,
  provider?: HookProvider | null,
): void {
  const news = provider?.recencyFromRecord?.(record);
  if (news) agent.recency = laterRecency(agent.recency, news);
}

/** Whether the office should hear the agent's times now (see the file's
 *  comment). */
export function recencyDue(
  agent: Pick<AgentState, 'recency' | 'recencySent' | 'turnActive'>,
  now: number,
): boolean {
  const { recency, recencySent: sent } = agent;
  if (!recency || (recency.promptAt === undefined && recency.activityAt === undefined)) {
    return false;
  }
  if (!sent) return true;
  if (recency.promptAt !== sent.promptAt) return true;
  if (recency.activityAt === sent.activityAt) return false;
  return !agent.turnActive || now - sent.sentAt >= RECENCY_SEND_MIN_GAP_MS;
}

/** Tell the office the agent's times when they are due. */
export function flushRecency(agentId: number, agent: AgentState, agents: AgentStateStore): void {
  const now = Date.now();
  if (!recencyDue(agent, now)) return;
  const recency = agent.recency!;
  agent.recencySent = { ...recency, sentAt: now };
  agents.broadcast(recencyMessage(agentId, recency));
}
