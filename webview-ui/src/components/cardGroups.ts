/** The card bar's groups (MOS-1104, MOS-1109): the specialists on top (the
 *  standing roles' sessions, then the other roles' from the role list), then
 *  development (sessions that run as no agent, or as one the list does not
 *  name). Pure, so it runs on the Node runner. */

import type { RoleAgent } from '../../../core/src/messages.js';
import { roleAgentFor, sameAgent } from '../../../core/src/roleAgents.js';

/** A card's group: the bar shows them in this order. */
export type CardGroupKind = 'specialists' | 'development';

/** The groups' headings (the desktop column's; the phone row only divides). */
export const CARD_GROUP_TITLES: Record<CardGroupKind, string> = {
  specialists: 'Specialists',
  development: 'Development',
};

/** Where one card goes: its group and, for a role's session, that role's
 *  agent (which keeps the role's sessions side by side) and whether the role
 *  is standing (standing roles come first in the group). */
export type CardPlace =
  { group: 'specialists'; agent: string; standing: boolean } | { group: 'development' };

/**
 * A session's place from the agent it runs as (`agentSetting`), the standing
 * roles (`standing`, the roles' agents from standing-agents.conf) and the role
 * list (`roles`, config.json `agents`): a standing role's agent, with or
 * without its plugin, is a standing specialist; another role's agent is a
 * specialist; any other agent, or none, is `development`.
 */
export function cardPlaceOf(
  agentSetting: string | undefined,
  standing: readonly string[],
  roles: readonly RoleAgent[],
): CardPlace {
  if (!agentSetting) return { group: 'development' };
  const standingRole = standing.find(
    (agent) => agent === agentSetting || sameAgent(agent, agentSetting),
  );
  if (standingRole) return { group: 'specialists', agent: standingRole, standing: true };
  const role = roleAgentFor(roles, agentSetting);
  if (role) return { group: 'specialists', agent: role.agent, standing: false };
  return { group: 'development' };
}

/** One group's cards. */
export interface CardGroup {
  kind: CardGroupKind;
  ids: number[];
}

/**
 * The cards in groups, empty groups left out. Specialists: the standing
 * roles' sessions first, then the other roles'. Within each part the cards
 * keep the shared order, except that a role's sessions stay together, where
 * its first one stands.
 */
export function groupCards(
  ids: readonly number[],
  placeOf: (id: number) => CardPlace,
): CardGroup[] {
  // Insertion order = each role's first card.
  const standingCards = new Map<string, number[]>();
  const roleCards = new Map<string, number[]>();
  const development: number[] = [];
  for (const id of ids) {
    const place = placeOf(id);
    if (place.group === 'development') {
      development.push(id);
      continue;
    }
    const byRole = place.standing ? standingCards : roleCards;
    const cards = byRole.get(place.agent);
    if (cards) cards.push(id);
    else byRole.set(place.agent, [id]);
  }
  const groups: CardGroup[] = [
    {
      kind: 'specialists',
      ids: [...[...standingCards.values()].flat(), ...[...roleCards.values()].flat()],
    },
    { kind: 'development', ids: development },
  ];
  return groups.filter((group) => group.ids.length > 0);
}

/** The groups' cards as one list, in the order the bar draws them. */
export function flattenGroups(groups: readonly CardGroup[]): number[] {
  return groups.flatMap((group) => group.ids);
}
