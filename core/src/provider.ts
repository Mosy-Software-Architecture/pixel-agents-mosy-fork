/**
 * Provider abstraction for AI agent tools.
 *
 * Only HookProvider ships today (Claude Code). Transcript-polling and push-based
 * provider types will be added when a real second provider (Codex, Goose,
 * Discord, etc.) actually lands, derived from that provider's needs rather than
 * speculation.
 */

import type {
  CliSignInAccount,
  PermissionMode,
  UsageEndpointStatus,
  UsagePlanWindow,
  UsageWindow,
} from './messages.js';
import type { TeamProvider } from './teamProvider.js';

// ── Normalized Events (all provider types produce these) ──────

export type AgentEvent =
  | {
      kind: 'toolStart';
      toolId: string;
      toolName: string;
      input?: unknown;
      /** True when the tool was spawned to run in the background (e.g. Claude's
       *  `run_in_background` on Agent/Task). Handlers use this to suppress ghost
       *  sub-agent characters for teammate spawns. */
      runInBackground?: boolean;
      /** The tool runs inside a sub-agent sharing the session (Claude names it
       *  with `agent_id`), not in the agent's own turn. */
      fromSubagent?: boolean;
    }
  | { kind: 'toolEnd'; toolId: string; fromSubagent?: boolean }
  | {
      kind: 'turnEnd';
      /** True for a late idle report rather than the turn end itself
       *  (Claude's Notification(idle_prompt), sent about a minute after ANY
       *  turn that got no new prompt). It ends a turn nothing else ended and
       *  is ignored otherwise: an agent waits for input only while it asks
       *  something (`inputRequestTools`), never because it went quiet. */
      idle?: boolean;
    }
  | {
      kind: 'subagentStart';
      parentToolId: string;
      toolId: string;
      toolName: string;
      input?: unknown;
      runInBackground?: boolean;
    }
  | {
      kind: 'subagentEnd';
      parentToolId: string;
      toolId: string;
      /** The stopped sub-agent's own transcript, when the CLI names it: tells
       *  WHICH of a lead's in-process teammates finished. */
      agentTranscriptPath?: string;
    }
  | {
      kind: 'subagentTurnEnd';
      parentToolId: string;
      /** 'idle' = subagent is idle and ready for more work; 'completed' = subagent
       *  reported its task done. Some providers emit only one; both route to the
       *  same handler but with different downstream cleanup. */
      reason: 'idle' | 'completed';
    }
  | { kind: 'progress'; toolId: string; data: unknown }
  | {
      kind: 'permissionRequest';
      /** The request is the agent asking the user a question (Claude's
       *  AskUserQuestion), not a tool waiting for approval: the agent is
       *  Waiting for input until its answer lands. */
      question?: boolean;
    }
  | {
      kind: 'sessionStart';
      source?: string;
      /** For external-session adoption: path to the session's transcript file
       *  (if the provider uses one). Undefined for providers without transcripts. */
      transcriptPath?: string;
      /** Working directory the session was started in. Used to match pending
       *  external sessions against known Directories. */
      cwd?: string;
    }
  | { kind: 'sessionEnd'; reason?: string };

/**
 * Where a session runs now, as one signal tells it: a hook payload (every
 * event names its working folder and transcript) or a transcript record that
 * says the session moved (Claude: EnterWorktree / ExitWorktree write
 * `relocated` and `worktree-state`). The runtime follows the agent when this
 * differs from where it was (server/src/agentMoves.ts).
 */
export interface SessionWhereabouts {
  /** The folder the session runs in now. */
  cwd?: string;
  /** Where the CLI says the transcript is now. A hint only: it is followed
   *  when that file exists (Claude's `-p` sessions name a file never made). */
  transcriptPath?: string;
  /** The branch checked out there, when the signal names it. */
  branch?: string;
}

// ── Account usage (plan rate limits) ──────────────────────────

/** The account's plan limits as one report states them (windows on the wire
 *  type, `UsageWindow`). Each window may be absent on its own. */
export interface ReportedUsage {
  fiveHour?: UsageWindow;
  sevenDay?: UsageWindow;
}

/** One read of the provider's usage endpoint: the windows it reported (the
 *  5-hour and weekly ones also as a ReportedUsage, for the two main bars), or
 *  why there was no answer. */
export type PolledUsage =
  | { status: 'ok'; usage: ReportedUsage; windows: UsagePlanWindow[] }
  | { status: Exclude<UsageEndpointStatus, 'ok'> };

