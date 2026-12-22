import * as fs from 'fs';

import type { StateAdapter } from '../../core/src/adapter.js';
import { WORKTREES_ENABLED } from '../../core/src/constants.js';
import type { Directory, RoleAgent } from '../../core/src/messages.js';
import { rosterPick } from '../../core/src/paletteUtils.js';
import type { HookProvider } from '../../core/src/provider.js';
import { resendAgentActivity } from './agentActivityResend.js';
import { handleAgentCharacterClientMessage } from './agentCharacter.js';
import { buildAgentDiagnostics } from './agentDiagnostics.js';
import { existingAgentNicknames, existingAgentWorktrees } from './agentMessages.js';
import type { AgentRuntime } from './agentRuntime.js';
import type { AgentStateStore } from './agentStateStore.js';
import type { LoadedAssets, LoadedCharacterSprites, LoadedPetSprites } from './assetLoader.js';
import { agentBackgroundSessionsMessage, stopBackgroundAgent } from './backgroundSessionAgents.js';
import { cardOrderMessage, saveCardOrder } from './cardOrder.js';
import {
  characterProfilesLoadedMessage,
  handleCharacterProfilesClientMessage,
  refusedSaveAnswer,
} from './characterProfilesPersistence.js';
import {
  getHooksConsent,
  getHooksEnabled,
  readConfig,
  setHooksEnabled,
  writeConfig,
} from './configPersistence.js';
import { MAX_CHARACTER_REPEAT, TERMINAL_REQUIRES_TOKEN_REASON } from './constants.js';
import {
  conversationLimitsFrom,
  conversationLook,
  conversationQueryFrom,
  directoryTranscripts,
  findTranscript,
  listConversations,
  liveSessions,
  recordConversationLooks,
  type ResumeRedirect,
  resumeRedirect,
  resumeRedirectNotice,
  resumeRequest,
  searchConversations,
  sessionsLiveElsewhere,
} from './conversations.js';
import {
  directoryAt,
  handleDirectoryClientMessage,
  type HostDirectoryEntry,
  KEY_SHOW_HOST_DIRECTORIES,
  listDirectories,
  shownHostDirectories,
} from './directories.js';
import { collectDirectorySuggestions } from './directorySuggestions.js';
import { goalsLoadedMessage } from './goals.js';
import { hostDirectory } from './hostDirectory.js';
import { readLayoutFromFile, writeLayoutToFile } from './layoutPersistence.js';
import type { OfficeMcpFeature } from './mcp/composeOfficeMcp.js';
import { getPaletteCount } from './paletteAssigner.js';
import { handlePcShellMessage, type PcShellRegistry, type PcShellView } from './pcShells.js';
import type { ConsentEffects } from './providers/hook/consentExecutor.js';
import { applyConsentChoice } from './providers/hook/consentExecutor.js';
import { hooksConsentRequest } from './providers/hook/consentGate.js';
import { claudeProvider, hookProviderById, hookProviders } from './providers/index.js';
import { recentCharactersMessage, recordCharacterUse } from './recentCharacters.js';
import {
  handleRemoteDirectoryClientMessage,
  remoteLaunchHostsMessage,
} from './remoteDirectories.js';
import {
  cachedRemoteSessions,
  configuredRemoteHosts,
  refreshRemoteHosts,
  remoteAgentOf,
  remoteHostConversations,
  remoteSessionOf,
} from './remoteHosts.js';
import { forgetRemoteOpen } from './remoteOpens.js';
import { seedProvisionalAgentSetting } from './sessionInfo.js';
import {
  agentSessionMarksMessage,
  doneSessionsOf,
  remoteMarkHost,
  setRemoteSessionDone,
  setSessionDone,
} from './sessionMarks.js';
import {
  liveSessionNames,
  readStandingAgents,
  standingRoleAgents,
  standingSessionName,
  standingSessionsNow,
} from './standingSessions.js';
import {
  applyInferredLinks,
  reconcileSupersededAgents,
  sessionTranscriptExists,
  type SupersedeDeps,
  transcriptOfSession,
} from './supersededSessions.js';
import { parseUploadDirectory, resolveUploadDirectory } from './terminal/fileUploads.js';
import { launchRemoteAgent } from './terminal/remoteAgentLauncher.js';
import { resumeRemoteSession, startRemoteSession } from './terminal/remoteLaunch.js';
import { terminalSessionOpenedMessage } from './terminal/standaloneAgentLauncher.js';
import {
  launchBackgroundAgent,
  launchStandaloneAgent,
  type LaunchStandaloneAgentOptions,
  resumeInBackground,
} from './terminal/standaloneAgentLauncher.js';
import { closeStandaloneAgent } from './terminal/standaloneClose.js';
import {
  KEY_BYPASS_PERMISSIONS,
  type StandaloneLaunchDeps,
  terminalUnavailableReason,
} from './terminal/standaloneLaunches.js';
import type { TerminalSessions } from './terminal/terminalSessions.js';
import { ticketsLoadedMessage } from './tickets.js';
import { applyUsageBridgeChoice, usageSnapshotMessages } from './usageLimits.js';
import { visitSnapshot } from './visits.js';
import {
  prepareWorktreeLaunch,
  retireUnlaunched,
  worktreeRejectedMessage,
} from './worktreeLaunch.js';
import {
  handleCloseAgent,
  handleDecideWorktree,
  handleRequestWorktrees,
  sendWorktreesSnapshot,
} from './worktreeLeave.js';
import { handleRequestWorktreeOptions, launchWorktreeChoices } from './worktreeOptions.js';

type WsSend = (message: Record<string, unknown>) => void;

/** Async hook toggle side effect (install/uninstall + script copy). Provided by cli.ts. */
export type SetHooksEnabledSideEffect = (
  providerId: string,
  enabled: boolean,
) => Promise<void> | void;

/**
 * Reload server-side assets after an external-asset-directory change and
 * re-broadcast the updated sprites to the requesting client. Provided by cli.ts,
 * which owns the dist root needed to re-run the loaders.
 */
export type ReloadAssetsSideEffect = (send: WsSend) => Promise<void> | void;

/** Cached assets loaded at server startup. Sent to each WebSocket client on webviewReady. */
export interface AssetCache {
  characters: LoadedCharacterSprites;
  pets: LoadedPetSprites | null;
  floorTiles: string[][][] | null;
  wallTiles: string[][][][] | null;
  carpetTiles: string[][][][] | null;
  furniture: LoadedAssets | null;
  defaultLayout: Record<string, unknown> | null;
}

export interface ClientMessageContext {
  store: AgentStateStore;
  runtime?: AgentRuntime;
  cache: AssetCache | null;
  /** Install/uninstall hooks side effect. Needs server url+token known only to cli.ts. */
  onSetHooksEnabled?: SetHooksEnabledSideEffect;
  /** Reload assets after an external-asset-directory change. Needs the dist root, known only to cli.ts. */
  onReloadAssets?: ReloadAssetsSideEffect;
  /**
   * Whether this client may change ANYTHING. An unprivileged client is
   * read-only: it may load and watch the office (`webviewReady`) and every
   * other message is refused at the top of handleClientMessage. Decided
   * per-connection by the transport (wsAuth.standaloneHandshakeVerdict, or the
   * embedded Bearer token); defaults to false so a caller that forgets to pass
   * it gets the safe answer.
   */
  privileged?: boolean;
  /** The package root holding dist/hooks/, from which the Usage Bars toggle
   *  installs the status line bridge. Absent = this host cannot install it. */
  packageRoot?: string;
  /** PTY terminals for standalone-launched agents. Absent in VS Code embedded
   *  mode, where the editor owns terminal lifecycle. */
  ptyManager?: TerminalSessions;
  /** The surface's PC shells as every office sees them: the list in each
   *  connect's snapshot, and their ids in the card order. Both surfaces. */
  pcShells?: PcShellView;
  /** The PC shells opened and closed over /ws, by privileged offices only (the
   *  gate above every message). Standalone only: VS Code's are opened by its
   *  own webview, never by its embedded server's /ws clients. */
  pcShellControl?: PcShellRegistry;
  /** The Pixel Office MCP, on a server that offers it: launches and resumes
   *  get its per-agent config; its consent and settings messages, the editing
   *  lock and the editor's "Undo <agent>'s edit" are answered. Absent = no MCP,
   *  those messages ignored. */
  officeMcp?: OfficeMcpFeature;
  /** This connection, as the editing lock keys its report (dropped when it closes). */
  client?: object;
}

