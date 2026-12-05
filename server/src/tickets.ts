import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { TicketsLoaded } from '../../core/src/messages.js';
import { parseTicketsOrThrow, type Tickets, TicketsFileError } from '../../core/src/tickets.js';
import type { AgentStateStore } from './agentStateStore.js';
import { readConfig } from './configPersistence.js';
import {
  PIXEL_AGENTS_DIR,
  TICKETS_AGENTS_COALESCE_MS,
  TICKETS_FILE_NAME,
  TICKETS_SESSIONS_CHECK_MS,
} from './constants.js';
import { watchJsonFile } from './jsonFileWatcher.js';

/**
 * ~/.pixel-agents/tickets.json: who holds each ticket, for the ticket strip under the
 * office map (MOS-1121). Another tool writes it (the toolkit's ticket-token sync, from
 * Linear's `claude-session:` lines); the office only reads it, so there is no save path.
 * Absent = no strip. One that doesn't parse or validate = no strip either, and a warning
 * in the log saying why.
 *
 * The office adds what only it knows: which of its agents runs each session
 * (`sessionAgents`), so the strip can say who works on a ticket right now. The browser
 * only draws; it never joins a session to an agent by name.
 */

let cache: { filePath: string; tickets: Tickets | null } | null = null;

export function ticketsFilePath(): string {
  return path.join(os.homedir(), PIXEL_AGENTS_DIR, TICKETS_FILE_NAME);
}

function warnUnreadable(err: unknown): void {
  console.warn(
    `[Pixel Agents] Ignoring unreadable ${TICKETS_FILE_NAME}: ${err instanceof Error ? err.message : String(err)}`,
  );
}

/** Validate a tickets.json value; null (and a warning) when it is refused. */
function ticketsFrom(value: unknown): Tickets | null {
  try {
    return parseTicketsOrThrow(value);
  } catch (err) {
    if (!(err instanceof TicketsFileError)) throw err;
    console.warn(`[Pixel Agents] Ignoring invalid ${TICKETS_FILE_NAME}: ${err.message}`);
    return null;
  }
}

function readTicketsFile(filePath: string): Tickets | null {
  if (!fs.existsSync(filePath)) return null;
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch (err) {
    warnUnreadable(err);
    return null;
  }
  return ticketsFrom(value);
}

/** The tickets on disk (validated), or null for no strip. Read once per path, then cached. */
export function getTickets(): Tickets | null {
  const filePath = ticketsFilePath();
  if (cache?.filePath !== filePath) cache = { filePath, tickets: readTicketsFile(filePath) };
  return cache.tickets;
}

/**
 * Session id → the office agent running it: main agents only (Sub-agents and Teammates
 * have no card to focus), a remote host's included, since the office knows its session id
 * from the host's listing. A session no agent here runs is simply not in the map.
 */
export function sessionAgents(store: AgentStateStore): Record<string, number> {
  const map: Record<string, number> = {};
  for (const [id, agent] of store) {
    if (agent.spawnToolUseId || agent.leadAgentId !== undefined || !agent.sessionId) continue;
    // Two agents on one session (briefly, while a supersede merges them): the older wins.
    if (map[agent.sessionId] === undefined) map[agent.sessionId] = id;
  }
  return map;
}

/** The `ticketsLoaded` message: the tickets (or none: no strip), the session map, and
 *  config.json's `ticketStrip.userLabel` when set. */
export function ticketsLoadedMessage(
  store: AgentStateStore,
  tickets: Tickets | null = getTickets(),
): TicketsLoaded {
  const userLabel = readConfig().ticketStrip.userLabel;
  return {
    type: 'ticketsLoaded',
    ...(tickets && { tickets }),
    sessionAgents: sessionAgents(store),
    ...(userLabel && { userLabel }),
  };
}

/**
 * Follow tickets.json and the office's agents: every file change (written, replaced by
 * rename, removed, made invalid) is read again and sent at once, as the whole state;
 * agents coming or going send it again, coalesced over TICKETS_AGENTS_COALESCE_MS, and a
 * session map that changed without that (a `/clear` moves an agent to a new session) is
 * caught by a cheap comparison every `checkMs` while the office has agents. Returns the
 * stop.
 */
export function watchTickets(
  store: AgentStateStore,
  broadcast: (message: TicketsLoaded) => void,
  checkMs: number = TICKETS_SESSIONS_CHECK_MS,
): () => void {
  const filePath = ticketsFilePath();
  getTickets(); // the baseline the watcher compares against
  let lastSessions = JSON.stringify(sessionAgents(store));
  const send = () => {
    const message = ticketsLoadedMessage(store);
    lastSessions = JSON.stringify(message.sessionAgents);
    broadcast(message);
  };
  const update = (tickets: Tickets | null) => {
    cache = { filePath, tickets };
    send();
  };
  const watcher = watchJsonFile(
    filePath,
    'tickets',
    (value) => update(ticketsFrom(value)),
    undefined,
    {
      onRemoved: () => update(null),
      onUnparseable: (err) => {
        warnUnreadable(err);
        update(null);
      },
    },
  );

  let pending: ReturnType<typeof setTimeout> | null = null;
  const agentsChanged = () => {
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      send();
    }, TICKETS_AGENTS_COALESCE_MS);
    pending.unref?.();
  };
  const check = () => {
    if (store.size === 0 && lastSessions === '{}') return;
    if (JSON.stringify(sessionAgents(store)) !== lastSessions) send();
  };
  store.on('agentAdded', agentsChanged);
  store.on('agentRemoved', agentsChanged);
  const timer = setInterval(check, checkMs);
  timer.unref?.();

  return () => {
    watcher.dispose();
    clearInterval(timer);
    if (pending) clearTimeout(pending);
    store.off('agentAdded', agentsChanged);
    store.off('agentRemoved', agentsChanged);
  };
}