/** One session's context as the CLI itself measures it (Claude: the status
 *  line's `context_window`), which the office's gauge prefers over its own
 *  transcript estimate. */
export interface ReportedContext {
  sessionId: string;
  /** Share of the window in use, 0-100. */
  usedPercentage: number;
  /** The session's window, in tokens. */
  windowTokens: number;
}

/**
 * How a provider reports the account's plan usage to the server: a small
 * script the CLI runs, installed into the CLI's own settings (Claude: the
 * status line, which is the only place Claude Code hands out its rate
 * limits). The script POSTs to `/api/usage/:providerId`; the provider turns
 * the body into a ReportedUsage. Install is always an explicit user choice.
 */
export interface UsageBridge {
  /** One line on what it shows: the Intro's checkbox text. Absent = a
   *  generic line naming the CLI (the server's `usageBridgeStatus`). */
  readonly summary?: string;
  /** What installing writes, what data moves, how to undo it — shown before
   *  the user confirms (paragraphs split on blank lines). */
  readonly disclosure: string;
  /** Whether the bridge is installed in the CLI's settings. */
  isInstalled(): boolean;
  /** Copy the bridge script from `packageRoot` (the extension / npm package
   *  root, holding dist/hooks/) and install it. Throws, before any write, when
   *  it cannot be installed without rewriting something the user wrote. */
  install(packageRoot: string): Promise<void>;
  /** Restore the CLI's settings to what they were. Throws when it cannot. */
  uninstall(): Promise<void>;
  /** Re-copy an installed bridge's script (startup: a new version ships a new
   *  script). No-op when not installed. */
  refreshScript(packageRoot: string): void;
  /** Validate a report POSTed by the script; null for anything malformed. */
  normalizeReport(raw: unknown): ReportedUsage | null;
  /** The reporting session's context from the same POST; null when it
   *  carries none (before the session's first response) or is malformed. */
  normalizeContext(raw: unknown): ReportedContext | null;
  /** Optional second source: read the account's usage straight from the
   *  provider's usage endpoint (Claude: the one `/usage` reads, with the CLI's
   *  own OAuth token), which reports every window, not only what the status
   *  line forwards. The server polls it while the bridge is installed and a
   *  privileged office is connected. Never rejects. */
  pollUsage?(): Promise<PolledUsage>;
}

/**
 * What a CLI records about a session besides its activity: the name and
 * colour the user gave it and the agent definition it runs as. Read from the
 * session's transcript by the provider (HookProvider.sessionInfo).
 */
export interface SessionInfo {
  /** The session's name: the user's own (a rename), else the one the CLI
   *  generated. */
  title?: string;
  /** True when `title` is the user's own: a generated one never replaces it. */
  titleIsUsers?: boolean;
  /** The colour the user marked the session with, as the CLI names it
   *  (lower case, e.g. "red"). The office tints the names it knows. */
  color?: string;
  /** The agent definition the session runs as (Claude: `--agent`). */
  agentSetting?: string;
  /** True while `agentSetting` is not the transcript's but a stand-in until
   *  the transcript is written (MOS-1196): the agent the office launched the
   *  session with, else the one the CLI's registry says it runs as. The
   *  transcript's first lines replace it, or drop it when they name none. */
  agentSettingProvisional?: boolean;
}

/** One transcript record's news about its session (HookProvider.sessionInfoFromRecord).
 *  `undefined` in a colour or agent setting: the user cleared it. */
export type SessionInfoRecord =
  | { kind: 'title'; title: string; byUser: boolean }
  | { kind: 'color'; color: string | undefined }
  | { kind: 'agentSetting'; agentSetting: string | undefined };

/** A session of the CLI running right now on this host, in any terminal, as
 *  the CLI itself registers it (HookProvider.liveSessions). */
/**
 * Done marks: sessions the user (or a tool acting for them) called finished.
 * The sidebar hides a done conversation from its lists (the search still
 * finds it) and the agent card shows a check. A mark holds until a user
 * prompt follows it in the session's transcript; from then on the session is
 * not done, whatever the file says.
 */
