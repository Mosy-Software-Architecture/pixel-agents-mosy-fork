import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '../../fixtures/standalone';
import {
  arrangeNextClaudeInvocation,
  claudeScenario,
  enableMockBackgroundSessions,
} from '../../helpers/mock-claude';
import { getLaunchDrawer } from '../../helpers/webview';

/**
 * Standalone — a new session on a remote host from the + (MOS-1043).
 *
 * The roster's host picker chooses where the + launches; the drawer then lists
 * that host's folders (config.json `remoteHosts[].directories`). A launch
 * there starts the session in the host's background service over ssh
 * (`claude --bg`) and attaches the office's terminal to it (`claude attach`).
 * The host is this machine: e2e/fixtures/mock-ssh runs the remote command
 * here, with the mock `claude` playing the background service.
 */

test.describe('Standalone / launching on a remote host', () => {
  test.skip(process.platform === 'win32', 'mock-ssh is a POSIX shell script');
  test.use({
    standaloneOptions: {
      mockClaude: true,
      seedConfig: {
        remoteHosts: [{ name: 'casita', ssh: 'minipc', directories: ['~'] }],
        agents: [{ agent: 'mosy-orchestration:lead', name: 'Lead', character: 'Suit' }],
      },
    },
  });

  test('the host picker sends a role launch to the host, and the terminal attaches there @area:standalone', async ({
    page,
    standalone,
  }) => {
    enableMockBackgroundSessions(standalone.tmpHome);
    await arrangeNextClaudeInvocation(
      standalone.tmpHome,
      claudeScenario('remote launch')
        .at(300)
        .appendJsonl({ type: 'ai-title', aiTitle: 'Work on casita' })
        .holdOpenFor(60_000)
        .build(),
    );

    // The roster: the host picker under the characters, this machine first.
    await page.getByRole('button', { name: 'Roster', exact: true }).click();
    const picker = page.getByTestId('launch-host-picker');
    await expect(picker.getByRole('button')).toHaveText(['This machine', 'casita']);
    await expect(picker.getByRole('button', { name: 'This machine' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await picker.getByRole('button', { name: 'casita' }).click();
    await expect(picker.getByRole('button', { name: 'casita' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // A role pick: the drawer lists casita's folders, nothing to add.
    await page.getByTestId('character-picker').getByRole('button', { name: 'Launch Lead' }).click();
    const drawer = getLaunchDrawer(page);
    await expect(drawer.getByTestId('launch-drawer-host')).toHaveText('on casita');
    await expect(drawer.getByRole('button', { name: '+ Directory' })).toHaveCount(0);
    await drawer.getByRole('button', { name: '~', exact: true }).click();

    // The session runs in casita's background service and the terminal
    // attaches to it over ssh; the agent is casita's.
    await expect(page.locator('.xterm').first()).toContainText(
      'mock claude attached to background session',
      { timeout: 20_000 },
    );
    await expect(page.locator('[data-testid="agent-card"]').first()).toContainText('@casita', {
      timeout: 15_000,
    });
    const ssh = fs.readFileSync(path.join(standalone.tmpHome, '.claude-mock', 'ssh.log'), 'utf8');
    expect(ssh).toContain('claude attach');
    const invocations = fs.readFileSync(
      path.join(standalone.tmpHome, '.claude-mock', 'invocations.log'),
      'utf8',
    );
    expect(invocations).toContain('--agent mosy-orchestration:lead');
  });

  test('with this machine chosen, the drawer lists its own Directories @area:standalone', async ({
    page,
    standalone,
  }) => {
    await page.getByRole('button', { name: 'Roster', exact: true }).click();
    await page.getByTestId('launch-host-picker').getByRole('button', { name: 'casita' }).click();
    await page
      .getByTestId('launch-host-picker')
      .getByRole('button', { name: 'This machine' })
      .click();
    await page.getByRole('button', { name: 'New agent' }).click();
    const drawer = getLaunchDrawer(page);
    await expect(drawer.getByTestId('launch-drawer-host')).toHaveCount(0);
    await expect(
      drawer.getByRole('button', { name: path.basename(standalone.workspaceDir), exact: true }),
    ).toBeVisible();
  });
});
