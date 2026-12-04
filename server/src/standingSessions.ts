/**
 * Standing roles (MOS-1088): a role whose agent is listed in
 * `standing-agents.conf` keeps one live session at a time, and its roster
 * card opens that session instead of launching a second one. The file lives
 * in the directory the server was started from (the workspace root, shared
 * with the agent grid's `agent bg`, MOS-1087) and is maintained by hand:
 * one agent per line, short (`platform`) or `<plugin>:<agent>`, `#` starts a
 * comment, `host <ssh-dest>` lines are the grid's and ignored here (the
 * office knows its hosts from config.json `remoteHosts`). No file, no
 * standing roles. This module reads it and finds each role's session: an agent
 * in the office running as the role, else a session on this machine (the
 * CLI's registry and its background service), else one on a remote host
 * (the last listing the office holds). The role of a session is its
 * transcript's agent setting (`claude --agent`), read as the cards read it.
 */

import * as fs from 'fs';
import * as path from 'path';

import type { RoleAgent, StandingSession } from '../../core/src/messages.js';
import type { HookProvider, LiveCliSession } from '../../core/src/provider.js';
import {
  agentBaseName,
  type AgentRole,
  agentRoles,
  roleAgentFor,
  sameAgent,
} from '../../core/src/roleAgents.js';
import type { AgentStateStore } from './agentStateStore.js';
import type { RemoteSession } from './providers/hook/claude/remoteListing.js';
import { transcriptOfSession } from './supersededSessions.js';

/** The file listing the standing agents, in the server's start directory. */
export const STANDING_AGENTS_FILE_NAME = 'standing-agents.conf';

/** The agents `standing-agents.conf` lists (its text): one per line, blank
 *  lines, `#` comments and `host` lines left out. */
export function parseStandingAgents(text: string): string[] {
  const agents: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [first, ...rest] = line.split(/\s+/);
    if (first === 'host') continue;
    if (rest.length > 0) continue; // Not one agent: a line this reader does not know.
    agents.push(first);
  }
  return agents;
}

/** The standing agents listed in `dir`'s standing-agents.conf (the server's
 *  start directory); none when the file is missing or unreadable. Read on
 *  every call: it is a few lines, written by hand. */
export function readStandingAgents(dir: string = process.cwd()): string[] {
  try {
    return parseStandingAgents(fs.readFileSync(path.join(dir, STANDING_AGENTS_FILE_NAME), 'utf-8'));
  } catch {
    return [];
  }
}

/** Whether a role is standing: its agent, or its name after `:`, is listed
 *  (a listed `<plugin>:<agent>` also matches a role written without it). */
export function isStandingRole(listed: readonly string[], role: AgentRole): boolean {
  return listed.some(
    (entry) =>
      entry === role.agent || entry === agentBaseName(role.agent) || sameAgent(entry, role.agent),
  );
}

/** The roles the list makes standing, by their agent, in the roles' order
 *  (never the default role: it runs as no agent). */
export function standingRoleAgents(
  roles: readonly RoleAgent[],
  listed: readonly string[],
): string[] {
  return agentRoles(roles)
    .filter((role) => isStandingRole(listed, role))
    .map((role) => role.agent);
}

/** An agent in the office, as far as its role goes. */
export interface OfficeCandidate {
  agentId: number;
  sessionId: string;
  agentSetting?: string;
  title?: string;
  host?: string;
}

/** A session running on this machine, with the agent its transcript names. */
export interface LocalCandidate {
  session: LiveCliSession;
  agentSetting?: string;
  title?: string;
}

/** Where to look for each standing role's live session. */
export interface StandingCandidates {
  office: readonly OfficeCandidate[];
  local: readonly LocalCandidate[];
  remote: readonly { host: string; sessions: readonly RemoteSession[] }[];
}

/** Whether a session's agent setting runs as `role`. */
function runsAs(roles: readonly RoleAgent[], role: AgentRole, agentSetting?: string): boolean {
  return roleAgentFor(roles, agentSetting)?.agent === role.agent;
}

/**
 * Each standing role's live session, in the list's order (a role running
 * nowhere is left out). Several running at once: the office's oldest agent
 * (it is already there, and it is the one drawn as the role), else the
 * newest started on this machine, else the newest written on a remote host.
 * A session the office runs is never counted again as a local or remote one.
 */
