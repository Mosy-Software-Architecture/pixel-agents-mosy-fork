import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_CHARACTER_PROFILES } from '../../core/src/defaultCharacterProfiles.js';
import { createAgentState } from '../src/agentState.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { FileStateAdapter } from '../src/fileStateAdapter.js';
import { settleRoleCopies, watchRoleCopies } from '../src/roleCopies.js';
import type { AgentState } from '../src/types.js';
import { removeTempDir } from './helpers/removeTempDir.js';

/**
 * The copies of a role's character (MOS-1059): the oldest agent alive wearing it is the
 * original (repeat 0), whatever repeat it was handed at launch.
 */
describe('role copies', () => {
  let tempHome: string;
  let originalHome: string | undefined;
  let store: AgentStateStore;

  const ROLE = 6;
  /** A character of the default cast (characters.json absent). */
  const DEFAULT_ROLE = 5;
  const PLAIN = 2;

  function agent(id: number, palette: number, repeat: number, extra: Partial<AgentState> = {}) {
    const created = createAgentState({
      id,
      sessionId: `session-${id}`,
      projectDir: tempHome,
      jsonlFile: path.join(tempHome, `${id}.jsonl`),
      isExternal: true,
      ...extra,
    });
    created.palette = palette;
    created.repeat = repeat;
    store.set(id, created);
    return created;
  }
  const repeats = () => Object.fromEntries([...store.values()].map((a) => [a.id, a.repeat]));
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  beforeEach(() => {
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-role-copies-'));
    originalHome = process.env.HOME;
    process.env.HOME = tempHome;
    store = new AgentStateStore();
    store.setAdapter(new FileStateAdapter({ namespace: 'standalone' }));
  });

  afterEach(() => {
    process.env.HOME = originalHome;
    removeTempDir(tempHome);
  });

  it('gives the original look to the only agent of a role (the 2026-12-02 case)', () => {
    agent(1, ROLE, 1);
    const changed = settleRoleCopies(store, new Set([ROLE]));
    expect(changed.map((a) => a.id)).toEqual([1]);
    expect(repeats()).toEqual({ 1: 0 });
  });

  it('makes the oldest copy alive the original when the original closes', () => {
    agent(1, ROLE, 0);
    agent(2, ROLE, 1);
    agent(3, ROLE, 2);
    store.delete(1);
    settleRoleCopies(store, new Set([ROLE]));
    // Agent 3 keeps its number: only the original's place is filled.
    expect(repeats()).toEqual({ 2: 0, 3: 2 });
  });

  it('changes nothing while the original is alive', () => {
    agent(1, ROLE, 0);
    agent(2, ROLE, 2);
    expect(settleRoleCopies(store, new Set([ROLE]))).toEqual([]);
    expect(repeats()).toEqual({ 1: 0, 2: 2 });
  });

  it('leaves the characters no role wears as they were handed out', () => {
    agent(1, PLAIN, 1);
    expect(settleRoleCopies(store, new Set([ROLE]))).toEqual([]);
    expect(repeats()).toEqual({ 1: 1 });
  });

  it('gives a repeat held twice to the younger agent as the lowest one free', () => {
    agent(1, ROLE, 0);
    agent(2, ROLE, 0);
    agent(3, ROLE, 1);
    settleRoleCopies(store, new Set([ROLE]));
    expect(repeats()).toEqual({ 1: 0, 2: 2, 3: 1 });
  });

  it('moves a teammate with its lead and never counts it as a copy', () => {
    agent(1, ROLE, 1);
    agent(2, ROLE, 1, { leadAgentId: 1 });
    const changed = settleRoleCopies(store, new Set([ROLE]));
    expect(changed.map((a) => a.id)).toEqual([1, 2]);
    expect(repeats()).toEqual({ 1: 0, 2: 0 });
  });

  it('persists the looks that moved and tells every office', async () => {
    // characters.json absent: the default cast, whose sixth character the role wears.
    fs.mkdirSync(path.join(tempHome, '.pixel-agents'), { recursive: true });
    fs.writeFileSync(
      path.join(tempHome, '.pixel-agents', 'config.json'),
      JSON.stringify({
        agents: [{ agent: 'platform', character: DEFAULT_CHARACTER_PROFILES[DEFAULT_ROLE].name }],
      }),
    );
    const broadcasts: Array<Record<string, unknown>> = [];
    store.on('broadcast', (m) => broadcasts.push(m));
    const stop = watchRoleCopies(store);
    agent(1, DEFAULT_ROLE, 0);
    agent(2, DEFAULT_ROLE, 1);
    await tick();
    expect(broadcasts).toEqual([]);

    store.delete(1);
    await tick();
    stop();
    expect(repeats()).toEqual({ 2: 0 });
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({
      type: 'characterProfilesLoaded',
      agentLooks: [{ id: 2, palette: DEFAULT_ROLE, repeat: 0 }],
    });
    const saved = JSON.parse(
      fs.readFileSync(path.join(tempHome, '.pixel-agents', 'standalone-state.json'), 'utf-8'),
    );
    expect(saved.agents).toMatchObject([{ id: 2, palette: DEFAULT_ROLE, repeat: 0 }]);
  });
});
