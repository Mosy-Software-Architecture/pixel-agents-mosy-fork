import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_CHARACTER_PROFILES } from '../../core/src/defaultCharacterProfiles.js';
import { dressAgent } from '../src/agentCharacter.js';
import { createAgentState } from '../src/agentState.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { conversationLook } from '../src/conversations.js';
import { FileStateAdapter } from '../src/fileStateAdapter.js';
import { assignPaletteIfNeeded, type LaunchLook } from '../src/paletteAssigner.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import { seedSessionInfo, updateSessionInfo } from '../src/sessionInfo.js';
import type { AgentState } from '../src/types.js';
import { removeTempDir } from './helpers/removeTempDir.js';

/**
 * A session launched outside the office that runs as a role wears the role's character
 * (MOS-1073): its look was chosen at random when it came in, and the agent setting its
 * transcript records changes it to the role's, as a copy when the role is already there.
 */
describe('role look of a session launched outside the office', () => {
  let tempHome: string;
  let originalHome: string | undefined;
  let store: AgentStateStore;
  let broadcasts: Array<Record<string, unknown>>;

  const PLATFORM = 'shared-agent-platform:platform';
  /** The default cast's character the role wears (characters.json absent). */
  const ROLE_PALETTE = 5;
  const OTHER = 2;
  const sessionId = (id: number) => `${String(id).repeat(8)}-1111-4111-8111-111111111111`;
  const line = (record: Record<string, unknown>) => JSON.stringify(record) + '\n';
  const roleSetting = line({ type: 'agent-setting', agentSetting: PLATFORM });

  /** An agent coming in with its transcript (`body`), looked as `launch` asks. */
  function arrive(
    id: number,
    body: string,
    launch: LaunchLook = {},
    extra: Partial<AgentState> = {},
  ) {
    const jsonlFile = path.join(tempHome, `${sessionId(id)}.jsonl`);
    fs.writeFileSync(jsonlFile, body);
    const agent = createAgentState({
      id,
      sessionId: sessionId(id),
      projectDir: tempHome,
      jsonlFile,
      isExternal: true,
      ...extra,
    });
    assignPaletteIfNeeded(agent, store, launch);
    store.set(id, agent);
    seedSessionInfo(id, store, claudeProvider);
    return agent;
  }
  const looks = () =>
    broadcasts.filter((m) => m.type === 'characterProfilesLoaded').map((m) => m.agentLooks);

  beforeEach(() => {
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-role-look-'));
    originalHome = process.env.HOME;
    process.env.HOME = tempHome;
    fs.mkdirSync(path.join(tempHome, '.pixel-agents'), { recursive: true });
    fs.writeFileSync(
      path.join(tempHome, '.pixel-agents', 'config.json'),
      JSON.stringify({
        agents: [
          {
            agent: PLATFORM,
            name: 'Plataforma',
            character: DEFAULT_CHARACTER_PROFILES[ROLE_PALETTE].name,
          },
        ],
      }),
    );
    store = new AgentStateStore();
    store.setAdapter(new FileStateAdapter({ namespace: 'standalone' }));
    broadcasts = [];
    store.on('broadcast', (m) => broadcasts.push(m as Record<string, unknown>));
  });

  afterEach(() => {
    process.env.HOME = originalHome;
    removeTempDir(tempHome);
  });

  it("wears the role's character when its transcript names the role (the 2026-12-02 case)", () => {
    const agent = arrive(1, roleSetting + line({ type: 'user' }));
    expect(agent.palette).toBe(ROLE_PALETTE);
    expect(agent.repeat).toBe(0);
    expect(agent.randomLook).toBe(false);
    expect(looks()).toEqual([[{ id: 1, palette: ROLE_PALETTE, repeat: 0 }]]);
    // Persisted where a look lives: the saved agent and the session's remembered look.
    expect(store.loadPersistedAgents().find((p) => p.id === 1)?.palette).toBe(ROLE_PALETTE);
    expect(conversationLook(sessionId(1))?.palette).toBe(ROLE_PALETTE);
  });

  it('matches the role by the agent name without its plugin', () => {
    const agent = arrive(1, line({ type: 'agent-setting', agentSetting: 'platform' }));
    expect(agent.palette).toBe(ROLE_PALETTE);
  });

  it('comes in as a copy when another agent of the role is in the office', () => {
    arrive(1, '', { picked: ROLE_PALETTE });
    const second = arrive(2, roleSetting);
    expect(second.palette).toBe(ROLE_PALETTE);
    expect(second.repeat).toBe(1);
  });

  it('is dressed when the agent setting arrives after the look was chosen', () => {
    const agent = arrive(1, '');
    expect(agent.palette).not.toBe(ROLE_PALETTE);
    expect(agent.randomLook).toBe(true);
    updateSessionInfo(
      1,
      agent,
      store,
      { type: 'agent-setting', agentSetting: PLATFORM },
      claudeProvider,
    );
    expect(agent.palette).toBe(ROLE_PALETTE);
    expect(looks()).toEqual([[{ id: 1, palette: ROLE_PALETTE, repeat: 0 }]]);
  });

  it('moves its followers with it', () => {
    const lead = arrive(1, '');
    const follower = createAgentState({
      id: 2,
      sessionId: sessionId(1),
      projectDir: tempHome,
      jsonlFile: path.join(tempHome, 'teammate.jsonl'),
      isExternal: true,
      leadAgentId: 1,
    });
    follower.palette = lead.palette;
    follower.repeat = lead.repeat;
    store.set(2, follower);
    updateSessionInfo(
      1,
      lead,
      store,
      { type: 'agent-setting', agentSetting: PLATFORM },
      claudeProvider,
    );
    expect(follower.palette).toBe(ROLE_PALETTE);
    expect(looks()).toEqual([
      [
        { id: 1, palette: ROLE_PALETTE, repeat: 0 },
        { id: 2, palette: ROLE_PALETTE, repeat: 0 },
      ],
    ]);
  });

  it('keeps a character picked on launch or put on with Wear', () => {
    const picked = arrive(1, roleSetting, { picked: OTHER });
    expect(picked.palette).toBe(OTHER);

    const worn = arrive(2, '');
    dressAgent(store, 2, OTHER);
    updateSessionInfo(
      2,
      worn,
      store,
      { type: 'agent-setting', agentSetting: PLATFORM },
      claudeProvider,
    );
    expect(worn.palette).toBe(OTHER);
    expect(looks()).toEqual([]);
  });

  it("keeps a Directory default's character", () => {
    const agent = arrive(1, roleSetting, {
      directory: {
        name: 'repo',
        path: tempHome,
        source: 'user',
        isRepo: false,
        characters: [OTHER],
      },
    });
    expect(agent.palette).toBe(OTHER);
  });

  it('leaves a session with no role, or one not in the list, as it was', () => {
    const plain = arrive(1, line({ type: 'user' }));
    const other = arrive(2, line({ type: 'agent-setting', agentSetting: 'tools:lead' }));
    expect(plain.palette).not.toBe(ROLE_PALETTE);
    expect(other.palette).not.toBe(ROLE_PALETTE);
    expect(looks()).toEqual([]);
  });

  it('leaves an agent restored with its look as it was', () => {
    const agent = createAgentState({
      id: 1,
      sessionId: sessionId(1),
      projectDir: tempHome,
      jsonlFile: path.join(tempHome, `${sessionId(1)}.jsonl`),
      isExternal: true,
    });
    fs.writeFileSync(agent.jsonlFile, roleSetting);
    agent.palette = OTHER;
    agent.repeat = 0;
    assignPaletteIfNeeded(agent, store);
    store.set(1, agent);
    seedSessionInfo(1, store, claudeProvider);
    expect(agent.palette).toBe(OTHER);
  });

  /** With a default role (MOS-1053): sessions with no agent wear its character. */
  describe('with a default role', () => {
    const DEFAULT_PALETTE = 4;
    beforeEach(() => {
      fs.writeFileSync(
        path.join(tempHome, '.pixel-agents', 'config.json'),
        JSON.stringify({
          agents: [
            {
              name: 'Desarrollo',
              character: DEFAULT_CHARACTER_PROFILES[DEFAULT_PALETTE].id,
              default: true,
            },
            {
              agent: PLATFORM,
              name: 'Plataforma',
              character: DEFAULT_CHARACTER_PROFILES[ROLE_PALETTE].name,
            },
          ],
        }),
      );
    });

    it("dresses sessions with no agent in the default role's character, as copies", () => {
      const first = arrive(1, line({ type: 'user' }));
      const second = arrive(2, '');
      expect([first.palette, first.repeat]).toEqual([DEFAULT_PALETTE, 0]);
      expect([second.palette, second.repeat]).toEqual([DEFAULT_PALETTE, 1]);
      // Provisional: the role its session turns out to run as may still change it.
      expect(second.randomLook).toBe(true);
      expect(looks()).toEqual([]);
    });

    it("changes the provisional look to the role's once the transcript names it", () => {
      const agent = arrive(1, '');
      expect(agent.palette).toBe(DEFAULT_PALETTE);
      updateSessionInfo(
        1,
        agent,
        store,
        { type: 'agent-setting', agentSetting: PLATFORM },
        claudeProvider,
      );
      expect(agent.palette).toBe(ROLE_PALETTE);
      expect(arrive(2, roleSetting).palette).toBe(ROLE_PALETTE);
    });

    it('gives an agent the list does not name a random character, never a role one', () => {
      for (let id = 1; id <= 6; id++) {
        const agent = arrive(id, line({ type: 'agent-setting', agentSetting: `tools:x${id}` }));
        expect(agent.palette).not.toBe(DEFAULT_PALETTE);
        expect(agent.palette).not.toBe(ROLE_PALETTE);
        expect(agent.randomLook).toBe(false);
      }
      expect(looks()).toHaveLength(6);
    });

    it("keeps the default role's character when it was picked (its roster card)", () => {
      const agent = arrive(1, line({ type: 'agent-setting', agentSetting: 'tools:lead' }), {
        picked: DEFAULT_PALETTE,
      });
      expect(agent.palette).toBe(DEFAULT_PALETTE);
      expect(looks()).toEqual([]);
    });

    it("never hands out the default role's character at random", () => {
      const agent = createAgentState({
        id: 1,
        sessionId: sessionId(1),
        projectDir: tempHome,
        jsonlFile: path.join(tempHome, 'x.jsonl'),
        isExternal: true,
      });
      for (let i = 0; i < 20; i++) {
        agent.palette = undefined;
        assignPaletteIfNeeded(agent, store, { random: true });
        expect([DEFAULT_PALETTE, ROLE_PALETTE]).not.toContain(agent.palette);
      }
    });
  });
});
