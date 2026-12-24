import type { RefObject, WheelEvent } from 'react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { CharacterProfile } from '../../../core/src/characterProfiles.js';
import { MAX_CHARACTER_PROFILES } from '../../../core/src/characterProfiles.js';
import type { CharacterRenderer } from '../../../core/src/characters/renderer.js';
import type { StandingSession } from '../../../core/src/messages.js';
import { useCast } from '../characters/castStore.js';
import { dressLabel, type DressTarget } from '../characters/dress.js';
import { characterLabel } from '../characters/profiles.js';
import { rosterOrder } from '../characters/recent.js';
import { roleAgents, rosterRoles, subscribeRoleAgents } from '../characters/roleAgents.js';
import {
  standingSessionOf,
  standingSessions,
  standingSessionText,
  subscribeStandingSessions,
} from '../characters/standingSessions.js';
import { SpriteCanvas } from '../characters/ui/SpriteCanvas.js';
import {
  CHARACTER_ANIM_MS,
  CHARACTER_PICKER_SPRITE_SCALE,
  CHARACTERS_ARM_MS,
} from '../constants.js';
import { useDevicePixelRatio } from '../hooks/useDevicePixelRatio.js';
import type { Directory } from '../hooks/useExtensionMessages.js';
import { useLongPress } from '../hooks/useLongPress.js';
import { dismissNotice, showNotice } from '../office/notices.js';
import { LaunchDirectoryPicker } from './LaunchDirectoryPicker.js';
import { LaunchHostPicker } from './LaunchHostPicker.js';
import { PixelIcon } from './ui/PixelIcon.js';

/** The sheet's walk cycle, as the Characters view's stage plays it. */
const WALK_FRAMES = [0, 1, 2, 1];

/** The walk frame to show: cycles while `walking`, back to standing when it stops. */
function useWalkFrame(walking: boolean): number {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!walking) return;
    const timer = setInterval(() => setStep((s) => s + 1), CHARACTER_ANIM_MS.walk);
    return () => {
      clearInterval(timer);
      setStep(0);
    };
  }, [walking]);
  return WALK_FRAMES[step % WALK_FRAMES.length];
}

/** The selected agent, which each card's Wear button dresses in its character. */
export interface RosterDress extends DressTarget {
  /** Dress the agent in character `palette` (setAgentCharacter). */
  onDress: (palette: number) => void;
}

interface CharacterRowProps {
  /** A tap or click: launch an agent wearing this character. */
  onPick: (index: number) => void;
  /** A role card's tap or click: launch that role (`agent`; none for the
   *  default role, MOS-1053) wearing its character (`palette`). Absent, the
   *  roster shows no role cards. */
  onPickRole?: (palette: number, agent?: string) => void;
  /** A standing role's card while its session runs (MOS-1088): open that
   *  session instead of launching. Absent, role cards always launch. */
  onOpenStanding?: (session: StandingSession) => void;
  /** A long press (touch) or the card's pencil (hover): edit this character. */
  onEdit: (index: number) => void;
  /** The leading `+ New` slot: add a character and edit it. */
  onNew: () => void;
  /** With an agent selected in the office: every card but the one it wears
   *  gets a Wear button that dresses it in that character (launching nothing).
   *  Absent, the roster is only for launching and editing. */
  dress?: RosterDress;
  /** Whether the row is showing; the recent order only updates while it shows
   *  (a row that stays mounted must not reshuffle under the closing slide). */
  isOpen?: boolean;
  className?: string;
  /** Draw a scrollbar both above and below the cards, kept in step (the
   *  desktop roster): `rowClassName` goes on the row of cards itself,
   *  `mirrorClassName` on the bar below (`className` styles the one above). */
  edgeScrollbars?: { rowClassName?: string; mirrorClassName?: string };
}

/**
 * The roster as a horizontal carousel: one card per character and, while the
 * roster has room, an empty `+ New` slot at the start. A pick launches as that
 * character (the caller then asks where); editing works like a Directory
 * row's — a long press on touch, a pencil revealed by hovering where hover
 * exists. The characters launched most recently come first, the same on every
 * office (the server keeps the list, recent.ts orders it). A vertical mouse
 * wheel scrolls it sideways.
 */
