/**
 * Unit tests for the ticket strip's pure parts: which tickets show and in what order, the
 * trail's faces, pending, the user, a conflict, the counter, the words, and which messages
 * the store takes.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { test } from 'vitest';

import type {
  CodeState,
  CodeTicket,
  RoleAgent,
  Ticket,
  TicketTrailEntry,
} from '../../core/src/messages.js';
import { TICKETS_STALE_MS } from '../src/constants.js';
import { currentTickets, handleTicketsMessage } from '../src/tickets/ticketsStore.js';
import {
  attentionLabel,
  codeIcons,
  codeTooltip,
  cutTitle,
  involvedFaces,
  kindLabel,
  roleName,
  rolePalette,
  staleText,
  stripModel,
  ticketChainText,
  trailLineText,
} from '../src/tickets/ticketStripView.js';

const ROLES: RoleAgent[] = [
  { agent: 'shared-agent-platform:platform', name: 'Platform', character: 'Suit' },
  { agent: 'mosy-orchestration:planner', name: 'Planner', character: 'Aura' },
  { name: 'Development', character: 'Cat', default: true },
];
const PROFILES = [
  { id: 'p0', name: 'Suit' },
  { id: 'p1', name: 'Aura' },
  { id: 'cat', name: 'Cat' },
];

const line = (agent: string, extra: Partial<TicketTrailEntry> = {}): TicketTrailEntry => ({
  agent,
  ...extra,
});

function ticket(id: string, extra: Partial<Ticket> = {}): Ticket {
  return { id, title: `Ticket ${id}`, url: `https://linear.app/x/${id}`, trail: [], ...extra };
}

/** MOS-1105 as the plan's example: platform made it, the planner passed it to platform. */
const MOS_1105 = ticket('MOS-1105', {
  holder: { agent: 'platform', pending: true, from: 'planner', since: '2026-12-04T13:00:00Z' },
  trail: [
    line('platform', { sessionId: 'pf', at: '2026-12-04T12:44:13Z' }),
    line('planner', { sessionId: 'pl', at: '2026-12-04T13:00:00Z', token: 'pass', to: 'platform' }),
    line('planner', { sessionId: 'pl', at: '2026-12-04T13:01:00Z', token: 'pass', to: 'platform' }),
  ],
});

const noStatus = (): string | null => null;

test('the agents involved: one face per role, in the order each first appeared', () => {
  const faces = involvedFaces(
    [
      line('platform', { sessionId: 'a' }),
      line('mosy-orchestration:planner', { sessionId: 'b' }),
      line('planner', { sessionId: 'c' }),
      line('desarrollo'),
      line('development', { sessionId: 'd' }),
      line('platform', { sessionId: 'a' }),
      line('planner', { sessionId: 'b' }),
    ],
    { c: 7 },
  );
  assert.deepEqual(faces, [
    { agent: 'platform', sessionIds: ['a'] },
    { agent: 'mosy-orchestration:planner', sessionIds: ['b', 'c'], agentId: 7 },
    { agent: 'desarrollo', sessionIds: ['d'] },
  ]);
});

test('MOS-1105 pending: platform and planner once each, platform highlighted and not taken', () => {
  const model = stripModel([MOS_1105], { pf: 9 }, noStatus);
  assert.equal(model.shown.length, 1);
  const item = model.shown[0];
  assert.equal(item.kind, 'pending');
  assert.deepEqual(
    item.faces.map((f) => f.agent),
    ['platform', 'planner'],
  );
  assert.equal(item.holderIndex, 0);
  // Pending with no session named: the platform session that made it is not the holder.
  assert.deepEqual(item.faces[0], { agent: 'platform', sessionIds: ['pf'] });
  assert.deepEqual(item.holder, { agent: 'platform', pending: true });
  assert.equal(kindLabel(item.kind, 'You'), 'not taken');
});

