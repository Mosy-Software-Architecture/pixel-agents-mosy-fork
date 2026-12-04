import { describe, expect, it } from 'vitest';

import type { CardPlace } from '../src/components/cardGroups.js';
import { cardPlaceOf, flattenGroups, groupCards } from '../src/components/cardGroups.js';

const STANDING = ['shared-agent-platform:platform', 'mosy-orchestration:project-manager'];

describe('cardPlaceOf', () => {
  it('a standing role is standing, with or without its plugin', () => {
    expect(cardPlaceOf('shared-agent-platform:platform', STANDING)).toEqual({
      group: 'standing',
      agent: 'shared-agent-platform:platform',
    });
    expect(cardPlaceOf('project-manager', STANDING)).toEqual({
      group: 'standing',
      agent: 'mosy-orchestration:project-manager',
    });
  });

  it('any other agent is an agent, no agent is development', () => {
    expect(cardPlaceOf('mosy-orchestration:planner', STANDING)).toEqual({ group: 'agents' });
    expect(cardPlaceOf(undefined, STANDING)).toEqual({ group: 'development' });
  });

  it('with no standing list every agent is an agent', () => {
    expect(cardPlaceOf('shared-agent-platform:platform', [])).toEqual({ group: 'agents' });
  });

  it('the same base name under another plugin is not the role', () => {
    expect(cardPlaceOf('other-plugin:platform', STANDING)).toEqual({ group: 'agents' });
  });
});

describe('groupCards', () => {
  const places: Record<number, CardPlace> = {
    1: { group: 'development' },
    2: { group: 'standing', agent: 'pm' },
    3: { group: 'agents' },
    4: { group: 'standing', agent: 'platform' },
    5: { group: 'development' },
    6: { group: 'standing', agent: 'pm' },
    7: { group: 'agents' },
  };
  const placeOf = (id: number) => places[id];

  it('standing first, then agents, then development, each in the shared order', () => {
    expect(groupCards([1, 2, 3, 4, 5, 6, 7], placeOf)).toEqual([
      { kind: 'standing', ids: [2, 6, 4] },
      { kind: 'agents', ids: [3, 7] },
      { kind: 'development', ids: [1, 5] },
    ]);
  });

  it("a standing role's sessions stay together, where its first one stands", () => {
    expect(groupCards([4, 2, 6], placeOf)[0].ids).toEqual([4, 2, 6]);
    expect(groupCards([2, 4, 6], placeOf)[0].ids).toEqual([2, 6, 4]);
  });

  it('leaves empty groups out', () => {
    expect(groupCards([5, 1], placeOf)).toEqual([{ kind: 'development', ids: [5, 1] }]);
    expect(groupCards([], placeOf)).toEqual([]);
  });

  it('flattens to the order the bar draws', () => {
    expect(flattenGroups(groupCards([1, 3, 2], placeOf))).toEqual([2, 3, 1]);
  });

  it('a card dragged into another group comes back to its own group', () => {
    // 1 (development) dragged above 3 (agents): it stays first of development.
    expect(flattenGroups(groupCards([2, 1, 3, 5], placeOf))).toEqual([2, 3, 1, 5]);
  });
});
