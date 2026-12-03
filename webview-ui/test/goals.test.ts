/**
 * Unit tests for the goals panel's pure parts: what each bar and key result prints, the
 * week line, the age warning, and which messages the store takes.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { test } from 'vitest';

import type { Goals } from '../../core/src/messages.js';
import { GOALS_STALE_MS } from '../src/constants.js';
import { currentGoals, handleGoalsMessage } from '../src/goals/goalsStore.js';
import {
  keyResultBarText,
  objectiveBarText,
  progressFill,
  progressText,
  staleAge,
  weekText,
} from '../src/goals/goalsView.js';

test('a bar prints its share, or -- with no number yet', () => {
  assert.equal(progressText(0.4), '40%');
  assert.equal(progressText(1), '100%');
  assert.equal(progressText(undefined), '--');
  assert.equal(progressFill(undefined), 0);
  assert.equal(progressFill(0.25), 0.25);
});

test("an objective with no number shows the writer's words", () => {
  assert.equal(objectiveBarText({ id: 'O2', title: 'MRR', currentText: 'pending' }), 'pending');
  assert.equal(objectiveBarText({ id: 'O2', title: 'MRR' }), '--');
  assert.equal(objectiveBarText({ id: 'O1', title: 'A', progress: 0.4, currentText: 'x' }), '40%');
});

test("a key result's bar: the writer's words first, else numbers and share", () => {
  assert.equal(
    keyResultBarText({ id: 'k', title: 'K', progress: 0.2, current: 1, target: 5 }),
    '1 / 5 · 20%',
  );
  assert.equal(
    keyResultBarText({
      id: 'k',
      title: 'MRR',
      progress: 0.96,
      current: 240,
      target: 250,
      unit: '€',
    }),
    '240 / 250 € · 96%',
  );
  assert.equal(
    keyResultBarText({
      id: 'k',
      title: 'K',
      progress: 0,
      current: 0,
      target: 1,
      currentText: 'no',
    }),
    'no',
  );
  assert.equal(keyResultBarText({ id: 'k', title: 'K', currentText: 'pending' }), 'pending');
  assert.equal(keyResultBarText({ id: 'k', title: 'K', current: 2.5, target: 4 }), '2.5 / 4');
  assert.equal(keyResultBarText({ id: 'k', title: 'K', progress: 0.5, current: 5 }), '5 · 50%');
  assert.equal(keyResultBarText({ id: 'k', title: 'K', target: 3, unit: 'demos' }), '/ 3 demos');
  assert.equal(keyResultBarText({ id: 'k', title: 'K', progress: 0.4 }), '40%');
  assert.equal(keyResultBarText({ id: 'k', title: 'K' }), '--');
});

test('the week line adds done / total when both are there', () => {
  assert.equal(weekText({ label: 'Week of Dec 1', done: 3, total: 7 }), 'Week of Dec 1 · 3 / 7');
  assert.equal(weekText({ label: 'Week of Dec 1', done: 3 }), 'Week of Dec 1');
});

test('the age shows only past three hours', () => {
  const updatedAt = '2026-12-02T07:00:00Z';
  const at = Date.parse(updatedAt);
  assert.equal(staleAge(updatedAt, at + GOALS_STALE_MS - 1), undefined);
  assert.equal(staleAge(updatedAt, at + 5 * 60 * 60_000), '5h');
  assert.equal(staleAge(updatedAt, at + 2 * 24 * 60 * 60_000), '2d');
  assert.equal(staleAge('not a date', at), undefined);
});

test('the store takes goalsLoaded; without goals there is no panel', () => {
  const goals: Goals = { title: 'December', updatedAt: '2026-12-02T07:00:00Z', objectives: [] };
  assert.equal(handleGoalsMessage({ type: 'cliUsage', clis: [] }), false);
  assert.equal(handleGoalsMessage({ type: 'goalsLoaded', goals }), true);
  assert.equal(currentGoals(), goals);
  assert.equal(handleGoalsMessage({ type: 'goalsLoaded' }), true);
  assert.equal(currentGoals(), null);
  handleGoalsMessage({ type: 'goalsLoaded', goals: { title: 'no objectives' } });
  assert.equal(currentGoals(), null);
});
