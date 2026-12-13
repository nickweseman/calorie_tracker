import {
  addDays,
  MEALS,
  formatAmount,
  balanceOf,
  round,
  toDateKey,
  type LogEntryResponse,
  type Meal,
} from '@eats/shared';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { DayTimeline } from '../components/DayTimeline.tsx';
import { EntrySheet } from '../components/EntrySheet.tsx';
import {
  DaySummary,
  MACRO_META,
  MacroSplit,
  type MacroFocus,
} from '../components/Macros.tsx';
import {
  AboutMark,
  Card,
  Empty,
  ErrorNote,
  EstimatedMark,
  OneOffMark,
  Spinner,
} from '../components/ui.tsx';
import {
  useDay,
  useLogMutations,
  useMaintenance,
  usePrefetchAdjacentDays,
} from '../lib/queries.ts';
import { useMealDrag } from '../lib/useMealDrag.ts';
import { useSwipe } from '../lib/useSwipe.ts';
import { humanDate, MEAL_LABELS } from '../lib/labels.ts';
import { useToday } from '../lib/useToday.ts';

const COLLAPSED_KEY = 'eats:collapsed-meals';

/**
 * Which meals are folded shut. Kept in localStorage: "I don't need to see
 * what's in breakfast" is a standing preference, not something to redo every
 * time the app opens.
 */
/**
 * Entries this session has already drawn, by day, so one that was not there
 * last time can be picked out and shown arriving. Module-level because food is
 * logged on another screen: Today is mounted fresh when you come back, and the
 * new entry is already in the first render it gets.
 *
 * A day seen for the first time marks everything as seen without highlighting
 * any of it -- opening the app is not news.
 */
const seenEntries = new Map<string, Set<string>>();
const arrivedAt = new Map<string, number>();
const ARRIVAL_MS = 500;

function isArriving(date: string, ids: string[], id: string) {
  let seen = seenEntries.get(date);
  if (!seen) {
    seen = new Set(ids);
    seenEntries.set(date, seen);
  }
  if (!seen.has(id)) {
    seen.add(id);
    arrivedAt.set(id, Date.now());
  }
  const at = arrivedAt.get(id);
  return at !== undefined && Date.now() - at < ARRIVAL_MS;
}

function loadCollapsed(): Meal[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((m): m is Meal => MEALS.includes(m as Meal))
      : [];
  } catch {
    // Unavailable or corrupt. Not worth failing a screen over.
    return [];
  }
}

/** Where breakfast, lunch and dinner sit, in minutes into the day. */
const MEAL_AT: Record<Exclude<Meal, 'snack'>, number> = {
  breakfast: 0,
  lunch: 12 * 60,
  dinner: 17 * 60 + 30,
};

/** Where a snack added to each gap goes, when now is not in it. */
const GAP_AT = ['10:00', '15:00', '20:00'] as const;

interface DaySection {
  key: string;
  meal: Meal;
  entries: LogEntryResponse[];
}

/**
 * The day in the order it was eaten: breakfast, lunch and dinner, and a snack
 * line after each holding whatever was eaten between that meal and the next
 * -- the morning's banana and coffee together, the afternoon's biscuit after
 * lunch. Every gap has its line, empty or not, so there is always somewhere
 * to add a snack.
 *
 * A snack eaten on another day, filling this one in afterwards, has no time
 * that means anything here, so it goes after dinner.
 */
function daySections(
  meals: Partial<Record<Meal, LogEntryResponse[]>>,
  date: string,
): DaySection[] {
  const gaps: LogEntryResponse[][] = [[], [], []];
  for (const e of meals.snack ?? []) {
    const eaten = new Date(e.eatenAt);
    const minute =
      toDateKey(eaten) === date ? eaten.getHours() * 60 + eaten.getMinutes() : 24 * 60;
    gaps[minute < MEAL_AT.lunch ? 0 : minute < MEAL_AT.dinner ? 1 : 2]!.push(e);
  }
  return (['breakfast', 'lunch', 'dinner'] as const).flatMap((meal, i) => [
    { key: meal, meal, entries: meals[meal] ?? [] },
    { key: `snack-${i}`, meal: 'snack' as const, entries: gaps[i]! },
  ]);
}

