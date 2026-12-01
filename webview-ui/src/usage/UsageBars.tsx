import { type CSSProperties, useEffect, useRef, useState } from 'react';

import type { CliUsageEntry, UsageLimits } from '../../../core/src/messages.js';
import { GLYPH_HEIGHT, glyphRects } from '../components/ui/pixelFont.js';
import { PixelText } from '../components/ui/PixelText.js';
import {
  CONTEXT_GAUGE_COLOR_YELLOW,
  PIXEL_ICON_SCALE,
  USAGE_BAR_HEIGHT_PX,
  USAGE_BAR_TICK_MS,
  USAGE_BAR_WIDTH_PX,
  USAGE_BARS_LEFT_PX,
  USAGE_BARS_SINGLE_COLUMN_MAX,
  USAGE_CLI_STALE_MS,
} from '../constants.js';
import { timeAgo } from '../conversations/timeAgo.js';
import { PixelHeart } from './PixelHeart.js';
import {
  cliUsageBarSpecs,
  endpointNote,
  freshnessLabel,
  heartBeatPeriodSec,
  type UsageBarSpec,
  usageBarSpecs,
  type UsageBarView,
} from './usageBarView.js';
import { type WeekPace, weekPaceLayout } from './weekPace.js';

type Fill = Record<UsageBarView['level'], string>;

/** Fill colour per level. The two main bars differ all the way down, like a
 *  game's health and stamina: weekly green → yellow → red, 5-hour blue →
 *  purple → red (yellow at half would make them look alike). The extra bars
 *  (a model's share, extra usage) drain like the weekly one. */
const WEEKLY_FILL: Fill = {
  ok: 'var(--color-status-success)',
  warn: CONTEXT_GAUGE_COLOR_YELLOW,
  low: 'var(--color-danger)',
  unknown: 'transparent',
};
const FIVE_HOUR_FILL: Fill = {
  ok: 'var(--color-status-active)',
  warn: 'var(--color-usage-five-hour-warn)',
  low: 'var(--color-danger)',
  unknown: 'transparent',
};

/** The pace drawing's colours (palette tokens): day separators and labels
 *  dark on the fill and grey on the empty part; the marker green on pace and
 *  orange ahead of it, the gap between it and the fill orange too. */
const PACE_COLORS = {
  onFill: 'var(--color-bg-dark)',
  separatorEmpty: 'var(--color-border)',
  labelEmpty: 'var(--color-text-muted-solid)',
  onPace: 'var(--color-status-success)',
  ahead: 'var(--color-warning)',
  markerEdge: 'var(--color-bg-dark)',
};
/** How strongly the ahead-of-pace gap is tinted (a flat colour, no gradient). */
const PACE_GAP_OPACITY = 0.4;
/** Extra room before the other CLIs' column when it stands beside Claude's. */
const CLI_COLUMN_GAP_PX = 8;
/** Left padding before the share-left number inside a bar (`pl-4`). */
const BAR_TEXT_LEFT_PX = 4;

/** One bar as drawn: what it shows, and its colours. */
interface Bar extends UsageBarSpec {
  fill: Fill;
}

interface UsageBarsProps {
  /** Claude Code's plan, while Usage Bars is on: its last usageLimits
   *  (undefined until the server sends it) and whose plan it is, for people
   *  (usageBridgeStatus.providerName). Absent = no Claude bars. */
  claude?: { limits: UsageLimits | undefined; providerName: string };
  /** The other CLIs' usage (`cliUsage`): one labelled group of bars each. */
  clis: CliUsageEntry[];
  /** Phone: below the safe area, beside the menu button. */
  mobile: boolean;
}

/** The current time, re-read every `intervalMs`. */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** What hovering a bar says: "Weekly · resets in 3d 11h",
 *  "Fable · 22% of the weekly budget used, 50% allowed · resets in 1d 5h",
 *  "Codex 5-hour · resets in 4h · read 14:20, 2h ago". */
