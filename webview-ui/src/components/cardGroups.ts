/** The card bar's groups (MOS-1104): the standing roles' sessions on top,
 *  then the other agents, then the sessions that run as no agent. Pure, so
 *  it runs on the Node runner. */

import { sameAgent } from '../../../core/src/roleAgents.js';

/** A card's group: the bar shows them in this order. */
export type CardGroupKind = 'standing' | 'agents' | 'development';

/** The groups' headings (the desktop column's; the phone row only divides). */
export const CARD_GROUP_TITLES: Record<CardGroupKind, string> = {
  standing: 'Standing',
  agents: 'Agents',
  development: 'Development',
};

/** Where one card goes: its group and, for a standing role's session, that
 *  role's agent, which keeps the role's sessions side by side. */
export type CardPlace = { group: 'standing'; agent: string } | { group: 'agents' | 'development' };

/**
 * A session's place from the agent it runs as (`agentSetting`) and the
 * standing roles (`standing`, the roles' agents from standing-agents.conf):
 * a standing role's agent, with or without its plugin, is `standing`; any
 * other agent is `agents`; no agent is `development`.
 */
export function cardPlaceOf(
  agentSetting: string | undefined,
  standing: readonly string[],
): CardPlace {
  if (!agentSetting) return { group: 'development' };
  const role = standing.find((agent) => agent === agentSetting || sameAgent(agent, agentSetting));
  return role ? { group: 'standing', agent: role } : { group: 'agents' };
}

/** One group's cards. */
export interface CardGroup {
  kind: CardGroupKind;
  ids: number[];
}

/**
 * The cards in groups, empty groups left out. Within a group the cards keep
 * the shared order, except that a standing role's sessions stay together,
 * where its first one stands.
 */
export function groupCards(
  ids: readonly number[],
  placeOf: (id: number) => CardPlace,
): CardGroup[] {
  const roleCards = new Map<string, number[]>(); // insertion order = each role's first card
  const agents: number[] = [];
  const development: number[] = [];
  for (const id of ids) {
    const place = placeOf(id);
    if (place.group === 'standing') {
      const cards = roleCards.get(place.agent);
      if (cards) cards.push(id);
      else roleCards.set(place.agent, [id]);
    } else if (place.group === 'agents') agents.push(id);
    else development.push(id);
  }
  const groups: CardGroup[] = [
    { kind: 'standing', ids: [...roleCards.values()].flat() },
    { kind: 'agents', ids: agents },
    { kind: 'development', ids: development },
  ];
  return groups.filter((group) => group.ids.length > 0);
}

/** The groups' cards as one list, in the order the bar draws them. */
export function flattenGroups(groups: readonly CardGroup[]): number[] {
  return groups.flatMap((group) => group.ids);
}
