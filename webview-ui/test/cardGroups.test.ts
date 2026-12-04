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

  it('any other agent, or none, is development', () => {
    expect(cardPlaceOf('mosy-orchestration:planner', STANDING)).toEqual({ group: 'development' });
    expect(cardPlaceOf(undefined, STANDING)).toEqual({ group: 'development' });
  });

  it('with no standing list every session is development', () => {
    expect(cardPlaceOf('shared-agent-platform:platform', [])).toEqual({ group: 'development' });
  });

  it('the same base name under another plugin is not the role', () => {
    expect(cardPlaceOf('other-plugin:platform', STANDING)).toEqual({ group: 'development' });
  });
});

describe('groupCards', () => {
  const places: Record<number, CardPlace> = {
    1: { group: 'development' },
    2: { group: 'standing', agent: 'pm' },
    3: { group: 'development' },
    4: { group: 'standing', agent: 'platform' },
    6: { group: 'standing', agent: 'pm' },
  };
  const placeOf = (id: number) => places[id];

  it('standing first, then development, each in the shared order', () => {
    expect(groupCards([1, 2, 3, 4, 6], placeOf)).toEqual([
      { kind: 'standing', ids: [2, 6, 4] },
      { kind: 'development', ids: [1, 3] },
    ]);
  });

  it("a standing role's sessions stay together, where its first one stands", () => {
    expect(groupCards([4, 2, 6], placeOf)[0].ids).toEqual([4, 2, 6]);
    expect(groupCards([2, 4, 6], placeOf)[0].ids).toEqual([2, 6, 4]);
  });

  it('leaves empty groups out', () => {
    expect(groupCards([3, 1], placeOf)).toEqual([{ kind: 'development', ids: [3, 1] }]);
    expect(groupCards([], placeOf)).toEqual([]);
  });

  it('flattens to the order the bar draws', () => {
    expect(flattenGroups(groupCards([1, 3, 2], placeOf))).toEqual([2, 1, 3]);
  });

  it('a card dragged into another group comes back to its own group', () => {
    // 1 (development) dragged above 2 (standing): it stays first of development.
    expect(flattenGroups(groupCards([1, 2, 3], placeOf))).toEqual([2, 1, 3]);
  });
});