export function CharacterRow({
  onPick,
  onPickRole,
  onOpenStanding,
  onEdit,
  onNew,
  dress,
  isOpen = true,
  className = '',
  edgeScrollbars,
}: CharacterRowProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const overflows = useOverflowsX(scrollerRef, !!edgeScrollbars);
  const cast = useCast();
  const dpr = useDevicePixelRatio();
  const [recent, setRecent] = useState(cast.recent);
  useEffect(() => {
    if (isOpen) setRecent(cast.recent);
  }, [isOpen, cast.recent]);
  const wheel = (e: WheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
  };
  if (edgeScrollbars) {
    // The scroller is flipped upside down, which puts its own scrollbar on
    // top, and the row inside flipped back (with `scale`, not `transform`,
    // so the cards' own transform animations are left alone). Below it, a
    // second bar mirrors that one. Cards that fit get neither bar, nor the
    // room for one.
    return (
      <>
        <div
          ref={scrollerRef}
          className={`overflow-y-hidden overscroll-contain -scale-y-100 ${
            overflows ? `overflow-x-scroll ${className}` : 'overflow-x-hidden'
          }`}
          onWheel={wheel}
        >
          <div
            className={`flex items-stretch gap-6 w-max -scale-y-100 ${edgeScrollbars.rowClassName ?? ''}`}
          >
            <RosterCards
              recent={recent}
              dpr={dpr}
              onPick={onPick}
              onPickRole={onPickRole}
              onOpenStanding={onOpenStanding}
              onEdit={onEdit}
              onNew={onNew}
              dress={dress}
            />
          </div>
        </div>
        {overflows && (
          <MirrorScrollbar target={scrollerRef} className={edgeScrollbars.mirrorClassName ?? ''} />
        )}
      </>
    );
  }
  return (
    <div
      className={`flex items-stretch gap-6 overflow-x-auto overscroll-contain ${className}`}
      onWheel={wheel}
    >
      <RosterCards
        recent={recent}
        dpr={dpr}
        onPick={onPick}
        onPickRole={onPickRole}
        onOpenStanding={onOpenStanding}
        onEdit={onEdit}
        onNew={onNew}
        dress={dress}
      />
    </div>
  );
}

/** Whether the element's content is wider than it (watched while `active`). */
function useOverflowsX(ref: RefObject<HTMLDivElement | null>, active: boolean): boolean {
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    const measure = () => setOverflows(el.scrollWidth > el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [ref, active]);
  return overflows;
}

/**
 * A bare horizontal scrollbar that moves in step with `target`'s: an empty
 * scroller as wide as the target, holding a spacer as long as the target's
 * content. Each one's scroll sets the other's. Its caller gives it the
 * target's bar classes, with the target's bottom padding as top padding, so
 * the gap between bar and cards is the same on both sides.
 */
