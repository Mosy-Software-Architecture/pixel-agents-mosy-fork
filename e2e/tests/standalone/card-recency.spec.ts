import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '../../fixtures/standalone';
import { sendHookEvent, sessionStartStartup, stop } from '../../helpers/hooks';
import { expectOverlayCount } from '../../helpers/office';
import { setSettings } from '../../helpers/webview';

/**
 * Each agent card rings its mug shot, still, as strongly as the user's last
 * prompt to it is recent (eighths, none past 48 h), and its "Idle" carries
 * the age of the agent's last activity. Both times come from the transcript,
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

  test('a card rings by how recently the user spoke to it, and says how long it has been idle @area:standalone', async ({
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

    // An hour: 60 %, five eighths.
    const ring = card('Session 1').getByTestId('card-recency');
    await expect(ring).toHaveAttribute('data-recency-level', '5');
    await expect(card('Session 1')).toHaveAttribute('aria-label', /Idle · 25m$/);

    // Three days: no ring; idle for two.
    await expect(card('Session 2').getByTestId('card-recency')).toHaveCount(0);
    await expect(card('Session 2')).toHaveAttribute('aria-label', /Idle · 2d$/);

    // A turn ends for the user: the pending ring pulses instead.
    await sendHookEvent(standalone.hookServerConfig, stop(uuid(1)));
    await expect(card('Session 1').getByTestId('card-pending-ack')).toBeVisible();
    await expect(ring).toHaveCount(0);
  });
});
