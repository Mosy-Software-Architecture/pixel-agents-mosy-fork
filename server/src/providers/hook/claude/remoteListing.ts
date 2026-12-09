import { isRecord } from '../../../../../core/src/isRecord.js';
import { SESSION_ID_PATTERN } from '../../../conversations.js';
import {
  CONVERSATION_TITLE_SCAN_BYTES,
  REMOTE_LISTING_DAYS,
  REMOTE_SERVICE_NAME_PREFIX,
} from './constants.js';
import { labelFromChunk } from './conversationTitle.js';
import { markTime, promptAfterIn } from './sessionMarks.js';

/**
 * Claude Code sessions on another machine, read over ssh (remoteHosts.ts runs
 * the script and caches the answer).
 *
 * REMOTE_LISTING_SCRIPT runs on the remote host's python3 and prints one JSON
 * object: the live entries of its session registry (~/.claude/sessions, pid
 * alive), its recent transcripts (~/.claude/projects/*\/*.jsonl written within
 * REMOTE_LISTING_DAYS, or running) with each one's newest title records,
 * working directory and entry point, and its tmux sessions. Only the head and
 * tail of a transcript are read, as conversationTitle does locally, and
 * non-interactive runs (`claude -p`, entry point sdk-cli) are not sent. A
 * running session that has not written its transcript yet (a service waiting
 * for its first message) is sent with the path the CLI will write it to.
 * parseRemoteListing turns that into the sessions the sidebar lists, telling
 * services (a name starting with REMOTE_SERVICE_NAME_PREFIX) from work.
 * The host's done marks (~/.claude/session-marks.json) come in the same
 * answer: a marked transcript carries its mark's `done` and the user records
 * of its tail, from which the mark's expiry (a user prompt after it) is told
 * here with the local rule (sessionMarks.ts). Only the tail is looked at, so
 * a prompt more than CONVERSATION_TITLE_SCAN_BYTES from the end is missed.
 */

/** A Claude Code session on a remote host, as the sidebar lists it. */
export interface RemoteSession {
  sessionId: string;
  /** Its transcript, as a path on the remote host. */
  transcript: string;
  /** Where it runs on the remote host: a resume runs there (the CLI files
   *  the transcript under that directory and looks for it there). The working
   *  directory whose key is the folder the transcript is filed under (a
   *  session that moved into a worktree or a subrepo was filed again under
   *  its new one), else where it started. */
  cwd: string;
  /** When its transcript was last written (ms since the epoch, remote clock). */
  updatedAt: number;
  title: string;
  color?: string;
  /** The agent it runs as (`--agent`), from its transcript's newest
   *  agent-setting record: a standing role's live session (MOS-1088). */
  agentSetting?: string;
  /** The transcript's newest title, colour and agent-setting records,
   *  verbatim: the office's copy of the transcript starts with them, so the
   *  label over the character reads them as it reads a local one. */
  labelLines: string[];
  /** Running right now (the remote registry lists it, its process alive). */
  live?: { name?: string; status?: string };
  /** The tmux session it runs in, when it runs in one. */
  tmux?: string;
  /** It runs in the host's background service (`claude --bg`) under this
   *  short id: opening it attaches (`claude attach <id>`), never resumes. */
  background?: string;
  /** A service (`claude --name svc-<service>`): opening it attaches to its
   *  tmux and never resumes it. Only running services are listed. */
  service?: true;
  /** Marked done on its host, and no user prompt in its tail after the mark. */
  done?: true;
}

/** The records whose newest copy the script keeps (conversationTitle's). */
const LABEL_TYPES = ['custom-title', 'ai-title', 'agent-color', 'agent-setting', 'last-prompt'];

