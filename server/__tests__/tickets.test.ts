import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CodeStateFileError, parseCodeStateOrThrow } from '../../core/src/codeState.js';
import type { TicketsLoaded } from '../../core/src/messages.js';
import { parseTicketsOrThrow, TicketsFileError } from '../../core/src/tickets.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { handleClientMessage } from '../src/clientMessageHandler.js';
import { FileStateAdapter } from '../src/fileStateAdapter.js';
import {
  codeStateFilePath,
  getCodeState,
  getTickets,
  sessionAgents,
  ticketsFilePath,
  ticketsLoadedMessage,
  watchTickets,
} from '../src/tickets.js';
import type { AgentState } from '../src/types.js';
import { PRIVILEGED_BROADCAST_TYPES } from '../src/usageLimits.js';

const PLATFORM = '19551adb-9a11-4ad3-9c20-e4b845213622';
const PLANNER = '3963b4ea-879a-4529-9412-23427a9296d2';

/** The contract's example (the plan's D9): MOS-1105 passed by the planner to platform. */
function sampleFile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    source: 'linear',
    team: 'MOS',
    updatedAt: '2026-12-04T13:05:00Z',
    tickets: [
      {
        id: 'MOS-1105',
        title: 'Quién tiene cada ticket ahora',
        url: 'https://linear.app/mosy/issue/MOS-1105',
        state: 'Ready',
        stateType: 'unstarted',
        project: 'Operaciones',
        holder: {
          agent: 'platform',
          sessionId: null,
          sessionName: null,
          since: '2026-12-04T13:00:00Z',
          pending: true,
          from: 'planner',
          why: 'aplicar el plan',
          conflictWith: null,
        },
        trail: [
          {
            commentId: 'f47d',
            agent: 'platform',
            sessionId: PLATFORM,
            sessionName: 'platform',
            did: 'create the ticket',
            at: '2026-12-04T12:44:13Z',
            token: null,
          },
          {
            commentId: 'e333',
            agent: 'planner',
            sessionId: PLANNER,
            sessionName: 'mos-1105-plan-testigo',
            did: 'plan',
            at: '2026-12-04T13:00:00Z',
            token: 'pass',
            to: 'platform',
            toSession: null,
            why: 'aplicar el plan',
          },
        ],
      },
    ],
    ...overrides,
  };
}

function withTicket(ticket: Record<string, unknown>): Record<string, unknown> {
  return sampleFile({
    tickets: [{ id: 'MOS-1', title: 'T', url: 'https://linear.app/x', trail: [], ...ticket }],
  });
}