// ── Setting key constants (mirror adapters/vscode/constants.ts) ──
const KEY_SOUND_ENABLED = 'pixel-agents.soundEnabled';
const KEY_LAST_SEEN_VERSION = 'pixel-agents.lastSeenVersion';
const KEY_ALWAYS_SHOW_LABELS = 'pixel-agents.alwaysShowLabels';
const KEY_GHOST_HEADLESS_AGENTS = 'pixel-agents.ghostHeadlessAgents';
const KEY_WATCH_ALL_SESSIONS = 'pixel-agents.watchAllSessions';
const KEY_SHOW_AREAS = 'pixel-agents.showAreas';
const KEY_SHOW_DIRECTORY_NAMES = 'pixel-agents.showDirectoryNames';
const KEY_UPLOAD_DIRECTORY = 'pixel-agents.uploadDirectory';

/** The provider whose conversations the sidebar lists and resumes: the first
 *  that names them and can launch (HookProvider.conversationTitle). */
const conversationProvider = hookProviders.find(
  (provider) => provider.conversationTitle && provider.buildLaunchCommand,
);

/** Sessions a `resumeConversation` is opening right now (it waits for the
 *  CLI's list before it launches). */
const resumesInFlight = new Set<string>();

/** Remote sessions an `openRemoteConversation` is resuming in their host's
 *  background service right now (`host:sessionId`): a second press waits. */
const remoteResumesInFlight = new Set<string>();

/** Agents whose session a `stopAgentSession` is stopping right now (it waits
 *  for the CLI twice): a second press meanwhile stops nothing more. */
const stopsInFlight = new Set<number>();

/** What applying a superseded link needs (supersededSessions.ts), where the
 *  office keeps them (the standalone server). */
function supersedeDepsOf(ctx: ClientMessageContext): SupersedeDeps | null {
  const { runtime, store } = ctx;
  if (!runtime?.superseded || !conversationProvider) return null;
  return {
    store,
    runtime,
    provider: conversationProvider,
    superseded: runtime.superseded,
    terminals: ctx.ptyManager,
  };
}

/** The superseded sessions and what continues each (none where the office
 *  keeps no links). */
function supersededOf(ctx: ClientMessageContext) {
  return ctx.runtime?.superseded?.successors() ?? new Map();
}

/** The sessions open in a terminal the office did not launch: the CLI's
 *  running processes, less this office's own terminals. */
function liveElsewhere(
  store: AgentStateStore,
  ptyManager: TerminalSessions,
  provider: HookProvider,
): ReturnType<typeof sessionsLiveElsewhere> {
  const ownPids = new Set<number>();
  for (const [id] of store) {
    const pid = ptyManager.get(id)?.pid;
    if (pid !== null && pid !== undefined) ownPids.add(pid);
  }
  return sessionsLiveElsewhere(provider, ownPids);
}

/**
 * A resume that goes elsewhere (resumeRedirect): to the agent running the
 * session that continues it (the sender focuses it), into the background
 * session it runs as (attached to, like its own row would), or nowhere with
 * a notice when another terminal runs it. Nothing is launched otherwise.
 */
function redirectResume(
  deps: Parameters<typeof launchStandaloneAgent>[0],
  redirect: ResumeRedirect,
  msg: Record<string, unknown>,
  send: WsSend,
  bypassPermissions: boolean,
  directory: Directory | undefined,
): void {
  const sessionId = msg.sessionId as string;
  console.log(
    `[Pixel Agents] Resume: session ${sessionId.slice(0, 8)} continues as ${redirect.liveSessionId.slice(0, 8)} (${redirect.kind}), not resumed`,
  );
  if (redirect.kind === 'attach') {
    // Nothing opened: the log and the sender are told why (MOS-1175).
    const notOpened = (reason: string): void => {
      console.error(
        `[Pixel Agents] Resume: background session ${redirect.backgroundId} (${redirect.liveSessionId.slice(0, 8)}) not opened -- ${reason}`,
      );
      send({
        type: 'resumeRedirected',
        sessionId,
        liveSessionId: redirect.liveSessionId,
        notice: `Could not open background session ${redirect.backgroundId}: ${reason}`,
      });
    };
    // A job that has written no transcript yet (blocked in a startup dialog)
    // is attached to all the same, watching the file the CLI will write:
    // where the job runs, else beside the transcript of the session asked for.
    const transcript =
      redirect.transcript ??
      transcriptOfSession(deps.provider, redirect.liveSessionId, redirect.besides, redirect.cwd);
    if (!transcript) {
      notOpened('nothing says where its transcript will be written');
      return;
    }
    if (!redirect.transcript && !fs.existsSync(transcript)) {
      console.log(
        `[Pixel Agents] Resume: background session ${redirect.backgroundId} has no transcript yet, attaching and waiting for ${transcript}`,
      );
    }
    const opened = launchStandaloneAgent(deps, {
      directory,
      cwd: msg.directoryPath as string,
      asks: { bypassPermissions },
      palette: conversationLook(redirect.liveSessionId)?.palette,
      resume: {
        sessionId: redirect.liveSessionId,
        transcript,
        seatId: conversationLook(redirect.liveSessionId)?.seatId,
        attach: redirect.backgroundId,
      },
    });
    if (opened === null) {
      notOpened(
        deps.ptyManager.isAvailable()
          ? 'its terminal did not start (the server log says why)'
          : (deps.ptyManager.unavailableReason() ?? 'the terminal is unavailable'),
      );
    }
    return;
  }
  if (redirect.kind === 'none') return;
  const notice = resumeRedirectNotice(redirect);
  send({
    type: 'resumeRedirected',
    sessionId,
    liveSessionId: redirect.liveSessionId,
    ...(redirect.kind === 'agent' ? { agentId: redirect.agentId } : {}),
    ...(notice ? { notice } : {}),
  });
}

/**
 * Open a conversation in a terminal (`resumeConversation`, and an agent's own
 * session for `openAgentSession`): attach to it, resume it into the Headless
 * agent running it, resume it in the background, or go where it continues.
 */
function openConversation(
  ctx: ClientMessageContext,
  send: WsSend,
  msg: Record<string, unknown>,
): void {
  const { store, runtime, ptyManager } = ctx;
  if (!runtime || !ptyManager || !conversationProvider) return;
  const provider = conversationProvider;
  const sessionId = msg.sessionId;
  // One open at a time per session: the check below waits for the CLI,
  // and a second press meanwhile would pass it too.
  if (typeof sessionId !== 'string' || resumesInFlight.has(sessionId)) return;
  resumesInFlight.add(sessionId);
  // Whether it runs in the background (attach, never resume) is asked of
  // the CLI anew: a resume beside a background session starts a copy.
  const deps = { ...launchDepsFor(ctx, runtime, ptyManager), provider };
  const bypassPermissions = store.getAdapter()?.getSetting(KEY_BYPASS_PERMISSIONS, false) ?? false;
  void (provider.refreshLiveSessions?.() ?? Promise.resolve(false))
    .then(() => {
      // The conversation continues as another session (a /clear left it
      // behind, or its title runs under another id): go there instead of
      // bringing back a session that is over.
      const redirect = resumeRedirect(store, provider, msg, runtime.superseded);
      if (redirect) {
        redirectResume(
          deps,
          redirect,
          msg,
          send,
          bypassPermissions,
          launchDirectoryFor(ctx, msg.directoryPath as string | undefined),
        );
        return;
      }
      const resume = resumeRequest(store, provider, msg, runtime.superseded);
      if (!resume) return;
      const options: LaunchStandaloneAgentOptions & {
        resume: NonNullable<LaunchStandaloneAgentOptions['resume']>;
      } = {
        directory: launchDirectoryFor(ctx, resume.directoryPath),
        cwd: resume.directoryPath,
        asks: { bypassPermissions },
        palette: resume.look?.palette,
        resume: {
          sessionId: resume.sessionId,
          transcript: resume.transcript,
          seatId: resume.look?.seatId,
          agentId: resume.agentId,
          attach: resume.attach,
          cwd: resume.cwd,
        },
      };
      // A session nothing runs resumes in the CLI's background service
      // (attached to, never a child of this server), a Headless agent's
      // too: its card pressed after its session stopped (MOS-1143). One
      // running in another terminal or in the background keeps its own path.
      const runsSomewhere =
        resume.attach !== undefined ||
        liveElsewhere(store, ptyManager, provider).has(resume.sessionId);
      return runsSomewhere
        ? launchStandaloneAgent(deps, options)
        : resumeInBackground(deps, options);
    })
    .finally(() => resumesInFlight.delete(sessionId));
}