export const REMOTE_LISTING_SCRIPT = String.raw`
import glob, json, os, re, shutil, subprocess, time
SCAN = ${CONVERSATION_TITLE_SCAN_BYTES}
SINCE = time.time() - ${REMOTE_LISTING_DAYS} * 86400
HOME = os.path.expanduser('~/.claude')
LABELS = ${JSON.stringify(LABEL_TYPES)}

def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except PermissionError:
        return True
    except Exception:
        return False

live = []
for f in glob.glob(os.path.join(HOME, 'sessions', '*.json')):
    try:
        with open(f) as fh:
            d = json.load(fh)
        if isinstance(d, dict) and isinstance(d.get('pid'), int) and alive(d['pid']):
            live.append({k: d.get(k) for k in ('sessionId', 'name', 'status', 'tmux', 'cwd', 'entrypoint', 'startedAt', 'kind', 'jobId')})
    except Exception:
        pass

# The CLI's own list of its background jobs, as the laptop reads it: it also
# has a job whose worker is in a startup dialog or not running, which the
# registry has not. The CLI is looked for where an installer puts it, since a
# non-interactive ssh has only the system directories on its PATH.
agents = []
claude = shutil.which('claude') or next((c for c in (os.path.expanduser('~/.local/bin/claude'), os.path.expanduser('~/.npm-global/bin/claude')) if os.access(c, os.X_OK)), None)
if claude:
    try:
        out = subprocess.run([claude, 'agents', '--json'], capture_output=True, text=True, timeout=15)
        rows = json.loads(out.stdout) if out.returncode == 0 else []
        agents = [{k: r.get(k) for k in ('sessionId', 'id', 'kind', 'name', 'status', 'state', 'cwd', 'startedAt')} for r in rows if isinstance(r, dict) and r.get('kind') == 'background']
    except Exception:
        pass
live_ids = set(s.get('sessionId') for s in live) | set(a.get('sessionId') for a in agents)

marks = {}
try:
    with open(os.path.join(HOME, 'session-marks.json')) as fh:
        m = json.load(fh).get('marks')
    if isinstance(m, dict):
        marks = {k: v['done'] for k, v in m.items() if isinstance(v, dict) and isinstance(v.get('done'), str)}
except Exception:
    pass

def string_field(key, chunk, index):
    found = re.findall('"' + key + r'":("(?:[^"\\]|\\.)*")', chunk)
    try:
        return json.loads(found[index]) if found else None
    except Exception:
        return None

def string_fields(key, chunk):
    out = []
    for raw in re.findall('"' + key + r'":("(?:[^"\\]|\\.)*")', chunk):
        try:
            out.append(json.loads(raw))
        except Exception:
            pass
    return out

def filed_cwd(p, tail, head):
    # A session that changed directory (a worktree, a subrepo) is filed under
    # its new folder's key: the cwd with that key is where it runs now.
    key = os.path.basename(os.path.dirname(p))
    for cwd in list(reversed(string_fields('cwd', tail))) + string_fields('cwd', head):
        if isinstance(cwd, str) and re.sub('[^a-zA-Z0-9]', '-', cwd) == key:
            return cwd
    return None

def scan(chunk, labels):
    for line in chunk.split('\n'):
        if 'title"' not in line and '"agent-' not in line and '"last-prompt"' not in line:
            continue
        try:
            r = json.loads(line)
        except Exception:
            continue
        if isinstance(r, dict) and r.get('type') in LABELS:
            labels[r['type']] = line

transcripts = []
for p in glob.glob(os.path.join(HOME, 'projects', '*', '*.jsonl')):
    sid = os.path.basename(p)[:-len('.jsonl')]
    try:
        st = os.stat(p)
        if st.st_mtime < SINCE and sid not in live_ids:
            continue
        with open(p, 'rb') as fh:
            fh.seek(max(0, st.st_size - SCAN))
            tail = fh.read(SCAN).decode('utf-8', 'replace')
            fh.seek(0)
            head = fh.read(SCAN).decode('utf-8', 'replace') if st.st_size > SCAN else ''
    except Exception:
        continue
    entrypoint = string_field('entrypoint', tail, -1) or string_field('entrypoint', head, -1)
    if entrypoint == 'sdk-cli':
        continue
    labels = {}
    scan(head, labels)
    scan(tail, labels)
    t = {
        'sessionId': sid,
        'path': p,
        'mtime': st.st_mtime * 1000,
        # Where it runs: the transcript is filed under that directory, and a
        # resume has to run there to find it (else where it started).
        'cwd': filed_cwd(p, tail, head) or string_field('cwd', head or tail, 0),
        'entrypoint': entrypoint,
        'labels': list(labels.values()),
    }
    if sid in marks:
        # Marked done: the tail's user records tell whether a prompt voided it.
        t['done'] = marks[sid]
        t['userLines'] = [l for l in tail.split('\n') if '"type":"user"' in l and '"tool_result"' not in l]
    transcripts.append(t)

# Running, nothing written yet: where the CLI will write it (the project
# directory is the cwd with every other character than a letter or digit as -).
listed = set(t['sessionId'] for t in transcripts)
for s in live + agents:
    sid, cwd = s.get('sessionId'), s.get('cwd')
    if not isinstance(sid, str) or sid in listed or not isinstance(cwd, str) or s.get('entrypoint') == 'sdk-cli':
        continue
    listed.add(sid)
    transcripts.append({
        'sessionId': sid,
        'path': os.path.join(HOME, 'projects', re.sub('[^a-zA-Z0-9]', '-', cwd), sid + '.jsonl'),
        'mtime': s.get('startedAt') if isinstance(s.get('startedAt'), (int, float)) else time.time() * 1000,
        'cwd': cwd,
        'entrypoint': s.get('entrypoint'),
        'labels': [],
    })

try:
    out = subprocess.run(['tmux', 'ls', '-F', '#{session_name}'], capture_output=True, text=True, timeout=5)
    tmux = out.stdout.splitlines() if out.returncode == 0 else []
except Exception:
    tmux = []

print(json.dumps({'live': live, 'agents': agents, 'transcripts': transcripts, 'tmux': tmux}))
`;

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** A background session's short id as the host's CLI prints it (8 hex), or
 *  undefined: it becomes a command-line argument there. */