describe('parseTicketsOrThrow', () => {
  it('reads the contract, dropping nulls and unknown fields', () => {
    const tickets = parseTicketsOrThrow({ ...sampleFile(), extra: true });
    expect(tickets).toEqual({
      source: 'linear',
      team: 'MOS',
      updatedAt: '2026-12-04T13:05:00Z',
      tickets: [
        {
          id: 'MOS-1105',
          title: 'Quién tiene cada ticket ahora',
          url: 'https://linear.app/mosy/issue/MOS-1105',
          state: 'Ready',
          stateType: 'unstarted',
          project: 'Operaciones',
          holder: {
            agent: 'platform',
            since: '2026-12-04T13:00:00Z',
            pending: true,
            from: 'planner',
            why: 'aplicar el plan',
          },
          trail: [
            {
              commentId: 'f47d',
              agent: 'platform',
              sessionId: PLATFORM,
              sessionName: 'platform',
              did: 'create the ticket',
              at: '2026-12-04T12:44:13Z',
            },
            {
              commentId: 'e333',
              agent: 'planner',
              sessionId: PLANNER,
              sessionName: 'mos-1105-plan-testigo',
              did: 'plan',
              at: '2026-12-04T13:00:00Z',
              token: 'pass',
              to: 'platform',
              why: 'aplicar el plan',
            },
          ],
        },
      ],
    });
  });

  it('holder: null is nobody', () => {
    const tickets = parseTicketsOrThrow(withTicket({ holder: null }));
    expect(tickets.tickets[0].holder).toBeUndefined();
  });

  it('keeps conflictWith and the trail fields of the revised D9', () => {
    const tickets = parseTicketsOrThrow(
      withTicket({
        holder: {
          agent: 'development',
          sessionId: 'b',
          conflictWith: { agent: 'development', sessionId: 'a' },
        },
        trail: [
          {
            commentId: 'c1',
            agent: 'platform',
            token: 'pass',
            to: 'development',
            toSession: 'a',
            why: 'build it',
          },
        ],
      }),
    );
    const ticket = tickets.tickets[0];
    expect(ticket.holder?.conflictWith).toEqual({ agent: 'development', sessionId: 'a' });
    expect(ticket.trail[0]).toMatchObject({ commentId: 'c1', toSession: 'a' });
  });

  it('drops wrong-typed optional fields, an unknown token and agentless entries', () => {
    const tickets = parseTicketsOrThrow(
      withTicket({
        state: 7,
        holder: { agent: 'platform', pending: 'yes', since: 'yesterday', conflictWith: 'x' },
        trail: [{ agent: 'planner', token: 'grab', at: 'soon' }, { did: 'no agent' }, 'junk'],
      }),
    );
    const ticket = tickets.tickets[0];
    expect(ticket.state).toBeUndefined();
    expect(ticket.holder).toEqual({ agent: 'platform' });
    expect(ticket.trail).toEqual([{ agent: 'planner' }]);
  });

  it('reads parent and children; children with more done than total are dropped', () => {
    const tickets = parseTicketsOrThrow(
      sampleFile({
        tickets: [
          {
            id: 'MOS-1134',
            title: 'Grupos',
            url: 'https://linear.app/x',
            trail: [],
            holder: null,
            parent: null,
            children: { ids: ['MOS-1135', 'MOS-1136', 7], total: 3, done: 1 },
          },
          {
            id: 'MOS-1135',
            title: 'S',
            url: 'https://linear.app/y',
            trail: [],
            parent: 'MOS-1134',
          },
          {
            id: 'MOS-9',
            title: 'Bad',
            url: 'https://linear.app/z',
            trail: [],
            children: { ids: ['MOS-10'], total: 1, done: 2 },
          },
        ],
      }),
    );
    expect(tickets.tickets[0].children).toEqual({
      ids: ['MOS-1135', 'MOS-1136'],
      total: 3,
      done: 1,
    });
    expect(tickets.tickets[0].parent).toBeUndefined();
    expect(tickets.tickets[1].parent).toBe('MOS-1134');
    expect(tickets.tickets[2].children).toBeUndefined();
  });

  it('a holder without an agent counts as none', () => {
    expect(parseTicketsOrThrow(withTicket({ holder: { pending: true } })).tickets[0].holder).toBe(
      undefined,
    );
  });

  it.each([
    ['not an object', []],
    ['another version', sampleFile({ version: 2 })],
    ['no updatedAt', sampleFile({ updatedAt: undefined })],
    ['an updatedAt that is not a date', sampleFile({ updatedAt: 'yesterday' })],
    ['tickets not a list', sampleFile({ tickets: {} })],
    ['a ticket without id', withTicket({ id: '' })],
    ['a ticket without title', withTicket({ title: undefined })],
    ['a url that is not http(s)', withTicket({ url: 'javascript:alert(1)' })],
    ['a url that is not a url', withTicket({ url: 'linear' })],
    ['a trail that is not a list', withTicket({ trail: 'x' })],
  ])('refuses a file with %s', (_why, value) => {
    expect(() => parseTicketsOrThrow(value)).toThrow(TicketsFileError);
  });
});

/** A main agent on `sessionId`, as the store holds it (only the fields the map reads). */
function agentOn(sessionId: string, extra: Partial<AgentState> = {}): AgentState {
  return { sessionId, ...extra } as AgentState;
}

