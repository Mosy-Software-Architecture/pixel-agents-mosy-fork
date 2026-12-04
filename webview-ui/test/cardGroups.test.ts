import { describe, expect, it } from 'vitest';

import type { CardPlace } from '../src/components/cardGroups.js';
import { cardPlaceOf, flattenGroups, groupCards } from '../src/components/cardGroups.js';

const STANDING = ['shared-agent-platform:platform', 'mosy-orchestration:project-manager'];
const ROLES = [
  { agent: 'shared-agent-platform:platform', name: 'Platform', character: 'Suit' },
  { agent: 'mosy-orchestration:project-manager', name: 'PM', character: 'Dress' },
  { agent: 'mosy-orchestration:planner', name: 'Planner', character: 'Aura' },
  { name: 'Development', character: 'Cat', default: true },
];

describe('cardPlaceOf', () => {
  it('a standing role is a standing specialist, with or without its plugin', () => {
    expect(cardPlaceOf('shared-agent-platform:platform', STANDING, ROLES)).toEqual({
      group: 'specialists',
      agent: 'shared-agent-platform:platform',
      standing: true,
    });
    expect(cardPlaceOf('project-manager', STANDING, ROLES)).toEqual({
      group: 'specialists',
      agent: 'mosy-orchestration:project-manager',
      standing: true,
    });
  });

  it('another role from the list is a specialist, not standing (MOS-1109)', () => {
    expect(cardPlaceOf('mosy-orchestration:planner', STANDING, ROLES)).toEqual({
      group: 'specialists',
      agent: 'mosy-orchestration:planner',
      standing: false,
    });
    expect(cardPlaceOf('planner', STANDING, ROLES)).toEqual({
      group: 'specialists',
      agent: 'mosy-orchestration:planner',
      standing: false,
    });
  });

  it('an agent the list does not name, or none, is development', () => {
    expect(cardPlaceOf('Explore', STANDING, ROLES)).toEqual({ group: 'development' });
    expect(cardPlaceOf(undefined, STANDING, ROLES)).toEqual({ group: 'development' });
  });

  it('with no standing list a listed role is still a specialist', () => {
    expect(cardPlaceOf('shared-agent-platform:platform', [], ROLES)).toEqual({
      group: 'specialists',
      agent: 'shared-agent-platform:platform',
      standing: false,
    });
    expect(cardPlaceOf('shared-agent-platform:platform', [], [])).toEqual({
      group: 'development',
    });
  });

  it('the same base name under another plugin is not the role', () => {
    expect(cardPlaceOf('other-plugin:platform', STANDING, ROLES)).toEqual({
      group: 'development',
    });
  });
});

describe('groupCards', () => {
  const places: Record<number, CardPlace> = {
    1: { group: 'development' },
    2: { group: 'specialists', agent: 'pm', standing: true },
    3: { group: 'development' },
    4: { group: 'specialists', agent: 'platform', standing: true },
    5: { group: 'specialists', agent: 'planner', standing: false },
    6: { group: 'specialists', agent: 'pm', standing: true },
    7: { group: 'specialists', agent: 'seo', standing: false },
    8: { group: 'specialists', agent: 'planner', standing: false },
  };
  const placeOf = (id: number) => places[id];

  it('specialists first, then development, each in the shared order', () => {
    expect(groupCards([1, 2, 3, 4, 6], placeOf)).toEqual([
      { kind: 'specialists', ids: [2, 6, 4] },
      { kind: 'development', ids: [1, 3] },
    ]);
  });

  it("the other roles' sessions follow the standing ones, a role's kept together", () => {
    expect(groupCards([5, 1, 7, 2, 8, 4], placeOf)).toEqual([
      { kind: 'specialists', ids: [2, 4, 5, 8, 7] },
      { kind: 'development', ids: [1] },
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
