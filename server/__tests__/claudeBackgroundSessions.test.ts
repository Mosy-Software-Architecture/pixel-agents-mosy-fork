import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LiveCliSession } from '../../core/src/provider.js';
import {
  backgroundedId,
  backgroundStartArgs,
  type ClaudeCliRunner,
  createAgentsList,
  parseAgentsList,
  startBackgroundSession,
  stopBackgroundSession,
} from '../src/providers/hook/claude/backgroundSessions.js';
import {
  claudeProvider,
  disableClaudeAgentsList,
  enableClaudeAgentsList,
} from '../src/providers/hook/claude/claude.js';

/**
 * Claude Code's background sessions (`claude --bg`): `claude agents --json`
 * as a second, cached source of live sessions, and starting one for + Agent.
 * The answers below are the shapes Claude Code 2.1.316 printed in a throwaway
 * HOME (see _spikes/oficina-agentes/mos-932-survival.md in the workspace).
 */

const AGENTS_JSON = JSON.stringify([
  {
    pid: 25621,
    id: '095e9c03',
    cwd: '/work',
    kind: 'background',
    startedAt: 1794581066110,
    sessionId: '095e9c03-6c3c-4f90-899f-914b0b082e7b',
    name: 'surv1',
    status: 'idle',
    state: 'blocked',
  },
  // A job whose worker is not running: no pid, no status.
  {
    id: '7fdcf719',
    cwd: '/work',
    kind: 'background',
    sessionId: '7fdcf719-fd04-418f-b911-6a99f154c1e5',
    name: '7fdcf719',
    state: 'working',
  },
  {
    pid: 63707,
    kind: 'interactive',
    sessionId: '3e5330b9-ced5-4d05-b237-9b80349a85be',
    status: 'busy',
  },
  { kind: 'background', sessionId: 'no-short-id' },
  'junk',
]);

describe('claude agents --json', () => {
  it('reads background sessions with their short id and state, and interactive ones', () => {
    expect(parseAgentsList(AGENTS_JSON)).toEqual([
      {
        sessionId: '095e9c03-6c3c-4f90-899f-914b0b082e7b',
        pid: 25621,
        name: 'surv1',
        status: 'idle',
        kind: 'background',
        backgroundId: '095e9c03',
        state: 'blocked',
        cwd: '/work',
        startedAt: 1794581066110,
      },
      {
        sessionId: '7fdcf719-fd04-418f-b911-6a99f154c1e5',
        name: '7fdcf719',
        kind: 'background',
        backgroundId: '7fdcf719',
        state: 'working',
        cwd: '/work',
      },
      { sessionId: '3e5330b9-ced5-4d05-b237-9b80349a85be', pid: 63707, status: 'busy' },
    ]);
  });

  it('reads anything else as no sessions', () => {
    expect(parseAgentsList('error: unknown command agents')).toEqual([]);
    expect(parseAgentsList('{"a":1}')).toEqual([]);
  });
});

describe('the cached list', () => {
  const one: LiveCliSession[] = [{ sessionId: 's', kind: 'background', backgroundId: 's0000000' }];

  it('answers at once from the last answer and asks again in the background when it is old', async () => {
    let now = 0;
    let asks = 0;
    const list = createAgentsList(
      async () => {
        asks++;
        return one;
      },
      { maxAgeMs: 1_000, now: () => now },
    );

    expect(list.current()).toEqual([]); // nothing yet; an ask starts
    expect(asks).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(list.current()).toEqual(one);
    expect(asks).toBe(1); // fresh: no new ask
    now = 1_000;
    list.current();
    expect(asks).toBe(2);
  });

  it('joins an ask in flight and says whether the answer changed', async () => {
    let asks = 0;
    const list = createAgentsList(async () => {
      asks++;
      return one;
    });
    const [first, second] = await Promise.all([list.refresh(), list.refresh()]);
    expect(asks).toBe(1);
    expect([first, second]).toEqual([true, true]);
    expect(await list.refresh()).toBe(false);
  });

  it('keeps the last answer when an ask fails, and waits longer before the next', async () => {
    let now = 0;
    let fail = false;
    let asks = 0;
    const list = createAgentsList(
      async () => {
        asks++;
        if (fail) throw new Error('timed out');
        return one;
      },
      { maxAgeMs: 1_000, retryMs: 60_000, now: () => now },
    );
    await list.refresh();
    fail = true;
    now = 1_000;
    expect(await list.refresh()).toBe(false);
    expect(list.current()).toEqual(one);
    now = 30_000;
    list.current();
    expect(asks).toBe(2);
  });
});

