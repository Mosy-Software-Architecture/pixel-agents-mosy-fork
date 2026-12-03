import { useCallback, useEffect, useRef, useState } from 'react';

import type { GoalKeyResult, GoalObjective, Goals } from '../../../core/src/messages.js';
import { PixelIcon } from '../components/ui/PixelIcon.js';
import { PixelText } from '../components/ui/PixelText.js';
import {
  GOALS_BAR_HEIGHT_PX,
  GOALS_EXPANDED_KEY,
  GOALS_KR_BAR_HEIGHT_PX,
  GOALS_MINI_BAR_HEIGHT_PX,
  GOALS_MINI_BAR_WIDTH_PX,
  GOALS_PANEL_MOBILE_WIDTH_PX,
  GOALS_PANEL_SHUT_KEY,
  GOALS_PANEL_SHUT_WIDTH_PX,
  GOALS_PANEL_WIDTH_PX,
  GOALS_TICK_MS,
} from '../constants.js';
import { useGoals } from './goalsStore.js';
import {
  keyResultBarText,
  objectiveBarText,
  objectiveLabel,
  progressFill,
  staleAge,
  weekText,
} from './goalsView.js';

/**
 * The goals panel (MOS-1065): the month's objectives from ~/.pixel-agents/goals.json, one
 * bar each, their key results under them when unfolded. Only while the server sends goals
 * (a valid file, a privileged office); otherwise nothing is drawn.
 *
 * Desktop (both surfaces): a column left of the office, in flow so it never covers the
 * office's own top-left controls; shut, a strip with one mini bar per objective
 * (remembered per browser). Phone: a tab on the office's left edge that opens the panel
 * over the office; it always starts shut, and a tap outside shuts it.
 */

const OBJECTIVE_FILL = 'var(--color-status-success)';
const KEY_RESULT_FILL = 'var(--color-status-active)';

/** The current time, re-read every `intervalMs` and whenever `key` changes (new numbers
 *  arrived: their age is measured from now, not from the last tick). */
function useNow(intervalMs: number, key: string): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, key]);
  return now;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Not remembered; it still works for this page.
  }
}

/** The objectives whose key results are unfolded, remembered per browser by id. */
function useExpanded(): [ReadonlySet<string>, (id: string) => void] {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => {
    try {
      const stored: unknown = JSON.parse(readStorage(GOALS_EXPANDED_KEY) ?? '[]');
      return new Set(Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : []);
    } catch {
      return new Set();
    }
  });
  const toggle = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeStorage(GOALS_EXPANDED_KEY, JSON.stringify([...next]));
      return next;
    });
  }, []);
  return [expanded, toggle];
}

/** A progress bar, filled from the left, its text inside (pixel font for numbers), cut
 *  short with an ellipsis when it does not fit (the whole of it in `title`). */
function GoalBar({
  progress,
  text,
  title,
  height,
  fill,
  testId,
}: {
  progress: number | undefined;
  text: string;
  title?: string;
  height: number;
  fill: string;
  testId?: string;
}) {
  return (
    <div
      className="relative w-full box-border bg-bg-dark border-2 border-border flex items-center px-4 overflow-hidden"
      style={{ height: height + 4 }}
      title={title ?? text}
      data-progress={progress === undefined ? '' : String(progress)}
      data-testid={testId}
    >
      <div
        className="absolute left-0 top-0 bottom-0"
        style={{ width: `${progressFill(progress) * 100}%`, background: fill }}
      />
      <PixelText text={text} shadow truncate className="relative text-2xs text-text leading-none" />
    </div>
  );
}

function KeyResultRow({ kr }: { kr: GoalKeyResult }) {
  return (
    <li data-testid="goals-key-result" data-kr-id={kr.id} className="flex flex-col gap-2">
      <span className="text-xs text-text min-w-0" style={{ overflowWrap: 'anywhere' }}>
        {kr.title}
      </span>
      <GoalBar
        progress={kr.progress}
        text={keyResultBarText(kr)}
        height={GOALS_KR_BAR_HEIGHT_PX}
        fill={KEY_RESULT_FILL}
        testId="goals-key-result-bar"
      />
    </li>
  );
}