export function backgroundIdOf(value: string | undefined): string | undefined {
  return value !== undefined && /^[0-9a-f]{8}$/.test(value) ? value : undefined;
}

/** The tmux session a live registry entry runs in: its `tmux` field
 *  (`session:@window.%pane`), else a tmux session named like it; only one
 *  the host lists. */
function tmuxSessionOf(
  entry: Record<string, unknown>,
  listed: ReadonlySet<string>,
): string | undefined {
  const fromField = str(entry.tmux)?.split(':')[0];
  if (fromField && listed.has(fromField)) return fromField;
  const name = str(entry.name);
  return name && listed.has(name) ? name : undefined;
}

/** Whether a remote mark (its `done`) still holds: no user prompt after it
 *  among the tail's user records the script sent. */
function markHolds(done: unknown, userLines: unknown): boolean {
  if (typeof done !== 'string') return false;
  const at = markTime({ done });
  if (at === undefined) return false;
  return promptAfterIn(strings(userLines).reverse(), at) !== true;
}

/**
 * The sessions the script's output lists, newest first, or null when it is
 * not the script's output. A service is one whose registry name (else, when
 * it has none, its transcript's title) starts with REMOTE_SERVICE_NAME_PREFIX.
 * Left out: non-interactive runs, services no longer running, and sessions
 * with no title (a running one is titled with its registry name) or no
 * working directory.
 */
export function parseRemoteListing(text: string): RemoteSession[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || !Array.isArray(raw.transcripts)) return null;
  const tmuxListed = new Set(strings(raw.tmux));
  const live = new Map<string, Record<string, unknown>>();
  for (const entry of Array.isArray(raw.live) ? raw.live : []) {
    if (isRecord(entry) && typeof entry.sessionId === 'string') live.set(entry.sessionId, entry);
  }
  // The host CLI's background jobs (`claude agents --json`), each with its
  // short id: a job the registry has not (a worker in a startup dialog, or
  // not running) still runs there, and is opened by attaching to it.
  const jobs = new Map<string, Record<string, unknown>>();
  for (const entry of Array.isArray(raw.agents) ? raw.agents : []) {
    if (!isRecord(entry) || entry.kind !== 'background' || typeof entry.sessionId !== 'string') {
      continue;
    }
    if (backgroundIdOf(str(entry.id))) jobs.set(entry.sessionId, entry);
  }
  const sessions: RemoteSession[] = [];
  for (const t of raw.transcripts) {
    if (!isRecord(t) || t.entrypoint === 'sdk-cli') continue;
    const sessionId = str(t.sessionId);
    const transcript = str(t.path);
    if (!sessionId || !SESSION_ID_PATTERN.test(sessionId) || !transcript) continue;
    if (typeof t.mtime !== 'number') continue;
    const job = jobs.get(sessionId);
    const running = live.get(sessionId) ?? job;
    const name = running && (str(running.name) ?? (job && str(job.name)));
    // A job blocked in a dialog says so over its worker's status, as on the
    // laptop (conversations.ts).
    const jobStatus = job && (job.state === 'blocked' ? 'blocked' : str(job.status));
    const status = running && (str(running.status) ?? jobStatus);
    const tmux = running && tmuxSessionOf(running, tmuxListed);
    const background =
      (running && running.kind === 'bg' ? backgroundIdOf(str(running.jobId)) : undefined) ??
      (job && backgroundIdOf(str(job.id)));
    const labelLines = strings(t.labels);
    const label = labelFromChunk(labelLines.join('\n'));
    const title = label.title ?? name;
    const cwd = str(t.cwd) ?? (running && str(running.cwd));
    if (!title || !cwd) continue;
    const service = (name ?? title).startsWith(REMOTE_SERVICE_NAME_PREFIX);
    if (service && !running) continue;
    const done = markHolds(t.done, t.userLines);
    sessions.push({
      sessionId,
      transcript,
      cwd,
      updatedAt: t.mtime,
      title,
      ...(label.color ? { color: label.color } : {}),
      ...(label.agentSetting ? { agentSetting: label.agentSetting } : {}),
      labelLines,
      ...(running
        ? {
            live: {
              ...(name ? { name } : {}),
              ...(status ? { status } : {}),
            },
          }
        : {}),
      ...(tmux ? { tmux } : {}),
      ...(background ? { background } : {}),
      ...(service ? { service: true as const } : {}),
      ...(done ? { done: true as const } : {}),
    });
  }
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt);
}