describe('starting a background session (+ Agent)', () => {
  const sessionId = '7fdcf719-fd04-418f-b911-6a99f154c1e5';
  const listed: LiveCliSession = { sessionId, kind: 'background', backgroundId: '7fdcf719' };
  const answer =
    'backgrounded · 7fdcf719 (idle — send a prompt to start)\n  claude attach 7fdcf719    open in this terminal\n';

  it('finds the short id in what claude --bg prints', () => {
    expect(backgroundedId(answer)).toBe('7fdcf719');
    expect(backgroundedId('backgrounded · 095e9c03 · surv1')).toBe('095e9c03');
    expect(backgroundedId('nothing here')).toBeUndefined();
  });

  it('runs claude --bg in the Directory and finds the full id, asking again while it is not listed', async () => {
    const calls: Array<{ args: readonly string[]; cwd?: string }> = [];
    const run: ClaudeCliRunner = async (args, opts) => {
      calls.push({ args, cwd: opts.cwd });
      return answer;
    };
    let lookups = 0;
    const started = await startBackgroundSession(
      '/work',
      { bypassPermissions: true, env: {} },
      {
        run,
        lookup: async () => (++lookups < 3 ? [] : [listed]),
        sleep: async () => {},
      },
    );

    expect(calls).toEqual([{ args: ['--bg', '--dangerously-skip-permissions'], cwd: '/work' }]);
    expect(lookups).toBe(3);
    expect(started).toEqual({ sessionId, backgroundId: '7fdcf719' });
  });

  it('gives up (the caller launches in a terminal) when the CLI refuses or never lists it', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const refusing: ClaudeCliRunner = () =>
      Promise.reject(
        Object.assign(new Error('exit 1'), {
          stderr: 'Workspace not trusted. Run `claude` in /work once and accept the trust prompt',
        }),
      );
    expect(
      await startBackgroundSession('/work', { env: {} }, { run: refusing, lookup: async () => [] }),
    ).toBeNull();
    expect(log.mock.calls[0]?.[0]).toContain('Workspace not trusted');

    expect(
      await startBackgroundSession(
        '/work',
        { env: {} },
        { run: async () => answer, lookup: async () => [], sleep: async () => {} },
      ),
    ).toBeNull();
    expect(warn.mock.calls[0]?.[0]).toContain('claude attach 7fdcf719');
    log.mockRestore();
    warn.mockRestore();
  });
});

describe('stopping a background session (the card skull)', () => {
  it('runs claude stop <short id>, with a timeout and without the session markers', async () => {
    const calls: Array<{
      args: readonly string[];
      timeoutMs: number;
      env: Record<string, string>;
    }> = [];
    const previous = process.env.CLAUDE_CODE_SESSION_ID;
    process.env.CLAUDE_CODE_SESSION_ID = 'the-server-runs-inside-a-session';
    try {
      await stopBackgroundSession('7fdcf719', async (args, opts) => {
        calls.push({ args, timeoutMs: opts.timeoutMs, env: opts.env });
        return '';
      });
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
      else process.env.CLAUDE_CODE_SESSION_ID = previous;
    }
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(['stop', '7fdcf719']);
    expect(calls[0].timeoutMs).toBeGreaterThan(0);
    expect(calls[0].env.CLAUDE_CODE_SESSION_ID).toBeUndefined();
  });

  it("rejects with the CLI's own words when it refuses", async () => {
    // What Claude Code 2.1.316 prints (stderr, exit 1) for an id it does not know.
    const refusing: ClaudeCliRunner = () =>
      Promise.reject(
        Object.assign(new Error('Command failed: claude stop deadbeef'), {
          stderr: "No job matching 'deadbeef'. Run 'claude agents' to list running sessions.\n",
        }),
      );
    await expect(stopBackgroundSession('deadbeef', refusing)).rejects.toThrow(
      "No job matching 'deadbeef'",
    );
    // No stderr (a timeout, no CLI at all): the error itself.
    await expect(
      stopBackgroundSession('deadbeef', () => Promise.reject(new Error('spawn claude ENOENT'))),
    ).rejects.toThrow('spawn claude ENOENT');
  });

  it('never runs the CLI on an id it could read as a flag', async () => {
    const run = vi.fn<ClaudeCliRunner>(async () => '');
    await expect(stopBackgroundSession('--all', run)).rejects.toThrow(
      'Not a background session id',
    );
    await expect(stopBackgroundSession('', run)).rejects.toThrow('Not a background session id');
    expect(run).not.toHaveBeenCalled();
  });
});