export interface SessionMarks {
  /** The sessions marked done whose mark still holds, by session id: when
   *  they were marked (ms since the epoch). A missing or unreadable file is
   *  no marks. */
  doneSessions(): ReadonlyMap<string, number>;
  /** Mark a session done, or take its mark off, as the office. Every write
   *  also drops the marks of sessions whose transcript is gone and of those
   *  a user prompt has voided. Throws when the file can't be written. */
  setDone(sessionId: string, done: boolean): void;
  /** Call `onChange` whenever the marks file changes on disk (another tool's
   *  write; the office's own writes are not reported). Returns the stop. */
  watch(onChange: () => void): () => void;
}

export interface LiveCliSession {
  sessionId: string;
  /** The process running it. Absent for a background session whose worker is
   *  not running right now (the CLI still lists it, and attaching starts it). */
  pid?: number;
  /** The session's name, as the CLI shows it. */
  name?: string;
  /** What the process is doing, in the CLI's words (Claude: busy, idle,
   *  waiting, shell). */
  status?: string;
  /** Where it runs: in a terminal (`interactive`, the default) or under the
   *  CLI's background service with no terminal (`background`, Claude's
   *  `claude --bg`), where opening it means attaching to it. */
  kind?: 'interactive' | 'background';
  /** A background session's own id for the CLI's commands (Claude: the short
   *  id `claude attach <id>` takes). */
  backgroundId?: string;
  /** A background session's state, in the CLI's words (Claude: working,
   *  blocked, ...): `blocked` waits for the user. */
  state?: string;
  /** The working directory the process runs in, when the CLI records it. */
  cwd?: string;
  /** When the process started (ms since the epoch), when the CLI records it:
   *  with `pid`, it tells one process from a later one given the same pid. */
  startedAt?: number;
  /** The agent definition the process runs as, when the CLI records it
   *  (Claude: the registry's `agent`, from `--agent`). Less sure than the
   *  transcript: it once named another role than the session ran as. */
  agent?: string;
}

/** Where a transcript's session starts and ends in time, and how it began
 *  (HookProvider.transcriptSpan). */
export interface TranscriptSpan {
  /** The first record's timestamp (ms since the epoch); undefined when no
   *  record in the head carries one. */
  firstAt?: number;
  /** The last record's timestamp (ms since the epoch); undefined when no
   *  record in the tail carries one. */
  lastAt?: number;
  /** The session began by clearing another one (Claude: its first records
   *  hold the `/clear` command): the transcript a `/clear` starts. */
  cleared?: boolean;
}

/** When the user last spoke to a session and when its agent last did
 *  something (HookProvider.transcriptRecency, recencyFromRecord): the agent
 *  card's ring and the age after its "Idle". Both in ms since the epoch. */
export interface TranscriptRecency {
  /** The newest prompt the user typed (Claude: isUserPrompt's rule). */
  promptAt?: number;
  /** The newest record the agent wrote: model output, a tool's result or
   *  progress, a turn's end. Not the user's own text. */
  activityAt?: number;
}

/** A session started in the CLI's background service
 *  (HookProvider.startBackgroundSession). */
export interface BackgroundSessionStart {
  sessionId: string;
  /** The id the CLI's commands take (Claude: `claude attach <id>`). */
  backgroundId: string;
}

// ── CLI sign-in ───────────────────────────────────────────────

/** A provider's sign-in, as the office drives it: read whether the CLI is signed in, and run one sign-in at a time. */
export interface CliSignIn {
  /** Whether the CLI is signed in on this machine, asked of the CLI itself (`signedIn` false when it cannot say).
   *  `planLimits` false = the account signed in has no plan limits to report (a pay-per-use API account), so the
   *  usage bars have nothing to show; absent = it has, or the CLI does not say. */
  status(): Promise<CliSignInState>;
  /** Start a sign-in. `openBrowser` lets the CLI open a browser on this machine, where signing in finishes with no
   *  code; without it nothing is opened here and the office opens `url` wherever it is shown. */
  begin(options: { openBrowser: boolean; account: CliSignInAccount }): CliSignInAttempt;
}

export interface CliSignInState {
  signedIn: boolean;
  planLimits?: boolean;
}

/** One sign-in under way. */
export interface CliSignInAttempt {
  /** The page to sign in on, once the CLI named it; rejects when the attempt ends before it did. */
  readonly url: Promise<string>;
  /** Hand over the code the page ended on. */
  submitCode(code: string): void;
  /** Settles when the attempt ends: signed in, or why not, in words for the user. Never rejects. */
  readonly done: Promise<{ ok: true } | { ok: false; reason: string }>;
  /** End it now. `done` then settles as not signed in. */
  cancel(): void;
}

