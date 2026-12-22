import { useEffect, useReducer, useRef, useSyncExternalStore } from 'react';

import { newProfile } from '../../../core/src/characters/profiles.js';
import type { StandingSession } from '../../../core/src/messages.js';
import { defaultRole } from '../../../core/src/roleAgents.js';
import { castStore, useCast } from '../characters/castStore.js';
import { characterLabel } from '../characters/profiles.js';
import { roleAgents, rosterRoles, subscribeRoleAgents } from '../characters/roleAgents.js';
import {
  requestStandingSessions,
  standingAgents,
  subscribeStandingSessions,
} from '../characters/standingSessions.js';
import type { RosterPick } from '../components/LaunchDrawer.js';
import { STANDING_SESSIONS_REFRESH_MS } from '../constants.js';
import { LAUNCH_MENUS_CLOSED, launchMenusReducer } from './launchMenus.js';
import type { Directory } from './useExtensionMessages.js';

interface RosterLaunchInputs {
  /** Whether agents can be launched here; when not, a pick edits instead. */
  canLaunch: boolean;
  /** Opens the Characters view (on the cast's current character). Absent
   *  hides the roster arrow, and takes an open roster with it. */
  onOpenCharacters?: () => void;
  /** Whether Escape closes the drawer (desktop yes; the phone's drawer has
   *  no Escape). Escape always closes the roster. */
  escapeClosesDrawer: boolean;
  /** The folder marked in the roster's folder row (MOS-1057): a pick
   *  launches there through `onLaunch` instead of asking in the drawer. */
  launchTarget?: Directory;
  onLaunch?: (directory: Directory, palette: number, agent?: string) => void;
  /** A standing role's card pressed while its session runs: open that
   *  session (App). Absent, a role card always launches. */
  onOpenStanding?: (session: StandingSession) => void;
}

/**
 * The launch button's menus, shared by the phone's card bar and the desktop
 * toolbar: its Directory drawer and, behind the roster arrow, the roster. At
 * most one is open. A pick closes the roster and opens the drawer, whose
 * launch then wears that character (`pick`, its profile id, kept through the drawer's
 * closing pop so its heading stays, and replaced or dropped when it next opens); the launch button always opens the plain drawer, dropping a pick.
 * Editing and `+ New` open the Characters view on that character.
 * A press outside the open menu closes it (the drawer's boundary is
 * `launchRef`, the shell's launch button wrapper; the roster's is the roster
 * and its arrow), and so does Escape (the drawer's only where
 * `escapeClosesDrawer`).
 */