/** The agents with a role in config.json (core roleAgents.ts). */
function configuredRoleAgents(): RoleAgent[] {
  return readConfig().agents;
}

/** The standing roles (standing-agents.conf in the start directory) and
 *  their live sessions as the office sees them now (standingSessions.ts):
 *  none where the office cannot open sessions. */
function standingSessionsOf(ctx: ClientMessageContext) {
  if (!ctx.ptyManager || !conversationProvider) return { standing: [], sessions: [] };
  const roles = configuredRoleAgents();
  const standing = standingRoleAgents(roles, readStandingAgents());
  return {
    standing,
    sessions: standingSessionsNow(
      roles,
      standing,
      ctx.store,
      conversationProvider,
      cachedRemoteSessions(configuredRemoteHosts()),
    ),
  };
}

/**
 * The name a new session of `agent` starts with when its role is standing
 * (MOS-1103): the role's short name, so other sessions can message it by it,
 * or `<name>-2` and on when the role already runs (the card's "start
 * another") or a live session holds the name. Undefined for any other role.
 */
function standingLaunchName(ctx: ClientMessageContext, agent: string): string | undefined {
  if (!conversationProvider) return undefined;
  const roles = configuredRoleAgents();
  const standing = standingRoleAgents(roles, readStandingAgents());
  if (!standing.includes(agent)) return undefined;
  const remote = cachedRemoteSessions(configuredRemoteHosts());
  const running =
    standingSessionsNow(roles, [agent], ctx.store, conversationProvider, remote).length > 0;
  return standingSessionName(
    agent,
    liveSessionNames(ctx.store, conversationProvider, remote),
    running,
  );
}

/**
 * Answer `requestStandingSessions`: at once from what the office holds, then
 * again once the CLI's list and any stale remote listing have been asked
 * anew, if that changed the answer.
 */
function sendStandingSessions(ctx: ClientMessageContext, send: WsSend): void {
  if (!ctx.ptyManager || !conversationProvider) return;
  const first = standingSessionsOf(ctx);
  send({ type: 'standingSessionsLoaded', ...first });
  if (first.standing.length === 0) return;
  void Promise.all([
    conversationProvider.refreshLiveSessions?.(),
    refreshRemoteHosts(configuredRemoteHosts()),
  ]).then(() => {
    const next = standingSessionsOf(ctx);
    if (JSON.stringify(next) !== JSON.stringify(first)) {
      send({ type: 'standingSessionsLoaded', ...next });
    }
  });
}

/**
 * A standing role's card pressed while it runs (`openStandingSession`): ask
 * the CLI anew, then open the role's live session the way its row in the
 * conversation list would. An agent in the office already running it is
 * the client's to go to (resumeRedirected with its id, which also opens a
 * Headless agent's session); one on this machine opens through
 * openConversation (attached to in the background), in the Directory that
 * lists its transcript, else where it runs; one on a remote host opens over
 * ssh. Running nowhere any more: nothing launches, and the sender gets the
 * list again with a notice. A second launch is never made here: that is
 * the card's own "start another" (launchAgent).
 */
function openStandingSession(
  ctx: ClientMessageContext,
  send: WsSend,
  msg: Record<string, unknown>,
): void {
  const { store, runtime, ptyManager } = ctx;
  if (!runtime || !ptyManager || !conversationProvider) return;
  const provider = conversationProvider;
  const roles = configuredRoleAgents();
  const role = roles.find(
    (r) => r.agent === msg.agent && standingRoleAgents([r], readStandingAgents()).length > 0,
  );
  if (!role) return;
  void (provider.refreshLiveSessions?.() ?? Promise.resolve(false)).then(() => {
    const now = standingSessionsOf(ctx);
    const live = now.sessions.find((s) => s.agent === role.agent);
    if (!live) {
      console.log(`[Pixel Agents] Standing role ${role.agent}: no live session, nothing opened`);
      send({
        type: 'standingSessionsLoaded',
        ...now,
        notice: `${role.name} is not running any more: press its card again to start it`,
      });
      return;
    }
    console.log(
      `[Pixel Agents] Standing role ${role.agent}: opening its live session ${live.sessionId.slice(0, 8)}${live.host ? ` on ${live.host}` : ''}`,
    );
    if (live.agentId !== undefined) {
      send({
        type: 'resumeRedirected',
        sessionId: live.sessionId,
        liveSessionId: live.sessionId,
        agentId: live.agentId,
      });
      return;
    }
    if (live.host !== undefined) {
      const found = remoteSessionOf(configuredRemoteHosts(), live.host, live.sessionId);
      if (!found) return;
      launchRemoteAgent(
        { store, runtime, ptyManager, provider: claudeProvider },
        found.host,
        found.session,
      );
      return;
    }
    const { sessionId } = live;
    const directory = conversationDirectoriesFor(ctx).find((candidate) =>
      findTranscript(provider, candidate.path, sessionId),
    );
    const cwd = provider.liveSessions?.().find((s) => s.sessionId === sessionId)?.cwd;
    const directoryPath = directory?.path ?? cwd;
    if (!directoryPath) return;
    openConversation(ctx, send, { sessionId, directoryPath });
  });
}

/**
 * This host's own Directory contribution: the directory the server was started
 * from. Gated on ptyManager for the same reason directoriesLoaded is — no
 * ptyManager means VS Code embedded mode, whose adapter contributes its
 * workspace folders instead and must not have this server's cwd added to them.
 */
function hostDirectoriesFor(ctx: Pick<ClientMessageContext, 'ptyManager'>): HostDirectoryEntry[] {
  return ctx.ptyManager ? [hostDirectory()] : [];
}

/**
 * The host Directories the drawer lists: all of them while the host's Show
 * setting is on, none while it is off (the default). Only the LIST is gated --
 * a launch still names its agent from hostDirectoriesFor, so an agent started
 * in the start directory keeps its name (and its Area mapping) either way, and
 * a hidden start directory becomes something the suggestions can offer.
 */
function shownHostDirectoriesFor(
  ctx: Pick<ClientMessageContext, 'store' | 'ptyManager'>,
): HostDirectoryEntry[] {
  return shownHostDirectories(ctx.store.getAdapter(), hostDirectoriesFor(ctx));
}

/**
 * The Directories the conversation sidebar lists: every host Directory, shown
 * in the drawer or not, plus the user's. The Show setting gates the launch
 * drawer only: the sidebar groups the sessions that exist, and hiding the
 * start directory (where every session of a host with no Directories of its
 * own lives) used to empty it.
 */
function conversationDirectoriesFor(ctx: ClientMessageContext) {
  return listDirectories(hostDirectoriesFor(ctx));
}

/**
 * The Directory a launch request names: the one at its `directoryPath` (no
 * path = the server cwd, the host entry), or none when the path is no
 * Directory. Matched against every host Directory, shown or not, so a hidden
 * start directory still names its agents. The launcher gets it explicitly,
 * beside the folder to run in, and never re-derives it from that folder.
 */
function launchDirectoryFor(
  ctx: ClientMessageContext,
  directoryPath: string | undefined,
): Directory | undefined {
  return directoryAt(directoryPath ?? process.cwd(), hostDirectoriesFor(ctx));
}

/** What this client's launches and resumes run with. */
function launchDepsFor(
  ctx: ClientMessageContext,
  runtime: AgentRuntime,
  ptyManager: TerminalSessions,
): StandaloneLaunchDeps {
  return {
    store: ctx.store,
    runtime,
    ptyManager,
    provider: claudeProvider,
    mcp: ctx.officeMcp,
    hostDirectories: hostDirectoriesFor(ctx),
  };
}

/** The drawer's Directories as this client is sent them (shown host entries + the user's). */
function directoriesMessage(ctx: Pick<ClientMessageContext, 'store' | 'ptyManager'>) {
  return {
    type: 'directoriesLoaded',
    directories: listDirectories(shownHostDirectoriesFor(ctx)),
  } as const;
}

/**
 * What standalone re-sends to every office when what names characters by index
 * moved (the Directories' default characters, the roster's recency): after a
 * Characters-view save or an agent's Character edit.
 */
export function sharedCharacterRefsMessages(
  ctx: Pick<ClientMessageContext, 'store' | 'ptyManager'>,
) {
  return [directoriesMessage(ctx), recentCharactersMessage()] as const;
}

/**
 * Handle incoming ClientMessage from a WebSocket client.
 *
 * In standalone mode, the server is the authority for all state: assets,
 * layout, settings, agents. Assets are loaded once at startup and cached
 * in memory. Each connecting client receives the full state on webviewReady.
 */