describe('sessionAgents', () => {
  it('maps each main agent session to its id, leaving out sub-agents and teammates', () => {
    const store = new AgentStateStore();
    store.set(1, agentOn(PLATFORM));
    store.set(2, agentOn(PLANNER, { remoteHost: 'casita' }));
    store.set(3, agentOn('sub', { spawnToolUseId: 'toolu_1' }));
    store.set(4, agentOn('mate', { leadAgentId: 1 }));
    expect(sessionAgents(store)).toEqual({ [PLATFORM]: 1, [PLANNER]: 2 });
    store.dispose();
  });
});

describe('tickets.json on disk', () => {
  let home: string;
  let originalHome: string | undefined;
  let stop: (() => void) | null = null;
  let store: AgentStateStore;
  const seen: TicketsLoaded[] = [];

  const write = (value: unknown) => {
    fs.mkdirSync(path.dirname(ticketsFilePath()), { recursive: true });
    fs.writeFileSync(ticketsFilePath(), typeof value === 'string' ? value : JSON.stringify(value));
  };
  /** Another program's atomic write: a temp file renamed over the old one. */
  const replace = (value: unknown) => {
    const tmp = `${ticketsFilePath()}.tmp-other`;
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, ticketsFilePath());
  };
  const latest = () => seen.at(-1);

  beforeEach(() => {
    originalHome = process.env.HOME;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-tickets-'));
    process.env.HOME = home;
    seen.length = 0;
    store = new AgentStateStore();
  });

  afterEach(() => {
    stop?.();
    stop = null;
    store.dispose();
    vi.restoreAllMocks();
    process.env.HOME = originalHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('no file: no tickets, the session map all the same', () => {
    store.set(1, agentOn(PLATFORM));
    expect(getTickets()).toBeNull();
    expect(ticketsLoadedMessage(store)).toEqual({
      type: 'ticketsLoaded',
      sessionAgents: { [PLATFORM]: 1 },
    });
  });

  it('reads a valid file, with the user label from config.json', () => {
    write(sampleFile());
    fs.writeFileSync(
      path.join(home, '.pixel-agents', 'config.json'),
      JSON.stringify({ ticketStrip: { userLabel: '  Moisés ' } }),
    );
    const message = ticketsLoadedMessage(store);
    expect(message.tickets?.tickets[0].id).toBe('MOS-1105');
    expect(message.userLabel).toBe('Moisés');
  });

  it('an invalid file: no tickets, and a warning saying why', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    write(sampleFile({ version: 2 }));
    expect(getTickets()).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/invalid tickets\.json: version must be 1/),
    );
  });

  it('follows the file: written, replaced by rename, made invalid, removed, back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    stop = watchTickets(store, (message) => seen.push(message));

    write(sampleFile());
    await vi.waitFor(() => expect(latest()?.tickets?.tickets).toHaveLength(1), { timeout: 5000 });

    replace(sampleFile({ team: 'Renamed in' }));
    await vi.waitFor(() => expect(latest()?.tickets?.team).toBe('Renamed in'), { timeout: 5000 });

    replace(sampleFile({ tickets: 'nope' }));
    await vi.waitFor(() => expect(latest()?.tickets).toBeUndefined(), { timeout: 5000 });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/tickets must be an array/));
    expect(getTickets()).toBeNull();

    replace(sampleFile({ team: 'Valid again' }));
    await vi.waitFor(() => expect(latest()?.tickets?.team).toBe('Valid again'), { timeout: 5000 });

    fs.rmSync(ticketsFilePath());
    await vi.waitFor(() => expect(latest()?.tickets).toBeUndefined(), { timeout: 5000 });

    write(sampleFile({ team: 'Back' }));
    await vi.waitFor(() => expect(latest()?.tickets?.team).toBe('Back'), { timeout: 5000 });
  });

  it('a file that does not parse hides the strip too', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    write(sampleFile());
    stop = watchTickets(store, (message) => seen.push(message));
    expect(getTickets()).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    write('{ "version": 1, ');
    await vi.waitFor(() => expect(latest()?.tickets).toBeUndefined(), { timeout: 5000 });
  });

  it('agents coming and going send the session map again, once per burst', async () => {
    write(sampleFile());
    stop = watchTickets(store, (message) => seen.push(message), 60_000);
    store.set(1, agentOn(PLATFORM));
    store.set(2, agentOn(PLANNER));
    await vi.waitFor(() => expect(seen).toHaveLength(1), { timeout: 3000 });
    expect(latest()?.sessionAgents).toEqual({ [PLATFORM]: 1, [PLANNER]: 2 });
    store.delete(2);
    await vi.waitFor(() => expect(latest()?.sessionAgents).toEqual({ [PLATFORM]: 1 }), {
      timeout: 3000,
    });
  });

  it('a session that changes under an agent (a /clear) is caught by the check', async () => {
    write(sampleFile());
    store.set(1, agentOn(PLATFORM));
    stop = watchTickets(store, (message) => seen.push(message), 50);
    store.get(1)!.sessionId = PLANNER;
    await vi.waitFor(() => expect(latest()?.sessionAgents).toEqual({ [PLANNER]: 1 }), {
      timeout: 3000,
    });
  });

  it('only privileged offices get the tickets', () => {
    write(sampleFile());
    expect(PRIVILEGED_BROADCAST_TYPES.has('ticketsLoaded')).toBe(true);
    const handshake = (privileged: boolean) => {
      const s = new AgentStateStore();
      s.setAdapter(new FileStateAdapter({ namespace: 'standalone' }));
      const sent: Array<Record<string, unknown>> = [];
      handleClientMessage({ type: 'webviewReady' }, (m) => sent.push(m), {
        store: s,
        cache: null,
        privileged,
      });
      s.dispose();
      return sent.filter((m) => m.type === 'ticketsLoaded');
    };
    expect(handshake(true)).toHaveLength(1);
    expect((handshake(true)[0].tickets as { tickets: unknown[] }).tickets).toHaveLength(1);
    expect(handshake(false)).toEqual([]);
  });
});

