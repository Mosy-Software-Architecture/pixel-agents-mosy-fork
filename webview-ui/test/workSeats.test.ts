/**
 * Who sits where: a seat belongs to whoever works.
 *
 * A seat used to be handed out once, when the character was created, and
 * kept until its agent closed. With every seat handed out, an agent that
 * arrived later (a new one, a resumed one) got none and never did, even
 * after one came free. Now an idle character gives its seat up and whoever
 * starts working takes a free one: its last one first.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { beforeAll, test } from 'vitest';

import { OfficeState } from '../src/office/engine/officeState.js';
import type { LoadedAssetData } from '../src/office/layout/furnitureCatalog.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import type { OfficeLayout } from '../src/office/types.js';
import { CharacterState, TileType } from '../src/office/types.js';

type CatalogAsset = LoadedAssetData['catalog'][number];

beforeAll(() => {
  const chair: CatalogAsset = {
    id: 'TEST_CHAIR',
    label: 'chair',
    category: 'chairs',
    width: 16,
    height: 16,
    footprintW: 1,
    footprintH: 1,
    isDesk: false,
  };
  assert.ok(buildDynamicCatalog({ catalog: [chair], sprites: { TEST_CHAIR: [['c']] } }));
});

/** An open floor with one chair per uid, in a row. */
function office(...chairs: string[]): OfficeState {
  const cols = 12;
  const rows = 8;
  const layout: OfficeLayout = {
    version: 1,
    cols,
    rows,
    tiles: new Array<TileType>(cols * rows).fill(TileType.FLOOR_1),
    furniture: chairs.map((uid, i) => ({ uid, type: 'TEST_CHAIR', col: 1 + i * 3, row: 1 })),
  };
  return new OfficeState(layout);
}

/** Give seat `uid` a PC of its own, as pairWorkstations would. */
function givePc(os: OfficeState, uid: string): void {
  os.seatWorkstations.set(uid, `pc-${uid}`);
}

/** Run the office for `seconds` in 1/30 s frames. */
function run(os: OfficeState, seconds: number): void {
  for (let t = 0; t < seconds; t += 1 / 30) os.update(1 / 30);
}

/** An agent as the office adds one it did not launch: there, and idle. */
function addIdle(os: OfficeState, id: number, seatId?: string): void {
  os.addAgent(id, 0, 0, seatId, true);
  os.setAgentActive(id, false);
}

/** The seat `id` sits working at, or null when it is not sitting at one. */
function workingAt(os: OfficeState, id: number): string | null {
  const ch = os.characters.get(id)!;
  const seat = ch.seatId ? os.seats.get(ch.seatId) : undefined;
  const there = seat && ch.tileCol === seat.seatCol && ch.tileRow === seat.seatRow;
  return there && ch.state === CharacterState.TYPE ? ch.seatId : null;
}

function freeSeats(os: OfficeState): string[] {
  return [...os.seats].filter(([, seat]) => !seat.assigned).map(([uid]) => uid);
}

const WALK_SEC = 20; // more than any walk across this office
const STAND_UP_SEC = 2;

test('a new agent that starts working walks to a seat and sits', () => {
  const os = office('a', 'b');
  addIdle(os, 1);
  run(os, WALK_SEC);
  assert.equal(os.characters.get(1)!.seatId, null, 'idle, it holds no seat');

  os.setAgentActive(1, true);
  run(os, WALK_SEC);
  assert.notEqual(workingAt(os, 1), null);
});

test('an agent that works again goes back to its own seat when it is free', () => {
  const os = office('a', 'b', 'c');
  addIdle(os, 1, 'b');
  run(os, WALK_SEC);

  for (let turn = 0; turn < 3; turn++) {
    os.setAgentActive(1, true);
    run(os, WALK_SEC);
    assert.equal(workingAt(os, 1), 'b', `turn ${turn}`);
    os.setAgentActive(1, false);
    run(os, WALK_SEC);
  }
});

test('a resumed agent whose seat is taken sits in another free one', () => {
  const os = office('a', 'b');
  os.addAgent(1, 0, 0, 'a', true); // works at 'a'
  run(os, 1);
  addIdle(os, 2, 'a'); // resumed: it asks for the seat it had
  run(os, STAND_UP_SEC);

  os.setAgentActive(2, true);
  run(os, WALK_SEC);
  assert.equal(workingAt(os, 1), 'a');
  assert.equal(workingAt(os, 2), 'b');
  assert.equal(os.getPersistableSeats()[2].seatId, 'b', 'its new seat is the one saved');
});

test('an agent whose turn ends stands up, wanders and leaves its seat free', () => {
  const os = office('a');
  os.addAgent(1, 0, 0, 'a', true);
  run(os, 1);
  assert.equal(workingAt(os, 1), 'a');

  os.setAgentActive(1, false);
  run(os, STAND_UP_SEC);
  const ch = os.characters.get(1)!;
  assert.notEqual(ch.state, CharacterState.TYPE);
  assert.equal(ch.seatId, null);
  assert.deepEqual(freeSeats(os), ['a']);
  assert.equal(os.getPersistableSeats()[1].seatId, 'a', 'still the seat it comes back to');
});