test('the holder is one of the faces, live only through its own session', () => {
  const t = ticket('MOS-2', {
    holder: { agent: 'development', sessionId: 'dev2' },
    trail: [
      line('development', { sessionId: 'dev1' }),
      line('planner', { sessionId: 'pl', token: 'pass', to: 'development' }),
      line('development', { sessionId: 'dev2', token: 'take' }),
    ],
  });
  const [item] = stripModel([t], { dev1: 1, dev2: 2 }, (id) =>
    id === 2 ? 'working' : 'idle',
  ).shown;
  assert.deepEqual(
    item.faces.map((f) => f.agent),
    ['development', 'planner'],
  );
  assert.equal(item.holderIndex, 0);
  assert.equal(item.faces[0].agentId, 2);
  assert.deepEqual(item.holder, {
    agent: 'development',
    sessionId: 'dev2',
    agentId: 2,
    pending: false,
  });
  assert.equal(item.kind, 'working');
});

test('a holder that never wrote a line is added last', () => {
  const t = ticket('MOS-3', {
    holder: { agent: 'cloud-infra', pending: true },
    trail: [line('development', { sessionId: 'd', token: 'pass', to: 'cloud-infra' })],
  });
  const [item] = stripModel([t], {}, noStatus).shown;
  assert.deepEqual(
    item.faces.map((f) => f.agent),
    ['development', 'cloud-infra'],
  );
  assert.equal(item.holderIndex, 1);
});

test('order: working, conflict, live, stopped, pending and user, trail-only; newest first', () => {
  const tickets = [
    ticket('PENDING-OLD', {
      holder: { agent: 'platform', pending: true, since: '2026-12-01T00:00:00Z' },
    }),
    ticket('TRAIL', { trail: [line('planner', { sessionId: 'tl' })] }),
    ticket('STOPPED', { holder: { agent: 'development', sessionId: 'gone' } }),
    ticket('USER-NEW', { holder: { agent: 'user', pending: true, since: '2026-12-03T00:00:00Z' } }),
    ticket('LIVE', { holder: { agent: 'platform', sessionId: 'idle' } }),
    ticket('CONFLICT', {
      holder: {
        agent: 'development',
        sessionId: 'b',
        conflictWith: { agent: 'development', sessionId: 'a' },
      },
    }),
    ticket('WORKING', { holder: { agent: 'development', sessionId: 'busy' } }),
    ticket('HIDDEN', { trail: [line('planner', { sessionId: 'nobody' })] }),
  ];
  const agents = { idle: 1, busy: 2, tl: 3 };
  const status = (id: number): string | null => (id === 2 ? 'working' : 'idle');
  const model = stripModel(tickets, agents, status);
  assert.deepEqual(
    model.shown.map((t) => t.ticket.id),
    ['WORKING', 'CONFLICT', 'LIVE', 'STOPPED', 'USER-NEW', 'PENDING-OLD', 'TRAIL'],
  );
  assert.deepEqual(
    model.shown.map((t) => t.kind),
    ['working', 'conflict', 'live', 'stopped', 'user', 'pending', 'trail'],
  );
  assert.equal(model.workingCount, 1);
  assert.equal(model.heldCount, 6);
});

test('a conflict carries both faces', () => {
  const t = ticket('C', {
    holder: {
      agent: 'development',
      sessionId: 'b',
      conflictWith: { agent: 'development', sessionId: 'a' },
    },
  });
  const [item] = stripModel([t], { a: 4 }, noStatus).shown;
  assert.equal(item.kind, 'conflict');
  assert.deepEqual(item.holder, { agent: 'development', sessionId: 'b', pending: false });
  assert.deepEqual(
    item.faces.map((f) => f.agent),
    ['development'],
  );
  assert.deepEqual(item.conflictWith, { agent: 'development', sessionIds: ['a'], agentId: 4 });
  assert.equal(kindLabel('conflict', 'You'), 'conflict');
});

