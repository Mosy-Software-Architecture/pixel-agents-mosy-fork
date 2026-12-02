import { isRecord } from '../../../../../core/src/isRecord.js';
import type { TranscriptRecency } from '../../../../../core/src/provider.js';
import { RECENCY_SCAN_MAX_BYTES } from './constants.js';
import { linesFromEnd } from './linesFromEnd.js';
import { isUserPrompt, recordTime } from './sessionMarks.js';

/**
 * When the user last prompted a Claude session and when its agent last did
 * something (HookProvider.transcriptRecency / recencyFromRecord), for the
 * agent card's ring and the age after its "Idle".
 *
 * A prompt is isUserPrompt's (the same rule that voids a done mark). The
 * agent's activity is what it writes: an assistant record, a tool's result, a
 * progress record, a turn's end (`system` + `turn_duration`). A local command
 * (`/color`) or a background task's notice is neither.
 */
export function recencyFromRecord(record: unknown): TranscriptRecency | null {
  if (!isRecord(record)) return null;
  const at = recordTime(record);
  if (at === undefined) return null;
  if (isUserPrompt(record)) return { promptAt: at };
  return isAgentActivity(record) ? { activityAt: at } : null;
}

function isAgentActivity(record: Record<string, unknown>): boolean {
  switch (record.type) {
    case 'assistant':
    case 'progress':
      return true;
    case 'system':
      return record.subtype === 'turn_duration';
    case 'user': {
      const content = isRecord(record.message) ? record.message.content : undefined;
      return (
        Array.isArray(content) &&
        content.some((block) => isRecord(block) && block.type === 'tool_result')
      );
    }
    default:
      return false;
  }
}

/**
 * Both times, read from the transcript's end backwards until both are found,
 * at most `maxBytes` back (past it, the one not found is left out: a session
 * with no prompt that recent shows no ring).
 */
export function transcriptRecency(
  transcript: string,
  maxBytes = RECENCY_SCAN_MAX_BYTES,
): TranscriptRecency {
  const found: TranscriptRecency = {};
  for (const line of linesFromEnd(transcript, maxBytes)) {
    if (!line.includes('"timestamp"')) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const news = recencyFromRecord(record);
    if (news?.promptAt !== undefined) found.promptAt ??= news.promptAt;
    if (news?.activityAt !== undefined) found.activityAt ??= news.activityAt;
    if (found.promptAt !== undefined && found.activityAt !== undefined) break;
  }
  return found;
}