test('with every seat taken by someone working, a new worker waits standing', () => {
  const os = office('a', 'b');
  os.addAgent(1, 0, 0, 'a', true);
  os.addAgent(2, 0, 0, 'b', true);
  addIdle(os, 3);
  run(os, WALK_SEC);

  os.setAgentActive(3, true);
  run(os, WALK_SEC);
  const waiting = os.characters.get(3)!;
  assert.equal(waiting.seatId, null);
  assert.equal(waiting.state, CharacterState.IDLE, 'standing');
  const at = [waiting.tileCol, waiting.tileRow];
  run(os, WALK_SEC);
  assert.deepEqual([waiting.tileCol, waiting.tileRow], at, 'and still');
  assert.ok(os.getCharacters().includes(waiting), 'still drawn');

  // A seat comes free: it takes it.
  os.setAgentActive(1, false);
  run(os, WALK_SEC);
  assert.equal(workingAt(os, 3), 'a');
});

test('the worker that has waited longest gets the first free seat', () => {
  const os = office('a');
  os.addAgent(1, 0, 0, 'a', true);
  addIdle(os, 2);
  addIdle(os, 3);
  run(os, STAND_UP_SEC);
  os.setAgentActive(3, true);
  run(os, 1);
  os.setAgentActive(2, true);
  run(os, 1);

  os.setAgentActive(1, false);
  run(os, WALK_SEC);
  assert.equal(workingAt(os, 3), 'a');
  assert.equal(os.characters.get(2)!.seatId, null);
});

test('an idle agent resting in a seat gives it to one that starts working', () => {
  const os = office('a');
  os.addAgent(1, 0, 0, 'a', true);
  os.restAgent(1); // restored: resting in its chair
  run(os, 1);
  assert.equal(os.characters.get(1)!.seatId, 'a', 'resting, it keeps the seat');

  addIdle(os, 2);
  os.setAgentActive(2, true);
  run(os, WALK_SEC);
  assert.equal(workingAt(os, 2), 'a');
  const rester = os.characters.get(1)!;
  assert.equal(rester.seatId, null);
  assert.notEqual(rester.state, CharacterState.TYPE, 'it stood up');
});

test('a seat taken on starting to work is reported once, for saving', () => {
  const os = office('a', 'b');
  addIdle(os, 2, 'a');
  run(os, STAND_UP_SEC);
  os.addAgent(1, 0, 0, 'a', true); // works at the seat 2 left
  run(os, 1);
  let saves = 0;
  os.onHomeSeatChange = () => saves++;

  os.setAgentActive(2, true); // 'a' is taken: it moves to 'b'
  run(os, WALK_SEC);
  assert.equal(saves, 1);
  os.setAgentActive(2, false);
  run(os, WALK_SEC);
  os.setAgentActive(2, true); // back to 'b': nothing new to save
  run(os, WALK_SEC);
  assert.equal(saves, 1);
});

test('an agent whose own seat has no PC works at a free one that has', () => {
  const os = office('a', 'b');
  givePc(os, 'b');
  addIdle(os, 1, 'a');
  run(os, STAND_UP_SEC);

  os.setAgentActive(1, true);
  run(os, WALK_SEC);
  assert.equal(workingAt(os, 1), 'b');
});

test('an agent keeps its own seat with a PC, and its own seat when no PC is open', () => {
  const os = office('a', 'b', 'c');
  givePc(os, 'a');
  givePc(os, 'b');
  addIdle(os, 1, 'b'); // its own has a PC: not moved to 'a', first in the layout
  addIdle(os, 2, 'c');
  run(os, STAND_UP_SEC);
  os.addAgent(3, 0, 0, 'a', true); // works at the other PC
  os.setAgentActive(1, true);
  run(os, WALK_SEC);
  assert.equal(workingAt(os, 1), 'b');

  os.setAgentActive(2, true); // no PC left: back to its own
  run(os, WALK_SEC);
  assert.equal(workingAt(os, 2), 'c');
});

test('an Area no Directory is mapped to keeps its seats for nobody', () => {
  const os = office('a', 'b');
  const layout = os.getLayout();
  const areaTiles = new Array<string | null>(layout.cols * layout.rows).fill(null);
  const zoned = os.seats.get('a')!;
  areaTiles[zoned.seatRow * layout.cols + zoned.seatCol] = 'Blue Room';
  os.rebuildFromLayout({ ...layout, areas: [{ label: 'Blue Room', color: 'blue' }], areaTiles });
  givePc(os, 'a');

  // Nobody is mapped to Blue Room: its PC seat goes before the plain one.
  addIdle(os, 1);
  os.characters.get(1)!.homeSeatId = null;
  run(os, STAND_UP_SEC);
  os.setAgentActive(1, true);
  run(os, WALK_SEC);
  assert.equal(workingAt(os, 1), 'a');

  // A Directory is mapped to it: an agent of another one stays out of it.
  os.setAgentActive(1, false);
  run(os, STAND_UP_SEC);
  os.setAreaMappings({ other: ['Blue Room'] });
  os.characters.get(1)!.homeSeatId = null;
  os.setAgentActive(1, true);
  run(os, WALK_SEC);
  assert.equal(workingAt(os, 1), 'b');
});