test('the user: their label, never a role', () => {
  const t = ticket('U', { holder: { agent: 'user', pending: true } });
  const [item] = stripModel([t], {}, noStatus).shown;
  assert.equal(item.kind, 'user');
  assert.equal(roleName('user', ROLES, 'Moisés'), 'Moisés');
  assert.equal(kindLabel('user', 'Moisés'), 'waits on Moisés');
});

test('the counter: In Progress tickets with no holder, shown or not', () => {
  const tickets = [
    ticket('A', { stateType: 'started' }),
    ticket('B', { stateType: 'started', trail: [line('planner', { sessionId: 'live' })] }),
    ticket('C', { stateType: 'unstarted' }),
    ticket('D', { stateType: 'started', holder: { agent: 'platform', pending: true } }),
  ];
  const model = stripModel(tickets, { live: 1 }, noStatus);
  assert.deepEqual(
    model.unheld.map((t) => t.id),
    ['A', 'B'],
  );
  assert.deepEqual(
    model.shown.map((t) => t.ticket.id),
    ['D', 'B'],
  );
});

test('a remote session without its id in the office gets no "now"', () => {
  const t = ticket('R', {
    holder: { agent: 'charalanda', sessionId: 'casita-session' },
    trail: [line('charalanda', { sessionName: 'svc-charalanda' })],
  });
  const [item] = stripModel([t], { other: 1 }, noStatus).shown;
  assert.equal(item.kind, 'stopped');
  assert.equal(item.holder?.agentId, undefined);
});

test('names and characters come from the role list; development is the default role', () => {
  assert.equal(roleName('platform', ROLES, 'You'), 'Platform');
  assert.equal(roleName('mosy-orchestration:planner', ROLES, 'You'), 'Planner');
  assert.equal(roleName('development', ROLES, 'You'), 'Development');
  assert.equal(roleName('cloud-infra', ROLES, 'You'), 'cloud-infra');
  assert.equal(rolePalette('platform', ROLES, PROFILES), 0);
  assert.equal(rolePalette('planner', ROLES, PROFILES), 1);
  assert.equal(rolePalette('desarrollo', ROLES, PROFILES), 2);
  assert.equal(rolePalette('cloud-infra', ROLES, PROFILES), -1);
});

test('the title is cut to 28 characters', () => {
  assert.equal(cutTitle('Short'), 'Short');
  const cut = cutTitle('Quién tiene cada ticket ahora: un testigo que los agentes se pasan');
  assert.equal([...cut].length, 28);
  assert.ok(cut.endsWith('…'));
});

test('the tooltip: the chain with its reasons', () => {
  assert.equal(
    trailLineText(
      line('planner', { token: 'pass', to: 'platform', why: 'install it' }),
      ROLES,
      'You',
    ),
    'Planner → Platform: install it',
  );
  assert.equal(
    trailLineText(line('development', { token: 'take', did: 'start' }), ROLES, 'You'),
    'Development took it (start)',
  );
  assert.equal(
    trailLineText(line('platform', { did: 'create the ticket' }), ROLES, 'You'),
    'Platform: create the ticket',
  );
  const text = ticketChainText(MOS_1105, ROLES, 'You', () => 'T');
  assert.equal(
    text,
    [
      'MOS-1105 · Ticket MOS-1105',
      'Platform · T',
      'Planner → Platform · T',
      'Planner → Platform · T',
    ].join('\n'),
  );
});

test('the age shows once past 20 minutes', () => {
  const at = Date.parse('2026-12-04T13:00:00Z');
  assert.equal(staleText('2026-12-04T13:00:00Z', at + TICKETS_STALE_MS - 1), undefined);
  assert.equal(staleText('2026-12-04T13:00:00Z', at + 47 * 60_000), '47 min');
  assert.equal(staleText('2026-12-04T13:00:00Z', at + 3 * 3600_000), '3 h');
});

