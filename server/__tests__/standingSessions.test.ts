import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { HookProvider, LiveCliSession } from '../../core/src/provider.js';
import type { AgentRole } from '../../core/src/roleAgents.js';
import { createAgentState } from '../src/agentState.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import type { RemoteSession } from '../src/providers/hook/claude/remoteListing.js';
import {
  chooseStandingSessions,
  isStandingRole,
  liveSessionNames,
  parseStandingAgents,
  readStandingAgents,
  STANDING_AGENTS_FILE_NAME,
  standingRoleAgents,
  standingSessionName,
  standingSessionsNow,
} from '../src/standingSessions.js';

/**
 * Standing roles (MOS-1088): the roles standing-agents.conf lists keep one
 * live session, which their card opens instead of launching another.
 */

const PLATFORM = 'shared-agent-platform:platform';
const SALES = 'shared-sales:sales';
const ROLES: AgentRole[] = [
  { agent: PLATFORM, name: 'Platform', character: 'Suit' },
  { agent: SALES, name: 'Sales', character: 'Dress' },
  { agent: 'lead', name: 'Lead', character: 'Aura' },
];

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function remote(sessionId: string, extra: Partial<RemoteSession> = {}): RemoteSession {
  return {
    sessionId,
    transcript: `/home/u/.claude/projects/-home-u/${sessionId}.jsonl`,
    cwd: '/home/u',
    updatedAt: 1_000,
    title: 'title',
    labelLines: [],
    ...extra,
  };
}

describe('standing-agents.conf', () => {
  it('reads one agent per line, without comments, blank lines or host lines', () => {
    const text = [
      '# Standing agents (MOS-1086)',
      'platform',
      '',
      'shared-sales:sales   # the funnel',
      'host minipc',
      'two words',
      '  finanzas  ',
    ].join('\n');
    expect(parseStandingAgents(text)).toEqual(['platform', 'shared-sales:sales', 'finanzas']);
  });

  it('makes a role standing by its agent or by its name after the colon', () => {
    expect(isStandingRole(['platform'], ROLES[0])).toBe(true);
    expect(isStandingRole([PLATFORM], ROLES[0])).toBe(true);
    expect(isStandingRole(['shared-sales:sales'], ROLES[1])).toBe(true);
    // A listed <plugin>:<agent> also matches a role written without its plugin.
    expect(isStandingRole(['mosy-orchestration:lead'], ROLES[2])).toBe(true);
    expect(isStandingRole(['sales'], ROLES[0])).toBe(false);
    expect(isStandingRole(['other-plugin:platform'], ROLES[0])).toBe(false);
    expect(standingRoleAgents(ROLES, ['sales', 'platform'])).toEqual([PLATFORM, SALES]);
  });

  describe('the file', () => {
    let dir: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-standing-'));
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('is read from the directory given; none without the file', () => {
      expect(readStandingAgents(dir)).toEqual([]);
      fs.writeFileSync(path.join(dir, STANDING_AGENTS_FILE_NAME), 'platform\n');
      expect(readStandingAgents(dir)).toEqual(['platform']);
    });
  });
});

describe('chooseStandingSessions', () => {
  const standing = [PLATFORM, SALES];
  const live = (n: number, extra: Partial<LiveCliSession> = {}): LiveCliSession => ({
    sessionId: id(n),
    ...extra,
  });

  it('leaves out roles that are not standing and standing roles running nowhere', () => {
    expect(
      chooseStandingSessions(ROLES, [PLATFORM], {
        office: [{ agentId: 1, sessionId: id(1), agentSetting: 'lead' }],
        local: [{ session: live(2), agentSetting: SALES }],
        remote: [],
      }),
    ).toEqual([]);
  });

  it("prefers the office's oldest agent, then this machine's newest, then a remote host's", () => {
    const sessions = chooseStandingSessions(ROLES, standing, {
      office: [
        { agentId: 7, sessionId: id(7), agentSetting: PLATFORM, title: 'newer' },
        { agentId: 3, sessionId: id(3), agentSetting: 'platform', title: 'older' },
      ],
      local: [
        { session: live(10, { startedAt: 1 }), agentSetting: SALES, title: 'old' },
        {
          session: live(11, { startedAt: 2, kind: 'background', state: 'blocked', status: 'idle' }),
          agentSetting: SALES,
          title: 'new',
        },
      ],
      remote: [{ host: 'casita', sessions: [remote(id(20), { live: {}, agentSetting: SALES })] }],
    });
    expect(sessions).toEqual([
      { agent: PLATFORM, sessionId: id(3), agentId: 3, title: 'older' },
      { agent: SALES, sessionId: id(11), title: 'new', status: 'blocked' },
    ]);
  });

  it("finds a remote host's running session, never a past one or one the office runs", () => {
    const sessions = chooseStandingSessions(ROLES, standing, {
      office: [{ agentId: 1, sessionId: id(30), agentSetting: 'lead', host: 'casita' }],
      local: [],
      remote: [
        {
          host: 'casita',
          sessions: [
            remote(id(31), { agentSetting: PLATFORM, updatedAt: 9_000 }), // not running
            remote(id(30), { agentSetting: PLATFORM, live: {} }), // the office has it
            remote(id(32), {
              agentSetting: PLATFORM,
              updatedAt: 2_000,
              live: { name: 'platform-casita', status: 'idle' },
            }),
          ],
        },
      ],
    });
    expect(sessions).toEqual([
      {
        agent: PLATFORM,
        sessionId: id(32),
        host: 'casita',
        title: 'platform-casita',
        status: 'idle',
      },
    ]);
  });

  it('counts an office agent on a remote host as running in the office', () => {
    const sessions = chooseStandingSessions(ROLES, standing, {
      office: [{ agentId: 4, sessionId: id(40), agentSetting: PLATFORM, host: 'casita' }],
      local: [],
      remote: [],
    });
    expect(sessions).toEqual([{ agent: PLATFORM, sessionId: id(40), agentId: 4, host: 'casita' }]);
  });
});

