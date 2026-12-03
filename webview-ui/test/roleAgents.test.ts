/**
 * Agents with a role (config.json `agents`): the list's rules, the roster's
 * role cards and the card's label. How a role's copies look is in
 * characterRenderer.test.ts (it needs the wardrobe).
 *
 * Run with: npm test
 */

import { describe, expect, it } from 'vitest';

import type { CharacterProfile } from '../../core/src/characterProfiles.js';
import { chooseLook } from '../../core/src/paletteUtils.js';
import {
  agentRoles,
  defaultRole,
  parseRoleAgents,
  roleAgentFor,
  roleCharacterPalettes,
  sameAgent,
} from '../../core/src/roleAgents.js';
import {
  roleCharacterIds,
  roleCharacterIndex,
  roleLabel,
  rosterRoles,
} from '../src/characters/roleAgents.js';
import { sessionName } from '../src/office/sessionLabel.js';

const profile = (id: string, name: string, extra: Partial<CharacterProfile> = {}) =>
  ({ id, name, colors: {}, ...extra }) as unknown as CharacterProfile;

describe('the hand-written list', () => {
  it('keeps well-formed entries and names an entry after its agent by default', () => {
    expect(
      parseRoleAgents([
        { agent: 'mosy-orchestration:lead', name: 'Lead', character: 'char-0' },
        { agent: 'finanzas', character: 'Aura' },
      ]),
    ).toEqual([
      { agent: 'mosy-orchestration:lead', name: 'Lead', character: 'char-0' },
      { agent: 'finanzas', name: 'finanzas', character: 'Aura' },
    ]);
  });

  it('leaves out an agent that reads as an option, a missing character and a repeat', () => {
    expect(
      parseRoleAgents([
        { agent: '--dangerously-skip-permissions', character: 'char-0' },
        { agent: 'lead x', character: 'char-0' },
        { agent: 'lead' },
        { agent: 'lead', character: '  ' },
        { agent: 'lead', character: 'char-0' },
        { agent: 'lead', name: 'Second', character: 'char-1' },
        null,
        'lead',
      ]),
    ).toEqual([{ agent: 'lead', name: 'lead', character: 'char-0' }]);
    expect(parseRoleAgents({ agent: 'lead' })).toEqual([]);
  });

  it('matches a recorded agent setting with or without its plugin', () => {
    expect(sameAgent('lead', 'mosy-orchestration:lead')).toBe(true);
    expect(sameAgent('mosy-orchestration:lead', 'lead')).toBe(true);
    expect(sameAgent('a:lead', 'b:lead')).toBe(false);
    expect(sameAgent('lead', 'leader')).toBe(false);
    const list = parseRoleAgents([{ agent: 'lead', name: 'Lead', character: 'c' }]);
    expect(roleAgentFor(list, 'mosy-orchestration:lead')?.name).toBe('Lead');
    expect(roleAgentFor(list, undefined)).toBeUndefined();
  });
});

describe('the default role (MOS-1053)', () => {
  it('keeps one entry with no agent marked default, named Development unless named', () => {
    const list = parseRoleAgents([
      { name: 'Desarrollo', character: 'cmwd3nj9kmf5ocw', default: true },
      { name: 'Second', character: 'char-1', default: true },
      { character: 'char-2' },
      { agent: 'lead', character: 'char-0', default: true },
    ]);
    expect(list).toEqual([
      { name: 'Desarrollo', character: 'cmwd3nj9kmf5ocw', default: true },
      // An entry with an agent is never the default.
      { agent: 'lead', name: 'lead', character: 'char-0' },
    ]);
    expect(parseRoleAgents([{ character: 'c', default: true }])[0].name).toBe('Development');
    expect(defaultRole(list)?.name).toBe('Desarrollo');
    expect(agentRoles(list).map((r) => r.agent)).toEqual(['lead']);
  });

  it("matches no agent setting, but its character counts as a role's", () => {
    const list = parseRoleAgents([{ name: 'Desarrollo', character: 'Suit', default: true }]);
    expect(roleAgentFor(list, 'Desarrollo')).toBeUndefined();
    expect(roleAgentFor(list, 'undefined')).toBeUndefined();
    const cast = [profile('char-0', 'Suit'), profile('char-3', 'Aura')];
    expect([...roleCharacterPalettes(list, cast)]).toEqual([0]);
    expect(rosterRoles(list, cast).map(({ role, palette }) => [role.name, palette])).toEqual([
      ['Desarrollo', 0],
    ]);
    expect(roleLabel(list, undefined)).toBeUndefined();
  });

  it('is worn when nothing else is picked, a copy when someone wears it', () => {
    const worn = [{ palette: 2, repeat: 0 }];
    expect(chooseLook({ paletteCount: 6, worn, fallback: 2 })).toEqual({ palette: 2, repeat: 1 });
    expect(chooseLook({ paletteCount: 6, worn, fallback: 2, picked: 4 }).palette).toBe(4);
    expect(
      chooseLook({ paletteCount: 6, worn: [], fallback: 2, directory: { characters: [5] } })
        .palette,
    ).toBe(5);
    // Outside the cast: a random pick, as without one.
    const look = chooseLook({ paletteCount: 3, worn: [], fallback: 9, random: () => 0 });
    expect(look.palette).toBe(0);
  });
});

describe('the roster and the cards', () => {
  const cast = [profile('char-0', 'Suit'), profile('char-3', 'Aura')];
  const list = parseRoleAgents([
    { agent: 'lead', name: 'Lead', character: 'aura' },
    { agent: 'finanzas', name: 'Finanzas', character: 'char-0' },
    { agent: 'ghost', name: 'Ghost', character: 'nobody' },
  ]);

  it('finds a character by id, else by name in any case', () => {
    expect(roleCharacterIndex(cast, 'char-0')).toBe(0);
    expect(roleCharacterIndex(cast, 'AURA')).toBe(1);
    expect(roleCharacterIndex(cast, 'nobody')).toBe(-1);
  });

  it('offers the roles whose character is in the cast, in the list order', () => {
    expect(rosterRoles(list, cast).map(({ role, palette }) => [role.agent, palette])).toEqual([
      ['lead', 1],
      ['finanzas', 0],
    ]);
    expect([...roleCharacterIds(list, cast)].sort()).toEqual(['char-0', 'char-3']);
  });

  it('names the role first on the card', () => {
    expect(roleLabel(list, 'mosy-orchestration:lead')).toBe('Lead');
    expect(roleLabel(list, 'shared-seo:seo-analyst')).toBe('seo-analyst');
    expect(roleLabel(list, undefined)).toBeUndefined();
    expect(sessionName(7, 'Fix the seats', 'Lead')).toBe('Lead · Fix the seats');
    expect(sessionName(7, undefined, 'Lead')).toBe('Lead');
    expect(sessionName(7, undefined)).toBe('Agent 7');
  });
});