test('the store takes ticketsLoaded only, and none without tickets', () => {
  assert.equal(handleTicketsMessage({ type: 'goalsLoaded' }), false);
  assert.equal(
    handleTicketsMessage({
      type: 'ticketsLoaded',
      tickets: { updatedAt: '2026-12-04T13:00:00Z', tickets: [MOS_1105] },
      sessionAgents: { pf: 3, bad: 'x' },
      userLabel: 'Moisés',
    }),
    true,
  );
  assert.deepEqual(currentTickets()?.sessionAgents, { pf: 3 });
  assert.equal(currentTickets()?.userLabel, 'Moisés');
  handleTicketsMessage({ type: 'ticketsLoaded', sessionAgents: {} });
  assert.equal(currentTickets(), null);
});

// ── Code icons (MOS-1128) ────────────────────────────────────

const mergedOpen: CodeTicket = {
  branches: [
    {
      repo: 'pixel-agents-mosy-fork',
      name: 'mos-1121-franja-tickets',
      local: true,
      remote: true,
      pushed: true,
      merged: true,
      worktree: '_worktrees/pixel-agents-mosy-fork/mos-1121-franja-tickets',
    },
  ],
  mergeCommit: { repo: 'pixel-agents-mosy-fork', sha: '36c9ea3', subject: 'Merge: strip' },
  merged: true,
  sessions: { total: 3, done: 2 },
  clean: false,
  pending: ['worktree', 'branch', 'registry'],
  attention: 'merged-open',
};

test('code icons: branch, merged, sessions; clean only once nothing is left', () => {
  assert.deepEqual(
    codeIcons(mergedOpen).map((i) => [i.icon, i.tone, i.text ?? '']),
    [
      ['gitBranch', 'active', ''],
      ['merged', 'warn', ''],
      ['check', 'muted', '2/3'],
    ],
  );
  const clean: CodeTicket = {
    branches: [],
    mergeCommit: { repo: 'r', sha: 'abc' },
    merged: true,
    sessions: { total: 2, done: 2 },
    clean: true,
    pending: [],
  };
  assert.deepEqual(
    codeIcons(clean).map((i) => [i.icon, i.tone]),
    [
      ['merged', 'ok'],
      ['check', 'ok'],
      ['clean', 'ok'],
    ],
  );
  // No code at all: nothing but the sessions.
  assert.deepEqual(
    codeIcons({ branches: [], sessions: { total: 1, done: 0 } }).map((i) => i.icon),
    ['check'],
  );
});

test('code icons: a branch known only from its PR is gone, no branch icon', () => {
  const gone: CodeTicket = {
    branches: [
      {
        repo: 'propuestas',
        name: 'mos-1095-x',
        local: false,
        remote: false,
        merged: true,
        pr: { number: 23, state: 'merged', url: 'https://github.com/x/pull/23' },
      },
    ],
    merged: true,
    clean: false,
    pending: ['sessions'],
  };
  assert.deepEqual(
    codeIcons(gone).map((i) => i.icon),
    ['pullRequest', 'merged'],
  );
  assert.match(codeTooltip(gone), /propuestas · mos-1095-x · deleted · merged/);
});

test('code icons: an unpushed branch warns, a PR links, two branches count', () => {
  const icons = codeIcons({
    branches: [
      { repo: 'propuestas', name: 'mos-5-a', local: true, pushed: false, ahead: 2, merged: false },
      {
        repo: 'propuestas',
        name: 'mos-5-b',
        remote: true,
        merged: false,
        pr: { number: 12, state: 'draft', url: 'https://github.com/x/pull/12' },
      },
    ],
    merged: false,
  });
  assert.deepEqual(
    icons.map((i) => [i.icon, i.tone, i.text ?? '', i.href ?? '']),
    [
      ['gitBranch', 'warn', '2', ''],
      ['pullRequest', 'muted', '', 'https://github.com/x/pull/12'],
      ['merged', 'muted', '', ''],
    ],
  );
  assert.equal(icons[1].label, 'PR #12 draft');
});

