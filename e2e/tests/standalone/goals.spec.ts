import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '../../fixtures/standalone';

/**
 * The goals panel (MOS-1065): ~/.pixel-agents/goals.json, written by another tool, shown
 * left of the office. The test plays that tool: it writes the file in the isolated HOME
 * the way the goals skill does (temp file + rename) and only observes the page.
 */

const PHONE = { width: 390, height: 844 };

function goalsFile(home: string): string {
  return path.join(home, '.pixel-agents', 'goals.json');
}

/** Write goals.json atomically, as its real writer does. */
function writeGoals(home: string, value: unknown): void {
  const file = goalsFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value));
  fs.renameSync(`${file}.tmp`, file);
}

function sample(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    title: 'December goals',
    period: { label: 'December 2026', start: '2026-12-01', end: '2026-12-31' },
    source: { label: 'Linear', url: 'https://linear.app/example' },
    updatedAt: new Date().toISOString(),
    week: { label: 'Week of Dec 1', done: 3, total: 7 },
    objectives: [
      {
        id: 'O1',
        title: 'More conversations',
        progress: 0.4,
        keyResults: [
          { id: 'O1.1', title: 'Leads', progress: 0.5, current: 5, target: 10, unit: 'leads' },
          { id: 'O1.2', title: 'Demos', progress: null, currentText: 'pending' },
        ],
      },
      { id: 'O2', title: 'MRR', progress: null, currentText: 'pending' },
    ],
    ...overrides,
  };
}

test.describe('Standalone / goals panel', () => {
  test('goals.json shows left of the office and follows every change @area:standalone', async ({
    page,
    standalone,
  }) => {
    const home = standalone.tmpHome;
    const panel = page.getByTestId('goals-panel');
    // No file: no panel.
    await expect(panel).toHaveCount(0);

    writeGoals(home, sample());
    await expect(panel).toBeVisible({ timeout: 10_000 });
    await expect(panel).toContainText('December goals');
    await expect(panel.getByTestId('goals-week')).toContainText('Week of Dec 1 · 3 / 7');
    await expect(panel.getByTestId('goals-objective')).toHaveCount(2);
    await expect(panel.getByTestId('goals-stale')).toHaveCount(0);

    // Unfold an objective: its key results, each value inside its bar.
    const first = panel.getByTestId('goals-objective').first();
    await expect(first.getByTestId('goals-key-result')).toHaveCount(0);
    await first.getByRole('button', { expanded: false }).click();
    await expect(first.getByTestId('goals-key-result')).toHaveCount(2);
    const krBars = first.getByTestId('goals-key-result-bar');
    await expect(krBars.first()).toHaveAttribute('title', '5 / 10 leads · 50%');
    await expect(krBars.nth(1)).toHaveAttribute('title', 'pending');

    // A new value, replaced by rename: seen without a reload.
    writeGoals(
      home,
      sample({
        updatedAt: new Date(Date.now() - 5 * 60 * 60_000).toISOString(),
        objectives: [{ id: 'O1', title: 'More conversations', progress: 0.9 }],
      }),
    );
    await expect(panel.getByTestId('goals-objective')).toHaveCount(1);
    await expect(panel.getByTestId('goals-stale')).toContainText('Updated 5h ago');

    // Shut: a strip; open again (remembered per browser either way).
    await panel.getByTestId('goals-toggle').click();
    await expect(panel).toHaveAttribute('data-state', 'shut');
    await page.reload();
    await expect(panel).toHaveAttribute('data-state', 'shut', { timeout: 30_000 });
    await panel.getByTestId('goals-toggle').click();
    await expect(panel).toHaveAttribute('data-state', 'open');

    // An invalid file hides the panel; a valid one brings it back; removing it hides it.
    writeGoals(home, sample({ version: 2 }));
    await expect(panel).toHaveCount(0);
    writeGoals(home, sample());
    await expect(panel).toBeVisible();
    fs.rmSync(goalsFile(home));
    await expect(panel).toHaveCount(0, { timeout: 10_000 });
  });

  test.describe('on a phone', () => {
    test.use({ hasTouch: true, isMobile: true, standaloneOptions: { viewport: PHONE } });

    test('the panel starts shut behind a tab, and opens over the office @area:mobile', async ({
      page,
      standalone,
    }) => {
      writeGoals(standalone.tmpHome, sample());
      const toggle = page.getByTestId('goals-toggle');
      await expect(toggle).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('goals-panel')).toHaveCount(0);
      await toggle.tap();
      const panel = page.getByTestId('goals-panel');
      await expect(panel).toBeVisible();
      await expect(panel).toContainText('More conversations');
      await panel.getByTestId('goals-toggle').tap();
      await expect(panel).toHaveCount(0);
    });
  });
});