describe('standingSessionsNow', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-standing-now-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** A provider whose live sessions' transcripts are files in `dir`. */
  function provider(sessions: LiveCliSession[], settings: Record<string, string>): HookProvider {
    for (const [sessionId, agentSetting] of Object.entries(settings)) {
      fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), `${agentSetting}\n`);
    }
    return {
      liveSessions: () => sessions,
      getSessionDirs: () => [dir],
      sessionFilePattern: '*.jsonl',
      sessionInfo: (file: string) => ({ agentSetting: fs.readFileSync(file, 'utf-8').trim() }),
    } as unknown as HookProvider;
  }

  it("reads the role of this machine's sessions from their transcripts, not the office's", () => {
    const store = new AgentStateStore();
    const agent = createAgentState({
      id: 1,
      sessionId: id(1),
      projectDir: dir,
      jsonlFile: '',
      isExternal: false,
    });
    agent.sessionInfo = { agentSetting: SALES };
    store.set(1, agent);
    const sessions = standingSessionsNow(
      ROLES,
      [PLATFORM, SALES],
      store,
      provider(
        [
          { sessionId: id(1), cwd: dir },
          { sessionId: id(2), cwd: dir, name: 'platform-laptop', kind: 'background' },
          { sessionId: id(3), cwd: dir }, // no transcript yet
        ],
        { [id(1)]: PLATFORM, [id(2)]: PLATFORM },
      ),
      [],
    );
    expect(sessions).toEqual([
      { agent: PLATFORM, sessionId: id(2), title: 'platform-laptop' },
      { agent: SALES, sessionId: id(1), agentId: 1 },
    ]);
  });

  it("reads the role of an agent that just came in from its transcript, keeping it the office's", () => {
    const store = new AgentStateStore();
    const transcript = path.join(dir, `${id(5)}.jsonl`);
    fs.writeFileSync(transcript, `${PLATFORM}\n`);
    // Attached a moment ago: in the office, its session info not read yet.
    store.set(
      5,
      createAgentState({
        id: 5,
        sessionId: id(5),
        projectDir: dir,
        jsonlFile: transcript,
        isExternal: false,
      }),
    );
    const sessions = standingSessionsNow(
      ROLES,
      [PLATFORM],
      store,
      provider([{ sessionId: id(5), cwd: dir, kind: 'background' }], {}),
      [],
    );
    expect(sessions).toEqual([{ agent: PLATFORM, sessionId: id(5), agentId: 5 }]);
  });

  it('reads nothing when no role is standing', () => {
    const sessions = standingSessionsNow(
      ROLES,
      [],
      new AgentStateStore(),
      {
        liveSessions: () => {
          throw new Error('must not be asked');
        },
      } as unknown as HookProvider,
      [],
    );
    expect(sessions).toEqual([]);
  });
});

describe('standing session names (MOS-1103)', () => {
  it("names a standing role's session after the agent's name after the colon", () => {
    expect(standingSessionName(PLATFORM, new Set(), false)).toBe('platform');
    expect(standingSessionName('lead', new Set(['other']), false)).toBe('lead');
  });

  it('names a second one `<name>-2`, then the next free number', () => {
    expect(standingSessionName(PLATFORM, new Set(), true)).toBe('platform-2');
    expect(standingSessionName(PLATFORM, new Set(['platform']), false)).toBe('platform-2');
    expect(standingSessionName(PLATFORM, new Set(['platform', 'platform-2']), true)).toBe(
      'platform-3',
    );
  });

  it("collects the names of this machine's, the remote hosts' and the office's sessions", () => {
    const store = new AgentStateStore();
    const named = createAgentState({
      id: 1,
      sessionId: id(1),
      projectDir: '/w',
      jsonlFile: '',
      isExternal: false,
    });
    named.sessionInfo = { title: 'sales', titleIsUsers: true };
    store.set(1, named);
    const generated = createAgentState({
      id: 2,
      sessionId: id(2),
      projectDir: '/w',
      jsonlFile: '',
      isExternal: false,
    });
    generated.sessionInfo = { title: 'Fix the login page' };
    store.set(2, generated);
    const provider = {
      liveSessions: () => [
        { sessionId: id(3), cwd: '/w', name: 'platform' },
        { sessionId: id(4), cwd: '/w' },
      ],
    } as unknown as HookProvider;
    const names = liveSessionNames(store, provider, [
      {
        host: 'casita',
        sessions: [remote(id(5), { live: { name: 'charalanda' } }), remote(id(6))],
      },
    ]);
    expect([...names].sort()).toEqual(['charalanda', 'platform', 'sales']);
  });
});