test('the code tooltip: branches, merge, sessions and what is left', () => {
  assert.equal(
    codeTooltip(mergedOpen),
    [
      'pixel-agents-mosy-fork · mos-1121-franja-tickets · local+origin · merged',
      '  worktree _worktrees/pixel-agents-mosy-fork/mos-1121-franja-tickets',
      'Merge: pixel-agents-mosy-fork 36c9ea3 Merge: strip',
      'Sessions done: 2/3',
      'Merged, but the ticket is still open',
      'Left: remove the worktree, delete the branch, close its feature-flow entry',
    ].join('\n'),
  );
});

test('code joins by ticket id; a merged open ticket carries the attention', () => {
  const t = ticket('MOS-1121', {
    stateType: 'started',
    holder: { agent: 'platform', pending: true },
  });
  const [item] = stripModel([t], {}, noStatus, {
    updatedAt: '2026-12-05T07:00:00Z',
    tickets: { 'MOS-1121': mergedOpen },
  }).shown;
  assert.equal(item.code, mergedOpen);
  assert.equal(item.attention, 'merged-open');
  assert.equal(attentionLabel('merged-open'), 'merged, still open');
});

test('Done tickets: shown only while their code is not clean, last, never held', () => {
  const done = (id: string, extra: Partial<Ticket> = {}) =>
    ticket(id, {
      stateType: 'completed',
      completedAt: '2026-12-04T20:00:00Z',
      holder: { agent: 'platform', pending: true },
      trail: [line('development', { sessionId: 'dev' })],
      ...extra,
    });
  const tickets = [
    done('DIRTY'),
    done('CLEAN'),
    done('UNKNOWN'),
    ticket('OPEN', { holder: { agent: 'platform', pending: true } }),
  ];
  const code: CodeState = {
    updatedAt: '2026-12-05T07:00:00Z',
    tickets: {
      DIRTY: { ...mergedOpen, attention: 'done-leftovers' },
      CLEAN: { branches: [], merged: true, clean: true, pending: [] },
    },
  };
  const model = stripModel(tickets, { dev: 1 }, noStatus, code);
  assert.deepEqual(
    model.shown.map((t) => [t.ticket.id, t.kind]),
    [['OPEN', 'pending']],
  );
  assert.deepEqual(
    model.toClean.map((t) => [t.ticket.id, t.kind]),
    [['DIRTY', 'cleanup']],
  );
  assert.equal(model.toClean[0].holder, undefined);
  assert.equal(model.heldCount, 1);
  assert.equal(kindLabel('cleanup', 'You'), 'done · to clean');
  // Without the code file, no Done ticket shows.
  assert.deepEqual(
    stripModel(tickets, {}, noStatus).shown.map((t) => t.ticket.id),
    ['OPEN'],
  );
  assert.deepEqual(stripModel(tickets, {}, noStatus).toClean, []);
});

test('an open ticket nobody holds shows when its code is already merged', () => {
  const t = ticket('MOS-1095', { stateType: 'started' });
  const code: CodeState = {
    updatedAt: '2026-12-05T07:00:00Z',
    tickets: { 'MOS-1095': { ...mergedOpen } },
  };
  const [item] = stripModel([t], {}, noStatus, code).shown;
  assert.equal(item.kind, 'trail');
  assert.equal(item.attention, 'merged-open');
  assert.deepEqual(stripModel([t], {}, noStatus).shown, []);
});

test('the store keeps the code state beside the tickets', () => {
  handleTicketsMessage({
    type: 'ticketsLoaded',
    tickets: { updatedAt: '2026-12-04T13:00:00Z', tickets: [] },
    code: { updatedAt: '2026-12-05T07:00:00Z', tickets: { 'MOS-1121': mergedOpen } },
    sessionAgents: {},
  });
  assert.equal(currentTickets()?.code?.tickets['MOS-1121'], mergedOpen);
  handleTicketsMessage({
    type: 'ticketsLoaded',
    tickets: { updatedAt: '2026-12-04T13:00:00Z', tickets: [] },
    code: { tickets: [] },
    sessionAgents: {},
  });
  assert.equal(currentTickets()?.code, undefined);
});
