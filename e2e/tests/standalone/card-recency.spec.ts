import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '../../fixtures/standalone';
import { preToolUseBash, sendHookEvent, sessionStartStartup, stop } from '../../helpers/hooks';
import { expectOverlayCount } from '../../helpers/office';
import { setSettings } from '../../helpers/webview';

/**
 * An idle agent card's status dot fades as the user's last prompt to it
 * ages (eighths, never below 25 %), any other status keeps it full, and its
 * "Idle" carries the age of the agent's last activity. Both times come from the transcript,
 * seeded on disk as the CLI would leave it; the test only observes.
 */

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MIN = 60_000;

function projectDirOf(home: string, workspaceDir: string): string {
  const dir = path.join(
    home,
    '.claude',
    'projects',
    fs.realpathSync(workspaceDir).replace(/[^a-zA-Z0-9-]/g, '-'),
  );
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** A finished conversation: the user's prompt, then the agent's answer. */
function seedConversation(
  projectDir: string,
  n: number,
  promptAgoMs: number,
  answerAgoMs: number,
): string {
  const file = path.join(projectDir, `${uuid(n)}.jsonl`);
  const at = (ago: number) => new Date(Date.now() - ago).toISOString();
  fs.writeFileSync(
    file,
    [
      {
        type: 'user',
        sessionId: uuid(n),
        message: { role: 'user', content: 'please review the docs' },
        timestamp: at(promptAgoMs),
      },
      {
        type: 'assistant',
        sessionId: uuid(n),
        message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
        timestamp: at(answerAgoMs),
      },
      { type: 'ai-title', aiTitle: `Session ${n}`, sessionId: uuid(n) },
    ]
      .map((r) => JSON.stringify(r) + '\n')
      .join(''),
  );
  return file;
}

test.describe('Standalone / card recency', () => {
  test.skip(process.platform === 'win32', 'PTY spawn of the .cmd mock shim is untested on Windows');

  test("an idle card's dot fades by how recently the user spoke to it, and says how long it has been idle @area:standalone", async ({
    page,
    standalone,
  }) => {
    await setSettings(page, { alwaysShowLabels: true, watchAllSessions: true });
    const projectDir = projectDirOf(standalone.tmpHome, standalone.workspaceDir);
    // Prompted an hour ago, answered 25 minutes ago.
    const recent = seedConversation(projectDir, 1, 60 * MIN, 25 * MIN);
    // Prompted three days ago, answered two days ago.
    const old = seedConversation(projectDir, 2, 3 * 24 * 60 * MIN, 2 * 24 * 60 * MIN);

    for (const [n, file] of [
      [1, recent],
      [2, old],
    ] as const) {
      await sendHookEvent(
        standalone.hookServerConfig,
        sessionStartStartup(uuid(n), standalone.workspaceDir, file),
      );
    }
    await expectOverlayCount(page, 2);

    const card = (title: string) =>
      page.getByTestId('agent-card').filter({ has: page.getByText(title, { exact: true }) });

    const dot = (title: string) => card(title).getByTestId('card-status-dot');

    // An adopted session reads as working for a moment; wait for both to idle.
    for (const title of ['Session 1', 'Session 2']) {
      await expect(dot(title)).toHaveAttribute('data-status', 'idle', { timeout: 15_000 });
    }

    // An hour: 60 %, five eighths. No ring round the mug shot.
    await expect(dot('Session 1')).toHaveCSS('opacity', '0.625');
    await expect(card('Session 1')).toHaveAttribute('aria-label', /Idle · 25m$/);
    await expect(page.getByTestId('card-recency')).toHaveCount(0);

    // Three days: down to the 25 % floor, still there; idle for two.
    await expect(dot('Session 2')).toHaveCSS('opacity', '0.25');
    await expect(card('Session 2')).toHaveAttribute('aria-label', /Idle · 2d$/);

    // Working: the dot is full, however old the last prompt.
    await sendHookEvent(standalone.hookServerConfig, preToolUseBash(uuid(2), 'ls'));
    await expect(dot('Session 2')).toHaveAttribute('data-status', 'working');
    await expect(dot('Session 2')).toHaveCSS('opacity', '1');

    // The turn ends for the user: the pending ring pulses as before, and the
    // idle dot is back at the prompt's age.
    await sendHookEvent(standalone.hookServerConfig, stop(uuid(2)));
    await expect(card('Session 2').getByTestId('card-pending-ack')).toBeVisible();
    await expect(dot('Session 2')).toHaveAttribute('data-status', 'idle');
    await expect(dot('Session 2')).toHaveCSS('opacity', '0.25');
  });
});