// ── Hook-based Provider (CLIs with hooks APIs) ────────────────

/**
 * How a CLI packages instructions it loads for one session as a skill. The
 * office names the skill (`plugin` is the namespace, `id` the skill) and
 * writes its words; the folder layout, the file format and how the skill is
 * invoked are the CLI's.
 */
export interface SkillPackaging {
  /** The message that makes a session follow the skill (Claude: its slash
   *  command, `/<plugin>:<id>`). */
  command(plugin: string, id: string): string;
  /** How the CLI names the skill to the agent running it (Claude:
   *  `<plugin>:<id>`). */
  skillName(plugin: string, id: string): string;
  /** Write the skill under `dir` in the CLI's own layout, over any files of
   *  the same names already there (others are left alone), and return the
   *  folder a launch names in `pluginDirs`. Throws when it can't be written. */
  write(
    dir: string,
    skill: {
      plugin: string;
      pluginDescription: string;
      id: string;
      description: string;
      title: string;
      instructions: string;
    },
  ): string;
}

/**
 * How a CLI keeps a repo's git worktrees and files their sessions. The office
 * puts the Worktrees it creates in the same folder, so the CLI files their
 * sessions with the repo's own, and reads the CLI's own worktrees from there.
 * Shared code knows neither the folder, nor how a session dir is named, nor
 * the CLI's lock and settings: it asks this, through
 * server/src/worktreeLocation.ts, which picks the one provider whose
 * convention the office follows (where a folder's session dirs are is still
 * the provider's `getSessionDirs`).
 */
export interface WorktreeConvention {
  /** The worktrees folder under a repo root, as path segments (Claude:
   *  `.claude`, `worktrees`). */
  readonly folder: readonly string[];
  /** The name of the session dir of the folder at `folderPath`, whether or
   *  not either exists. */
  sessionDirName(folderPath: string): string;
  /** The worktree whose sessions the session dir named `dirName` holds, when
   *  it is a worktree of the repo whose own session dir is named
   *  `repoDirName`: the worktree folder's name as the dir name spells it
   *  (which may have lost characters), else null. */
  worktreeOfSessionDir(dirName: string, repoDirName: string): string | null;
  /** The process a git worktree lock of this CLI's names, read from the
   *  lock's reason (Claude: `claude session <name> (pid N …)`), or null when
   *  the reason names none. Whether that process still runs is the caller's
   *  check. Undefined = this CLI locks no worktrees. */
  lockHolder?(lockReason: string): number | null;
  /** Folders (relative to the repo root) a new Worktree of `repoPath` links to
   *  the main checkout instead of copying, as this CLI's own settings list them
   *  (Claude: `worktree.symlinkDirectories`, user and project scope).
   *  Undefined = this CLI has no such setting. */
  symlinkDirectories?(repoPath: string): string[];
}

export interface HookProvider {
  readonly kind: 'hook';
  readonly id: string;
  readonly displayName: string;
  /** Protocol version. Server refuses to dispatch events from a provider whose
   *  version it doesn't understand. Bump on every breaking change to AgentEvent
   *  / TeamProvider / HookProvider. Start at 1. */
  readonly protocolVersion: number;

  /** Normalize a raw hook event payload into an AgentEvent.
   *  Each CLI sends different JSON (Claude: snake_case, Copilot: camelCase, etc.)
   *  The provider translates to the common AgentEvent format.
   *  Return null for events we should ignore. */
  normalizeHookEvent(raw: Record<string, unknown>): {
    sessionId: string;
    event: AgentEvent;
    /** Where the session runs as of this event (every event, not only
     *  sessionStart): how the runtime notices an agent that moved. */
    where?: SessionWhereabouts;
  } | null;