export function chooseStandingSessions(
  roles: readonly RoleAgent[],
  standing: readonly string[],
  candidates: StandingCandidates,
): StandingSession[] {
  const inOffice = new Set(candidates.office.map((c) => c.sessionId));
  const out: StandingSession[] = [];
  for (const role of agentRoles(roles)) {
    if (!standing.includes(role.agent)) continue;
    const agent = candidates.office
      .filter((c) => runsAs(roles, role, c.agentSetting))
      .sort((a, b) => a.agentId - b.agentId)[0];
    if (agent) {
      out.push({
        agent: role.agent,
        sessionId: agent.sessionId,
        agentId: agent.agentId,
        ...(agent.title ? { title: agent.title } : {}),
        ...(agent.host ? { host: agent.host } : {}),
      });
      continue;
    }
    const local = candidates.local
      .filter((c) => !inOffice.has(c.session.sessionId) && runsAs(roles, role, c.agentSetting))
      .sort((a, b) => (b.session.startedAt ?? 0) - (a.session.startedAt ?? 0))[0];
    if (local) {
      const status = local.session.state ?? local.session.status;
      out.push({
        agent: role.agent,
        sessionId: local.session.sessionId,
        ...(local.title ? { title: local.title } : {}),
        ...(status ? { status } : {}),
      });
      continue;
    }
    const remote = candidates.remote
      .flatMap(({ host, sessions }) =>
        sessions
          .filter(
            (s) => s.live && !inOffice.has(s.sessionId) && runsAs(roles, role, s.agentSetting),
          )
          .map((session) => ({ host, session })),
      )
      .sort((a, b) => b.session.updatedAt - a.session.updatedAt)[0];
    if (remote) {
      const status = remote.session.live?.status;
      out.push({
        agent: role.agent,
        sessionId: remote.session.sessionId,
        host: remote.host,
        title: remote.session.live?.name ?? remote.session.title,
        ...(status ? { status } : {}),
      });
    }
  }
  return out;
}

/** Each local session's transcript, once found (the lookup may walk every
 *  project folder). Checked again before use: a transcript can move. */
const transcripts = new Map<string, string>();

/** The transcript of a session running on this machine, if it has one yet
 *  (the CLI writes none before the first message). */
function transcriptOf(provider: HookProvider, session: LiveCliSession): string | undefined {
  const known = transcripts.get(session.sessionId);
  if (known && fs.existsSync(known)) return known;
  const found = transcriptOfSession(provider, session.sessionId, undefined, session.cwd);
  if (!found || !fs.existsSync(found)) return undefined;
  transcripts.set(session.sessionId, found);
  return found;
}

/** The agent setting a transcript records, if it exists and records one. */
function agentSettingIn(provider: HookProvider, transcript: string): string | undefined {
  if (!transcript || !fs.existsSync(transcript)) return undefined;
  return provider.sessionInfo?.(transcript).agentSetting;
}

/**
 * The standing roles' live sessions as the office sees them now: its agents,
 * this machine's sessions (HookProvider.liveSessions, from its last answer:
 * refreshLiveSessions first for a decision) and the remote listings it holds.
 * `standing`: the roles' agents standingRoleAgents gave. Empty when none is,
 * without reading a transcript.
 */
export function standingSessionsNow(
  roles: readonly RoleAgent[],
  standing: readonly string[],
  store: AgentStateStore,
  provider: HookProvider,
  remote: StandingCandidates['remote'],
): StandingSession[] {
  if (standing.length === 0) return [];
  const office: OfficeCandidate[] = [];
  for (const [id, agent] of store) {
    // Main agents only: a Teammate or Sub-agent is no session of its own.
    if (agent.leadAgentId !== undefined || agent.spawnToolUseId || !agent.sessionId) continue;
    office.push({
      agentId: id,
      sessionId: agent.sessionId,
      // An agent that has just come in (attached, adopted) may not have read
      // its transcript's agent setting yet: read it there, or the session
      // would count neither as the office's nor as this machine's.
      agentSetting: agent.sessionInfo?.agentSetting ?? agentSettingIn(provider, agent.jsonlFile),
      title: agent.sessionInfo?.title,
      host: agent.remoteHost,
    });
  }
  const inOffice = new Set(office.map((c) => c.sessionId));
  const local: LocalCandidate[] = [];
  for (const session of provider.liveSessions?.() ?? []) {
    if (inOffice.has(session.sessionId)) continue;
    const transcript = transcriptOf(provider, session);
    const info = transcript ? provider.sessionInfo?.(transcript) : undefined;
    if (!info?.agentSetting) continue;
    local.push({ session, agentSetting: info.agentSetting, title: session.name ?? info.title });
  }
  return chooseStandingSessions(roles, standing, { office, local, remote });
}

/**
 * The name a standing role's new session starts with (`--name`, MOS-1103):
 * the agent's name after `:`, so other sessions can message it by its role
 * whatever Claude Code renames it to; `<name>-2`, `-3`, … when the role
 * already runs (`running`: the card's "start another") or the name is
 * `taken` by a live session.
 */
export function standingSessionName(
  agent: string,
  taken: ReadonlySet<string>,
  running: boolean,
): string {
  const base = agentBaseName(agent);
  if (!running && !taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const name = `${base}-${n}`;
    if (!taken.has(name)) return name;
  }
}

/**
 * The names live sessions hold now, on this machine and on the remote hosts
 * the office has listed, plus the user's own names of the office's agents:
 * a new standing session never takes one, since a name is how other
 * sessions address it.
 */
export function liveSessionNames(
  store: AgentStateStore,
  provider: HookProvider,
  remote: StandingCandidates['remote'],
): Set<string> {
  const names = new Set<string>();
  for (const session of provider.liveSessions?.() ?? []) {
    if (session.name) names.add(session.name);
  }
  for (const { sessions } of remote) {
    for (const session of sessions) if (session.live?.name) names.add(session.live.name);
  }
  for (const [, agent] of store) {
    if (agent.sessionInfo?.titleIsUsers && agent.sessionInfo.title) {
      names.add(agent.sessionInfo.title);
    }
  }
  return names;
}
