import { markLaunchDirectory } from '../hooks/launchHosts.js';
import type { Directory } from '../hooks/useExtensionMessages.js';
import { useLaunchTarget } from '../hooks/useLaunchTarget.js';
import { PixelIcon } from './ui/PixelIcon.js';

/**
 * The chosen machine's folders, under the host picker in the roster
 * (MOS-1057): one button per Directory, the last one used marked (remembered
 * per machine and per browser, like the machine). With one marked, a roster
 * pick launches there without opening the drawer; pressing another moves the
 * mark, pressing the marked one takes it off (the drawer asks again). Not
 * drawn while the machine has no Directories.
 */
export function LaunchDirectoryPicker({
  directories,
  className = '',
}: {
  /** This machine's Directories, as the launch drawer gets them. */
  directories: Directory[];
  className?: string;
}) {
  const { host, rows, marked } = useLaunchTarget(directories);
  if (rows.length === 0) return null;
  return (
    <div
      role="group"
      aria-label="Launch in"
      data-testid="launch-directory-picker"
      className={`flex flex-wrap items-center gap-6 ${className}`}
    >
      {rows.map((directory) => {
        const pressed = directory.path === marked?.path;
        return (
          <button
            key={directory.path}
            type="button"
            aria-pressed={pressed}
            title={
              pressed
                ? `Characters launch in ${directory.path}. Press to ask each time`
                : `Launch characters in ${directory.path}`
            }
            data-path={directory.path}
            onClick={() => markLaunchDirectory(host, pressed ? null : directory.path)}
            className={`flex items-center gap-4 px-8 py-2 border-2 rounded-none cursor-pointer text-sm leading-none ${
              pressed
                ? 'border-accent bg-accent text-white'
                : 'border-border bg-bg text-text-muted hover:text-text'
            }`}
          >
            {pressed && <PixelIcon name="check" />}
            {directory.name}
          </button>
        );
      })}
    </div>
  );
}
