import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '../../fixtures/standalone';
import {
  arrangeNextClaudeInvocation,
  claudeScenario,
  enableMockBackgroundSessions,
  mockBackgroundSessions,
} from '../../helpers/mock-claude';
import {
  directoryPencil,
  getDirectoryModal,
  getLaunchDrawer,
  openLaunchDrawer,
  setSettings,
} from '../../helpers/webview';

/**
 * A stand-in for the agent-grid's session-marks.py on the "host" (the
 * isolated HOME): `mark <id> --by office --no-title` / `unmark <id>
 * --no-title` write the marks file in the contract's format and log their
 * arguments, as the real script would be run by the office over ssh.
 */
function installMockSessionMarks(tmpHome: string): string {
  const bin = path.join(tmpHome, '.config', 'agent-grid', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const log = path.join(tmpHome, '.claude-mock', 'session-marks.log');
  fs.writeFileSync(
    path.join(bin, 'session-marks.py'),
    [
      'import datetime, json, os, sys',
      `open(${JSON.stringify(log)}, 'a').write(' '.join(sys.argv[1:]) + '\\n')`,
      "f = os.path.expanduser('~/.claude/session-marks.json')",
      'try:',
      '    d = json.load(open(f))',
      'except Exception:',
      "    d = {'version': 1, 'marks': {}}",
      'cmd, sid = sys.argv[1], sys.argv[2]',
      "if cmd == 'mark':",
      "    d['marks'][sid] = {'done': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z'), 'by': sys.argv[4]}",
      'else:',
      "    d['marks'].pop(sid, None)",
      "json.dump(d, open(f, 'w'))",
      '',
    ].join('\n'),
  );
  return log;
}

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

    // A role pick (the roster shows only role cards when there are roles,
    // MOS-1053): no drawer, the session starts on casita.
    await page.getByTestId('character-picker').getByRole('button', { name: 'Launch Lead' }).click();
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

  test("a casita session's card stops it on casita and marks it done there, like the laptop's (MOS-1170) @area:standalone", async ({
    page,
    standalone,
  }) => {
    await setSettings(page, { alwaysShowLabels: true });
    enableMockBackgroundSessions(standalone.tmpHome);
    const marksLog = installMockSessionMarks(standalone.tmpHome);
    await arrangeNextClaudeInvocation(
      standalone.tmpHome,
      claudeScenario('casita card')
        .at(300)
        .appendJsonl({ type: 'ai-title', aiTitle: 'Casita card' })
        .holdOpenFor(60_000)
        .build(),
    );
    await page.getByRole('button', { name: 'Roster', exact: true }).click();
    await page.getByTestId('launch-host-picker').getByRole('button', { name: 'casita' }).click();
    await page.getByTestId('character-picker').getByRole('button', { name: 'Launch Lead' }).click();
    await getLaunchDrawer(page).getByRole('button', { name: '~', exact: true }).click();
    const card = page.locator('[data-testid="agent-card"]').first();
    await expect(card).toContainText('@casita', { timeout: 20_000 });
    await expect(page.locator('.xterm').first()).toContainText(
      'mock claude attached to background session',
      { timeout: 20_000 },
    );
    const [job] = mockBackgroundSessions(standalone.tmpHome);
    expect(job).toBeDefined();

    // The check marks it done on casita, with casita's own session-marks.py.
    await card.hover();
    const check = card.getByTestId('card-mark-done');
    await expect(check).toHaveAttribute('aria-pressed', 'false');
    await check.click();
    await expect(card.getByTestId('agent-card-done')).toBeVisible({ timeout: 15_000 });
    expect(fs.readFileSync(marksLog, 'utf8')).toBe(
      `mark ${job!.sessionId} --by office --no-title\n`,
    );
    // And off again.
    await card.hover();
    await check.click();
    await expect(card.getByTestId('agent-card-done')).toHaveCount(0, { timeout: 15_000 });
    expect(fs.readFileSync(marksLog, 'utf8')).toContain(`unmark ${job!.sessionId} --no-title`);

    // The skull: two presses stop the job on casita (`claude stop` over ssh).
    const skull = card.getByTestId('card-stop-session');
    await expect(skull).toHaveCount(1, { timeout: 15_000 });
    await card.hover();
    await skull.click();
    await expect(skull).toHaveAttribute('data-stop-phase', 'armed');
    await skull.click();
    await expect
      .poll(() => mockBackgroundSessions(standalone.tmpHome), { timeout: 15_000 })
      .toEqual([]);
    await expect(card).toHaveCount(0, { timeout: 15_000 });
    const ssh = fs.readFileSync(path.join(standalone.tmpHome, '.claude-mock', 'ssh.log'), 'utf8');
    expect(ssh).toContain('minipc');
    // The office is done with it: not opened again after a restart.
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(standalone.tmpHome, '.pixel-agents', 'remote-agents.json'),
          'utf8',
        ),
      ),
    ).toEqual([]);
  });

  test("a past casita session opened from the sidebar resumes in casita's background service and attaches (MOS-1170) @area:standalone", async ({
    page,
    standalone,
  }) => {
    enableMockBackgroundSessions(standalone.tmpHome);
    // A past session on "casita" (this machine's isolated HOME): nothing runs it.
    const sessionId = '6b7c8d9e-0f1a-4b2c-8d3e-4f5a6b7c8d9e';
    const cwd = standalone.tmpHome;
    const projectDir = path.join(
      standalone.tmpHome,
      '.claude',
      'projects',
      cwd.replace(/[^a-zA-Z0-9]/g, '-'),
    );
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, `${sessionId}.jsonl`),
      [
        { type: 'user', message: { role: 'user', content: 'start' }, cwd, sessionId },
        { type: 'custom-title', customTitle: 'Past on casita', sessionId },
      ]
        .map((r) => JSON.stringify(r))
        .join('\n') + '\n',
    );
    await arrangeNextClaudeInvocation(
      standalone.tmpHome,
      claudeScenario('resumed on casita').holdOpenFor(60_000).build(),
    );

    const row = page
      .getByTestId('remote-host')
      .getByTestId('conversation-row')
      .filter({ hasText: 'Past on casita' });
    await expect(row).toHaveCount(1, { timeout: 20_000 });
    await row.click();

    // Resumed in the background under the same id, attached to: no tmux.
    await expect(page.locator('.xterm').first()).toContainText(
      'mock claude attached to background session',
      { timeout: 20_000 },
    );
    expect(mockBackgroundSessions(standalone.tmpHome).map((j) => j.sessionId)).toEqual([sessionId]);
    const ssh = fs.readFileSync(path.join(standalone.tmpHome, '.claude-mock', 'ssh.log'), 'utf8');
    expect(ssh).toContain('claude attach');
    expect(ssh).not.toContain('tmux new-session');

    // Stopped from its card, so nothing is left running.
    const card = page.locator('[data-testid="agent-card"]').first();
    await expect(card).toContainText('@casita', { timeout: 15_000 });
    const skull = card.getByTestId('card-stop-session');
    await card.hover();
    await skull.click();
    await skull.click();
    await expect
      .poll(() => mockBackgroundSessions(standalone.tmpHome), { timeout: 15_000 })
      .toEqual([]);
  });
});