/** The contract's example (MOS-1127): MOS-1121 merged, its worktree and branch still there. */
function codeFile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    source: 'git',
    updatedAt: '2026-12-05T07:00:00Z',
    tickets: {
      'MOS-1121': {
        branches: [
          {
            repo: 'pixel-agents-mosy-fork',
            name: 'mos-1121-franja-tickets',
            local: true,
            remote: true,
            pushed: true,
            ahead: 0,
            merged: true,
            worktree: '_worktrees/pixel-agents-mosy-fork/mos-1121-franja-tickets',
            pr: null,
          },
        ],
        mergeCommit: { repo: 'pixel-agents-mosy-fork', sha: '36c9ea3', subject: 'Merge: x' },
        merged: true,
        registry: { status: 'active', sessionId: 's1' },
        sessions: { total: 3, done: 2, doneIds: ['a', 'b'] },
        clean: false,
        pending: ['worktree', 'branch', 'sessions'],
        attention: 'merged-open',
      },
    },
    ...overrides,
  };
}

describe('parseCodeStateOrThrow', () => {
  it('reads the contract, dropping nulls and unknown fields', () => {
    expect(parseCodeStateOrThrow(codeFile())).toEqual({
      source: 'git',
      updatedAt: '2026-12-05T07:00:00Z',
      tickets: {
        'MOS-1121': {
          branches: [
            {
              repo: 'pixel-agents-mosy-fork',
              name: 'mos-1121-franja-tickets',
              local: true,
              remote: true,
              pushed: true,
              ahead: 0,
              merged: true,
              worktree: '_worktrees/pixel-agents-mosy-fork/mos-1121-franja-tickets',
            },
          ],
          mergeCommit: { repo: 'pixel-agents-mosy-fork', sha: '36c9ea3', subject: 'Merge: x' },
          merged: true,
          registry: { status: 'active', sessionId: 's1' },
          sessions: { total: 3, done: 2 },
          clean: false,
          pending: ['worktree', 'branch', 'sessions'],
          attention: 'merged-open',
        },
      },
    });
  });

  it('a ticket with no code: no branches, merged null, nulls everywhere', () => {
    const code = parseCodeStateOrThrow(
      codeFile({
        tickets: {
          'MOS-9': {
            branches: [],
            mergeCommit: null,
            merged: null,
            registry: null,
            sessions: { total: 0, done: 0 },
            clean: true,
            pending: [],
            attention: null,
          },
        },
      }),
    );
    expect(code.tickets['MOS-9']).toEqual({
      branches: [],
      sessions: { total: 0, done: 0 },
      clean: true,
      pending: [],
    });
  });

  it('keeps a PR, drops a non-http PR link, an unknown state or attention and a nameless branch', () => {
    const code = parseCodeStateOrThrow(
      codeFile({
        tickets: {
          'MOS-2': {
            branches: [
              {
                repo: 'propuestas',
                name: 'mos-2-x',
                pr: { number: 7, state: 'draft', url: 'javascript:alert(1)' },
              },
              { repo: 'propuestas', name: 'mos-2-y', pr: { state: 'weird' } },
              { repo: 'propuestas' },
            ],
            sessions: { total: 1, done: 2 },
            attention: 'panic',
          },
        },
      }),
    );
    expect(code.tickets['MOS-2']).toEqual({
      branches: [
        { repo: 'propuestas', name: 'mos-2-x', pr: { number: 7, state: 'draft' } },
        { repo: 'propuestas', name: 'mos-2-y' },
      ],
    });
  });

  it.each([
    ['not an object', []],
    ['another version', codeFile({ version: 2 })],
    ['no updatedAt', codeFile({ updatedAt: undefined })],
    ['tickets as a list', codeFile({ tickets: [] })],
    ['an entry that is not an object', codeFile({ tickets: { 'MOS-1': 3 } })],
    ['branches that are not a list', codeFile({ tickets: { 'MOS-1': { branches: {} } } })],
  ])('refuses a file with %s', (_why, value) => {
    expect(() => parseCodeStateOrThrow(value)).toThrow(CodeStateFileError);
  });

  it('reads completedAt on a ticket', () => {
    const tickets = parseTicketsOrThrow(
      withTicket({ stateType: 'completed', completedAt: '2026-12-04T20:00:00Z' }),
    );
    expect(tickets.tickets[0].completedAt).toBe('2026-12-04T20:00:00Z');
  });
});