function hoverText({ name, view, pace, readAt }: Bar): string {
  return [name, view.detail, view.reset, pace?.paceText, readAt].filter(Boolean).join(' · ');
}

/** A bar's tooltip: what else is known, then its pace and days (another
 *  CLI's: its note, and when it recorded the numbers). */
function barTitle({ view, pace, note, readAt }: Bar): string | undefined {
  const lines = [
    view.detail,
    pace?.summary,
    ...(pace?.dayLines ?? []),
    note,
    readAt ? `Numbers ${readAt}` : undefined,
  ].filter(Boolean);
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/** Another CLI's bars, and how its label reads. */
interface CliGroup {
  entry: CliUsageEntry;
  bars: Bar[];
  /** The numbers' age when they are old enough to say so beside the name. */
  staleAge?: string;
}

/**
 * The days and the pace marker over a bar (weekPace.ts), in whole CSS pixels:
 * dashed 1-px separators between days, each day's two capitals in the pixel
 * font where they fit, the ahead-of-pace gap, and the marker, one pixel wide
 * with a dark pixel each side, reaching over the bar's border.
 */
function PaceOverlay({ pace, percent }: { pace: WeekPace; percent: string }) {
  const width = USAGE_BAR_WIDTH_PX;
  const height = USAGE_BAR_HEIGHT_PX;
  const reserved = BAR_TEXT_LEFT_PX + glyphRects(percent).width * PIXEL_ICON_SCALE + 2;
  const layout = weekPaceLayout(pace, width, reserved);
  const labelTop = Math.floor((height - GLYPH_HEIGHT) / 2);
  const dashes = Array.from({ length: Math.ceil(height / 2) }, (_, i) => i * 2);
  return (
    <>
      <svg
        className="absolute left-0 top-0 pointer-events-none"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        shapeRendering="crispEdges"
        aria-hidden="true"
        data-testid="usage-pace-days"
      >
        {layout.gap && (
          <rect
            x={layout.gap.from}
            y={0}
            width={layout.gap.to - layout.gap.from}
            height={height}
            fill={PACE_COLORS.ahead}
            opacity={PACE_GAP_OPACITY}
          />
        )}
        {layout.separators.map(({ x, onFill }) =>
          dashes.map((y) => (
            <rect
              key={`${x}:${y}`}
              x={x}
              y={y}
              width={1}
              height={1}
              fill={onFill ? PACE_COLORS.onFill : PACE_COLORS.separatorEmpty}
            />
          )),
        )}
        {layout.labels.map((label) =>
          glyphRects(label.text).rects.map(([x, y, w]) => (
            <rect
              key={`${label.x}:${x}:${y}`}
              x={label.x + x}
              y={labelTop + y}
              width={w}
              height={1}
              fill={label.onFill ? PACE_COLORS.onFill : PACE_COLORS.labelEmpty}
            />
          )),
        )}
      </svg>
      <div
        className="absolute pointer-events-none"
        data-testid="usage-pace-marker"
        data-ahead={pace.ahead ? 'true' : 'false'}
        style={{
          left: layout.markerPx - 1,
          top: -2,
          bottom: -2,
          width: 3,
          boxSizing: 'border-box',
          background: pace.ahead ? PACE_COLORS.ahead : PACE_COLORS.onPace,
          borderLeft: `1px solid ${PACE_COLORS.markerEdge}`,
          borderRight: `1px solid ${PACE_COLORS.markerEdge}`,
        }}
      />
    </>
  );
}

function ResetLabel({ bar }: { bar: Bar }) {
  return <PixelText text={hoverText(bar)} shadow className="text-2xs text-text" />;
}

/** One bar with its share left printed inside, and (while the block is
 *  hovered, when there is room) its reset time just right of it. */
function BarRow({ bar, showReset, style }: { bar: Bar; showReset: boolean; style: CSSProperties }) {
  return (
    <div className="flex items-center gap-4" style={style} title={barTitle(bar)}>
      <div
        className="relative bg-bg-dark border-2 border-border box-content flex items-center pl-4"
        style={{ width: USAGE_BAR_WIDTH_PX, height: USAGE_BAR_HEIGHT_PX }}
      >
        <div
          className="absolute left-0 top-0 bottom-0"
          style={{
            // Whole pixels, so the day separators line up with its edge.
            width: Math.round((bar.view.remaining ?? 0) * USAGE_BAR_WIDTH_PX),
            background: bar.fill[bar.view.level],
          }}
        />
        {bar.pace && <PaceOverlay pace={bar.pace} percent={bar.view.percent} />}
        <PixelText text={bar.view.percent} shadow className="relative text-2xs text-text" />
      </div>
      {showReset && <ResetLabel bar={bar} />}
    </div>
  );
}

/**
 * Top-left of the office: how much of the provider's plan is left
 * (`providerName`, e.g. Claude Code). A heart, then one bar per window the
 * account reports, and only those (usageBarSpecs): the weekly bar (green) over
 * the 5-hour bar (blue; none on a plan without that window), equal in size,
 * each draining through its own colours to red, each with its share left
 * inside. Under them, one bar per extra window the account usage endpoint
 * reported (a model's share of the weekly budget, extra usage), its name left
 * of it, draining like the weekly one; past USAGE_BARS_SINGLE_COLUMN_MAX bars
 * in all, two per row. A window that appears or goes away on a later report
 * adds or drops its bar.
 *
 * Hovering any of it makes the heart beat, at a pace proportional to the
 * weekly plan left, and shows when each bar resets: right of it, or (two per
 * row, or on a phone, where a tap does it and a tap elsewhere undoes it)
 * listed below the bars.
 */
export function UsageBars({ claude, clis, mobile }: UsageBarsProps) {
  const now = useNow(USAGE_BAR_TICK_MS);
  const [active, setActive] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // Phone: a tap anywhere else closes it again.
  useEffect(() => {
    if (!mobile || !active) return;
    const close = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setActive(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [mobile, active]);

  const withFill = (spec: UsageBarSpec): Bar => ({
    ...spec,
    fill: spec.kind === 'fiveHour' ? FIVE_HOUR_FILL : WEEKLY_FILL,
  });
  const all: Bar[] = claude ? usageBarSpecs(claude.limits, now).map(withFill) : [];
  const main = all.filter((bar) => bar.kind !== 'extra');
  const extras = all.filter((bar) => bar.kind === 'extra');
  const weekly = all.find((bar) => bar.kind === 'weekly');
  const perRow = all.length > USAGE_BARS_SINGLE_COLUMN_MAX ? 2 : 1;
  const groups: CliGroup[] = clis.map((entry) => ({
    entry,
    bars: cliUsageBarSpecs(entry, now).map(withFill),
    ...(entry.readAt !== undefined && now - entry.readAt >= USAGE_CLI_STALE_MS
      ? { staleAge: timeAgo(entry.readAt, now) }
      : {}),
  }));
  const everyBar = [...all, ...groups.flatMap((group) => group.bars)];
  // Reset times right of each bar on a desktop with one column, else below.
  const cliBarCount = groups.reduce((n, group) => n + group.bars.length, 0);
  // Many bars on a desktop: the other CLIs stand in a column of their own
  // right of Claude's, and the reset times go below.
  const cliBeside =
    !mobile &&
    all.length > 0 &&
    cliBarCount > 0 &&
    all.length + cliBarCount > USAGE_BARS_SINGLE_COLUMN_MAX;
  const cliColumn = cliBeside ? 2 * perRow + 1 : 1;
  const showResetBeside = active && !mobile && perRow === 1 && !cliBeside;
  const showResetBelow = active && !showResetBeside;
  const note = claude ? endpointNote(claude.limits, claude.providerName) : undefined;
  const title = claude
    ? freshnessLabel(claude.limits?.updatedAt, now, claude.providerName) + (note ? `. ${note}` : '')
    : undefined;
  const claudeRows =
    all.length === 0 ? 0 : Math.max(1, main.length) + Math.ceil(extras.length / perRow);
  // Each CLI's rows start where the previous group ended.
  let nextRow = cliBeside ? 1 : claudeRows + 1;
  const placed = groups.map((group) => {
    const row = nextRow;
    nextRow += group.bars.length;
    return { ...group, row };
  });

  return (
    <div
      ref={rootRef}
      className={`absolute z-10 cursor-default ${mobile ? 'mobile-safe-top' : 'top-8'}`}
      style={{ left: USAGE_BARS_LEFT_PX }}
      title={title}
      aria-label={`${[claude?.providerName, ...clis.map((c) => c.name)]
        .filter(Boolean)
        .join(', ')} usage. ${everyBar
        .map((bar) => `${bar.name}: ${bar.view.percent} left. ${hoverText(bar)}.`)
        .join(' ')}`}
      // A phone's tap also fires the emulated mouseenter, which would cancel
      // the click's toggle, so there only the tap counts.
      onMouseEnter={mobile ? undefined : () => setActive(true)}
      onMouseLeave={mobile ? undefined : () => setActive(false)}
      onClick={mobile ? () => setActive((a) => !a) : undefined}
    >
      <div className="grid items-center gap-x-8 gap-y-2">
        {claude && (
          <div
            className="flex justify-end"
            style={{ gridColumn: 1, gridRow: `1 / span ${Math.max(1, main.length)}` }}
          >
            <PixelHeart
              periodSec={active ? heartBeatPeriodSec(weekly?.view.remaining ?? null) : null}
            />
          </div>
        )}
        {main.map((bar, i) => (
          <BarRow
            key={bar.key}
            bar={bar}
            showReset={showResetBeside}
            style={{ gridColumn: 2, gridRow: 1 + i }}
          />
        ))}
        {extras.map((bar, i) => {
          const row = Math.max(1, main.length) + 1 + Math.floor(i / perRow);
          const column = 1 + 2 * (i % perRow);
          return [
            <PixelText
              key={`${bar.key}-label`}
              text={bar.name}
              shadow
              className="text-2xs text-text justify-self-end"
              style={{ gridColumn: column, gridRow: row }}
            />,
            <BarRow
              key={bar.key}
              bar={bar}
              showReset={showResetBeside}
              style={{ gridColumn: column + 1, gridRow: row }}
            />,
          ];
        })}
        {placed.map(({ entry, bars, staleAge, row }) => [
          <div
            key={`${entry.id}-label`}
            className="flex flex-col items-end justify-center justify-self-end"
            style={{
              gridColumn: cliColumn,
              gridRow: `${row} / span ${bars.length}`,
              ...(cliBeside ? { marginLeft: CLI_COLUMN_GAP_PX } : {}),
            }}
            data-testid="usage-cli-label"
            data-cli={entry.id}
          >
            <PixelText text={entry.name} shadow className="text-2xs text-text" />
            {staleAge && (
              <PixelText
                text={staleAge === 'NOW' ? staleAge : `${staleAge} ago`}
                shadow
                className="text-2xs text-text-muted"
              />
            )}
          </div>,
          ...bars.map((bar, i) => (
            <BarRow
              key={bar.key}
              bar={bar}
              showReset={showResetBeside}
              style={{ gridColumn: cliColumn + 1, gridRow: row + i }}
            />
          )),
        ])}
      </div>
      {showResetBelow && (
        <div className="absolute top-full left-0 mt-6 flex flex-col gap-4 pointer-events-none">
          {everyBar.map((bar) => (
            <ResetLabel key={bar.key} bar={bar} />
          ))}
        </div>
      )}
    </div>
  );
}