describe('the Claude provider', () => {
  afterEach(() => disableClaudeAgentsList());

  it('attaches to a background session instead of resuming it', () => {
    expect(claudeProvider.buildLaunchCommand!('id', '/work', { attach: '7fdcf719' })).toEqual({
      command: 'claude',
      args: ['attach', '7fdcf719'],
      env: { PWD: '/work' },
      wheelReports: true,
    });
  });

  it('says every way it runs Claude Code scrolls by wheel reports (CLAUDE_CODE_DISABLE_MOUSE)', () => {
    for (const opts of [{}, { resume: true }, { attach: '7fdcf719' }]) {
      expect(claudeProvider.buildLaunchCommand!('id', '/work', opts).wheelReports).toBe(true);
    }
  });

  it('asks the CLI only once turned on, and lists what it answers', async () => {
    expect(claudeProvider.startBackgroundSession!('/work', { env: {} })).toBeNull();
    const asked: Array<readonly string[]> = [];
    enableClaudeAgentsList(async (args) => {
      asked.push(args);
      return AGENTS_JSON;
    });
    expect(await claudeProvider.refreshLiveSessions!()).toBe(true);
    expect(asked).toEqual([['agents', '--json']]);
    expect(
      claudeProvider.liveSessions!()
        .filter((s) => s.kind === 'background')
        .map((s) => s.backgroundId),
    ).toEqual(['095e9c03', '7fdcf719']);
  });

  it('stops a background session through the same runner', async () => {
    const asked: Array<readonly string[]> = [];
    enableClaudeAgentsList(async (args) => {
      asked.push(args);
      return '[]';
    });
    await claudeProvider.stopBackgroundSession!('095e9c03');
    expect(asked).toEqual([['stop', '095e9c03']]);
  });
});

describe('claude --bg arguments', () => {
  const sid = '4045caed-31ec-42fe-98e3-feb9ea85d005';

  it('starts a new session with the bypass flag when the office bypasses permissions', () => {
    expect(backgroundStartArgs({})).toEqual(['--bg']);
    expect(backgroundStartArgs({ bypassPermissions: true })).toEqual([
      '--bg',
      '--dangerously-skip-permissions',
    ]);
  });

  it('starts a new session as a role with `--agent <name>`, never on a resume', () => {
    expect(backgroundStartArgs({ agent: 'mosy-orchestration:lead' })).toEqual([
      '--bg',
      '--agent',
      'mosy-orchestration:lead',
    ]);
    expect(backgroundStartArgs({ resume: sid, agent: 'lead' })).toEqual(['--bg', '--resume', sid]);
    expect(() => backgroundStartArgs({ agent: '--dangerously-skip-permissions' })).toThrow();
    expect(claudeProvider.buildLaunchCommand!(sid, '/w', { agent: 'lead' }).args.slice(-2)).toEqual(
      ['--agent', 'lead'],
    );
    expect(
      claudeProvider.buildLaunchCommand!(sid, '/w', { agent: 'lead', resume: true }).args,
    ).not.toContain('--agent');
  });

  it('hands a new session the Pixel Office MCP last, never on a resume (MOS-1301)', () => {
    expect(backgroundStartArgs({ agent: 'platform', mcpConfig: '/h/mcp/1.json' })).toEqual([
      '--bg',
      '--agent',
      'platform',
      '--mcp-config',
      '/h/mcp/1.json',
    ]);
    expect(backgroundStartArgs({ resume: sid, mcpConfig: '/h/mcp/1.json' })).toEqual([
      '--bg',
      '--resume',
      sid,
    ]);
  });

  it('names a new session with `--name <name>`, never on a resume (MOS-1103)', () => {
    expect(backgroundStartArgs({ agent: 'platform', name: 'platform' })).toEqual([
      '--bg',
      '--agent',
      'platform',
      '--name',
      'platform',
    ]);
    expect(backgroundStartArgs({ resume: sid, name: 'platform' })).toEqual([
      '--bg',
      '--resume',
      sid,
    ]);
    expect(() => backgroundStartArgs({ name: '--dangerously-skip-permissions' })).toThrow();
    expect(() => backgroundStartArgs({ name: ' ' })).toThrow();
    expect(
      claudeProvider.buildLaunchCommand!(sid, '/w', {
        agent: 'platform',
        name: 'platform-2',
      }).args.slice(-4),
    ).toEqual(['--agent', 'platform', '--name', 'platform-2']);
    expect(
      claudeProvider.buildLaunchCommand!(sid, '/w', { name: 'platform', resume: true }).args,
    ).not.toContain('--name');
  });

  it('resumes with `--bg --resume <id>` and never a flag (any flag starts a copy)', () => {
    expect(backgroundStartArgs({ resume: sid, bypassPermissions: true })).toEqual([
      '--bg',
      '--resume',
      sid,
    ]);
  });

  it('refuses a resume id that is not a session id', () => {
    expect(() => backgroundStartArgs({ resume: '--help' })).toThrow();
  });

  it('a resume runs the CLI with those arguments and finds the same session', async () => {
    const calls: string[][] = [];
    const run: ClaudeCliRunner = (args) => {
      calls.push([...args]);
      return Promise.resolve('backgrounded · 4045caed (idle — send a prompt to start)\n');
    };
    const started = await startBackgroundSession(
      '/work',
      { env: {}, resume: sid, bypassPermissions: true },
      {
        run,
        lookup: () =>
          Promise.resolve([{ sessionId: sid, kind: 'background', backgroundId: '4045caed' }]),
        sleep: () => Promise.resolve(),
      },
    );
    expect(calls).toEqual([['--bg', '--resume', sid]]);
    expect(started).toEqual({ sessionId: sid, backgroundId: '4045caed' });
  });
});
