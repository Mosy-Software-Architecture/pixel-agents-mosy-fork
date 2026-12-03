import fs from 'node:fs';
import path from 'node:path';

import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/standalone';
import { arrangeNextClaudeInvocation, claudeScenario } from '../../helpers/mock-claude';
import { agentCard } from '../../helpers/office';
import { getLaunchDrawer, openLaunchDrawer } from '../../helpers/webview';

// Profile edits reach characters.json only when the view's Save is pressed.
const SAVE_TIMEOUT_MS = 10_000;

/** Agents opens the roster; a card's hover pencil opens the editor on it. */
async function editCharacter(page: Page, index: number) {
  await page.getByRole('button', { name: 'Roster', exact: true }).click();
  const card = page.getByTestId('character-picker').getByRole('button', { name: /^Launch as / });
  await card.nth(index).hover();
  await page
    .getByTestId('character-picker')
    .getByRole('button', { name: /^Edit / })
    .nth(index)
    .click();
}

test.describe('Standalone / Characters', () => {
  test('a part picked in the Characters view is saved by Save and survives a reload @area:standalone', async ({
    page,
    standalone,
  }) => {
    const profilesFile = path.join(standalone.tmpHome, '.pixel-agents', 'characters.json');
    const readProfiles = () =>
      fs.existsSync(profilesFile)
        ? (JSON.parse(fs.readFileSync(profilesFile, 'utf-8')) as { name?: string; hat?: string }[])
        : null;

    await editCharacter(page, 0);
    const view = page.locator('.chv-panel');
    await expect(view.getByRole('region', { name: 'Roster' })).toBeVisible();
    // the six default profiles
    await expect(view.locator('.chv-card:not(.chv-card-add)')).toHaveCount(6);

    const save = view.getByRole('button', { name: 'Save', exact: true });
    await expect(view.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();
    await view.getByRole('tab', { name: /Hat/ }).click();
    await view.getByRole('button', { name: 'Plain cap' }).click();

    // nothing is written until Save
    await expect(save).toBeEnabled();
    expect(readProfiles()?.[0]?.hat).toBeUndefined();
    await save.click();
    await expect
      .poll(() => readProfiles()?.[0]?.hat, { timeout: SAVE_TIMEOUT_MS })
      .toBe('plain_cap');
    expect(readProfiles()).toHaveLength(6);

    // undo takes it off again, once saved
    await view.getByRole('button', { name: 'Undo' }).click();
    await save.click();
    await expect.poll(() => readProfiles()?.[0]?.hat, { timeout: SAVE_TIMEOUT_MS }).toBeUndefined();
    await view.getByRole('button', { name: 'Redo' }).click();
    await save.click();
    await expect
      .poll(() => readProfiles()?.[0]?.hat, { timeout: SAVE_TIMEOUT_MS })
      .toBe('plain_cap');

    // closing with unsaved changes asks first; Discard drops them
    await view.getByRole('button', { name: 'Badge cap' }).click();
    await view.getByRole('button', { name: 'Close characters' }).click();
    const dialog = page.getByText('Unsaved changes');
    await expect(dialog).toBeVisible();
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(page.locator('.chv-root')).toHaveCount(0);
    expect(readProfiles()?.[0]?.hat).toBe('plain_cap');

    // a reload reads the saved cast back
    await page.reload();
    await editCharacter(page, 0);
    await view.getByRole('tab', { name: /Hat/ }).click();
    await expect(view.getByRole('button', { name: 'Plain cap' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});

test.describe('Standalone / Characters items', () => {
  test('a piece saved as a new item is worn, saved beside the cast, and offered after a reload @area:standalone', async ({
    page,
    standalone,
  }) => {
    const dir = path.join(standalone.tmpHome, '.pixel-agents');
    const read = <T>(name: string): T | null =>
      fs.existsSync(path.join(dir, name))
        ? (JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8')) as T)
        : null;

    await editCharacter(page, 0);
    const view = page.locator('.chv-panel');
    await view.getByRole('tab', { name: /Hair/ }).click();
    await view.getByRole('button', { name: 'Bob', exact: true }).click();

    // a frame of the export sheet opens the pixel editor; its Item section exports the piece
    const sheet = view.getByLabel(/Sprite sheet that will be exported/);
    await sheet.click({ position: { x: 10, y: 10 } });
    await view
      .getByRole('group', { name: 'Piece to edit' })
      .getByRole('button', { name: 'Hair', exact: true })
      .click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      view.getByRole('button', { name: 'Export PNG' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/-Hair\.png$/);

    await view.getByLabel('New item name').fill('My bob');
    await view.getByRole('button', { name: 'Save as new item' }).click();
    await view.getByRole('button', { name: 'Save', exact: true }).click();

    await expect
      .poll(() => read<{ label: string; base: string }[]>('wardrobe-items.json'), {
        timeout: SAVE_TIMEOUT_MS,
      })
      .toEqual([expect.objectContaining({ label: 'My bob', base: 'bob', piece: 'hair' })]);
    const [item] = read<{ id: string }[]>('wardrobe-items.json')!;
    // The items file is written first, characters.json just after: poll it too.
    await expect
      .poll(() => read<{ hair?: string }[]>('characters.json')?.[0]?.hair, {
        timeout: SAVE_TIMEOUT_MS,
      })
      .toBe(item.id);

    await page.reload();
    await editCharacter(page, 1);
    await view.getByRole('tab', { name: /Hair/ }).click();
    await expect(view.getByRole('button', { name: 'My bob', exact: true })).toBeVisible();
  });
});

test.describe('Standalone / Characters roster', () => {
  test.skip(process.platform === 'win32', 'PTY spawn of the .cmd mock shim is untested on Windows');
  test.use({ standaloneOptions: { mockClaude: true } });

  test('Agents opens the roster beside the + button: a click launches as that character, the pencil edits it @area:standalone', async ({
    page,
    standalone,
  }) => {
    await arrangeNextClaudeInvocation(
      standalone.tmpHome,
      claudeScenario('desktop roster launch').holdOpenFor(60_000).build(),
    );

    // The toolbar: + (New agent) with the Agents arrow beside it, then
    // Layout; Settings lives at the foot of the conversation sidebar.
    const toolbar = page.getByRole('button', { name: 'New agent' }).locator('xpath=../../..');
    await expect(toolbar.getByRole('button')).toHaveText(['', '', 'Layout']);
    await expect(
      page.getByTestId('conversation-sidebar').getByRole('button', { name: 'Settings' }),
    ).toBeVisible();

    // Roster opens the roster, not the Characters view, starting with + New.
    const characters = page.getByRole('button', { name: 'Roster', exact: true });
    await characters.click();
    const roster = page.getByTestId('character-picker');
    await expect(roster).toBeVisible();
    await expect(page.locator('.chv-root')).toHaveCount(0);
    await expect(roster.getByRole('button', { name: '+ New' })).toBeVisible();

    // A second click closes it; a third reopens it.
    await characters.click();
    await expect(roster).toHaveCount(0);
    await characters.click();

    // A click picks the character and opens the + button's drawer for it…
    const picked = roster.getByRole('button', { name: /^Launch as / }).nth(3);
    const name = ((await picked.getAttribute('aria-label')) ?? '').replace('Launch as ', '');
    await picked.click();
    await expect(roster).toHaveCount(0);
    const drawer = getLaunchDrawer(page);
    await expect(drawer).toContainText(`Launch ${name} in`);

    // …and the agent launched there wears exactly that character.
    await drawer
      .getByRole('button', { name: path.basename(standalone.workspaceDir), exact: true })
      .click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window.__pixelAgentsTestHooks?.getCharacters?.() ?? [])
            .filter((ch) => ch.id > 0 && !ch.isGreeter)
            .map(({ palette, repeat }) => ({ palette, repeat })),
        ),
      )
      .toEqual([{ palette: 3, repeat: 0 }]);

    // The roster now lists the last-used character first, the rest in cast
    // order: 3, 0, 1, 2, …
    await page.getByRole('button', { name: 'Roster', exact: true }).click();
    await expect(roster.getByRole('button', { name: /^Launch as / }).first()).toHaveAttribute(
      'aria-label',
      `Launch as ${name}`,
    );
    await page.getByRole('button', { name: 'Roster', exact: true }).click();

    // The pencil on a hovered card opens the view on that character (the
    // third card: character 1).
    await editCharacter(page, 2);
    await expect(page.locator('.chv-panel')).toBeVisible();
    await expect(page.getByTestId('character-picker')).toHaveCount(0);
    await expect(page.locator('.chv-card').nth(1)).toHaveAttribute('aria-current', 'true');
  });
});

test.describe('Standalone / Characters roster in a narrow window', () => {
  test.skip(process.platform === 'win32', 'PTY spawn of the .cmd mock shim is untested on Windows');
  test.use({ standaloneOptions: { mockClaude: true, viewport: { width: 390, height: 844 } } });

  test('a narrow desktop window gets the phone strip but keeps its scrollbar @area:standalone', async ({
    page,
    standalone: _launched,
  }) => {
    // Phone layout (the + card), but a mouse: the strip still has a scrollbar.
    await expect(page.getByTitle('Launch agent', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Roster', exact: true }).click();
    const roster = page.getByTestId('character-picker');
    await expect(roster).toHaveAttribute('aria-hidden', 'false');
    // The first child is the strip of cards (the host and folder rows follow).
    await expect(roster.locator('> div').first()).toHaveCSS('scrollbar-width', 'thin');
  });
});

test.describe('Standalone / roles in the roster', () => {
  test.skip(process.platform === 'win32', 'PTY spawn of the .cmd mock shim is untested on Windows');
  test.use({
    standaloneOptions: {
      mockClaude: true,
      seedConfig: {
        agents: [
          { agent: 'mosy-orchestration:lead', name: 'Lead', character: 'Aura' },
          { agent: 'ghost', name: 'Ghost', character: 'nobody' },
        ],
      },
    },
  });

  test('a role card comes first, launches as that agent in its character, and its copy takes the original look when the original closes @area:standalone', async ({
    page,
    standalone,
  }) => {
    for (const name of ['role launch 1', 'role launch 2']) {
      await arrangeNextClaudeInvocation(
        standalone.tmpHome,
        claudeScenario(name).holdOpenFor(60_000).build(),
      );
    }
    const roster = page.getByTestId('character-picker');
    const folder = path.basename(standalone.workspaceDir);
    /** `ask`: no folder marked yet, so the drawer asks where. */
    const launchLead = async (ask: boolean) => {
      await page.getByRole('button', { name: 'Roster', exact: true }).click();
      // The role whose character is in the cast comes first; the one whose
      // character is not is left out.
      await expect(roster.getByTestId('roster-role')).toHaveCount(1);
      await expect(roster.getByRole('button').first()).toHaveAccessibleName('Launch Lead');
      // After a first launch its folder is marked (MOS-1057).
      await expect(
        page.getByTestId('launch-directory-picker').getByRole('button', { name: folder }),
      ).toHaveAttribute('aria-pressed', ask ? 'false' : 'true');
      await roster.getByRole('button', { name: 'Launch Lead', exact: true }).click();
      if (!ask) return;
      const drawer = getLaunchDrawer(page);
      await expect(drawer).toContainText('Launch Lead in');
      await drawer.getByRole('button', { name: folder, exact: true }).click();
    };

    await launchLead(true);
    const looks = () =>
      page.evaluate(() =>
        (window.__pixelAgentsTestHooks?.getCharacters?.() ?? [])
          .filter((ch) => ch.id > 0 && !ch.isGreeter)
          .map(({ palette, repeat }) => ({ palette, repeat })),
      );
    // Aura is the fourth character of the default cast.
    await expect.poll(looks).toEqual([{ palette: 3, repeat: 0 }]);
    const invocations = path.join(standalone.tmpHome, '.claude-mock', 'invocations.log');
    await expect
      .poll(() => (fs.existsSync(invocations) ? fs.readFileSync(invocations, 'utf8') : ''))
      .toContain('--agent mosy-orchestration:lead');
    // The card names the role (the session's agent setting).
    await expect(page.locator('[data-testid="agent-card"]').first()).toContainText('Lead', {
      timeout: 15_000,
    });

    // A second one wears the same character, as its next copy. The folder
    // the first went to is marked now: it launches there without asking.
    await launchLead(false);
    await expect.poll(looks).toEqual([
      { palette: 3, repeat: 0 },
      { palette: 3, repeat: 1 },
    ]);

    // The original closes: the copy, now the only one of its role, wears the
    // character as designed (MOS-1059).
    await agentCard(page, 1).locator('button[title="Close agent"]').click();
    await expect(agentCard(page, 1)).toHaveCount(0);
    await expect.poll(looks).toEqual([{ palette: 3, repeat: 0 }]);
  });
});

test.describe('Standalone / the default role', () => {
  test.skip(process.platform === 'win32', 'PTY spawn of the .cmd mock shim is untested on Windows');
  test.use({
    standaloneOptions: {
      mockClaude: true,
      seedConfig: {
        agents: [
          { name: 'Desarrollo', character: 'Tidy', default: true },
          { agent: 'mosy-orchestration:lead', name: 'Lead', character: 'Aura' },
        ],
      },
    },
  });

  test('the roster offers only the role cards, and a session with no agent wears the default role as a copy @area:standalone', async ({
    page,
    standalone,
  }) => {
    for (const name of ['default role 1', 'default role 2']) {
      await arrangeNextClaudeInvocation(
        standalone.tmpHome,
        claudeScenario(name).holdOpenFor(60_000).build(),
      );
    }
    const folder = path.basename(standalone.workspaceDir);
    const looks = () =>
      page.evaluate(() =>
        (window.__pixelAgentsTestHooks?.getCharacters?.() ?? [])
          .filter((ch) => ch.id > 0 && !ch.isGreeter)
          .map(({ palette, repeat }) => ({ palette, repeat })),
      );

    // Only the two role cards: no loose characters and no + New (MOS-1053).
    await page.getByRole('button', { name: 'Roster', exact: true }).click();
    const roster = page.getByTestId('character-picker');
    await expect(roster.getByTestId('roster-role')).toHaveCount(2);
    await expect(roster.getByRole('button', { name: /^Launch as / })).toHaveCount(0);
    await expect(roster.getByRole('button', { name: '+ New' })).toHaveCount(0);
    const development = roster.getByRole('button', { name: 'Launch Desarrollo', exact: true });
    await expect(development).toHaveAttribute('data-default', 'true');
    await expect(development).toHaveAttribute('title', 'Desarrollo · claude');

    // Its card launches a plain session wearing its character (Tidy, the fifth).
    await development.click();
    const drawer = getLaunchDrawer(page);
    await expect(drawer).toContainText('Launch Desarrollo in');
    await drawer.getByRole('button', { name: folder, exact: true }).click();
    await expect.poll(looks).toEqual([{ palette: 4, repeat: 0 }]);
    const invocations = path.join(standalone.tmpHome, '.claude-mock', 'invocations.log');
    await expect
      .poll(() => (fs.existsSync(invocations) ? fs.readFileSync(invocations, 'utf8') : ''))
      .not.toBe('');
    expect(fs.readFileSync(invocations, 'utf8')).not.toContain('--agent');

    // A plain + launch (no pick) wears it too, as its next copy.
    const plain = await openLaunchDrawer(page);
    await plain.getByRole('button', { name: folder, exact: true }).click();
    await expect.poll(looks).toEqual([
      { palette: 4, repeat: 0 },
      { palette: 4, repeat: 1 },
    ]);
  });
});