export function handleClientMessage(
  msg: Record<string, unknown>,
  send: WsSend,
  ctx: ClientMessageContext,
): void {
  const { store, runtime } = ctx;
  const adapter = store.getAdapter();

  // Tokenless is read-only. Refused HERE, once, rather than per message, so a
  // message type added later is privileged by default instead of open until
  // someone remembers to gate it.
  if (!ctx.privileged && msg.type !== 'webviewReady') {
    refuseReadOnly(msg, send, ctx);
    return;
  }

  switch (msg.type) {
    case 'webviewReady':
      handleWebviewReady(send, ctx);
      break;

    case 'launchAgent': {
      // Standalone can launch: the agent runs in a server-side PTY streamed to
      // the browser drawer (a shell running as the operator -- privileged, like
      // every message past the read-only gate above). Permission posture is a
      // persisted per-host setting, never a per-launch field: the client sends
      // only where to launch (no directoryPath = the server cwd).
      if (!runtime || !ctx.ptyManager) break;
      // A role from the roster: only an agent the hand-written list names is
      // launched (it becomes a CLI argument), never one the client made up.
      let agent: string | undefined;
      if (msg.agent !== undefined) {
        agent = configuredRoleAgents().find((role) => role.agent === msg.agent)?.agent;
        if (agent === undefined) {
          console.warn(
            `[Pixel Agents] Launch refused: agent ${JSON.stringify(msg.agent)} is not in config.json agents`,
          );
          break;
        }
      }
      // Permission posture is a persisted per-host setting, never a per-launch
      // field: the client sends only where to launch. Every launch comes from a
      // drawer row and carries its Directory's path; no directoryPath falls
      // back to the server cwd (launchStandaloneAgent's own default). The
      // session starts in the CLI's background service and the terminal
      // attaches to it, so the agent outlives this server (launchBackgroundAgent).
      // A standing role's session is named after its role (MOS-1103).
      const name = agent !== undefined ? standingLaunchName(ctx, agent) : undefined;
      const picked = rosterPick(msg.palette, getPaletteCount());
      const directoryPath = msg.directoryPath as string | undefined;
      const directory = launchDirectoryFor(ctx, directoryPath);
      const bypassPermissions = adapter?.getSetting(KEY_BYPASS_PERMISSIONS, false) ?? false;
      // A roster pick moves to the front of every office's roster, once an
      // agent wears it: a launch that failed (no PTY, no command) records nothing.
      const recordPick = (id: number | null) => {
        if (id === null) return;
        const recent = recordCharacterUse(picked);
        if (recent) store.broadcast(recent);
      };
      // A launch into a new Worktree (upstream's), only where the fork turns
      // Worktrees on (WORKTREES_ENABLED, MOS-1301): feature-flow owns them here.
      if (msg.worktree === true && WORKTREES_ENABLED) {
        const ptyManager = ctx.ptyManager;
        const rejectedAt = directoryPath ?? process.cwd();
        void prepareWorktreeLaunch({
          directoryPath: rejectedAt,
          directory,
          terminalUnavailable: terminalUnavailableReason(ptyManager),
          ...launchWorktreeChoices(msg),
        })
          .then((prepared) => {
            if (!prepared.ok)
              return send({ ...worktreeRejectedMessage(rejectedAt, prepared.reason) });
            const launched = launchStandaloneAgent(launchDepsFor(ctx, runtime, ptyManager), {
              ...prepared.where,
              directory,
              asks: { bypassPermissions },
              palette: picked,
            });
            if (launched === null) {
              send({
                ...worktreeRejectedMessage(rejectedAt, retireUnlaunched(store, prepared.where)),
              });
            }
            recordPick(launched);
          })
          .catch((err: unknown) => console.error('[Pixel Agents] Worktree launch failed:', err));
        break;
      }
      const launched = launchBackgroundAgent(launchDepsFor(ctx, runtime, ctx.ptyManager), {
        directory,
        cwd: directoryPath,
        asks: { bypassPermissions },
        palette: picked,
        ...(agent !== undefined ? { agent } : {}),
        ...(name !== undefined ? { name } : {}),
      });
      if (name !== undefined) {
        console.log(`[Pixel Agents] Standing role ${agent}: new session named ${name}`);
      }
      if (launched instanceof Promise) void launched.then(recordPick);
      else recordPick(launched);
      break;
    }

    case 'setAgentCharacter':
      // Shared with the VS Code adapter: the new look reaches every office.
      handleAgentCharacterClientMessage(msg, {
        store,
        broadcast: (message) => store.broadcast(message),
      });
      break;

    case 'requestConversations': {
      const { ptyManager } = ctx;
      if (!ptyManager || !conversationProvider) break;
      const remoteHosts = configuredRemoteHosts();
      const directories = conversationDirectoriesFor(ctx);
      // A /clear the office did not see (it was not running): inferred from
      // the transcripts before they are listed.
      const supersede = supersedeDepsOf(ctx);
      if (supersede) {
        supersede.superseded.prune((id) => sessionTranscriptExists(conversationProvider, id));
        applyInferredLinks(supersede, directoryTranscripts(directories, conversationProvider));
      }
      const reply = () =>
        send({
          type: 'conversationsLoaded',
          directories: listConversations(
            directories,
            conversationProvider,
            liveSessions(store),
            conversationLimitsFrom(msg.limits),
            liveElsewhere(store, ptyManager, conversationProvider),
            doneSessionsOf(conversationProvider),
            supersededOf(ctx),
          ),
          ...(remoteHosts.length > 0
            ? { remoteHosts: remoteHostConversations(remoteHosts, store) }
            : {}),
        });
      reply();
      // Remote hosts answer over ssh: the list goes again once they have.
      void refreshRemoteHosts(remoteHosts)?.then(reply);
      // So does the CLI's list of background sessions, when its answer changed.
      void conversationProvider.refreshLiveSessions?.().then((changed) => {
        if (changed) reply();
      });
      break;
    }

    case 'openRemoteConversation': {
      if (!runtime || !ctx.ptyManager) break;
      const found = remoteSessionOf(configuredRemoteHosts(), msg.host, msg.sessionId);
      if (!found) break;
      const { host, session } = found;
      const deps = { store, runtime, ptyManager: ctx.ptyManager, provider: claudeProvider };
      // Running (attach), a service (its tmux only) or already open: as it is.
      if (
        session.live ||
        session.background ||
        session.service ||
        remoteAgentOf(store, host.name, session.sessionId) !== undefined
      ) {
        launchRemoteAgent(deps, host, session);
        break;
      }
      // A past session: resumed in the host's background service and
      // attached to, as the laptop resumes one (MOS-1170); a host that
      // refuses gets the tmux resume it had before.
      const key = `${host.name}:${session.sessionId}`;
      if (remoteResumesInFlight.has(key)) break;
      remoteResumesInFlight.add(key);
      void resumeRemoteSession(host, session)
        .then((resumed) => {
          if (!resumed) {
            console.log(
              `[Pixel Agents] Remote: ${host.name} did not resume ${session.sessionId.slice(0, 8)} in the background; resuming it in tmux`,
            );
          }
          launchRemoteAgent(deps, host, resumed ?? session);
        })
        .finally(() => remoteResumesInFlight.delete(key));
      break;
    }

    case 'launchRemoteAgent': {
      // A new session on a remote host (MOS-1043): only a configured host
      // and one of its folders, and only a role the list names.
      if (!runtime || !ctx.ptyManager) break;
      const host = configuredRemoteHosts().find((h) => h.name === msg.host);
      const directory = host?.directories?.find((d) => d.path === msg.directoryPath);
      if (!host || !directory) break;
      let agent: string | undefined;
      if (msg.agent !== undefined) {
        agent = configuredRoleAgents().find((role) => role.agent === msg.agent)?.agent;
        if (agent === undefined) break;
      }
      const name = agent !== undefined ? standingLaunchName(ctx, agent) : undefined;
      if (name !== undefined) {
        console.log(
          `[Pixel Agents] Standing role ${agent}: new session on ${host.name} named ${name}`,
        );
      }
      const picked = rosterPick(msg.palette, getPaletteCount());
      const deps = { store, runtime, ptyManager: ctx.ptyManager, provider: claudeProvider };
      void startRemoteSession(host, directory.path, agent, name).then((session) => {
        if (!session) return;
        // The Directory's name labels the agent (and keys its Areas); its
        // default characters dress it when nothing was picked.
        const id = launchRemoteAgent(deps, host, session, 'ssh', {
          picked,
          directory: { ...directory, source: 'user', isRepo: false },
        });
        if (id === null) return;
        // Its transcript comes with its first message: until then the card
        // goes by the role it was launched as (MOS-1196).
        if (agent !== undefined) seedProvisionalAgentSetting(id, store, null, agent);
        const recent = recordCharacterUse(picked);
        if (recent) store.broadcast(recent);
      });
      break;
    }

    case 'searchConversations': {
      if (!ctx.ptyManager || !conversationProvider) break;
      const query = conversationQueryFrom(msg);
      if (!query) break;
      send({
        type: 'conversationSearchResults',
        ...query,
        ...searchConversations(
          conversationDirectoriesFor(ctx),
          conversationProvider,
          liveSessions(store),
          query,
          liveElsewhere(store, ctx.ptyManager, conversationProvider),
          doneSessionsOf(conversationProvider),
          supersededOf(ctx),
        ),
      });
      break;
    }

    case 'setSessionDone': {
      // The card's and the search row's check: mark the session done or not
      // (standalone; the read-only gate above already refused a tokenless one).
      // A remote host's session is marked on its host (MOS-1170).
      if (!ctx.ptyManager || !conversationProvider) break;
      const host = remoteMarkHost(store, msg);
      if (host !== undefined) {
        void setRemoteSessionDone(store, conversationProvider, host, msg).catch((err) =>
          console.error('[Pixel Agents] Remote: marking failed:', err),
        );
        break;
      }
      setSessionDone(store, conversationProvider, msg);
      break;
    }

    case 'resumeConversation':
      openConversation(ctx, send, msg);
      break;

    case 'requestStandingSessions':
      sendStandingSessions(ctx, send);
      break;

    case 'openStandingSession':
      openStandingSession(ctx, send, msg);
      break;

    case 'openAgentSession': {
      // An agent's card pressed while it has no terminal here: open its
      // session as its row in the conversation list would.
      if (!ctx.ptyManager || !conversationProvider) break;
      const id = msg.id;
      const agent = typeof id === 'number' ? store.get(id) : undefined;
      if (!agent?.sessionId || ctx.ptyManager.has(agent.id)) break;
      const provider = conversationProvider;
      const { sessionId } = agent;
      const directory = conversationDirectoriesFor(ctx).find((candidate) =>
        findTranscript(provider, candidate.path, sessionId),
      );
      if (!directory) break;
      openConversation(ctx, send, { sessionId, directoryPath: directory.path });
      break;
    }

    case 'closeAgent': {
      // Two shapes now: a PTY-backed agent we launched (kill the process -- the
      // counterpart of VS Code's terminalRef.dispose()), or an external agent we
      // merely observed (dismiss the file so the scanner doesn't re-adopt it,
      // then remove). removeAgent fires agentRemoved, which httpServer maps to
      // an agentClosed broadcast.
      const closingId = msg.id as number;
      const agent = store.get(closingId);
      // The user is done with a remote session: not opened again after a
      // restart (MOS-1144). Before the terminal ends: ssh killed exits with
      // the status a lost connection has.
      if (agent?.remoteHost !== undefined) forgetRemoteOpen(agent.remoteHost, agent.sessionId);
      // A terminal on a session another terminal runs too: closing it ends
      // only the office's process, and its exit leaves the agent Headless
      // (admitTerminalAgent), as it was before the resume.
      if (
        agent &&
        ctx.ptyManager?.has(closingId) &&
        conversationProvider &&
        liveElsewhere(store, ctx.ptyManager, conversationProvider).has(agent.sessionId)
      ) {
        ctx.ptyManager.dispose(closingId);
        break;
      }
      // A Worktree agent with uncommitted files is asked about first
      // (handleCloseAgent), and closed by the answer's closeAgent.
      if (!runtime) break;
      void handleCloseAgent(store, msg, send, (id) =>
        closeStandaloneAgent(ctx.ptyManager, runtime, id),
      ).catch((err: unknown) => console.error('[Pixel Agents] Close failed:', err));
      break;
    }

    case 'stopAgentSession': {
      // The card's skull: stop the agent's background session (`claude stop`)
      // and close the agent. Only a session the CLI lists in its background
      // service, asked anew: another terminal's process is never stopped.
      const { ptyManager } = ctx;
      if (!runtime || !ptyManager || !conversationProvider?.stopBackgroundSession) break;
      const id = msg.id;
      if (typeof id !== 'number' || !store.has(id) || stopsInFlight.has(id)) break;
      stopsInFlight.add(id);
      void stopBackgroundAgent({ store, runtime, ptyManager, provider: conversationProvider }, id)
        .then((reason) => {
          if (reason !== null) send({ type: 'agentSessionStopFailed', id, reason });
        })
        .finally(() => stopsInFlight.delete(id));
      break;
    }

    case 'openPcShell':
    case 'closePcShell':
      // A PC's shell: privileged (past the gate above), and only where this
      // office opens them over /ws (the registry refuses without terminals).
      if (ctx.pcShellControl) handlePcShellMessage(ctx.pcShellControl, msg, (m) => send({ ...m }));
      break;

    case 'requestWorktrees':
      void handleRequestWorktrees(store, msg, send);
      break;

    case 'requestWorktreeOptions':
      void handleRequestWorktreeOptions(
        msg.directoryPath,
        launchDirectoryFor(ctx, msg.directoryPath as string | undefined),
        send,
      );
      break;

    case 'decideWorktree':
      void handleDecideWorktree(store, msg, send);
      break;

    case 'requestDiagnostics':
      // Point-to-point reply to the requesting socket (NOT a broadcast).
      send({ type: 'agentDiagnostics', agents: buildAgentDiagnostics(store) });
      break;

    case 'saveLayout':
      if (msg.layout) {
        // A /ws client's save: the VS Code panel learns of it through its layout
        // watcher (the standalone server has none), so don't silence it.
        writeLayoutToFile(msg.layout as Record<string, unknown>, { reportToWatchers: true });
        // An editor save over an agent's edit takes away what its undo would restore.
        ctx.officeMcp?.layoutSaved();
      }
      break;

    case 'layoutEditing':
    case 'undoAgentLayoutEdit':
    case 'layoutPicture':
    case 'charactersEditing':
    case 'undoAgentCharacterEdit':
    case 'officeMcpConsentResponse':
    case 'setOfficeMcpEnabled':
    case 'setOfficeMcpReadOnly':
    case 'startTutorial':
    case 'skipTutorialQuest':
    case 'quitTutorial':
      // The Pixel Office MCP's consent, its switches, the editing lock and undo,
      // and the tutorial that runs on it.
      ctx.officeMcp?.handleMessage(msg, ctx.client, (m) => send({ ...m }));
      break;

    case 'saveCharacterProfiles':
      // Shared with the VS Code adapter. A save that lands is broadcast to every office
      // (each draws agents from the profiles); a refused one is answered to this client.
      handleCharacterProfilesClientMessage(msg, {
        broadcast: (message) => store.broadcast(message),
        reply: send,
        store,
        sharedRefsChanged: () => {
          for (const m of sharedCharacterRefsMessages(ctx)) store.broadcast(m);
          if (ctx.ptyManager) store.broadcast(remoteLaunchHostsMessage());
        },
      });
      // A Save over an agent's Character edit takes away what its undo would restore.
      ctx.officeMcp?.charactersChanged();
      break;

    case 'saveAgentSeats':
      if (msg.seats) {
        const seats = msg.seats as Record<
          string,
          { palette?: number; repeat?: number; seatId?: string }
        >;
        // The server owns an agent's look: it picks one when the agent is
        // created (random pick, roster or Directory pick, a teammate inherits its lead's).
        // A seat save only fills in a look the agent doesn't have yet — a
        // reconnecting browser saves back the looks it had before, and those
        // must not overwrite the server's. Validate ranges to keep a remote
        // client (or a hand-edited payload) from storing out-of-range values
        // that would render as a glitch. Palette ceiling is dynamic: the
        // character profiles plus any char_N.png from external asset dirs.
        const paletteCount = getPaletteCount();
        for (const [idStr, meta] of Object.entries(seats)) {
          const id = Number(idStr);
          const agent = store.get(id);
          if (agent && agent.palette === undefined) {
            if (
              meta.palette !== undefined &&
              Number.isInteger(meta.palette) &&
              meta.palette >= 0 &&
              meta.palette < paletteCount
            ) {
              agent.palette = meta.palette;
            }
            if (
              meta.repeat !== undefined &&
              Number.isInteger(meta.repeat) &&
              meta.repeat >= 0 &&
              meta.repeat <= MAX_CHARACTER_REPEAT
            ) {
              agent.repeat = meta.repeat;
            }
          }
        }
        adapter?.saveSeats(seats);
        // Kept per session, so a resumed conversation comes back as it was.
        recordConversationLooks(store, seats);
      }
      break;

    case 'setSoundEnabled':
      adapter?.setSetting(KEY_SOUND_ENABLED, msg.enabled);
      break;

    case 'setLastSeenVersion':
      adapter?.setSetting(KEY_LAST_SEEN_VERSION, msg.version as string);
      break;

    case 'setShowDirectoryNames':
      if (typeof msg.enabled !== 'boolean') break;
      adapter?.setSetting(KEY_SHOW_DIRECTORY_NAMES, msg.enabled);
      break;

    case 'setAlwaysShowLabels':
      adapter?.setSetting(KEY_ALWAYS_SHOW_LABELS, msg.enabled);
      break;

    case 'setGhostHeadlessAgents':
      adapter?.setSetting(KEY_GHOST_HEADLESS_AGENTS, msg.enabled);
      break;

    case 'setWatchAllSessions': {
      const enabled = msg.enabled as boolean;
      adapter?.setSetting(KEY_WATCH_ALL_SESSIONS, enabled);
      if (runtime) runtime.watchAllSessions.current = enabled;
      break;
    }

    case 'setHooksEnabled': {
      const enabled = msg.enabled as boolean;
      // The provider id is echoed by the client, never originated: an unknown
      // id names nothing to install into, so it is dropped like a junk choice.
      const provider = hookProviderById(msg.providerId);
      if (!provider) break;
      void applyHooksPreference(ctx, send, provider, enabled);
      break;
    }

    case 'setUsageBridgeEnabled': {
      // Usage Bars: install (the confirmed disclosure is the consent) or
      // restore the user's status line. Every office hears the outcome.
      const provider = hookProviderById(msg.providerId);
      if (!provider?.usageBridge || typeof msg.enabled !== 'boolean') break;
      void applyUsageBridgeChoice(provider, ctx.packageRoot, msg.enabled).then((status) => {
        if (status.error) send({ ...status });
        else store.broadcast({ ...status });
      });
      break;
    }

    case 'hooksConsentResponse': {
      // Fail-closed on the provider exactly like on the choice: an id naming
      // no registered provider writes nothing.
      const provider = hookProviderById(msg.providerId);
      if (!provider) break;
      void applyConsentChoice(
        provider.id,
        msg.choice,
        standaloneConsentEffects(ctx, send, provider),
      );
      break;
    }

    case 'addExternalAssetDirectory': {
      const newPath = msg.path as string | undefined;
      if (!newPath) break;
      const cfg = readConfig();
      if (!cfg.externalAssetDirectories.includes(newPath)) {
        cfg.externalAssetDirectories.push(newPath);
        writeConfig(cfg);
      }
      send({ type: 'externalAssetDirectoriesUpdated', dirs: cfg.externalAssetDirectories });
      void ctx.onReloadAssets?.(send);
      break;
    }

    case 'removeExternalAssetDirectory': {
      const removePath = msg.path as string | undefined;
      if (!removePath) break;
      const cfg = readConfig();
      cfg.externalAssetDirectories = cfg.externalAssetDirectories.filter((d) => d !== removePath);
      writeConfig(cfg);
      send({ type: 'externalAssetDirectoriesUpdated', dirs: cfg.externalAssetDirectories });
      void ctx.onReloadAssets?.(send);
      break;
    }

    case 'saveCardOrder': {
      // Agents' cards and PC shells' cards share the one order.
      const loaded = saveCardOrder(
        adapter,
        msg.order,
        (id) => store.has(id) || ctx.pcShells?.has(id) === true,
      );
      // Every open office follows the reorder, the sender's included.
      if (loaded) store.broadcast(loaded);
      break;
    }

    case 'saveAreaMappings': {
      const rawMappings = msg.mappings;
      if (!rawMappings || typeof rawMappings !== 'object') {
        break;
      }
      const cfg = readConfig();
      cfg.standalone.areaMappings = rawMappings as Record<string, string[]>;
      writeConfig(cfg);
      // Mappings an agent's edit wrote, changed by hand: its undo no longer applies.
      ctx.officeMcp?.layoutSaved();
      break;
    }

    case 'setShowAreas': {
      const enabled = msg.enabled as boolean;
      adapter?.setSetting(KEY_SHOW_AREAS, enabled);
      break;
    }

    case 'setBypassPermissions': {
      if (typeof msg.enabled !== 'boolean' || !adapter) break;
      adapter.setSetting(KEY_BYPASS_PERMISSIONS, msg.enabled);
      // Every launch reads the persisted posture, so every office must show it:
      // a second tab still reading "off" would launch with the flag regardless.
      // Published as read back, so a failed write shows the truth, not the ask.
      store.broadcast({
        type: 'bypassPermissionsUpdated',
        enabled: adapter.getSetting(KEY_BYPASS_PERMISSIONS, false),
      });
      break;
    }

    case 'setShowHostDirectories': {
      if (typeof msg.enabled !== 'boolean' || !adapter) break;
      adapter.setSetting(KEY_SHOW_HOST_DIRECTORIES, msg.enabled);
      // The list is what changed, so every office gets it again -- the same
      // signal a Directory mutation sends.
      store.broadcast(directoriesMessage(ctx));
      break;
    }

    case 'setUploadDirectory': {
      const stored = parseUploadDirectory(msg.path);
      if (stored !== null && adapter) adapter.setSetting(KEY_UPLOAD_DIRECTORY, stored);
      // The field shows the folder as it now stands: the new one resolved, the
      // default after a reset, the old one when the path was refused.
      send(settingsSnapshot(adapter));
      break;
    }

    case 'saveDirectory':
    case 'removeDirectory':
    case 'requestDirectorySuggestions':
      // Shared with the VS Code adapter: same validation, same union, same
      // machine-wide config. Success rebroadcasts to every connected office
      // (store.broadcast fans out to all sockets); a rejection — and the
      // suggestion list — answers only the client that asked.
      // With `host`, a remote host's Directory (standalone only): checked
      // over ssh, stored in its remoteHosts entry (MOS-1057).
      if (
        ctx.ptyManager &&
        handleRemoteDirectoryClientMessage(msg, {
          broadcast: (message) => store.broadcast(message),
          reply: send,
        })
      ) {
        break;
      }
      handleDirectoryClientMessage(msg, {
        hostDirectories: () => shownHostDirectoriesFor(ctx),
        broadcast: (message) => store.broadcast(message),
        reply: send,
        suggestions: () =>
          collectDirectorySuggestions(claudeProvider, shownHostDirectoriesFor(ctx)),
        // A Directory's default characters an agent's Character edit wrote, changed by hand.
        changed: () => ctx.officeMcp?.charactersChanged(),
      });
      break;

    default:
      // focusAgent is handled entirely client-side in standalone (it focuses the
      // drawer tab, which the server has no say in). exportLayout / importLayout
      // still require IDE-specific handling.
      break;
  }
}

