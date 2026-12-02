import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '../../fixtures/standalone';
import {
  arrangeNextClaudeInvocation,
  claudeScenario,
  enableMockBackgroundSessions,
} from '../../helpers/mock-claude';
import {
  directoryPencil,
  getDirectoryModal,
  getLaunchDrawer,
  openLaunchDrawer,
} from '../../helpers/webview';

/** casita's entry in the isolated config.json. */
function casitaEntry(tmpHome: string): { directories?: unknown[] } {
  const cfg = JSON.parse(
    fs.readFileSync(path.join(tmpHome, '.pixel-agents', 'config.json'), 'utf8'),
  ) as { remoteHosts: Array<{ name: string; directories?: unknown[] }> };
  return cfg.remoteHosts.find((h) => h.name === 'casita') ?? {};
}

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

    // No folder marked yet: a role pick asks in the drawer, which lists
    // casita's Directories under its name, with + Directory for casita.
    await expect(
      page.getByTestId('launch-directory-picker').getByRole('button', { name: '~' }),
    ).toHaveAttribute('aria-pressed', 'false');
    await page.getByTestId('character-picker').getByRole('button', { name: 'Launch Lead' }).click();
    const drawer = getLaunchDrawer(page);
    await expect(drawer.getByTestId('launch-drawer-host')).toHaveText('on casita');
    await expect(drawer.getByRole('button', { name: '+ Directory' })).toBeVisible();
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

    // The folder just used is marked for casita (MOS-1057).
    await page.getByRole('button', { name: 'Roster', exact: true }).click();
    await expect(
      page.getByTestId('launch-directory-picker').getByRole('button', { name: '~' }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  test('with a folder marked, a character pick launches there without asking @area:standalone', async ({
    page,
    standalone,
  }) => {
    enableMockBackgroundSessions(standalone.tmpHome);
    await arrangeNextClaudeInvocation(
      standalone.tmpHome,
      claudeScenario('marked launch')
        .at(300)
        .appendJsonl({ type: 'ai-title', aiTitle: 'Marked folder' })
        .holdOpenFor(60_000)
        .build(),
    );
    await page.getByRole('button', { name: 'Roster', exact: true }).click();
    await page.getByTestId('launch-host-picker').getByRole('button', { name: 'casita' }).click();
    const folders = page.getByTestId('launch-directory-picker');
    await folders.getByRole('button', { name: '~' }).click();
    await expect(folders.getByRole('button', { name: '~' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // The roster's first character: no drawer, the session starts on casita.
    await page
      .getByTestId('character-picker')
      .getByRole('button', { name: /^Launch as / })
      .first()
      .click();
    await expect(getLaunchDrawer(page)).toBeHidden();
    await expect(page.locator('[data-testid="agent-card"]').first()).toContainText('@casita', {
      timeout: 20_000,
    });
    const ssh = fs.readFileSync(path.join(standalone.tmpHome, '.claude-mock', 'ssh.log'), 'utf8');
    expect(ssh).toContain('claude attach');
  });

  test("+ Directory and the pencil edit casita's Directories, checked over ssh @area:standalone", async ({
    page,
    standalone,
  }) => {
    fs.mkdirSync(path.join(standalone.tmpHome, 'remote-proj'), { recursive: true });
    await page.getByRole('button', { name: 'Roster', exact: true }).click();
    await page.getByTestId('launch-host-picker').getByRole('button', { name: 'casita' }).click();

    // A path that is not on casita is refused, and nothing is stored.
    let drawer = await openLaunchDrawer(page);
    await drawer.getByRole('button', { name: '+ Directory', exact: true }).click();
    const modal = getDirectoryModal(page);
    await expect(page.getByText('Add Directory on casita')).toBeVisible();
    await modal.getByPlaceholder('Project name').fill('Proj');
    const pathField = modal.getByPlaceholder('~/code/my-project (on casita)');
    await pathField.fill('~/not-there');
    await modal.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(modal.getByRole('alert')).toHaveText('No such directory on casita: ~/not-there', {
      timeout: 15_000,
    });

    // One that is: stored in casita's entry beside the hand-written path.
    await pathField.fill(`${standalone.tmpHome}/remote-proj`);
    await modal.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(modal).toBeHidden({ timeout: 15_000 });
    expect(casitaEntry(standalone.tmpHome).directories).toEqual([
      '~',
      { name: 'Proj', path: '~/remote-proj' },
    ]);

    // The pencil renames it; the drawer shows the new name.
    drawer = await openLaunchDrawer(page);
    await (await directoryPencil(page, drawer, 'Proj')).click();
    await expect(page.getByText('Edit Directory on casita')).toBeVisible();
    await modal.getByPlaceholder('Project name').fill('Renamed');
    await modal.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(modal).toBeHidden({ timeout: 15_000 });
    expect(casitaEntry(standalone.tmpHome).directories).toEqual([
      '~',
      { name: 'Renamed', path: '~/remote-proj' },
    ]);
    drawer = await openLaunchDrawer(page);
    await expect(drawer.getByRole('button', { name: 'Renamed', exact: true })).toBeVisible();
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
