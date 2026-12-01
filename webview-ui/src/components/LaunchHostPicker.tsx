import { useSyncExternalStore } from 'react';

import {
  chooseLaunchHost,
  chosenLaunchHost,
  launchHosts,
  subscribeLaunchHosts,
} from '../hooks/launchHosts.js';
import { PixelIcon } from './ui/PixelIcon.js';

/**
 * Where the + launches, under the roster's characters (MOS-1043): this
 * machine (the laptop) and each remote host the server offers (the house).
 * The chosen one is pressed; the launch drawer then lists its folders. Not
 * drawn when no remote host can be launched into.
 */
export function LaunchHostPicker({ className = '' }: { className?: string }) {
  const hosts = useSyncExternalStore(subscribeLaunchHosts, launchHosts);
  const chosen = useSyncExternalStore(subscribeLaunchHosts, chosenLaunchHost);
  if (hosts.length === 0) return null;
  const options = [
    { name: null, label: 'This machine', icon: 'laptop' as const },
    ...hosts.map((host) => ({ name: host.name, label: host.name, icon: 'remote' as const })),
  ];
  return (
    <div
      role="group"
      aria-label="Launch on"
      data-testid="launch-host-picker"
      className={`flex items-center gap-6 ${className}`}
    >
      {options.map((option) => {
        const pressed = option.name === chosen;
        return (
          <button
            key={option.name ?? ''}
            type="button"
            aria-pressed={pressed}
            title={option.name ? `Launch on ${option.name}` : 'Launch on this machine'}
            data-host={option.name ?? ''}
            onClick={() => chooseLaunchHost(option.name)}
            className={`flex items-center gap-4 px-8 py-2 border-2 rounded-none cursor-pointer text-sm leading-none ${
              pressed
                ? 'border-accent bg-accent text-white'
                : 'border-border bg-bg text-text-muted hover:text-text'
            }`}
          >
            <PixelIcon name={option.icon} />
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