/**
 * Run the install/uninstall side effect, then persist the provider's preference — only after it settled and only when
 * the on-disk result agrees. Writing it first strands the user when an uninstall fails: entries keep firing while the
 * persisted hooks-off makes the next startup skip the gate entirely. Shared by the Settings toggle and the consent
 * dialog's Install (both are grants). Never rejects — it is fire-and-forget and bound by the ConsentEffects contract,
 * so a failure surfaces on the console here or nowhere.
 */
async function applyHooksPreference(
  ctx: ClientMessageContext,
  send: WsSend,
  provider: HookProvider,
  enabled: boolean,
): Promise<void> {
  try {
    await ctx.onSetHooksEnabled?.(provider.id, enabled);
    const installed = await provider.areHooksInstalled();
    if (installed === enabled) {
      setHooksEnabled(provider.id, enabled);
      // The runtime's single hooksEnabled ref gates the CLAUDE scanners; it
      // follows only the Claude provider until the scanners grow per-provider
      // awareness alongside the Settings UI.
      if (ctx.runtime && provider.id === claudeProvider.id) {
        ctx.runtime.hooksEnabled.current = enabled;
      }
    }
    // Always report the ACTUAL install state — the toggle expresses intent,
    // not outcome (the installer refuses to touch an unparseable file).
    send({ type: 'hooksStatus', providerId: provider.id, installed });
  } catch (err) {
    console.error('[Pixel Agents] Applying the hooks preference failed:', err);
  }
}

