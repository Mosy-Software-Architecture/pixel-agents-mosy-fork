import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '../../fixtures/standalone';
import { sendHookEvent, sessionStartStartup } from '../../helpers/hooks';
import { expectOverlayCount } from '../../helpers/office';
import type { StandaloneSession } from '../../helpers/standalone';
import { getClaudeProjectDir } from '../../helpers/team';
import { setSettings } from '../../helpers/webview';

/** `claude -p` runs nobody named (a review, a plugin's test) are no agents;
 *  a named one is (MOS-1381). */

const UNNAMED = '00000000-0000-4000-8000-000000001381';
const NAMED = '00000000-0000-4000-8000-000000001382';
/** Longer than the external and global scans' interval, twice over. */
const TWO_SCANS_MS = 7_000;

function writeRun(standalone: StandaloneSession, sessionId: string, name?: string): string {
  const cwd = path.join(standalone.tmpHome, 'tmp-run');
  const dir = getClaudeProjectDir(standalone.tmpHome, cwd);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sessionId}.jsonl`);
  const records = [
    ...(name ? [{ type: 'custom-title', customTitle: name, sessionId }] : []),
    {
      type: 'user',
      entrypoint: 'sdk-cli',
      sessionId,
      cwd,
      message: { role: 'user', content: `review ${'x'.repeat(8 * 1024)}` },
    },
  ];
  fs.writeFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return file;
}

test.describe('Standalone / unnamed claude -p runs', () => {
  test('hooks adopt a named run and leave an unnamed one out @area:standalone', async ({
    page,
    standalone,
  }) => {
    await setSettings(page, { labelsAtRest: true, watchAllSessions: true });
    const run = async (sessionId: string, name?: string) => {
      const file = writeRun(standalone, sessionId, name);
      await sendHookEvent(
        standalone.hookServerConfig,
        sessionStartStartup(sessionId, path.join(standalone.tmpHome, 'tmp-run'), file),
      );
      await sendHookEvent(standalone.hookServerConfig, {
        session_id: sessionId,
        hook_event_name: 'PreToolUse',
        tool_name: 'Read',
        tool_input: { file_path: '/a.ts' },
      });
    };
    await run(UNNAMED);
    await page.waitForTimeout(500);
    await expectOverlayCount(page, 0);
    await run(NAMED, 'prueba');
    await expectOverlayCount(page, 1);
  });

  test('the transcript watcher adopts a named run and leaves an unnamed one out @area:standalone', async ({
    page,
    standalone,
  }) => {
    await setSettings(page, { labelsAtRest: true, watchAllSessions: true });
    writeRun(standalone, UNNAMED);
    await page.waitForTimeout(TWO_SCANS_MS);
    await expectOverlayCount(page, 0);
    writeRun(standalone, NAMED, 'prueba');
    await expectOverlayCount(page, 1);
    await expect(page.getByTestId('agent-card')).toHaveCount(1);
  });
});
