import { useCallback } from 'react';

import { openRemoteConversation, resumeConversation } from '../conversations/useConversations.js';
import { transport } from '../transport/index.js';
import type { WorktreeChoices } from '../worktrees/useNewWorktree.js';
import { markLaunchDirectory, remoteHostOf } from './launchHosts.js';
import type { Directory } from './useExtensionMessages.js';

/**
 * Launching an agent, resuming a conversation and opening a remote host's
 * session, from either shell. Each
 * tell the terminal drawer first (`expectLaunch`), so the agent's terminal
 * opens focused once the server announces it.
 */
export function useLaunchActions(expectLaunch: () => void) {
  // palette: the character picked from the roster (absent = the Directory's
  // default characters, else a random pick, server-side). worktree: into a new
  // Worktree of the Directory's repo, named and based as the new-worktree
  // modal chose (a failed create answers worktreeRejected and opens no
  // terminal, so the launch latch just times out).
  const launch = useCallback(
    (directory: Directory, palette?: number, agent?: string, worktree?: WorktreeChoices) => {
      expectLaunch();
      // A remote host's folder (the roster's host picker): the session starts
      // on that host.
      const host = remoteHostOf(directory);
      // The last folder used on that machine: the roster's folder row marks
      // it, and the next pick launches there without asking (MOS-1057).
      markLaunchDirectory(host ?? null, directory.path);
      transport.send(
        host !== undefined
          ? {
              type: 'launchRemoteAgent',
              host,
              directoryPath: directory.path,
              ...(palette !== undefined ? { palette } : {}),
              ...(agent !== undefined ? { agent } : {}),
            }
          : {
              type: 'launchAgent',
              directoryPath: directory.path,
              palette,
              ...(agent !== undefined ? { agent } : {}),
              ...(worktree
                ? {
                    worktree: true,
                    worktreeName: worktree.name,
                    ...(worktree.from ? { worktreeFrom: worktree.from } : {}),
                  }
                : {}),
            },
      );
    },
    [expectLaunch],
  );
  const resume = useCallback(
    (sessionId: string, directoryPath: string) => {
      expectLaunch();
      resumeConversation(sessionId, directoryPath);
    },
    [expectLaunch],
  );
  const openRemote = useCallback(
    (host: string, sessionId: string) => {
      expectLaunch();
      openRemoteConversation(host, sessionId);
    },
    [expectLaunch],
  );
  return { launch, resume, openRemote };
}