/**
 * This surface's half of carrying out a consent answer for one provider. The choice→action rule and the write order
 * live in the shared consent modules; only these effects are standalone-specific (console, socket), each bound to the
 * one provider being answered.
 */
function standaloneConsentEffects(
  ctx: ClientMessageContext,
  send: WsSend,
  provider: HookProvider,
): ConsentEffects {
  return {
    setHooksEnabled: (enabled) => applyHooksPreference(ctx, send, provider, enabled),
    uninstallHooks: async () => {
      // The same side effect the toggle runs, minus the preference write. The
      // catch keeps the never-reject contract true by construction — the host
      // callback's own contract is unstated.
      try {
        await ctx.onSetHooksEnabled?.(provider.id, false);
      } catch (err) {
        console.error('[Pixel Agents] Hook uninstall failed:', err);
      }
    },
    areHooksInstalled: () => provider.areHooksInstalled(),
    syncHooksPreferenceOff: () => {
      // Durable writes are the executor's own atomic recordHooksDecline; this
      // only mirrors the live runtime ref the CLAUDE scanners read, so another
      // provider's answer can never flip Claude's fallback behavior.
      if (ctx.runtime && provider.id === claudeProvider.id) {
        ctx.runtime.hooksEnabled.current = false;
      }
    },
    reportHooksStatus: async () => {
      try {
        send({
          type: 'hooksStatus',
          providerId: provider.id,
          installed: await provider.areHooksInstalled(),
        });
      } catch {
        // Never let a status broadcast mask the error already surfaced.
      }
    },
  };
}

