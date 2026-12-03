import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '../../fixtures/standalone';
import {
  applyMockHomeEnv,
  arrangeNextClaudeInvocation,
  claudeScenario,
  enableMockBackgroundSessions,
  mockBackgroundSessions,
  stopMockBackgroundSessions,
  waitForClaudeHookSetup,
} from '../../helpers/mock-claude';
import { getLaunchDrawer } from '../../helpers/webview';

/**
 * Standing roles (MOS-1088): a role listed in standing-agents.conf (in the
 * directory the server started from) keeps one live session. While it runs,
 * its roster card says so and opens that session instead of launching
 * another; starting another anyway takes the card's own button, pressed
 * twice. The session here is started outside the office, as `agent bg` would
 * (`claude --bg --agent <role>`), in the mock's background service.
 */

const LEAD = 'mosy-orchestration:lead';

/** Run the isolated HOME's mock `claude` as a terminal outside the office would. */
function runMockClaude(tmpHome: string, cwd: string, args: string[]): string {
  const binDir = path.join(tmpHome, 'mock-bin');
  return execFileSync(path.join(binDir, 'claude'), args, {
    cwd,
    env: {
      ...applyMockHomeEnv(process.env, tmpHome),
      PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
      PIXEL_AGENTS_NODE_BIN: process.execPath,
    },
    encoding: 'utf8',
  });
}

test.describe('Standalone / standing roles', () => {
  test.skip(process.platform === 'win32', 'PTY spawn of the .cmd mock shim is untested on Windows');
  test.use({
    standaloneOptions: {
      mockClaude: true,
      seedConfig: {
        agents: [
          { agent: LEAD, name: 'Lead', character: 'Aura' },
          { agent: 'helper', name: 'Helper', character: 'Suit' },
        ],
      },
    },
  });

  test.afterEach(({ standalone }) => stopMockBackgroundSessions(standalone.tmpHome));

  test('a standing role running elsewhere: its card says so and opens that session, and another starts only after two presses @area:standalone', async ({
    page,
    standalone,
  }) => {
    await waitForClaudeHookSetup(standalone.tmpHome);
    enableMockBackgroundSessions(standalone.tmpHome);
    // Written after the page loaded: the roster asks again each time it opens.
    fs.writeFileSync(
      path.join(standalone.workspaceDir, 'standing-agents.conf'),
      '# Standing agents\nlead\nhost casita\n',
    );

    // The role's session, started outside the office in the background.
    await arrangeNextClaudeInvocation(
      standalone.tmpHome,
      claudeScenario('standing lead')
        .at(200)
        .appendJsonl({ type: 'ai-title', aiTitle: 'Lead desk' })
        .holdOpenFor(90_000)
        .build(),
    );
    const started = runMockClaude(standalone.tmpHome, standalone.workspaceDir, [
      '--bg',
      '--agent',
      LEAD,
    ]);
    expect(started).toContain('backgrounded');
    await expect.poll(() => mockBackgroundSessions(standalone.tmpHome)).toHaveLength(1);

    // Its card shows it running; the other role (not standing) does not.
    const roster = page.getByTestId('character-picker');
    const leadCard = roster.locator(
      '[data-testid="roster-role"][data-agent="mosy-orchestration:lead"]',
    );
    const helperCard = roster.locator('[data-testid="roster-role"][data-agent="helper"]');
    await expect
      .poll(
        async () => {
          if (!(await roster.isVisible())) {
            await page.getByRole('button', { name: 'Roster', exact: true }).click();
          }
          return leadCard.getAttribute('data-live');
        },
        { timeout: 20_000 },
      )
      .toBe('true');
    await expect(roster.getByTestId('roster-role-live')).toHaveCount(1);
    await expect(helperCard).not.toHaveAttribute('data-live', 'true');
    await expect(leadCard).toHaveAttribute('title', /Lead · running as .* · press to open it/);

    // Pressing it opens that session (attached to), not a second one.
    await leadCard.click();
    await expect(page.locator('.xterm').first()).toContainText(
      'mock claude attached to background session',
      { timeout: 15_000 },
    );
    await expect(page.locator('[data-testid="agent-card"]')).toHaveCount(1);
    expect(mockBackgroundSessions(standalone.tmpHome)).toHaveLength(1);

    // Pressed again, now that the office runs it: it goes to that agent.
    await page.getByRole('button', { name: 'Roster', exact: true }).click();
    await expect(leadCard).toHaveAttribute('data-live', 'true');
    await leadCard.click();
    await page.waitForTimeout(500);
    await expect(page.locator('[data-testid="agent-card"]')).toHaveCount(1);
    expect(mockBackgroundSessions(standalone.tmpHome)).toHaveLength(1);

    // Another one anyway: its own button, pressed twice, then the drawer.
    await page.getByRole('button', { name: 'Roster', exact: true }).click();
    const another = roster.getByTestId('roster-role-another');
    await leadCard.hover();
    await another.click();
    await expect(another).toHaveAttribute('data-armed', 'true');
    await expect(getLaunchDrawer(page)).toBeHidden();
    await another.click();
    const drawer = getLaunchDrawer(page);
    await expect(drawer).toContainText('Launch Lead in');
    await arrangeNextClaudeInvocation(
      standalone.tmpHome,
      claudeScenario('second lead').holdOpenFor(60_000).build(),
    );
    await drawer
      .getByRole('button', { name: path.basename(standalone.workspaceDir), exact: true })
      .click();
    await expect(page.locator('[data-testid="agent-card"]')).toHaveCount(2, { timeout: 15_000 });
    await expect.poll(() => mockBackgroundSessions(standalone.tmpHome)).toHaveLength(2);
  });
});
