/**
 * Agents with a role (config.json `agents`): the list's rules, the roster's
 * role cards, the card's label, and the copies of a role's character, told
 * apart by the hat alone.
 *
 * Run with: npm test
 */

import { describe, expect, it } from 'vitest';

import type { CharacterProfile } from '../../core/src/characterProfiles.js';
import { parseRoleAgents, roleAgentFor, sameAgent } from '../../core/src/roleAgents.js';
import {
  DEFAULT_REPEAT_HAT,
  withRepeatClothes,
  withRepeatHat,
} from '../src/characters/repeatClothes.js';
import {
  roleCharacterIds,
  roleCharacterIndex,
  roleLabel,
  rosterRoles,
} from '../src/characters/roleAgents.js';
import { REPEAT_CLOTHES_HUES } from '../src/constants.js';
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

describe("a role's copies", () => {
  const suit = profile('char-0', 'Suit', {
    hat: 'badge_cap',
    colors: { top: { h: 200, s: 40, b: 0, c: 0 }, hat: { h: 10, s: 20, b: -5, c: 3 } },
  } as Partial<CharacterProfile>);

  it('keep the clothes and wear the hat in the copy colour', () => {
    const second = withRepeatHat(suit, 1);
    expect(second.colors?.top).toEqual(suit.colors?.top);
    expect(second.hat).toBe('badge_cap');
    expect(second.colors?.hat).toMatchObject({ h: REPEAT_CLOTHES_HUES[0], b: -5, c: 3 });
    expect(withRepeatHat(suit, 2).colors?.hat?.h).toBe(REPEAT_CLOTHES_HUES[1]);
  });

  it('put a hat on a character with none, and leave the first copy as designed', () => {
    const bare = profile('char-1', 'Dress');
    expect(withRepeatHat(bare, 0)).toBe(bare);
    expect(withRepeatHat(bare, 1).hat).toBe(DEFAULT_REPEAT_HAT);
    expect(bare.hat).toBeUndefined();
  });

  it('differ from a plain copy, whose clothes all change colour', () => {
    expect(withRepeatClothes(suit, 1).colors?.top?.h).toBe(REPEAT_CLOTHES_HUES[0]);
    expect(withRepeatHat(suit, 1).colors?.top?.h).toBe(200);
  });
});