describe('code-state.json on disk', () => {
  let home: string;
  let originalHome: string | undefined;
  let stop: (() => void) | null = null;
  let store: AgentStateStore;
  const seen: TicketsLoaded[] = [];
  const write = (file: string, value: unknown) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };

  beforeEach(() => {
    originalHome = process.env.HOME;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-code-'));
    process.env.HOME = home;
    seen.length = 0;
    store = new AgentStateStore();
  });

  afterEach(() => {
    stop?.();
    stop = null;
    store.dispose();
    vi.restoreAllMocks();
    process.env.HOME = originalHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('goes in the same message; absent or invalid = no code, the tickets stay', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    write(ticketsFilePath(), sampleFile());
    write(codeStateFilePath(), codeFile({ version: 3 }));
    expect(getCodeState()).toBeNull();
    expect(ticketsLoadedMessage(store).code).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/invalid code-state\.json: version must be 1/),
    );
    expect(ticketsLoadedMessage(store).tickets).toBeDefined();
  });

  it('follows the file: written, replaced by rename, removed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    write(ticketsFilePath(), sampleFile());
    stop = watchTickets(store, (message) => seen.push(message), 60_000);
    const latest = () => seen.at(-1);

    write(codeStateFilePath(), codeFile());
    await vi.waitFor(() => expect(latest()?.code?.tickets['MOS-1121']?.merged).toBe(true), {
      timeout: 5000,
    });
    expect(latest()?.tickets?.tickets).toHaveLength(1);

    const tmp = `${codeStateFilePath()}.tmp-other`;
    fs.writeFileSync(tmp, JSON.stringify(codeFile({ source: 'renamed' })));
    fs.renameSync(tmp, codeStateFilePath());
    await vi.waitFor(() => expect(latest()?.code?.source).toBe('renamed'), { timeout: 5000 });

    fs.rmSync(codeStateFilePath());
    await vi.waitFor(() => expect(latest()?.code).toBeUndefined(), { timeout: 5000 });
    expect(latest()?.tickets).toBeDefined();
  });
});