  /** Install hook scripts that POST to our server. */
  installHooks(serverUrl: string, authToken: string): Promise<void>;
  /** Remove installed hook scripts. */
  uninstallHooks(): Promise<void>;
  /** Check if hooks are currently installed. */
  areHooksInstalled(): Promise<boolean>;
  /** First-run consent copy for THIS provider's hook install: the headline labels the ask, the summary is its one line
   *  beside the Intro's checkbox, the disclosure its full terms behind "Read more" (what is written, what data moves,
   *  how to undo). The method, the headline and the disclosure are required — a provider that installs anything must
   *  state its terms, and the gate ships them verbatim so no client copy can drift; the summary is optional (absent =
   *  the headline stands in for it). */
  consentDisclosure(): { headline: string; summary?: string; disclosure: string };
  /** Whether the provider's CLI is installed on this machine (the Intro's "get Claude Code" step shows only when it
   *  isn't). Absent = assumed installed. */
  isCliInstalled?(): boolean;
  /** Signing the CLI in to its account, where the provider can run that for the office (the Intro's sign-in step,
   *  which holds the choices back until it is done). Absent = the office never asks and counts the CLI signed in. */
  readonly cliSignIn?: CliSignIn;
  /** The keys that say yes to the CLI's own "do you trust this folder?" question when `screen` (a terminal's visible
   *  text) shows it, else null. Only read where the operator started the office saying its folders are trusted
   *  (standalone's --trust-directories): the office then answers for the agents it launches. Absent = never answered. */
  trustPromptKeys?(screen: string): readonly ('up' | 'down' | 'enter')[] | null;

  /** Format tool status for display (e.g., "Read" -> "Reading foo.ts") */
  formatToolStatus(toolName: string, input?: unknown): string;
  /** Tools that don't trigger permission timers */
  readonly permissionExemptTools: ReadonlySet<string>;
  /** Tools whose call asks the user something and waits for the answer
   *  (Claude: AskUserQuestion, ExitPlanMode). While one runs the agent is
   *  waiting for input, not working, and a permission request for it is the
   *  question itself, not an approval. Also listed in permissionExemptTools. */
  readonly inputRequestTools?: ReadonlySet<string>;
  /** Tools that spawn sub-agent characters */
  readonly subagentToolNames: ReadonlySet<string>;
  /** Tools that should show the "reading" character animation instead of "typing".
   *  The provider classifies tools as read-like or write-like; the webview renders
   *  the animation. Allows new providers to override without webview edits. */
  readonly readingTools: ReadonlySet<string>;
  /** Terminal name prefix used when launching this CLI. Used by the extension to
   *  match VS Code terminals to agents for heuristic adoption. */
  readonly terminalNamePrefix?: string;

  /** Context window, in tokens, for a model id this CLI reports in its
   *  transcripts. Transcripts state token usage but never the limit it counts
   *  against, so only the provider can say — and getting it wrong is visible:
   *  the office renders usage/window as a context gauge over every character.
   *  Return undefined for an unrecognized model; the runtime then keeps its
   *  previous estimate and widens it if a context ever exceeds it. */
  contextWindowForModel?(model: string | undefined): number | undefined;

  // ── Optional file fallback (heuristic mode) ──

