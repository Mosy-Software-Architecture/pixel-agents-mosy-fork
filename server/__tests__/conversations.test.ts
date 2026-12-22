import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Directory } from '../../core/src/messages.js';
import type { HookProvider } from '../../core/src/provider.js';
import { createAgentState } from '../src/agentState.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { CONVERSATIONS_LIMIT_MAX } from '../src/constants.js';
import {
  conversationLimitsFrom,
  conversationLook,
  conversationQueryFrom,
  listConversations,
  liveSessions,
  recordConversationLooks,
  resumeRequest,
  searchConversations,
  sessionsLiveElsewhere,
} from '../src/conversations.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import { CONVERSATION_TITLE_SCAN_BYTES } from '../src/providers/hook/claude/constants.js';
import {
  conversationTitle,
  sessionInfo,
  sessionInfoFromRecord,
} from '../src/providers/hook/claude/conversationTitle.js';
import { removeTempDir } from './helpers/removeTempDir.js';

/**
 * The sidebar's recent conversations: Claude's own titles read off the
 * transcripts, each Directory's newest five, and the look an agent wore kept
 * per session so a resume brings the same character back.
 */

const line = (record: Record<string, unknown>) => JSON.stringify(record) + '\n';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('conversations', () => {
  let dir: string;
  let projectDir: string;
  const provider: HookProvider = { ...claudeProvider, getSessionDirs: () => [projectDir] };
  const directory: Directory = {
    name: 'Web',
    path: '/work/web',
    source: 'user',
    isRepo: false,
  };

  function transcript(sessionId: string, body: string, mtime: number): string {
    const file = path.join(projectDir, `${sessionId}.jsonl`);
    fs.writeFileSync(file, body);
    fs.utimesSync(file, mtime / 1000, mtime / 1000);
    return file;
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-conversations-'));
    projectDir = path.join(dir, 'sessions');
    fs.mkdirSync(projectDir);
  });

  afterEach(() => {
    removeTempDir(dir);
  });

  describe('conversationTitle', () => {
    it('takes the newest generated title, and a rename over it', () => {
      const file = transcript(
        uuid(1),
        line({ type: 'ai-title', aiTitle: 'First guess' }) +
          line({ type: 'user' }) +
          line({ type: 'ai-title', aiTitle: 'Fix the login bug' }),
        1,
      );
      expect(conversationTitle(file)).toBe('Fix the login bug');
      fs.appendFileSync(file, line({ type: 'custom-title', customTitle: 'Login' }));
      expect(conversationTitle(file)).toBe('Login');
    });

    it('falls back to the last prompt, and finds an early title past a long tail', () => {
      const short = transcript(uuid(2), line({ type: 'last-prompt', lastPrompt: 'hi\nthere' }), 1);
      expect(conversationTitle(short)).toBe('hi there');

      const long = transcript(
        uuid(3),
        line({ type: 'ai-title', aiTitle: 'Early' }) +
          line({ type: 'user', text: 'x'.repeat(CONVERSATION_TITLE_SCAN_BYTES * 2) }),
        1,
      );
      expect(conversationTitle(long)).toBe('Early');
    });

    it('takes a rename in the tail over one in the head, and reads the head for one otherwise', () => {
      const filler = line({ type: 'user', text: 'x'.repeat(CONVERSATION_TITLE_SCAN_BYTES * 2) });
      const renamedTwice = transcript(
        uuid(5),
        line({ type: 'custom-title', customTitle: 'Old name' }) +
          filler +
          line({ type: 'custom-title', customTitle: 'New name' }),
        1,
      );
      expect(conversationTitle(renamedTwice)).toBe('New name');

      const renamedEarly = transcript(
        uuid(6),
        line({ type: 'custom-title', customTitle: 'Renamed' }) +
          filler +
          line({ type: 'ai-title', aiTitle: 'Generated' }),
        1,
      );
      expect(conversationTitle(renamedEarly)).toBe('Renamed');
    });

    it('has none for a session never prompted, or a missing file', () => {
      expect(conversationTitle(transcript(uuid(4), line({ type: 'user' }), 1))).toBeUndefined();
      expect(conversationTitle(path.join(dir, 'missing.jsonl'))).toBeUndefined();
    });
  });

  describe('sessionInfo', () => {
    it('reads the newest name, colour and agent setting, a rename over a generated title', () => {
      const file = transcript(
        uuid(1),
        line({ type: 'agent-color', agentColor: 'blue' }) +
          line({ type: 'ai-title', aiTitle: 'Generated' }) +
          line({ type: 'custom-title', customTitle: 'lead' }) +
          line({ type: 'agent-setting', agentSetting: 'tools:lead' }) +
          line({ type: 'agent-color', agentColor: 'Red' }) +
          line({ type: 'ai-title', aiTitle: 'Later' }),
        1,
      );
      expect(sessionInfo(file)).toEqual({
        title: 'lead',
        titleIsUsers: true,
        color: 'red',
        agentSetting: 'tools:lead',
      });
    });

    it('names a session by its generated title, never by its last prompt', () => {
      const titled = transcript(uuid(2), line({ type: 'ai-title', aiTitle: 'Fix login' }), 1);
      expect(sessionInfo(titled)).toEqual({ title: 'Fix login' });
      const prompted = transcript(uuid(3), line({ type: 'last-prompt', lastPrompt: 'hi' }), 1);
      expect(sessionInfo(prompted)).toEqual({});
      expect(sessionInfo(path.join(dir, 'missing.jsonl'))).toEqual({});
    });

    it('takes a colour reset in the tail over a colour in the head', () => {
      const filler = line({ type: 'user', text: 'x'.repeat(CONVERSATION_TITLE_SCAN_BYTES * 2) });
      const reset = transcript(
        uuid(4),
        line({ type: 'custom-title', customTitle: 'Early' }) +
          line({ type: 'agent-color', agentColor: 'red' }) +
          filler +
          line({ type: 'ai-title', aiTitle: 'Late' }) +
          line({ type: 'agent-color', agentColor: 'default' }),
        1,
      );
      expect(sessionInfo(reset)).toEqual({ title: 'Early', titleIsUsers: true });
      const kept = transcript(
        uuid(5),
        line({ type: 'agent-color', agentColor: 'green' }) +
          filler +
          line({ type: 'ai-title', aiTitle: 'Late' }),
        1,
      );
      expect(sessionInfo(kept)).toEqual({ title: 'Late', color: 'green' });
    });

    it('reads one record at a time, and nothing from other records', () => {
      expect(sessionInfoFromRecord({ type: 'custom-title', customTitle: ' a\nb ' })).toEqual({
        kind: 'title',
        title: 'a b',
        byUser: true,
      });
      expect(sessionInfoFromRecord({ type: 'ai-title', aiTitle: 'x' })).toMatchObject({
        byUser: false,
      });
      expect(sessionInfoFromRecord({ type: 'agent-color', agentColor: 'DEFAULT' })).toEqual({
        kind: 'color',
        color: undefined,
      });
      expect(sessionInfoFromRecord({ type: 'agent-color', agentColor: 'teal' })).toEqual({
        kind: 'color',
        color: 'teal',
      });
      expect(sessionInfoFromRecord({ type: 'custom-title', customTitle: '  ' })).toBeNull();
      expect(sessionInfoFromRecord({ type: 'user' })).toBeNull();
      expect(sessionInfoFromRecord('nope')).toBeNull();
    });
  });

  describe('sessions live elsewhere', () => {
    const withRunning = (sessions: Array<{ sessionId: string; pid: number; status?: string }>) =>
      ({ ...provider, liveSessions: () => sessions }) as HookProvider;

    it("marks a session another terminal runs, not one of the office's own", () => {
      transcript(uuid(1), line({ type: 'ai-title', aiTitle: 'Kitty' }), 2);
      transcript(uuid(2), line({ type: 'ai-title', aiTitle: 'Ours' }), 1);
      const running = withRunning([
        { sessionId: uuid(1), pid: 100, status: 'idle' },
        { sessionId: uuid(2), pid: 200, status: 'busy' },
      ]);
      const elsewhere = sessionsLiveElsewhere(running, new Set([200]));
      expect([...elsewhere]).toEqual([[uuid(1), { status: 'idle' }]]);

      const [listed] = listConversations([directory], running, new Map(), undefined, elsewhere);
      expect(listed.conversations.map((c) => [c.title, c.liveElsewhere])).toEqual([
        ['Kitty', { status: 'idle' }],
        ['Ours', undefined],
      ]);
      const { results } = searchConversations(
        [directory],
        running,
        new Map(),
        { query: 'kitty', limit: 5 },
        elsewhere,
      );
      expect(results[0].conversation.liveElsewhere).toEqual({ status: 'idle' });
    });

    it('marks nothing for a provider that keeps no registry', () => {
      const none = { ...provider, liveSessions: undefined } as HookProvider;
      expect(sessionsLiveElsewhere(none, new Set()).size).toBe(0);
    });

    it('marks a background session as such, even one with no worker running, over a terminal on it', () => {
      const running = {
        ...provider,
        liveSessions: () => [
          // A terminal resumed it too; the background service still runs it.
          { sessionId: uuid(1), pid: 300, status: 'busy' },
          {
            sessionId: uuid(1),
            pid: 301,
            status: 'idle',
            kind: 'background',
            backgroundId: 'aaaaaaaa',
            state: 'blocked',
            name: 'surv1',
          },
          // Listed by `claude agents --json` only: its worker is not running.
          { sessionId: uuid(2), kind: 'background', backgroundId: 'bbbbbbbb', state: 'working' },
        ],
      } as HookProvider;
      expect(Object.fromEntries(sessionsLiveElsewhere(running, new Set([300])))).toEqual({
        [uuid(1)]: {
          name: 'surv1',
          status: 'idle',
          kind: 'background',
          state: 'blocked',
          backgroundId: 'aaaaaaaa',
        },
        [uuid(2)]: { kind: 'background', state: 'working', backgroundId: 'bbbbbbbb' },
      });
    });
  });

  it('lists the newest five, running ones included, leaving out untitled past ones', () => {
    for (let i = 1; i <= 8; i++) {
      transcript(uuid(i), line({ type: 'ai-title', aiTitle: `Chat ${i}` }), i * 60_000);
    }
    transcript(uuid(9), line({ type: 'user' }), 9 * 60_000);

    // Agent 3 runs Chat 2 and agent 4 a session too new to have a title.
    transcript(uuid(10), line({ type: 'user' }), 60_000 / 2);
    const live = new Map([
      [uuid(2), { agentId: 3, palette: 4, repeat: 0 }],
      [uuid(10), { agentId: 4, palette: 1, repeat: 1 }],
    ]);
    const [listed] = listConversations([directory], provider, live);
    expect(listed.name).toBe('Web');
    expect(listed.conversations.map((c) => c.title)).toEqual([
      'Chat 8',
      'Chat 7',
      'Chat 6',
      'Chat 5',
      'Chat 4',
    ]);
    expect(listed.more).toBe(true);
    expect(listed.conversations[0]).toMatchObject({ sessionId: uuid(8), updatedAt: 8 * 60_000 });
    expect(listed.conversations[0].agentId).toBeUndefined();
    // Asked for all: the running ones with their agents, the untitled
    // running one as "New conversation".
    const all = listConversations(
      [directory],
      provider,
      live,
      conversationLimitsFrom([{ directoryPath: '/work/web', count: 20 }]),
    )[0];
    expect(all.conversations.map((c) => c.title).slice(-3)).toEqual([
      'Chat 2',
      'Chat 1',
      'New conversation',
    ]);
    expect(all.conversations.at(-3)).toMatchObject({ agentId: 3, palette: 4, repeat: 0 });
    expect(all.more).toBeUndefined();
  });

  it("carries each session's /color, for the title's tint, and none for a session without one", () => {
    transcript(
      uuid(1),
      line({ type: 'ai-title', aiTitle: 'Red one' }) +
        line({ type: 'agent-color', agentColor: 'red', sessionId: uuid(1) }),
      60_000,
    );
    transcript(uuid(2), line({ type: 'ai-title', aiTitle: 'Plain' }), 120_000);
    transcript(
      uuid(3),
      line({ type: 'ai-title', aiTitle: 'Reset' }) +
        line({ type: 'agent-color', agentColor: 'blue' }) +
        line({ type: 'agent-color', agentColor: 'default' }),
      180_000,
    );
    const [listed] = listConversations([directory], provider, new Map());
    const byTitle = new Map(listed.conversations.map((c) => [c.title, c]));
    expect(byTitle.get('Red one')?.color).toBe('red');
    expect(byTitle.get('Plain')).not.toHaveProperty('color');
    expect(byTitle.get('Reset')).not.toHaveProperty('color');
  });

  it('lists as many past ones as a Directory asks for, and says whether older ones exist', () => {
    for (let i = 1; i <= 8; i++) {
      transcript(uuid(i), line({ type: 'ai-title', aiTitle: `Chat ${i}` }), i * 60_000);
    }
    // Untitled and the oldest: no "more" for it alone.
    transcript(uuid(9), line({ type: 'user' }), 1);
    const list = (count?: number) =>
      listConversations(
        [directory],
        provider,
        new Map(),
        count === undefined
          ? undefined
          : conversationLimitsFrom([{ directoryPath: '/work/web', count }]),
      )[0];
    expect(list().conversations).toHaveLength(5);
    expect(list().more).toBe(true);
    expect(
      list(7)
        .conversations.map((c) => c.title)
        .at(-1),
    ).toBe('Chat 2');
    expect(list(7).more).toBe(true);
    expect(list(8).conversations).toHaveLength(8);
    expect(list(8).more).toBeUndefined();
  });

  it('reads limits defensively', () => {
    expect(conversationLimitsFrom('nope').size).toBe(0);
    const limits = conversationLimitsFrom([
      { directoryPath: '/a', count: 10 },
      { directoryPath: '/b', count: 1.5 },
      { directoryPath: 3, count: 10 },
      { directoryPath: '/c', count: 0 },
      { directoryPath: '/d', count: 1e9 },
    ]);
    expect([...limits]).toEqual([
      ['/a', 10],
      ['/c', 1],
      ['/d', CONVERSATIONS_LIMIT_MAX],
    ]);
  });

  describe('searchConversations', () => {
    const other: Directory = { name: 'Api', path: '/work/api', source: 'user', isRepo: false };
    let otherDir: string;
    const twoDirs: HookProvider = {
      ...claudeProvider,
      getSessionDirs: (p) => [p === '/work/api' ? otherDir : projectDir],
    };

    beforeEach(() => {
      otherDir = path.join(dir, 'api-sessions');
      fs.mkdirSync(otherDir);
      transcript(uuid(1), line({ type: 'ai-title', aiTitle: 'Fix the Login bug' }), 60_000);
      transcript(uuid(2), line({ type: 'ai-title', aiTitle: 'Write docs' }), 120_000);
      transcript(uuid(3), line({ type: 'user' }), 180_000);
      const file = path.join(otherDir, `${uuid(4)}.jsonl`);
      fs.writeFileSync(file, line({ type: 'ai-title', aiTitle: 'Login endpoint' }));
      fs.utimesSync(file, 240, 240);
    });

    const search = (query: string, limit = 50, directoryPath?: string) =>
      searchConversations([directory, other], twoDirs, new Map(), {
        query,
        limit,
        ...(directoryPath ? { directoryPath } : {}),
      });

    it('finds titles holding every word, any case, newest first, across Directories', () => {
      const { results, more } = search('login');
      expect(results.map((r) => [r.directoryName, r.conversation.title])).toEqual([
        ['Api', 'Login endpoint'],
        ['Web', 'Fix the Login bug'],
      ]);
      expect(more).toBe(false);
      expect(search('LOGIN bug').results).toHaveLength(1);
      expect(search('login nope').results).toHaveLength(0);
    });

    it("carries a found session's /color", () => {
      transcript(
        uuid(5),
        line({ type: 'ai-title', aiTitle: 'Login colours' }) +
          line({ type: 'agent-color', agentColor: 'purple' }),
        300_000,
      );
      const found = search('colours').results.map((r) => r.conversation);
      expect(found).toEqual([expect.objectContaining({ title: 'Login colours', color: 'purple' })]);
    });

    it('lists every titled one for an empty query, a page at a time', () => {
      expect(search('').results.map((r) => r.conversation.title)).toEqual([
        'Login endpoint',
        'Write docs',
        'Fix the Login bug',
      ]);
      const page = search('', 2);
      expect(page.results).toHaveLength(2);
      expect(page.more).toBe(true);
    });

    it('keeps to one Directory when asked', () => {
      expect(search('', 50, '/work/web').results.map((r) => r.directoryPath)).toEqual([
        '/work/web',
        '/work/web',
      ]);
    });

    it('checks the request', () => {
      expect(conversationQueryFrom({ query: 'x', limit: 10 })).toEqual({ query: 'x', limit: 10 });
      expect(conversationQueryFrom({ query: 'x', limit: 0 })).toEqual({ query: 'x', limit: 1 });
      expect(conversationQueryFrom({ query: 3, limit: 10 })).toBeNull();
      expect(conversationQueryFrom({ query: 'x', limit: 2.5 })).toBeNull();
      expect(conversationQueryFrom({ query: 'x', limit: 1, directoryPath: 4 })).toBeNull();
    });
  });

  it('remembers what an agent wore and where it sat, under its session', () => {
    const store = new AgentStateStore();
    store.set(
      4,
      createAgentState({
        id: 4,
        sessionId: uuid(1),
        projectDir,
        jsonlFile: path.join(projectDir, `${uuid(1)}.jsonl`),
        isExternal: false,
        palette: 2,
        repeat: 1,
      }),
    );
    recordConversationLooks(store, { '4': { seatId: 'chair-3' }, '99': { seatId: 'x' } });
    expect(conversationLook(uuid(1))).toMatchObject({ palette: 2, repeat: 1, seatId: 'chair-3' });

    transcript(uuid(1), line({ type: 'ai-title', aiTitle: 'Seated' }), 1);
    const [listed] = listConversations([directory], provider, new Map());
    expect(listed.conversations[0]).toMatchObject({ palette: 2, repeat: 1 });
  });

  describe('title cache', () => {
    function countingProvider(): { provider: HookProvider; reads: () => number } {
      let reads = 0;
      return {
        provider: {
          ...provider,
          conversationTitle: (file: string) => {
            reads++;
            return conversationTitle(file);
          },
        },
        reads: () => reads,
      };
    }
    const titles = (p: HookProvider) =>
      listConversations([directory], p, new Map())[0].conversations.map((c) => c.title);

    it('reads an unchanged transcript once, untitled ones included', () => {
      const { provider: counting, reads } = countingProvider();
      transcript(uuid(1), line({ type: 'ai-title', aiTitle: 'Cached' }), 60_000);
      transcript(uuid(2), line({ type: 'user' }), 120_000);
      expect(titles(counting)).toEqual(['Cached']);
      expect(reads()).toBe(2);
      expect(titles(counting)).toEqual(['Cached']);
      expect(reads()).toBe(2);
    });

    it('reads a transcript again once it was written to', () => {
      const { provider: counting, reads } = countingProvider();
      const file = transcript(uuid(1), line({ type: 'ai-title', aiTitle: 'Before' }), 60_000);
      expect(titles(counting)).toEqual(['Before']);

      // An append changes the size.
      fs.appendFileSync(file, line({ type: 'custom-title', customTitle: 'After' }));
      fs.utimesSync(file, 60, 60);
      expect(titles(counting)).toEqual(['After']);
      expect(reads()).toBe(2);

      // A same-size rewrite still changes the mtime.
      fs.writeFileSync(
        file,
        line({ type: 'ai-title', aiTitle: 'Before' }) +
          line({ type: 'custom-title', customTitle: 'Later' }),
      );
      fs.utimesSync(file, 61, 61);
      expect(titles(counting)).toEqual(['Later']);
      expect(reads()).toBe(3);
    });

    it('reads the colour once per change too, beside the title', () => {
      let colorReads = 0;
      const counting: HookProvider = {
        ...provider,
        sessionInfo: (file: string) => {
          colorReads++;
          return sessionInfo(file);
        },
      };
      const file = transcript(
        uuid(1),
        line({ type: 'ai-title', aiTitle: 'Tinted' }) +
          line({ type: 'agent-color', agentColor: 'red' }),
        60_000,
      );
      const colors = () =>
        listConversations([directory], counting, new Map())[0].conversations.map((c) => c.color);
      expect(colors()).toEqual(['red']);
      expect(colors()).toEqual(['red']);
      expect(colorReads).toBe(1);
      fs.appendFileSync(file, line({ type: 'agent-color', agentColor: 'green' }));
      fs.utimesSync(file, 61, 61);
      expect(colors()).toEqual(['green']);
      expect(colorReads).toBe(2);
    });

    it('forgets transcripts a listing no longer looked at', () => {
      const { provider: counting, reads } = countingProvider();
      transcript(uuid(1), line({ type: 'ai-title', aiTitle: 'Kept' }), 60_000);
      titles(counting);
      listConversations([], counting, new Map());
      titles(counting);
      expect(reads()).toBe(2);
    });
  });

  describe('resumeRequest', () => {
    const agent = (id: number, sessionId: string, spawnToolUseId?: string) =>
      createAgentState({
        id,
        sessionId,
        projectDir,
        jsonlFile: path.join(projectDir, `${sessionId}.jsonl`),
        isExternal: false,
        palette: id,
        repeat: 0,
        spawnToolUseId,
      });

    it('resumes an existing transcript wearing its remembered look', () => {
      const store = new AgentStateStore();
      store.set(4, agent(4, uuid(1)));
      recordConversationLooks(store, { '4': { seatId: 'chair-3' } });
      store.delete(4);
      const file = transcript(uuid(1), line({ type: 'ai-title', aiTitle: 'Back' }), 1);
      expect(resumeRequest(store, provider, { sessionId: uuid(1), directoryPath: '/w' })).toEqual({
        sessionId: uuid(1),
        directoryPath: '/w',
        transcript: file,
        look: expect.objectContaining({ palette: 4, repeat: 0, seatId: 'chair-3' }),
      });
    });

    it('refuses a non-UUID id, a missing Directory or transcript, and a session already running', () => {
      const store = new AgentStateStore();
      transcript(uuid(1), line({ type: 'ai-title', aiTitle: 'Here' }), 1);
      expect(
        resumeRequest(store, provider, { sessionId: '--help', directoryPath: '/w' }),
      ).toBeNull();
      expect(resumeRequest(store, provider, { sessionId: uuid(1) })).toBeNull();
      expect(
        resumeRequest(store, provider, { sessionId: uuid(2), directoryPath: '/w' }),
      ).toBeNull();
      // A background child counts too: its session is in the office.
      store.set(7, agent(7, uuid(1), 'toolu_1'));
      expect(
        resumeRequest(store, provider, { sessionId: uuid(1), directoryPath: '/w' }),
      ).toBeNull();
    });

    it('resumes a session a Headless agent runs into that agent, never one an agent with a terminal runs', () => {
      const store = new AgentStateStore();
      const file = transcript(uuid(11), line({ type: 'ai-title', aiTitle: 'Kitty' }), 1);
      transcript(uuid(12), line({ type: 'ai-title', aiTitle: 'Ours' }), 1);
      // Adopted from a terminal the office did not launch: no terminal here.
      store.set(5, { ...agent(5, uuid(11)), isExternal: true });
      store.set(6, agent(6, uuid(12)));
      expect(resumeRequest(store, provider, { sessionId: uuid(11), directoryPath: '/w' })).toEqual({
        sessionId: uuid(11),
        directoryPath: '/w',
        transcript: file,
        look: undefined,
        agentId: 5,
      });
      expect(
        resumeRequest(store, provider, { sessionId: uuid(12), directoryPath: '/w' }),
      ).toBeNull();

      // The list says which: the Headless agent's row resumes, the other goes to its agent.
      const [listed] = listConversations([directory], provider, liveSessions(store));
      expect(listed.conversations.map((c) => [c.title, c.agentId, c.headless])).toEqual([
        ['Kitty', 5, true],
        ['Ours', 6, undefined],
      ]);
    });

    it('attaches to a session that runs in the background, into its Headless agent too', () => {
      const store = new AgentStateStore();
      const file = transcript(uuid(13), line({ type: 'ai-title', aiTitle: 'Bg' }), 1);
      const background = {
        ...provider,
        liveSessions: () => [
          { sessionId: uuid(13), kind: 'background', backgroundId: 'cccccccc', pid: 9 },
        ],
      } as HookProvider;
      expect(
        resumeRequest(store, background, { sessionId: uuid(13), directoryPath: '/w' }),
      ).toEqual({
        sessionId: uuid(13),
        directoryPath: '/w',
        transcript: file,
        look: undefined,
        attach: 'cccccccc',
      });
      store.set(8, { ...agent(8, uuid(13)), isExternal: true });
      expect(
        resumeRequest(store, background, { sessionId: uuid(13), directoryPath: '/w' }),
      ).toMatchObject({ agentId: 8, attach: 'cccccccc' });
    });

    it('refuses for a provider that lists no conversations (it is never asked to resume)', () => {
      transcript(uuid(1), line({ type: 'ai-title', aiTitle: 'Here' }), 1);
      const untitled: HookProvider = { ...provider, conversationTitle: undefined };
      expect(
        resumeRequest(new AgentStateStore(), untitled, { sessionId: uuid(1), directoryPath: '/w' }),
      ).toBeNull();
    });
  });

  it('maps each session to the agent running it, leaving background children out', () => {
    const store = new AgentStateStore();
    store.set(
      3,
      createAgentState({
        id: 3,
        sessionId: uuid(1),
        projectDir,
        jsonlFile: 'a',
        isExternal: false,
        palette: 2,
        repeat: 1,
      }),
    );
    store.set(
      8,
      createAgentState({
        id: 8,
        sessionId: uuid(1),
        projectDir,
        jsonlFile: 'a',
        isExternal: false,
        spawnToolUseId: 'toolu_1',
      }),
    );
    expect([...liveSessions(store)]).toEqual([[uuid(1), { agentId: 3, palette: 2, repeat: 1 }]]);
  });

  it("keeps a lead's session for the lead, not its inline teammate", () => {
    const store = new AgentStateStore();
    const base = { projectDir, jsonlFile: 'a', isExternal: false };
    store.set(3, createAgentState({ ...base, id: 3, sessionId: uuid(1), palette: 2, repeat: 0 }));
    // Inline teammate: the lead's session, created after it (no spawnToolUseId).
    store.set(
      5,
      createAgentState({
        ...base,
        id: 5,
        sessionId: uuid(1),
        leadAgentId: 3,
        palette: 2,
        repeat: 0,
      }),
    );
    // Teammate with a session of its own: it runs that one.
    store.set(
      6,
      createAgentState({
        ...base,
        id: 6,
        sessionId: uuid(2),
        leadAgentId: 3,
        palette: 4,
        repeat: 0,
      }),
    );
    expect([...liveSessions(store)]).toEqual([
      [uuid(1), { agentId: 3, palette: 2, repeat: 0 }],
      [uuid(2), { agentId: 6, palette: 4, repeat: 0 }],
    ]);

    recordConversationLooks(store, {
      '3': { seatId: 'lead-chair' },
      '5': { seatId: 'teammate-chair' },
      '6': { seatId: 'own-chair' },
    });
    expect(conversationLook(uuid(1))).toMatchObject({ seatId: 'lead-chair' });
    expect(conversationLook(uuid(2))).toMatchObject({ palette: 4, seatId: 'own-chair' });
  });
});