function handleWebviewReady(send: WsSend, ctx: ClientMessageContext): void {
  const { store, runtime, cache } = ctx;
  const adapter = store.getAdapter();

  // 0. Access, first: a read-only office hides every control that would send
  // a change (all refused by refuseReadOnly), so it must know before it draws
  // them.
  send({ type: 'officeAccess', readOnly: ctx.privileged !== true });

  // 1. Provider capabilities (must arrive before any agent messages)
  send({
    type: 'providerCapabilities',
    readingTools: [...claudeProvider.readingTools],
    subagentToolNames: [...claudeProvider.subagentToolNames],
  });

  // 1b. Terminal availability. Gates the whole terminal UI (the + Agent button
  // and the drawer), so it must land before the client can act on agents.
  // Absent ptyManager = VS Code embedded mode, which owns its own terminals and
  // must not be told the standalone terminal is unavailable.
  // Availability is per CONNECTION, not per server: an untokened client is told
  // the terminal is unavailable (with the reason) because launchAgent and the
  // terminal socket would refuse it anyway -- better a disabled button that
  // says why than one that silently does nothing.
  if (ctx.ptyManager) {
    const privileged = ctx.privileged === true;
    send({
      type: 'terminalAvailability',
      available: privileged && ctx.ptyManager.isAvailable(),
      reason:
        ctx.ptyManager.unavailableReason() ??
        (privileged ? undefined : TERMINAL_REQUIRES_TOKEN_REASON),
    });
  }

  // 2. Character profiles (the cast agents are drawn from), then the assets
  //    (from server cache, loaded at startup via pngjs)
  send(characterProfilesLoadedMessage());
  send(recentCharactersMessage());
  if (cache) {
    send({ type: 'characterSpritesLoaded', characters: cache.characters.characters });
    if (cache.pets) {
      send({
        type: 'petSpritesLoaded',
        pets: cache.pets.pets,
        petNames: cache.pets.manifests.map((m) => m.name),
      });
    }
    if (cache.floorTiles) {
      send({ type: 'floorTilesLoaded', sprites: cache.floorTiles });
    }
    if (cache.wallTiles) {
      send({ type: 'wallTilesLoaded', sets: cache.wallTiles });
    }
    if (cache.carpetTiles) {
      send({ type: 'carpetTilesLoaded', sets: cache.carpetTiles });
    }
    if (cache.furniture) {
      send({
        type: 'furnitureAssetsLoaded',
        catalog: cache.furniture.catalog,
        sprites: Object.fromEntries(cache.furniture.sprites),
      });
    }
  }

  // 3. Layout is sent AFTER existingAgents — see step 7 below. The webview
  // buffers agents from existingAgents and only materializes them on the next
  // layoutLoaded (useExtensionMessages.ts: "Buffer agents — they'll be added
  // in layoutLoaded"), so layout-first would leave a client that connects
  // after agent creation with no characters.

  // 4. Settings (from adapter, with sensible defaults when adapter is absent)
  const cfg = readConfig();
  const settings = settingsSnapshot(adapter);
  const { watchAllSessions, hooksEnabled } = settings;
  send(settings);

  // 4a. Actual install state, distinct from the hooksEnabled preference —
  // hooksEnabled defaults true while first-run consent is still pending. The
  // provider checks are async, so these land as follow-ups right after the
  // synchronous handshake; the webview's default (not installed) is the safe
  // assumption until each arrives. One status + at most one ask PER PROVIDER.
  const hookAsks: Array<Promise<void>> = [];
  for (const provider of hookProviders) {
    // One provider's unreadable settings file must degrade to
    // installed=false (matching the executor's fail-closed read: no choice
    // ever uninstalls on a guess) rather than surface as an unhandled
    // rejection that can take the process down — and must never block the
    // other providers' statuses.
    const ask = provider
      .areHooksInstalled()
      .catch((err: unknown) => {
        console.error(`[Pixel Agents] hooks status check failed for provider ${provider.id}:`, err);
        return false;
      })
      .then((installed) => {
        send({ type: 'hooksStatus', providerId: provider.id, installed });
        // 4a-bis. First-run consent, asked in the app: this connect is the moment the user can be asked, so the ask
        // rides the handshake and consentGate owns every condition (VS Code calls the same function). The record is
        // re-read here rather than taken from startup — another tab may have answered while this one loaded.
        // Dismissing sends nothing, so the ask returns on the next connect: fail-closed, never nagging in-session.
        const request = hooksConsentRequest(
          {
            installed,
            hooksEnabled: getHooksEnabled(provider.id),
            consentAnswered: getHooksConsent(provider.id) !== 'unanswered',
            privileged: ctx.privileged === true,
          },
          provider,
        );
        if (request) send({ ...request }); // spread: WsSend takes an index-signature shape
      });
    hookAsks.push(ask);
  }

  // 4a-ter. The Pixel Office MCP: its settings, and its Intro step while
  // unanswered — privileged clients only, and the ask strictly AFTER the hooks
  // asks, so an office asked both opens the full tour with this step after
  // the hooks one (an office asked only this shows the step alone).
  // What the editor's "Undo <agent>'s edit" would revert comes with it.
  if (ctx.privileged) {
    ctx.officeMcp?.handshake((m) => send({ ...m }), Promise.allSettled(hookAsks));
  }

  // 4a-quater. Usage bars, the goals panel and the ticket strip: the operator's own data,
  // privileged clients only.
  if (ctx.privileged) {
    for (const message of usageSnapshotMessages()) send({ ...message });
    send({ ...goalsLoadedMessage() });
    send({ ...ticketsLoadedMessage(ctx.store) });
  }

  // 4a-quinquies. The Worktrees we made, privileged clients only: one waiting on
  // a decision opens its dialog in this office too. Async (git reads); lands
  // as a follow-up to the handshake.
  if (ctx.privileged) sendWorktreesSnapshot(store, send);

  // 4b. Directory→Area mappings (must arrive before existingAgents so the
  // webview seat-preference logic has the dict when characters are created).
  send({
    type: 'areaMappingsLoaded',
    mappings: cfg.standalone.areaMappings ?? {},
  });

  // 4c. Directories: the user-defined ones from the shared config merged with
  // standalone's native context, the directory the server was started from —
  // one read-only host entry, the counterpart of VS Code contributing its
  // workspace folders. Gated on ptyManager for the same reason
  // terminalAvailability is: no ptyManager means VS Code embedded mode, whose
  // adapter contributes its own Directories.
  if (ctx.ptyManager) {
    send(directoriesMessage(ctx));
    // 4d. The agents with a role the launch roster offers first, read anew
    // on every connect (the list is written by hand).
    send({ type: 'roleAgentsLoaded', agents: configuredRoleAgents() });
    // 4d'. Which standing roles run right now, so their cards say so from
    // the first look (the roster asks again when it opens).
    if (ctx.privileged) {
      send({ type: 'standingSessionsLoaded', ...standingSessionsOf(ctx) });
    }
    // 4e. The remote hosts the + can start a session on, with their folders.
    send(remoteLaunchHostsMessage());
  }

  // Sync runtime refs with the persisted settings so scanners behave correctly
  // from the first tick after a server restart.
  if (runtime) {
    runtime.watchAllSessions.current = watchAllSessions;
    runtime.hooksEnabled.current = hooksEnabled;
  }

  // 5. Restore persisted external agents (standalone only; VS Code handles its own restore)
  runtime?.restoreExternalAgents();
  // A restored agent may still be on a session a /clear left behind: move it
  // to the session that continues it before the office is told of it.
  const supersede = supersedeDepsOf(ctx);
  if (supersede) reconcileSupersededAgents(supersede);

  // 6. Existing agents (either just restored, or from VS Code adapter if present)
  const agentIds: number[] = [];
  const directoryNames: Record<number, string> = {};
  const externalAgents: Record<number, boolean> = {};
  const persistedSeats = adapter?.loadSeats() ?? {};
  const agentMeta: Record<number, { palette?: number; repeat?: number; seatId?: string }> = {};
  for (const [id, agent] of store) {
    agentIds.push(id);
    if (agent.directoryName) {
      directoryNames[id] = agent.directoryName;
    }
    if (agent.isExternal) {
      externalAgents[id] = true;
    }
    const persisted = persistedSeats[String(id)];
    agentMeta[id] = {
      palette: agent.palette,
      repeat: agent.repeat,
      seatId: persisted?.seatId,
    };
  }
  // Before the agents, so their cards appear in order rather than reshuffle.
  send(cardOrderMessage(adapter));
  send({
    type: 'existingAgents',
    agents: agentIds,
    agentMeta,
    directoryNames,
    externalAgents,
    worktrees: existingAgentWorktrees(store),
    nicknames: existingAgentNicknames(store),
  });

  // 6b. The live PC shells, privileged offices only: a view-only office sees
  // the agents, never the operator's shells (no card, no Directory). Every
  // office is told which pieces are in use: the PC lit, its label "Busy".
  if (ctx.pcShells) {
    if (ctx.privileged) send({ ...ctx.pcShells.message() });
    send({ ...ctx.pcShells.inUseMessage() });
  }

  // 7. Layout last (see step 3): flushes the webview's buffered existingAgents
  // into characters once seats are rebuilt.
  const savedLayout = readLayoutFromFile();
  send({ type: 'layoutLoaded', layout: savedLayout ?? cache?.defaultLayout ?? null });

  // 8. Agent state, AFTER layoutLoaded -- the characters they target only
  // exist once the layout flush creates them. Without this a reconnecting
  // client shows bare characters until each agent takes another turn.
  resendAgentActivity(send, store);
  // 8b. Visits, after the activity a reconnect replays (visits.ts).
  for (const message of visitSnapshot(store)) send({ ...message });

  // 9. Re-announce live terminals AFTER existingAgents, so a browser that
  // reloaded (or a second tab) rebuilds its drawer tabs. The PTY outlives the
  // socket, so these sessions are still attachable and their scrollback replays
  // on connect. Privileged connections only: an untokened client was told the
  // terminal is unavailable and could not attach anyway.
  if (ctx.ptyManager && ctx.privileged) {
    for (const id of agentIds) {
      const agent = store.get(id);
      if (agent && ctx.ptyManager.has(id)) {
        send({ ...terminalSessionOpenedMessage(agent) });
      }
    }
  }

  // 10. Which agents' sessions run in the background (their card can stop
  // one), where this server can stop them: broadcast on change from here on
  // (watchBackgroundSessionAgents).
  if (ctx.ptyManager && conversationProvider?.stopBackgroundSession) {
    send({ ...agentBackgroundSessionsMessage(store, conversationProvider) });
  }

  // 11. Each agent's session and its done mark (the card's check), where this
  // server reads the marks: broadcast on change from here on (watchSessionMarks).
  if (ctx.ptyManager && conversationProvider?.sessionMarks) {
    send({ ...agentSessionMarksMessage(store, conversationProvider) });
  }
}