  /** Session directories to scan. Undefined = no file fallback. */
  getSessionDirs?(workspacePath: string): string[];
  /** Session directories of the folders below `workspacePath` (never its
   *  own, getSessionDirs): a session that started there and moved into a
   *  folder under it (a worktree, a subrepo) is filed under that folder. The
   *  sidebar lists them under the Directory. Undefined = sessions are filed
   *  only where they started. */
  getNestedSessionDirs?(workspacePath: string): string[];
  /** The working directory a transcript's session runs in, as the transcript
   *  records it (the folder it is filed under, for a session that moved),
   *  or undefined when it records none. A resume of a session filed below
   *  its Directory runs there. */
  transcriptCwd?(transcriptPath: string): string | undefined;
  /** Root directories containing every session this provider may have started
   *  (across all workspaces). Used by global session discovery / "Watch All
   *  Sessions". Each returned dir contains subdirs whose entries are session
   *  transcript files. Undefined = this provider doesn't support global scan. */
  getAllSessionRoots?(): string[];
  /** Glob pattern for session files (e.g., '*.jsonl'). */
  readonly sessionFilePattern?: string;
  /** Parse one line of a transcript file into an AgentEvent. */
  parseTranscriptLine?(line: string): AgentEvent | null;
  /** The session's new whereabouts when a transcript record says it moved
   *  (Claude: `relocated`, `worktree-state`), else null. What the runtime
   *  follows an agent by without hooks. Undefined = no such records. */
  sessionMoveFromRecord?(record: unknown): SessionWhereabouts | null;
  /** Whether a transcript record says the CLI's response stream broke midway
   *  and the CLI did not retry it, leaving the agent idle mid-task (Claude: the
   *  synthetic "API Error: Connection lost mid-response" message). The office
   *  then types `continue` into the agent's terminal after a quiet while
   *  (server/src/autoResume.ts). Only that one error: never a refusal, an
   *  authentication or usage-limit error. Undefined = never auto-resumed. */
  isStreamCut?(record: unknown): boolean;
  /** How this CLI loads a set of instructions for one session (Claude: a
   *  plugin folder holding a skill). Undefined = it has no such thing: the
   *  session is sent to the instructions another way (the tutorial's brief
   *  comes from its MCP tool). */
  readonly skills?: SkillPackaging;
  /** The permission mode that asks before every edit and command (Claude:
   *  `default`), one of `permissionModes`: the office's Permission mode ask,
   *  named on every such launch because a CLI's own start mode can be looser
   *  (Claude Code starts a session with no mode named in auto since
   *  v2.1.283). Undefined = an ask launch names no mode. */
  readonly askPermissionMode?: string;
  /** The permission mode that lets safe actions through without a prompt and
   *  still asks before risky ones (Claude: `auto`), one of `permissionModes`:
   *  the office's Permission mode auto, and the tutorial's Guide's whatever
   *  that mode. Undefined = auto is not offered, and the Guide launches in the
   *  office's mode, never with prompts skipped. */
  readonly autoPermissionMode?: string;
  /** This CLI's name for its most capable model, as its launch takes it
   *  (Claude: the alias `opus`). Undefined = the user's default model. */
  readonly mostCapableModel?: string;
  /** The terminal input modes this CLI's TUI runs with: whether it turns
   *  bracketed paste on, and whether its cursor keys are in application mode.
   *  For a surface that types into an agent's terminal without being able to
   *  read it (VS Code). Undefined = plain: neither. */
  readonly terminalInputModes?: { bracketedPaste: boolean; applicationCursorKeys: boolean };
  /** The contents of the file a launch's `mcpConfig` names, in this CLI's own
   *  format, for one MCP server reached over HTTP with a bearer token (Claude:
   *  the `--mcp-config` JSON). Undefined = this CLI takes no such file, and its
   *  agents are offered no MCP. */
  mcpConfigFile?(server: { name: string; url: string; token: string }): string;
  /** Build CLI launch command for +Agent button. `resume`: continue the
   *  existing session `sessionId` (its transcript) instead of starting one. Only
   *  a provider with `conversationTitle` is asked to resume (the conversation
   *  list is its), and it must honour `resume`: ignoring it would start a new
   *  session under the old id. `attach`: the session runs in the CLI's
   *  background service under this id (LiveCliSession.backgroundId): open it
   *  in this terminal instead of starting a process of its own on it; closing
   *  the terminal leaves it running. */
  buildLaunchCommand?(
    sessionId: string,
    cwd: string,
    opts?: {
      /** Skip every permission prompt (the office's Permission mode skip). */
      bypassPermissions?: boolean;
      resume?: boolean;
      attach?: string;
      agent?: string;
      name?: string;
      /** A file holding the MCP servers this launch gets (the Pixel Office MCP's
       *  per-agent config). A path, never the config itself: it carries a token,
       *  and a command line is readable by every process on the machine. Its
       *  contents are this provider's own (`mcpConfigFile`). */
      mcpConfig?: string;
      /** The model to run (the CLI's own model names and aliases). */
      model?: string;
      /** One of `permissionModes`, other than `bypassPermissionMode` (that one
       *  is `bypassPermissions`). */
      permissionMode?: string;
      /** The session's first message, passed as the CLI's starting prompt (an
       *  argv entry: never typed into the terminal, never a shell string). */
      prompt?: string;
      /** Tools of an MCP server this launch may call without a permission
       *  prompt (the tutorial agent's read-only Pixel Office MCP tools). The
       *  provider spells them its CLI's way; every other tool still asks. */
      preapprovedMcpTools?: { server: string; tools: readonly string[] };
      /** Plugin folders this session alone loads (the tutorial's onboarding
       *  skill); nothing is installed. */
      pluginDirs?: readonly string[];
    },
  ): {
    command: string;
    args: string[];
    env?: Record<string, string>;
    /** The program scrolls its alternate screen by SGR mouse wheel reports
     *  even while it has not turned mouse tracking on (Claude Code's
     *  fullscreen renderer under CLAUDE_CODE_DISABLE_MOUSE=1), so the office's
     *  terminal sends them for the wheel there (`terminalSessionOpened.wheelReports`). */
    wheelReports?: boolean;
  };
  /** True for an environment variable a running session of this CLI exports to
   *  the processes under it as a marker of THAT session (its id, its socket, a
   *  "you are a child session" flag). An agent the office launches is a session
   *  of its own: when the office itself runs inside a session (a server started
   *  from one), these must not reach it — Claude Code, seeing an inherited child
   *  marker, turns transcript saving off, and the office reads transcripts.
   *  Settings the user exported (models, API config) are not markers.
   *  Undefined = this CLI marks nothing. */
  isInheritedSessionEnv?(name: string): boolean;
  /** The permission modes a launch may ask for (the CLI's own names), the
   *  default included. Undefined = this CLI takes no permission mode. */
  readonly permissionModes?: readonly string[];
  /** The one of `permissionModes` that skips every permission prompt: the
   *  office's Permission mode skip, allowed only while that is the mode, and
   *  launched as `bypassPermissions` rather than as a mode. Undefined = skip
   *  is not offered. */
  readonly bypassPermissionMode?: string;
  /** For each of `permissionModes`, the least of the office's Permission modes
   *  (ask < auto < skip) under which a launch may ask for it by name (the
   *  Pixel Office MCP's launch_agent): a mode belongs under an office mode when
   *  it never lets the agent do, without asking the user, something that
   *  office mode would have asked about. A mode listed but not ranked needs
   *  skip; undefined = every mode needs skip. */
  readonly permissionModeNeeds?: Readonly<Record<string, PermissionMode>>;
  /** A session transcript's title as the CLI shows it (a user rename wins over
   *  the generated one), or undefined when it has none. Read by the sidebar's
   *  recent conversations; undefined = this provider names no conversations
   *  (and is never asked to resume one). */
  conversationTitle?(transcriptPath: string): string | undefined;
  /** What a transcript says about its session (its newest name, colour and
   *  agent setting), for the label over its agent's character. Read when an
   *  agent's transcript starts being watched; `sessionInfoFromRecord` keeps it
   *  current from there. Undefined = this provider reads none. */
  sessionInfo?(transcriptPath: string): SessionInfo;
  /** One transcript record's news about its session, or null when it carries
   *  none (most records). */
  sessionInfoFromRecord?(record: unknown): SessionInfoRecord | null;
  /** Whether a transcript is a non-interactive run nobody named (Claude: a
   *  `claude -p` without `--name`), which the office never adopts as an agent:
   *  other sessions and scripts start them by the dozen. Undefined = every
   *  session of this CLI may be adopted. */
  isUnnamedRun?(transcriptPath: string): boolean;
  /** Whether a user record is NOT a prompt to the model (a local command and
   *  its output, a compaction summary): the heuristic parser then starts no
   *  turn for it, since no turn end would ever follow. Undefined = every user
   *  text record starts a turn. */
  startsNoTurn?(record: unknown): boolean;
  /** The sessions of this CLI running right now on this host, in any terminal
   *  (the office's own included) or in its background service, so the
   *  sidebar can mark the ones open elsewhere and attach to a background one
   *  instead of resuming it. Never blocks: a source that has to ask the CLI
   *  answers from its last answer (refreshLiveSessions). Undefined = this CLI
   *  keeps no such record. */
  liveSessions?(): LiveCliSession[];
  /** The running processes alone, each with its pid (Claude: the registry,
   *  ~/.claude/sessions/<pid>.json): read from disk, never by running the
   *  CLI, so it can be polled every few seconds to see a process switch
   *  session (a `/clear`). Undefined = no such registry. */
  registeredSessions?(): LiveCliSession[];
  /** Ask the CLI anew for what liveSessions reads from a cache, for a decision
   *  that must not act on an old answer (attach or resume). Resolves true when
   *  the answer changed. Undefined = liveSessions is always current. */
  refreshLiveSessions?(): Promise<boolean>;
  /** Start a session in the CLI's background service in `cwd` (Claude:
   *  `claude --bg`), so it outlives the office; the office then attaches to it
   *  (buildLaunchCommand `attach`). Resolves null when the CLI cannot (an old
   *  CLI, a folder it does not trust yet, a disclaimer not accepted): the
   *  caller launches in a terminal as before, where the CLI can ask. Returns
   *  null at once when this host does not use the background service (so the
   *  launch stays synchronous). `env` is the environment to run the CLI with.
   *  `resume`: continue that past session in the background instead of
   *  starting a new one (Claude: `claude --bg --resume <id>`, which keeps the
   *  id; `bypassPermissions` is ignored then, since passing it makes Claude
   *  Code start a copy of a session that ran in the background before).
   *  `agent`: the new session's agent setting (Claude: `--agent <name>`), a
   *  role from the roster; ignored on a resume. `name`: the new session's
   *  name (Claude: `--name <name>`), a standing role's; ignored on a resume.
   *  Undefined = no background service. */
  startBackgroundSession?(
    cwd: string,
    opts: {
      bypassPermissions?: boolean;
      env: Record<string, string>;
      resume?: string;
      agent?: string;
      name?: string;
      /** The Pixel Office MCP's config file for the new session (Claude:
       *  `--mcp-config <file>`); ignored on a resume, which takes no flag. */
      mcpConfig?: string;
      /** A permission mode other than the bypass one (Claude:
       *  `--permission-mode <mode>`); ignored on a resume. */
      permissionMode?: string;
    },
  ): Promise<BackgroundSessionStart | null> | null;
  /** Stop a session running in the CLI's background service, by the id the
   *  CLI's commands take (LiveCliSession.backgroundId; Claude: `claude stop
   *  <id>`): the session ends, its transcript stays. Rejects with the CLI's
   *  reason when it cannot. Only ever asked about a session the CLI lists as
   *  background: a process in a terminal is never the office's to stop.
   *  Undefined = no background service. */
  stopBackgroundSession?(backgroundId: string): Promise<void>;
  /** When a transcript's session starts and ends, and whether it began by
   *  clearing another session: the office links a session cleared while it
   *  was not running to the one that continues it (supersededSessions.ts).
   *  Undefined = no such links are inferred. */
  transcriptSpan?(transcriptPath: string): TranscriptSpan;
  /** When the user last prompted the session and when its agent last did
   *  something, read backwards from the transcript's end (an agent adopted
   *  or restored mid-session is watched from its end). Undefined = the cards
   *  show neither. */
  transcriptRecency?(transcriptPath: string): TranscriptRecency;
  /** The same, from one freshly read record: what it moves, if anything. */
  recencyFromRecord?(record: unknown): TranscriptRecency | null;
  /** Sessions the user marked done (Claude: $CLAUDE_CONFIG_DIR/session-marks.json,
   *  shared with other tools that mark sessions). Undefined = this CLI keeps
   *  no such marks. */
  readonly sessionMarks?: SessionMarks;
  /** This CLI's own messaging between its running sessions (Claude: the
   *  SendMessage tool, which leaves a message in another session's inbox for it
   *  to read at its next turn). The office cannot send through it (only a
   *  session can), so it tells a sender the tool and the address instead of
   *  typing into a terminal whose agent is mid-turn. Undefined = this CLI's
   *  sessions cannot message each other. */
  readonly sessionMessaging?: {
    /** The tool an agent of this CLI sends with. */
    readonly toolName: string;
    /** What a sender should know of a message sent with it, as sentences in
     *  the CLI's own terms: when it is read, what can hold it back, where the
     *  sender can check the address. */
    readonly deliveryNote: string;
    /** The address of every running session that can be messaged, as the tool
     *  takes it, by session id. Read afresh on each call; a session not in it
     *  is not running, or is run by a version without this messaging. */
    addresses(): ReadonlyMap<string, string>;
    /** The session an address the tool was given reaches (any form the tool
     *  takes: a session's name, its inbox), or null. Read afresh on each call. */
    sessionOf(address: string): string | null;
    /** A message a session sent with this CLI's own messaging, read off one of
     *  its tool calls: the address it went to (`to`, as the tool took it),
     *  its words and the sender's own summary of them. Null for any other call. */
    sentMessage(
      toolName: string,
      input: Record<string, unknown>,
    ): { to: string; text: string; summary?: string } | null;
  };
  /** How this CLI keeps a repo's git worktrees and files their sessions:
   *  the folder, the session dirs' naming, its lock and its symlink setting.
   *  Undefined = this CLI has no worktrees of its own. */
  readonly worktrees?: WorktreeConvention;

  /** Optional account-usage reporting (the office's usage bars). */
  readonly usageBridge?: UsageBridge;

  // ── Optional team/subagent extension (Agent Teams on Claude; empty for single-agent CLIs) ──

  /** Optional reference to a TeamProvider. When set, the hook handler registers team-aware
   *  branches (subagent routing, teammate discovery, permission forwarding, etc.). */
  readonly team?: TeamProvider;
}

// TODO(provider type taxonomy): FileProvider (polling-only CLIs) and StreamProvider
// (push-based external services) will be added alongside the first real second provider