function ObjectiveRow({
  objective,
  expanded,
  onToggle,
}: {
  objective: GoalObjective;
  expanded: boolean;
  onToggle: () => void;
}) {
  const krs = objective.keyResults ?? [];
  const head = (
    <span className="flex items-start gap-4 text-left text-sm leading-normal">
      {krs.length > 0 && (
        // As tall as the title's first line, so the chevron sits centred on it.
        <span className="shrink-0 flex items-center" style={{ height: '1lh' }}>
          <PixelIcon name={expanded ? 'down' : 'next'} scale={1} />
        </span>
      )}
      <span className="text-text min-w-0" style={{ overflowWrap: 'anywhere' }}>
        {objective.title}
        {objective.lever && <span className="text-2xs text-text-muted"> · {objective.lever}</span>}
      </span>
    </span>
  );
  return (
    <li
      data-testid="goals-objective"
      data-objective-id={objective.id}
      data-expanded={krs.length > 0 ? String(expanded) : undefined}
      className="flex flex-col gap-3"
    >
      {krs.length > 0 ? (
        <button
          type="button"
          className="bg-transparent border-0 p-0 cursor-pointer text-text hover:text-accent-bright"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          {head}
        </button>
      ) : (
        head
      )}
      <GoalBar
        progress={objective.progress}
        text={objectiveBarText(objective)}
        height={GOALS_BAR_HEIGHT_PX}
        fill={OBJECTIVE_FILL}
      />
      {expanded && krs.length > 0 && (
        <ul className="list-none m-0 p-0 pl-8 pt-1 flex flex-col gap-4">
          {krs.map((kr) => (
            <KeyResultRow key={kr.id} kr={kr} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** The panel's contents, the same on both shells. `onShut` draws the header's shut button. */
function GoalsBody({ goals, onShut }: { goals: Goals; onShut: () => void }) {
  const now = useNow(GOALS_TICK_MS, goals.updatedAt);
  const [expanded, toggle] = useExpanded();
  const age = staleAge(goals.updatedAt, now);
  return (
    <div className="flex flex-col min-h-0 h-full">
      <header className="flex items-start gap-6 p-8 border-b-2 border-border">
        <div className="flex flex-col gap-2 min-w-0 flex-1">
          <span className="text-base text-text" style={{ overflowWrap: 'anywhere' }}>
            {goals.title}
          </span>
          {goals.period && (
            <span className="text-2xs text-text-muted">
              <PixelText text={goals.period.label} smaller className="text-2xs text-text-muted" />
            </span>
          )}
          {goals.week &&
            (goals.week.url ? (
              <a
                href={goals.week.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-2xs text-text-muted no-underline hover:text-accent-bright"
                data-testid="goals-week"
              >
                <PixelText text={weekText(goals.week)} smaller />
              </a>
            ) : (
              <span className="text-2xs text-text-muted" data-testid="goals-week">
                <PixelText text={weekText(goals.week)} smaller />
              </span>
            ))}
          {age && (
            <span
              className="text-2xs"
              style={{ color: 'var(--color-warning)' }}
              data-testid="goals-stale"
              title={`Last updated ${new Date(goals.updatedAt).toLocaleString()}`}
            >
              <PixelText text={`Updated ${age === 'NOW' ? age : `${age} ago`}`} smaller />
            </span>
          )}
        </div>
        <button
          type="button"
          className="shrink-0 bg-transparent border-0 p-2 cursor-pointer text-text-muted hover:text-text"
          aria-label="Hide goals"
          aria-expanded={true}
          data-testid="goals-toggle"
          onClick={onShut}
        >
          <PixelIcon name="prev" />
        </button>
      </header>
      <ul className="list-none m-0 p-8 flex flex-col gap-8 overflow-y-auto min-h-0 flex-1">
        {goals.objectives.map((objective) => (
          <ObjectiveRow
            key={objective.id}
            objective={objective}
            expanded={expanded.has(objective.id)}
            onToggle={() => toggle(objective.id)}
          />
        ))}
      </ul>
      {goals.source && (
        <footer className="p-8 border-t-2 border-border">
          <a
            href={goals.source.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-text-muted no-underline hover:text-accent-bright"
            data-testid="goals-source"
          >
            Open in {goals.source.label ?? 'source'}
          </a>
        </footer>
      )}
    </div>
  );
}

/** The shut desktop strip: the open button, then one mini bar per objective. */
function ShutStrip({ goals, onOpen }: { goals: Goals; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="h-full w-full bg-transparent border-0 p-0 pt-8 cursor-pointer flex flex-col items-center gap-8 text-text-muted hover:text-text"
      aria-label={`Show goals: ${goals.objectives.map(objectiveLabel).join(', ')}`}
      aria-expanded={false}
      title={[goals.title, ...goals.objectives.map(objectiveLabel)].join('\n')}
      data-testid="goals-toggle"
      onClick={onOpen}
    >
      <PixelIcon name="goals" />
      {goals.objectives.map((objective) => (
        <span
          key={objective.id}
          className="relative box-content bg-bg-dark border-2 border-border"
          style={{ width: GOALS_MINI_BAR_WIDTH_PX, height: GOALS_MINI_BAR_HEIGHT_PX }}
        >
          <span
            className="absolute left-0 right-0 bottom-0"
            style={{
              height: `${progressFill(objective.progress) * 100}%`,
              background: OBJECTIVE_FILL,
            }}
          />
        </span>
      ))}
    </button>
  );
}

/** Desktop: the column left of the office. Nothing without goals. */
export function GoalsColumn() {
  const goals = useGoals();
  const [open, setOpen] = useState(() => readStorage(GOALS_PANEL_SHUT_KEY) !== '1');
  const setOpenRemembered = (next: boolean) => {
    writeStorage(GOALS_PANEL_SHUT_KEY, next ? null : '1');
    setOpen(next);
  };
  if (!goals) return null;
  return (
    <aside
      aria-label="Goals"
      data-testid="goals-panel"
      data-state={open ? 'open' : 'shut'}
      className="h-full shrink-0 bg-bg border-r-2 border-border overflow-hidden"
      style={{ width: open ? GOALS_PANEL_WIDTH_PX : GOALS_PANEL_SHUT_WIDTH_PX }}
    >
      {open ? (
        <GoalsBody goals={goals} onShut={() => setOpenRemembered(false)} />
      ) : (
        <ShutStrip goals={goals} onOpen={() => setOpenRemembered(true)} />
      )}
    </aside>
  );
}

/** Phone: a tab on the office's left edge; open, the panel over the office. Starts shut. */
export function GoalsMobile() {
  const goals = useGoals();
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  // A tap anywhere else shuts it.
  useEffect(() => {
    if (!open) return;
    const shut = (e: PointerEvent) => {
      if (!panelRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', shut, true);
    return () => document.removeEventListener('pointerdown', shut, true);
  }, [open]);
  if (!goals) return null;
  if (!open) {
    return (
      <button
        type="button"
        className="absolute left-0 z-20 bg-bg border-2 border-l-0 border-border shadow-pixel p-6 cursor-pointer text-text"
        style={{ top: '50%', transform: 'translateY(-50%)' }}
        aria-label={`Show goals: ${goals.objectives.map(objectiveLabel).join(', ')}`}
        aria-expanded={false}
        data-testid="goals-toggle"
        data-state="shut"
        onClick={() => setOpen(true)}
      >
        <PixelIcon name="goals" />
      </button>
    );
  }
  return (
    <aside
      ref={panelRef}
      aria-label="Goals"
      data-testid="goals-panel"
      data-state="open"
      className="absolute left-0 z-30 bg-bg border-2 border-l-0 border-border shadow-pixel flex flex-col"
      style={{
        top: '50%',
        transform: 'translateY(-50%)',
        width: `min(${GOALS_PANEL_MOBILE_WIDTH_PX}px, calc(100% - 16px))`,
        maxHeight: '70%',
      }}
    >
      <GoalsBody goals={goals} onShut={() => setOpen(false)} />
    </aside>
  );
}
