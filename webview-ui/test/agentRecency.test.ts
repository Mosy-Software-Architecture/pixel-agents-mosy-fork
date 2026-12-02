import { describe, expect, it } from 'vitest';

import { RECENCY_LEVELS } from '../src/constants.js';
import { IDLE_TEXT } from '../src/office/activityText.js';
import {
  agentRecency,
  clearAgentRecency,
  idleAgeText,
  idleDotOpacity,
  recencyLevel,
  setAgentRecency,
  withIdleAge,
} from '../src/office/agentRecency.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('recencyLevel: falls with the log of the time since the prompt', () => {
  it("matches the ticket's points, in eighths", () => {
    const pct = (t: number) => Math.round((recencyLevel(t) / RECENCY_LEVELS) * 100);
    expect(recencyLevel(0)).toBe(RECENCY_LEVELS);
    expect(pct(5 * MIN)).toBe(88); // 89 %
    expect(pct(HOUR)).toBe(63); // 60 %
    expect(pct(6 * HOUR)).toBe(38); // 33 %
    expect(pct(DAY)).toBe(13); // 11 %
  });

  it('keeps the first step until 48 h, then none', () => {
    expect(recencyLevel(47 * HOUR)).toBe(1);
    expect(recencyLevel(48 * HOUR)).toBe(0);
    expect(recencyLevel(30 * DAY)).toBe(0);
  });

  it('never rises as time passes', () => {
    let last = RECENCY_LEVELS;
    for (let t = 0; t < 48 * HOUR; t += 7 * MIN) {
      const level = recencyLevel(t);
      expect(level).toBeLessThanOrEqual(last);
      last = level;
    }
  });

  it('no prompt known reads as none; a prompt in the future reads as now', () => {
    expect(recencyLevel(undefined)).toBe(0);
    expect(recencyLevel(Number.NaN)).toBe(0);
    expect(recencyLevel(-5000)).toBe(RECENCY_LEVELS);
  });
});

describe("idleDotOpacity: an idle card's dot fades with the prompt's age, never below 25 %", () => {
  it('follows recencyLevel in eighths while above the floor', () => {
    expect(idleDotOpacity(0)).toBe(1);
    expect(idleDotOpacity(5 * MIN)).toBe(7 / 8); // 89 %
    expect(idleDotOpacity(HOUR)).toBe(5 / 8); // 60 %
    expect(idleDotOpacity(6 * HOUR)).toBe(3 / 8); // 33 %
  });

  it('stops at 25 % from a day on, past the 48 h horizon too', () => {
    expect(idleDotOpacity(DAY)).toBe(0.25); // 11 %, floored
    expect(idleDotOpacity(47 * HOUR)).toBe(0.25);
    expect(idleDotOpacity(48 * HOUR)).toBe(0.25);
    expect(idleDotOpacity(30 * DAY)).toBe(0.25);
  });

  it('is full with no prompt known, and for a prompt in the future', () => {
    expect(idleDotOpacity(undefined)).toBe(1);
    expect(idleDotOpacity(Number.NaN)).toBe(1);
    expect(idleDotOpacity(-5000)).toBe(1);
  });
});

describe('idleAgeText: minutes, then whole hours, then days, never seconds', () => {
  it('reads each range', () => {
    expect(idleAgeText(0)).toBe('0m');
    expect(idleAgeText(59_000)).toBe('0m');
    expect(idleAgeText(25 * MIN + 30_000)).toBe('25m');
    expect(idleAgeText(HOUR - 1)).toBe('59m');
    expect(idleAgeText(HOUR)).toBe('1h');
    expect(idleAgeText(2 * HOUR + 59 * MIN)).toBe('2h');
    expect(idleAgeText(DAY - 1)).toBe('23h');
    expect(idleAgeText(DAY)).toBe('1d');
    expect(idleAgeText(3 * DAY + 5 * HOUR)).toBe('3d');
    expect(idleAgeText(-10_000)).toBe('0m');
  });
});

describe('withIdleAge', () => {
  it('adds the age after Idle only, and only when it is known', () => {
    const now = 10 * HOUR;
    expect(withIdleAge(IDLE_TEXT, now - 25 * MIN, now)).toBe('Idle · 25m');
    expect(withIdleAge(IDLE_TEXT, undefined, now)).toBe(IDLE_TEXT);
    expect(withIdleAge('Running: npm test', now - HOUR, now)).toBe('Running: npm test');
  });
});

describe('the store', () => {
  it("keeps each agent's whole state, drops an empty one, forgets a closed one", () => {
    setAgentRecency(7, { promptAt: 1, activityAt: 2 });
    expect(agentRecency(7)).toEqual({ promptAt: 1, activityAt: 2 });
    setAgentRecency(7, { activityAt: 3 });
    expect(agentRecency(7)).toEqual({ activityAt: 3 });
    setAgentRecency(7, {});
    expect(agentRecency(7)).toBeUndefined();
    setAgentRecency(8, { promptAt: 1 });
    clearAgentRecency(8);
    expect(agentRecency(8)).toBeUndefined();
  });
});