export function Today() {
  const params = useParams<{ date?: string }>();
  const navigate = useNavigate();
  // Live, so an app resumed the next morning is not still showing yesterday.
  const today = useToday();
  const date = params.date ?? today;
  const day = useDay(date);
  const maintenance = useMaintenance();
  const { update } = useLogMutations(date);

  // Dragging an entry onto another meal. The sheet behind a tap does the
  // same thing and is the accessible route; this is the shortcut.
  const drag = useMealDrag((entryId, meal) => {
    const entry = day.data
      ? Object.values(day.data.meals)
          .flat()
          .find((e) => e.id === entryId)
      : undefined;
    if (!entry) return;
    update.mutate({ id: entryId, grams: entry.grams, meal, loggedOn: date });
  });

  // Swiping should land on data that is already here, not on a spinner.
  usePrefetchAdjacentDays(date);

  const [editing, setEditing] = useState<LogEntryResponse | null>(null);
  const [collapsed, setCollapsed] = useState<Meal[]>(loadCollapsed);

  // Snacks start folded and open for this visit only; a meal's fold is a
  // standing preference.
  const [openSnacks, setOpenSnacks] = useState<string[]>([]);

  const setFolded = (meal: Meal, folded: boolean) =>
    setCollapsed((prev) => {
      const rest = prev.filter((m) => m !== meal);
      const next = folded ? [...rest, meal] : rest;
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        // Preference lost on reload, which beats the screen falling over.
      }
      return next;
    });
  // Which measure the meal sections are reported in. Calories by default,
  // because that is the question most days.
  const [focus, setFocus] = useState<MacroFocus>('kcal');

  const entryIds = day.data
    ? Object.values(day.data.meals).flatMap((list) => list?.map((e) => e.id) ?? [])
    : [];

  // Into the gap it was asked for: now, if now falls in it, or else a time
  // in the middle of it.
  const addSnack = (gap: number) => {
    const now = new Date();
    const minute = now.getHours() * 60 + now.getMinutes();
    const current = minute < MEAL_AT.lunch ? 0 : minute < MEAL_AT.dinner ? 1 : 2;
    const at = date === today && gap === current ? '' : `&at=${GAP_AT[gap]}`;
    navigate(`/add?date=${date}&meal=snack${at}&focus=${Date.now()}`);
  };

  const go = (delta: number) => {
    // Nothing to log in the future, so forward stops at today.
    if (delta > 0 && date >= today) return;
    const next = addDays(date, delta);
    navigate(next === today ? '/' : `/day/${next}`);
  };

  const canForward = date < today;
  const {
    swipe,
    ref: swipeRef,
    handlers,
  } = useSwipe({
    onLeft: () => go(1),
    onRight: () => go(-1),
    canLeft: canForward,
    canRight: true,
    // A drag owns the gesture while it lasts, or the day would change
    // underneath the entry being moved.
    enabled: drag.state === null,
  });

  // Pulling from the right edge reveals the previous day, and vice versa.
  const peekDate = swipe?.direction === 'right' ? addDays(date, -1) : addDays(date, 1);

  return (
    <div {...handlers} className="swipe-area relative">
      {/* Which day you would land on. */}
      {swipe && (
        <div
          aria-hidden
          className={`pointer-events-none absolute top-1 z-20 text-[11px] font-medium ${
            swipe.direction === 'right' ? 'left-0' : 'right-0'
          } ${swipe.willCommit ? 'text-accent' : 'text-faint'}`}
        >
          {humanDate(peekDate, today)}
        </div>
      )}

      <div ref={swipeRef}>
        <header className="mb-3 flex items-center justify-between">
          <StepButton label="Previous day" onClick={() => go(-1)} d="M15 18l-6-6 6-6" />
          <div className="text-center">
            <h1 className="text-ink text-[17px] leading-tight font-semibold">
              {humanDate(date, today)}
            </h1>
            {humanDate(date, today) !== date && (
              <p className="text-faint figure text-[11px]">{date}</p>
            )}
          </div>
          <StepButton
            label="Next day"
            onClick={() => go(1)}
            d="M9 18l6-6-6-6"
            disabled={date >= today}
          />
        </header>

        {day.isPending && <Spinner />}
        {day.isError && <ErrorNote>Couldn't load this day.</ErrorNote>}

        {day.data && (
          <div className="space-y-3">
            <Card>
              <DaySummary
                totals={day.data.totals}
                goal={day.data.goal}
                maintenance={maintenance}
                focus={focus}
                onFocus={setFocus}
              />
              <DayTimeline
                entries={Object.values(day.data.meals).flatMap((list) => list ?? [])}
                date={date}
              />
            </Card>

            {/* Each meal and snack a panel of its own, so where one ends and
                the next begins is never in doubt. */}
            <div className="space-y-2">
              {daySections(day.data.meals, date).map(({ key, meal, entries }) => {
                const meta = MACRO_META[focus];
                // Summed from the entries' own snapshots, so a meal total always
                // equals the numbers listed beneath it.
                const total = round(
                  entries.reduce((a, e) => a + e[focus], 0),
                  focus === 'kcal' ? 0 : 1,
                );
                const targeted =
                  drag.state !== null &&
                  drag.state.over === meal &&
                  drag.state.from !== meal;
                const tiles = (
                  <ul id={`${key}-entries`} className="grid grid-cols-2 gap-1.5 pb-2">
                    {entries.map((entry) => (
                      <EntryTile
                        key={entry.id}
                        entry={entry}
                        focus={focus}
                        arriving={isArriving(date, entryIds, entry.id)}
                        dragging={drag.state?.entryId === entry.id}
                        dragProps={drag.rowProps({
                          id: entry.id,
                          label: entry.food.name,
                          meal,
                        })}
                        onOpen={() => {
                          // The press that ended a drag must not also open
                          // the sheet behind it.
                          if (drag.consumeClick()) return;
                          setEditing(entry);
                        }}
                      />
                    ))}
                  </ul>
                );

                if (meal === 'snack') {
                  // A thin line between the meals, folded until opened: a
                  // snack is worth a glance, not a panel.
                  const open = entries.length > 0 && openSnacks.includes(key);
                  return (
                    <section
                      key={key}
                      ref={drag.register(key, meal)}
                      className={`rounded-card px-2 ${targeted ? 'bg-accent-soft' : ''}`}
                    >
                      <div className="flex items-center">
                        <h2 className="min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={() =>
                              setOpenSnacks((prev) =>
                                open ? prev.filter((k) => k !== key) : [...prev, key],
                              )
                            }
                            disabled={entries.length === 0}
                            aria-expanded={entries.length > 0 ? open : undefined}
                            aria-controls={`${key}-entries`}
                            className="flex min-h-10 w-full items-center gap-2 text-left text-[13px]"
                          >
                            <span className="bg-line h-px w-3 shrink-0" aria-hidden />
                            <span
                              className={`shrink-0 ${
                                entries.length > 0
                                  ? 'text-muted font-medium'
                                  : 'text-faint'
                              }`}
                            >
                              Snack
                            </span>
                            {/* What was in it, so it often need not be opened. */}
                            <span className="text-faint min-w-0 flex-1 truncate">
                              {open ? '' : entries.map((e) => e.food.name).join(', ')}
                            </span>
                            {entries.length > 0 && (
                              <span
                                className="figure shrink-0 text-xs"
                                style={{ color: meta.color }}
                              >
                                {total} {meta.unit}
                              </span>
                            )}
                            <svg
                              viewBox="0 0 24 24"
                              className={`text-faint size-3 shrink-0 ${open ? 'rotate-180' : ''} ${
                                entries.length > 0 ? '' : 'invisible'
                              }`}
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden
                            >
                              <path d="M6 9l6 6 6-6" />
                            </svg>
                          </button>
                        </h2>
                        <SnackAdd onClick={() => addSnack(Number(key.slice(6)))} />
                      </div>
                      {/* Open, a line closes it off, so the meal below starts
                          clearly on its own. */}
                      {open && <div className="border-line mb-1 border-b">{tiles}</div>}
                    </section>
                  );
                }

                const split = {
                  fatG: entries.reduce((a, e) => a + e.fatG, 0),
                  carbsG: entries.reduce((a, e) => a + e.carbsG, 0),
                  proteinG: entries.reduce((a, e) => a + e.proteinG, 0),
                };
                const foldable = entries.length > 0;
                const folded = foldable && collapsed.includes(meal);

                return (
                  <section
                    key={key}
                    ref={drag.register(key, meal)}
                    className={`rounded-card px-3 py-1 ${
                      targeted ? 'bg-accent-soft' : 'bg-card'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3 pl-1">
                      {/* Heading wrapping a button is the accordion pattern:
                          the heading stays a heading for anything outlining
                          the page, and the button is what gets pressed. */}
                      <h2 className="shrink-0 text-sm font-semibold">
                        <button
                          type="button"
                          onClick={() => setFolded(meal, !folded)}
                          disabled={!foldable}
                          aria-expanded={foldable ? !folded : undefined}
                          aria-controls={`${key}-entries`}
                          className="text-ink flex min-h-11 min-w-11 items-center gap-1 py-2"
                        >
                          {MEAL_LABELS[meal]}
                          {foldable && (
                            <svg
                              viewBox="0 0 24 24"
                              className={`text-faint size-3 ${folded ? '' : 'rotate-180'}`}
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden
                            >
                              <path d="M6 9l6 6 6-6" />
                            </svg>
                          )}
                        </button>
                      </h2>
                      {entries.length > 0 && (
                        <MacroSplit {...split} className="w-14 shrink-0" />
                      )}
                      <div className="ml-auto flex items-center gap-2">
                        {entries.length > 0 && (
                          <span
                            className="figure text-xs font-medium"
                            style={{ color: meta.color }}
                          >
                            {total} {meta.unit}
                            {focus === 'carbsG' && (
                              <span className="text-faint">
                                {' '}
                                · net{' '}
                                {round(entries.reduce((a, e) => a + e.netCarbsG, 0))} g
                              </span>
                            )}
                          </span>
                        )}
                        <button
                          type="button"
                          aria-label={`Add to ${MEAL_LABELS[meal]}`}
                          onClick={() => {
                            // Unfolded, so what you add is in view when
                            // you come back to it.
                            setFolded(meal, false);
                            navigate(
                              `/add?date=${date}&meal=${meal}&focus=${Date.now()}`,
                            );
                          }}
                          className="press text-accent active:bg-accent-soft -mr-1 grid size-11 shrink-0 place-items-center rounded-full"
                        >
                          <PlusIcon className="size-5" />
                        </button>
                      </div>
                    </div>
                    {entries.length > 0 && !folded && tiles}
                  </section>
                );
              })}
            </div>

            {day.data.totals.kcal === 0 && !day.data.goal && (
              <Empty title="No goal set yet">
                Set one in Settings to see how the day is tracking.
              </Empty>
            )}

            <p className="text-faint pt-0.5 text-center text-[11px]">
              Swipe to change day
            </p>
          </div>
        )}
      </div>

      {drag.state && (
        <div
          aria-hidden
          className="bg-raised border-accent text-ink pointer-events-none fixed z-50 max-w-[60vw] truncate rounded-xl border-2 px-3 py-2 text-[13px] font-medium shadow-lg"
          ref={drag.ghost}
          style={{ left: 0, top: 0 }}
        >
          {drag.state.label}
        </div>
      )}

      {editing && (
        <EntrySheet entry={editing} date={date} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

/**
 * One entry, half the panel wide: two of them share a line, so a meal reads at
 * a glance. Name on one line, cut short if long, then the
 * amount and the figure the day is being read by. Tap for everything else,
 * removing it included; hold to drag it to another meal.
 */
function EntryTile({
  entry,
  focus,
  arriving,
  dragging,
  dragProps,
  onOpen,
}: {
  entry: LogEntryResponse;
  focus: MacroFocus;
  arriving: boolean;
  dragging: boolean;
  dragProps: { onPointerDown: (e: React.PointerEvent) => void };
  onOpen: () => void;
}) {
  const meta = MACRO_META[focus];
  return (
    <li
      className={`${dragging ? 'opacity-40' : ''} ${arriving ? 'animate-entry-in' : ''}`}
    >
      <button
        type="button"
        {...dragProps}
        onClick={onOpen}
        className="press bg-raised/60 active:bg-raised flex h-full min-h-14 w-full flex-col justify-between gap-1 rounded-xl px-2.5 py-2 text-left select-none"
      >
        <span className="text-ink truncate text-[13px] leading-snug">
          {entry.food.name}
        </span>
        <span className="flex items-center gap-1.5 text-[11px]">
          {/* The marks live here rather than after the name, which is cut
              short when long and would take them with it. */}
          <span className="text-faint nums mr-auto flex min-w-0 items-center truncate">
            <AboutMark show={entry.gramsEstimated} />
            {formatAmount(entry.grams, entry.food.gramsUnknown)}
            <OneOffMark show={entry.food.oneOff} />
            <EstimatedMark show={entry.food.estimated} />
          </span>
          <BalanceDot entry={entry} />
          <span
            className="figure shrink-0 text-[12px]"
            style={{ color: focus === 'kcal' ? 'var(--color-muted)' : meta.color }}
          >
            {round(entry[focus], focus === 'kcal' ? 0 : 1)}
            <span className="text-faint text-[10px]"> {meta.unit}</span>
            {focus === 'carbsG' && (
              <span className="text-faint text-[10px]">
                {' '}
                · net {round(entry.netCarbsG)}
              </span>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

const BALANCE = {
  lean: { color: 'var(--color-lean)', label: 'Protein-led' },
  mixed: { color: 'var(--color-faint)', label: 'Mixed' },
  heavy: { color: 'var(--color-danger)', label: 'Mostly fat or carbs' },
} as const;

/**
 * Where an entry's calories come from, as one dot: green when protein leads,
 * red when fat or carbohydrate swamps it, grey between.
 */
function BalanceDot({ entry }: { entry: LogEntryResponse }) {
  const { color, label } = BALANCE[balanceOf(entry)];
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="size-1.5 shrink-0 rounded-full"
      style={{ background: color }}
    />
  );
}

function PlusIcon({ className }: { className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

/** A small +, for the thin snack lines: nearly the same reach, less to see. */
function SnackAdd({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Add a snack"
      onClick={onClick}
      className="press text-accent active:bg-accent-soft -mr-2 grid size-10 shrink-0 place-items-center rounded-full"
    >
      <PlusIcon className="size-3.5" />
    </button>
  );
}

function StepButton({
  label,
  d,
  onClick,
  disabled,
}: {
  label: string;
  d: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="press text-muted grid size-11 place-items-center rounded-full disabled:opacity-25"
    >
      <svg
        viewBox="0 0 24 24"
        className="size-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d={d} />
      </svg>
    </button>
  );
}