/**
 * The settingsLoaded snapshot: sent on connect, and re-sent to a read-only
 * client whose setting change was refused (refuseReadOnly), so its optimistic
 * toggle snaps back to the truth.
 */
function settingsSnapshot(adapter: StateAdapter | undefined) {
  return {
    type: 'settingsLoaded',
    soundEnabled: adapter?.getSetting(KEY_SOUND_ENABLED, true) ?? true,
    lastSeenVersion: adapter?.getSetting(KEY_LAST_SEEN_VERSION, '') ?? '',
    extensionVersion: process.env.PIXEL_AGENTS_VERSION ?? '',
    watchAllSessions: adapter?.getSetting(KEY_WATCH_ALL_SESSIONS, false) ?? false,
    alwaysShowLabels: adapter?.getSetting(KEY_ALWAYS_SHOW_LABELS, false) ?? false,
    ghostHeadlessAgents: adapter?.getSetting(KEY_GHOST_HEADLESS_AGENTS, false) ?? false,
    // A single boolean carrying the CLAUDE provider's preference until the
    // Settings UI grows a per-provider list -- its sole webview reader is the
    // hooks tooltip gate.
    hooksEnabled: getHooksEnabled(claudeProvider.id),
    externalAssetDirectories: readConfig().externalAssetDirectories,
    showAreas: adapter?.getSetting(KEY_SHOW_AREAS, false) ?? false,
    bypassPermissions: adapter?.getSetting(KEY_BYPASS_PERMISSIONS, false) ?? false,
    showHostDirectories: adapter?.getSetting(KEY_SHOW_HOST_DIRECTORIES, false) ?? false,
    showDirectoryNames: adapter?.getSetting(KEY_SHOW_DIRECTORY_NAMES, true) ?? true,
    uploadDirectory: uploadDirectoryOf(adapter),
  } as const;
}

/** Where files sent to a terminal are saved on this host, absolute: the
 *  user's setting, else our own uploads folder (terminal/fileUploads.ts). */
export function uploadDirectoryOf(adapter: StateAdapter | undefined): string {
  return resolveUploadDirectory(adapter?.getSetting(KEY_UPLOAD_DIRECTORY, '') ?? '');
}

/** Message types already reported as refused, so a read-only client that keeps
 *  sending (seat saves, layout saves) logs once per type, not per message. */
const reportedRefusals = new Set<string>();

/**
 * Drop a message from a read-only (unprivileged) client. Where the UI changes
 * optimistically before the server answers, the refused client is re-sent the
 * real state so the control snaps back instead of showing a change that was
 * never made -- the same "answer with the truth" rule as a failed hooks install.
 */
function refuseReadOnly(
  msg: Record<string, unknown>,
  send: WsSend,
  ctx: ClientMessageContext,
): void {
  const type = String(msg.type);
  if (!reportedRefusals.has(type)) {
    reportedRefusals.add(type);
    console.warn(
      `[Pixel Agents] Ignoring ${type} from a read-only client. Changes need the tokened URL the CLI printed (at localhost or an --allowed-host name).`,
    );
  }
  switch (msg.type) {
    case 'setHooksEnabled': {
      const provider = hookProviderById(msg.providerId);
      if (!provider) return;
      void provider
        .areHooksInstalled()
        .then((installed) => send({ type: 'hooksStatus', providerId: provider.id, installed }));
      return;
    }
    case 'setSoundEnabled':
    case 'setAlwaysShowLabels':
    case 'setGhostHeadlessAgents':
    case 'setWatchAllSessions':
    case 'setShowAreas':
    case 'setBypassPermissions':
    case 'setShowHostDirectories':
    case 'setShowDirectoryNames':
    case 'setUploadDirectory':
      send(settingsSnapshot(ctx.store.getAdapter()));
      return;
    case 'addExternalAssetDirectory':
    case 'removeExternalAssetDirectory':
      send({
        type: 'externalAssetDirectoriesUpdated',
        dirs: readConfig().externalAssetDirectories,
      });
      return;
    case 'saveCardOrder':
      // The bar showed the reorder already: put it back.
      send(cardOrderMessage(ctx.store.getAdapter()));
      return;
    case 'saveAreaMappings':
      send({ type: 'areaMappingsLoaded', mappings: readConfig().standalone.areaMappings ?? {} });
      return;
    case 'saveCharacterProfiles':
      // Answered like any refused save, so the editor drops the edit instead of keeping it.
      send(refusedSaveAnswer(msg));
      return;
  }
}