function MirrorScrollbar({
  target,
  className,
}: {
  target: RefObject<HTMLDivElement | null>;
  className: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [contentWidth, setContentWidth] = useState(0);

  useEffect(() => {
    const main = target.current;
    const mirror = ref.current;
    if (!main || !mirror) return;
    const measure = () => setContentWidth(main.scrollWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    if (main.firstElementChild) observer.observe(main.firstElementChild);
    const fromMain = () => {
      if (mirror.scrollLeft !== main.scrollLeft) mirror.scrollLeft = main.scrollLeft;
    };
    const fromMirror = () => {
      if (main.scrollLeft !== mirror.scrollLeft) main.scrollLeft = mirror.scrollLeft;
    };
    main.addEventListener('scroll', fromMain);
    mirror.addEventListener('scroll', fromMirror);
    return () => {
      observer.disconnect();
      main.removeEventListener('scroll', fromMain);
      mirror.removeEventListener('scroll', fromMirror);
    };
  }, [target]);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      className={`overflow-x-scroll overflow-y-hidden ${className}`}
    >
      <div style={{ width: contentWidth, height: 1 }} />
    </div>
  );
}

/** The role cards (config.json `agents`, whose character is in the cast),
 *  the default role's included. With any to show the roster is only them
 *  (MOS-1053): the other characters are edited in the Characters view.
 *  Without (no list, or a shell that launches no roles) it is the `+ New`
 *  slot while there is room, then every character, most recent first. */
function RosterCards({
  recent,
  dpr,
  onPick,
  onPickRole,
  onOpenStanding,
  onEdit,
  onNew,
  dress,
}: Pick<
  CharacterRowProps,
  'onPick' | 'onPickRole' | 'onOpenStanding' | 'onEdit' | 'onNew' | 'dress'
> & {
  recent: readonly number[];
  dpr: number;
}) {
  const cast = useCast();
  const roles = useSyncExternalStore(subscribeRoleAgents, roleAgents);
  const live = useSyncExternalStore(subscribeStandingSessions, standingSessions);
  const shownRoles = onPickRole ? rosterRoles(roles, cast.profiles) : [];
  if (onPickRole && shownRoles.length > 0) {
    return (
      <>
        {shownRoles.map(({ role, palette }) => (
          <RoleCard
            key={role.agent === undefined ? 'role-default' : `role:${role.agent}`}
            agent={role.agent}
            name={role.name}
            palette={palette}
            profile={cast.profiles[palette]}
            renderer={cast.renderer}
            dpr={dpr}
            onPick={onPickRole}
            live={
              onOpenStanding && role.agent !== undefined
                ? standingSessionOf(live, role.agent)
                : undefined
            }
            onOpenStanding={onOpenStanding}
            dress={dress && dress.wornPalette !== palette ? dress : undefined}
          />
        ))}
      </>
    );
  }
  return (
    <>
      {cast.profiles.length < MAX_CHARACTER_PROFILES && (
        <button
          type="button"
          onClick={onNew}
          title="Add a new character"
          className="shrink-0 w-56 flex flex-col items-center justify-center gap-2 py-4 bg-transparent border-2 border-dashed border-border rounded-none cursor-pointer text-sm text-text-muted hover:text-text active:text-text select-none"
        >
          <span className="text-2xl leading-none">+</span>
          New
        </button>
      )}
      {rosterOrder(cast.profiles.length, recent).map((index) => (
        <CharacterCard
          key={index}
          index={index}
          profile={cast.profiles[index]}
          renderer={cast.renderer}
          dpr={dpr}
          onPick={onPick}
          onEdit={onEdit}
          dress={dress && dress.wornPalette !== index ? dress : undefined}
        />
      ))}
    </>
  );
}

interface PhoneCharacterPickerProps extends Omit<CharacterRowProps, 'className'> {
  isOpen: boolean;
  /** The strip's root, for the caller's outside-press check. */
  containerRef: RefObject<HTMLDivElement | null>;
  /** This machine's Directories (the folder row under the host picker). */
  directories: Directory[];
}

/**
 * The phone's roster: the carousel across the whole screen, pinned to the
 * top edge of the card bar. Always mounted, so it can slide down as well as
 * up: the clip box sits on the bar's top border (mb-2: the bar's own border
 * stays visible) and the strip slides out of it, behind the bar. Closed, it
 * is inert and lets presses through to the office.
 */
export function PhoneCharacterPicker({
  isOpen,
  containerRef,
  directories,
  ...row
}: PhoneCharacterPickerProps) {
  return (
    <div
      className={`absolute left-0 right-0 bottom-full mb-2 z-20 overflow-hidden ${
        isOpen ? '' : 'pointer-events-none'
      }`}
    >
      <div
        ref={containerRef}
        data-testid="character-picker"
        aria-hidden={!isOpen}
        inert={!isOpen}
        className={`bg-bg border-t-2 border-border transition-transform duration-200 ease-out motion-reduce:transition-none ${
          isOpen ? 'translate-y-0' : 'translate-y-full'
        }`}
      >
        {/* The phone layout also serves narrow desktop windows, which keep a
            scrollbar; touch screens hide it. The cards fade in one after
            another as on desktop: the class comes back on every open, which
            restarts the animation of a strip that stays mounted. */}
        <CharacterRow
          {...row}
          isOpen={isOpen}
          className={`px-8 py-6 pixel-scrollbar touch-no-scrollbar ${isOpen ? 'fade-stagger' : ''}`}
        />
        <LaunchHostPicker className="px-8 pb-6" />
        <LaunchDirectoryPicker directories={directories} className="px-8 pb-6" />
      </div>
    </div>
  );
}

/**
 * A role's card: its name under the character it wears, a tap launching a
 * session that runs as that role (`claude --agent`; the default role, with no
 * agent, a plain session wearing its character). No pencil: the character is
 * edited in the Characters view. With an agent selected, a Wear button dresses
 * it in the role's character (setAgentCharacter), as a character's card did.
 *
 * A standing role whose session runs (`live`, MOS-1088) shows a dot, and a
 * tap opens that session instead (`onOpenStanding`). Starting another anyway
 * is its own button, shown on hover (always on touch), which asks for a
 * second press within CHARACTERS_ARM_MS before it launches as a tap would.
 */
function RoleCard({
  agent,
  name,
  palette,
  profile,
  renderer,
  dpr,
  onPick,
  live,
  onOpenStanding,
  dress,
}: {
  agent?: string;
  name: string;
  palette: number;
  profile: CharacterProfile;
  renderer: CharacterRenderer | null;
  dpr: number;
  onPick: (palette: number, agent?: string) => void;
  live?: StandingSession;
  onOpenStanding?: (session: StandingSession) => void;
  /** The agent this card's Wear button dresses, if it shows one. */
  dress?: RosterDress;
}) {
  const [hovered, setHovered] = useState(false);
  const frame = useWalkFrame(hovered);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), CHARACTERS_ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  const running = live && onOpenStanding ? live : undefined;
  const startAnother = () => {
    if (!armed) {
      setArmed(true);
      showNotice(`Press again to start another ${name}`, CHARACTERS_ARM_MS);
      return;
    }
    setArmed(false);
    dismissNotice();
    onPick(palette, agent);
  };
  return (
    <div
      className="group relative shrink-0 flex"
      onPointerEnter={(e) => e.pointerType === 'mouse' && setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <button
        type="button"
        aria-label={running ? `Open ${name}, ${standingSessionText(running)}` : `Launch ${name}`}
        title={
          running
            ? `${name} · ${standingSessionText(running)} · press to open it`
            : agent === undefined
              ? `${name} · claude`
              : `${name} · claude --agent ${agent}`
        }
        data-testid="roster-role"
        data-agent={agent}
        data-default={agent === undefined ? 'true' : undefined}
        data-live={running ? 'true' : undefined}
        onClick={() => (running ? onOpenStanding?.(running) : onPick(palette, agent))}
        className="w-56 flex flex-col items-center justify-end gap-2 py-4 px-2 bg-bg-thumb border-2 border-border rounded-none cursor-pointer hover:border-accent active:border-accent-bright select-none [-webkit-touch-callout:none]"
      >
        <SpriteCanvas
          sheet={renderer?.sheet(profile) ?? null}
          view={{ kind: 'frame', facing: 'down', frame }}
          scale={CHARACTER_PICKER_SPRITE_SCALE}
          dpr={dpr}
        />
        <span className="max-w-[7ch] overflow-hidden text-ellipsis whitespace-nowrap text-sm text-text">
          {name}
        </span>
      </button>
      {running && (
        <>
          {/* Running: the card opens its session. */}
          <span
            data-testid="roster-role-live"
            aria-hidden="true"
            className="absolute top-4 left-4 w-6 h-6 bg-status-success pointer-events-none"
          />
          {/* Start another anyway: shown like the cards' pencil (always on
              touch), two presses. */}
          <button
            type="button"
            data-testid="roster-role-another"
            data-armed={armed ? 'true' : undefined}
            onClick={startAnother}
            aria-label={armed ? `Press again to start another ${name}` : `Start another ${name}`}
            title={armed ? 'Press again to start another session' : `Start another ${name} session`}
            className={`absolute top-2 right-2 px-2 py-1 border-none rounded-none cursor-pointer leading-none text-2xs opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 ${
              armed ? 'bg-danger text-text opacity-100' : 'bg-bg text-text-muted hover:text-text'
            }`}
          >
            {armed ? 'Sure?' : 'New'}
          </button>
        </>
      )}
      {/* Below where the pencil and `New` sit, shown on hover; always on
          coarse pointers (no hover). */}
      {dress && (
        <button
          type="button"
          data-testid="roster-role-wear"
          onClick={() => dress.onDress(palette)}
          aria-label={dressLabel(dress, name)}
          title={`${dress.agentLabel} wears ${name}`}
          className="absolute top-24 right-2 px-2 py-1 bg-bg border-none rounded-none cursor-pointer leading-none text-2xs text-text-muted hover:text-text opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        >
          Wear
        </button>
      )}
    </div>
  );
}

interface CharacterCardProps {
  index: number;
  profile: CharacterProfile;
  renderer: CharacterRenderer | null;
  dpr: number;
  onPick: (index: number) => void;
  onEdit: (index: number) => void;
  /** The agent this card's Wear button dresses, if it shows one. */
  dress?: RosterDress;
}

function CharacterCard({
  index,
  profile,
  renderer,
  dpr,
  onPick,
  onEdit,
  dress,
}: CharacterCardProps) {
  const longPress = useLongPress(() => onEdit(index));
  const label = characterLabel(profile, index);
  // A mouse over the card walks the character in place. Mouse only: a tap's
  // emulated hover would leave it walking until the next tap elsewhere.
  const [hovered, setHovered] = useState(false);
  const frame = useWalkFrame(hovered);
  return (
    <div
      className="group relative shrink-0 flex"
      onPointerEnter={(e) => e.pointerType === 'mouse' && setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      {/* select-none + no touch callout keep the long press from starting
          iOS text selection or the image callout on the canvas. */}
      <button
        type="button"
        aria-label={`Launch as ${label}`}
        {...longPress.handlers}
        onClick={() => {
          if (!longPress.consumeClick()) onPick(index);
        }}
        onContextMenu={(e) => e.preventDefault()}
        className="w-56 flex flex-col items-center justify-end gap-2 py-4 px-2 bg-bg-thumb border-2 border-transparent rounded-none cursor-pointer hover:border-border active:border-accent-bright select-none [-webkit-touch-callout:none]"
      >
        <SpriteCanvas
          sheet={renderer?.sheet(profile) ?? null}
          view={{ kind: 'frame', facing: 'down', frame }}
          scale={CHARACTER_PICKER_SPRITE_SCALE}
          dpr={dpr}
        />
        <span className="max-w-[7ch] overflow-hidden text-ellipsis whitespace-nowrap text-sm text-text-muted">
          {label}
        </span>
      </button>
      {/* Hidden until the card is hovered (hover: only exists on devices
          that have it) or the pencil is keyboard-focused; gone on coarse
          pointers, where the long press is the edit affordance. */}
      <button
        type="button"
        onClick={() => onEdit(index)}
        aria-label={`Edit ${label}`}
        title="Edit character"
        className="absolute top-2 right-2 flex items-center justify-center p-2 bg-bg border-none rounded-none cursor-pointer leading-none text-text-muted hover:text-text opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:hidden"
      >
        <PixelIcon name="pencil" />
      </button>
      {/* Right below the pencil, shown the same way on hover; on coarse
          pointers (no hover) it stays visible in the pencil's place. */}
      {dress && (
        <button
          type="button"
          onClick={() => dress.onDress(index)}
          aria-label={dressLabel(dress, label)}
          title={`${dress.agentLabel} wears ${label}`}
          className="absolute top-24 right-2 px-2 py-1 bg-bg border-none rounded-none cursor-pointer leading-none text-2xs text-text-muted hover:text-text opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 pointer-coarse:top-2"
        >
          Wear
        </button>
      )}
    </div>
  );
}