export function useRosterLaunch({
  canLaunch,
  onOpenCharacters,
  escapeClosesDrawer,
  launchTarget,
  onLaunch,
  onOpenStanding,
}: RosterLaunchInputs) {
  const cast = useCast();
  const [{ menu, pick, agent }, dispatch] = useReducer(launchMenusReducer, LAUNCH_MENUS_CLOSED);
  const roles = useSyncExternalStore(subscribeRoleAgents, roleAgents);
  // A role pick names its role in the drawer's heading; one gone from the
  // list launches nothing (the server would refuse it).
  const pickedRole = agent === null ? undefined : roles.find((role) => role.agent === agent);
  // The pick is a profile id; its index is read from the cast as it is now,
  // so a save from another office that renumbers the cast keeps the character.
  const palette = pick === null ? -1 : cast.profiles.findIndex((p) => p.id === pick);
  // A plain pick of the default role's character is that role (MOS-1053): its
  // card launches a session with no agent, named after the role.
  const pickedDefault = agent === null && palette >= 0 ? defaultRole(roles) : undefined;
  const pickedName =
    pickedRole?.name ??
    (pickedDefault && rosterRoles([pickedDefault], cast.profiles).some((r) => r.palette === palette)
      ? pickedDefault.name
      : undefined);
  const pickGone = pick !== null && (palette < 0 || (agent !== null && !pickedRole));

  // The picked character was deleted: cancel the pick rather than launch another.
  useEffect(() => {
    if (pickGone) dispatch({ type: 'dropPick' });
  }, [pickGone]);
  const rosterRef = useRef<HTMLDivElement>(null);
  /** The roster arrow: its own press toggles, so it is not "outside". */
  const buttonRef = useRef<HTMLButtonElement>(null);
  /** The launch button and its drawer: a press outside closes the drawer. */
  const launchRef = useRef<HTMLDivElement>(null);

  // While the roster shows, ask which standing roles run (MOS-1088), so
  // their cards say so and open that session: once as it opens (the file
  // that makes a role standing may have been written since the page loaded),
  // then every STANDING_SESSIONS_REFRESH_MS while a role is standing.
  const standing = useSyncExternalStore(subscribeStandingSessions, standingAgents);
  const anyStanding = standing.length > 0;
  const anyRole = roles.length > 0;
  const rosterOpen = menu === 'roster';
  const asks = rosterOpen && anyRole && canLaunch && !!onOpenStanding;
  useEffect(() => {
    if (asks) requestStandingSessions();
  }, [asks]);
  useEffect(() => {
    if (!asks || !anyStanding) return;
    const timer = setInterval(requestStandingSessions, STANDING_SESSIONS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [asks, anyStanding]);

  // The arrow goes away (no Characters view to edit in); take the roster with it.
  useEffect(() => {
    if (!onOpenCharacters) dispatch({ type: 'close', which: 'roster' });
  }, [onOpenCharacters]);

  useEffect(() => {
    if (menu === 'none') return;
    const which = menu;
    const close = () => dispatch({ type: 'close', which });
    const outside = (target: EventTarget | null) =>
      menu === 'drawer'
        ? !!launchRef.current && !launchRef.current.contains(target as Node)
        : !(
            target instanceof Node &&
            (rosterRef.current?.contains(target) || buttonRef.current?.contains(target))
          );
    const handlePress = (e: PointerEvent) => {
      if (outside(e.target)) close();
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (menu === 'roster' || escapeClosesDrawer)) close();
    };
    document.addEventListener('pointerdown', handlePress);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('pointerdown', handlePress);
      document.removeEventListener('keydown', handleKey);
    };
  }, [menu, escapeClosesDrawer]);

  const closeRoster = () => dispatch({ type: 'close', which: 'roster' });
  const edit = (index: number) => {
    closeRoster();
    castStore.select(index);
    onOpenCharacters?.();
  };

  return {
    isDrawerOpen: menu === 'drawer',
    isRosterOpen: menu === 'roster',
    rosterRef,
    buttonRef,
    launchRef,
    /** The pick the drawer is asking a Directory for (or, while it pops
     *  shut, was asking), if any (LaunchDrawer's `pick`). */
    pendingPick:
      palette >= 0 && !pickGone
        ? ({
            palette,
            heading: `Launch ${pickedName ?? characterLabel(cast.profiles[palette], palette)} in`,
            ...(pickedRole?.agent ? { agent: pickedRole.agent } : {}),
          } satisfies RosterPick)
        : undefined,
    /** The launch button (and desktop's hover over it): open the plain
     *  drawer, dropping any pick. */
    openDrawer: () => dispatch({ type: 'openDrawer' }),
    /** Shut the drawer (a launch, `+ Directory`, the pencil, the pointer leaving). */
    closeDrawer: () => dispatch({ type: 'close', which: 'drawer' }),
    openRoster: () => dispatch({ type: 'openRoster' }),
    closeRoster,
    /** The phone's arrow: open the roster (shutting the drawer), or shut it. */
    toggleRoster: () => dispatch({ type: 'toggleRoster' }),
    pick: (index: number) => {
      // Nowhere to launch: the pick can only mean editing it.
      if (!canLaunch) {
        edit(index);
        return;
      }
      // A marked folder: launch there now, nothing to ask.
      if (launchTarget && onLaunch) {
        closeRoster();
        onLaunch(launchTarget, index);
        return;
      }
      // The launch it leads to moves it to the front of every office's
      // roster (the server records it).
      const id = cast.profiles[index]?.id;
      if (id !== undefined) dispatch({ type: 'pick', id });
    },
    /** A role card: the drawer, asking where to launch that role (wearing
     *  `palette`, its character; no `roleAgent` for the default role, which
     *  launches a plain session). Nowhere to launch: edit its character. */
    pickRole: (palette: number, roleAgent?: string) => {
      if (!canLaunch) {
        edit(palette);
        return;
      }
      if (launchTarget && onLaunch) {
        closeRoster();
        onLaunch(launchTarget, palette, roleAgent);
        return;
      }
      const id = cast.profiles[palette]?.id;
      if (id !== undefined) dispatch({ type: 'pick', id, agent: roleAgent });
    },
    /** A standing role's card while its session runs: open that session
     *  (absent where a role card can only launch). */
    openStanding:
      canLaunch && onOpenStanding
        ? (session: StandingSession) => {
            closeRoster();
            onOpenStanding(session);
          }
        : undefined,
    edit,
    addNew: () => {
      closeRoster();
      // add() selects the new character, so the view opens on it.
      if (castStore.add([newProfile()])) onOpenCharacters?.();
    },
  };
}
