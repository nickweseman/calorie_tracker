import {
  addDays,
  daysBetween,
  formatAmount,
  isHighProtein,
  round,
  type DaySlotResponse,
  type LogEntryResponse,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { FoodIcon } from '../components/FoodIcon.tsx';
import { SourceBadge } from '../components/SourceBadge.tsx';
import { SourceCredit } from '../components/SourceCredit.tsx';
import { DayTimeline } from '../components/DayTimeline.tsx';
import { VoiceLogButton } from '../components/VoiceLogButton.tsx';
import {
  DaySummary,
  MACRO_META,
  MacroSplit,
  type MacroFocus,
} from '../components/Macros.tsx';

const CopySheet = lazy(() =>
  import('../components/CopySheet.tsx').then((m) => ({ default: m.CopySheet })),
);
const EntrySheet = lazy(() =>
  import('../components/EntrySheet.tsx').then((m) => ({ default: m.EntrySheet })),
);
const ApplyFavoriteSheet = lazy(() =>
  import('../components/FavoriteMealSheets.tsx').then((m) => ({
    default: m.ApplyFavoriteSheet,
  })),
);
const SaveFavoriteSheet = lazy(() =>
  import('../components/FavoriteMealSheets.tsx').then((m) => ({
    default: m.SaveFavoriteSheet,
  })),
);
const VoicePendingSheet = lazy(() =>
  import('../components/VoicePendingSheet.tsx').then((m) => ({
    default: m.VoicePendingSheet,
  })),
);
import {
  AboutMark,
  Button,
  Card,
  Empty,
  ErrorNote,
  EstimatedMark,
  OneOffMark,
  Spinner,
} from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { formatTime12h, humanDate } from '../lib/labels.ts';
import {
  keys,
  useDay,
  useLogMutations,
  useMaintenance,
  usePrefetchAdjacentDays,
} from '../lib/queries.ts';
import { useMealDrag } from '../lib/useMealDrag.ts';
import { useSwipe } from '../lib/useSwipe.ts';
import { useToday } from '../lib/useToday.ts';

const COLLAPSED_KEY = 'eats:collapsed-slots';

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

function loadCollapsed(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((m): m is string => typeof m === 'string')
      : [];
  } catch {
    return [];
  }
}

export function Today() {
  const params = useParams<{ date?: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const today = useToday();
  const date = params.date ?? today;
  const day = useDay(date);
  const maintenance = useMaintenance();
  const { add, update, remove, confirmSlot, overrideDefault, materializeDefault, setDayNote } =
    useLogMutations(date);

  const [notice, setNotice] = useState<string | null>(null);
  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((prev) => (prev === msg ? null : prev)), 2500);
  };

  const [repeatUndo, setRepeatUndo] = useState<{
    entryIds: string[];
    replacedDefaultSlotId?: string;
  } | null>(null);
  const undoRepeat = useMutation({
    mutationFn: async (target: NonNullable<typeof repeatUndo>) => {
      for (const id of target.entryIds) {
        await api.deleteEntry(id);
      }
      if (target.replacedDefaultSlotId) {
        await api.overrideDefault({
          slotId: target.replacedDefaultSlotId,
          date,
          mode: 'restore',
        });
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.day(date) });
      void qc.invalidateQueries({ queryKey: ['summary'] });
      void qc.invalidateQueries({ queryKey: ['recent'] });
      setRepeatUndo(null);
      setNotice(null);
    },
  });
  const [confirmRepeatSlot, setConfirmRepeatSlot] = useState<DaySlotResponse | null>(null);
  const repeatYesterday = useMutation({
    mutationFn: (vars: { slotId: string; replaceDefault?: boolean }) =>
      api.repeatYesterday({ date, slotId: vars.slotId, replaceDefault: vars.replaceDefault }),
    onSuccess: (res, vars) => {
      setConfirmRepeatSlot(null);
      void qc.invalidateQueries({ queryKey: keys.day(date) });
      void qc.invalidateQueries({ queryKey: ['summary'] });
      void qc.invalidateQueries({ queryKey: ['recent'] });
      const slotName = day.data?.slots.find((s) => s.id === vars.slotId)?.name ?? 'meal';
      if (res.copied > 0) {
        setRepeatUndo({
          entryIds: res.entryIds,
          replacedDefaultSlotId: res.replacedDefault ? vars.slotId : undefined,
        });
        showNotice(
          `Copied ${res.copied} ${res.copied === 1 ? 'item' : 'items'} from ${date === today ? "yesterday's" : "previous day's"} ${slotName}`,
        );
      } else {
        showNotice(
          `Nothing in ${date === today ? "yesterday's" : "previous day's"} ${slotName} to copy`,
        );
      }
    },
  });

  const handleRepeatSlot = (slot: DaySlotResponse) => {
    if (!day.data) return;
    if (slot.defaultState === 'active' || slot.entries.length > 0) {
      setConfirmRepeatSlot(slot);
      return;
    }
    repeatYesterday.mutate({ slotId: slot.id });
  };

  const saveAsDefault = useMutation({
    mutationFn: (slot: DaySlotResponse) =>
      api.saveDefaultMeal(slot.id, {
        effectiveFrom: date,
        items: slot.entries.map((e) => ({
          foodId: e.food.id,
          grams: e.grams,
          gramsEstimated: e.gramsEstimated,
        })),
      }),
    onSuccess: (_res, slot) => {
      void qc.invalidateQueries({ queryKey: ['day'] });
      void qc.invalidateQueries({ queryKey: ['summary'] });
      void qc.invalidateQueries({ queryKey: ['default-meals'] });
      showNotice(`Saved ${slot.name} as default from ${date} onward`);
    },
  });

  const [longPressEntry, setLongPressEntry] = useState<LogEntryResponse | null>(null);
  const [longPressMoving, setLongPressMoving] = useState(false);
  const closeLongPress = () => {
    setLongPressEntry(null);
    setLongPressMoving(false);
  };
  const [dismissedWeighBanner, setDismissedWeighBanner] = useState(false);
  const [dismissedStalePlanBanner, setDismissedStalePlanBanner] = useState(false);

  const [deferredReady, setDeferredReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setDeferredReady(true), 600);
    return () => window.clearTimeout(timer);
  }, []);

  const recentPastSummary = useQuery({
    queryKey: keys.summary(addDays(today, -30), addDays(today, -1)),
    queryFn: ({ signal }) => api.summary(addDays(today, -30), addDays(today, -1), signal),
    enabled: date === today && deferredReady && Boolean(day.data),
    staleTime: 5 * 60_000,
  });
  const stalePlannedDays = (recentPastSummary.data ?? []).filter((d) =>
    Boolean(d.hasExplicitPlanned),
  );

  const latestWeights = useQuery({
    queryKey: ['weights', 'latest'],
    queryFn: ({ signal }) => api.latestWeightDates(signal),
    enabled: date === today && deferredReady && Boolean(day.data),
    staleTime: 5 * 60_000,
  });

  const [pendingVoiceOpen, setPendingVoiceOpen] = useState(false);
  const voicePending = useQuery({
    queryKey: ['voice', 'pending'] as const,
    queryFn: ({ signal }) => api.voicePending(signal),
    enabled: deferredReady && Boolean(day.data),
    staleTime: 60_000,
  });
  const weighInAlert = (() => {
    if (date !== today || dismissedWeighBanner || !latestWeights.data) return null;
    const { latestMeasuredOn, latestScaleMeasuredOn } = latestWeights.data;
    if (!latestMeasuredOn) return null;
    const daysSinceAny = daysBetween(latestMeasuredOn, today) - 1;
    const daysSinceScale = latestScaleMeasuredOn
      ? daysBetween(latestScaleMeasuredOn, today) - 1
      : null;
    if (daysSinceAny >= 3) {
      return `No weigh-in in ${daysSinceAny} days`;
    }
    if (daysSinceScale !== null && daysSinceScale >= 3) {
      return `Last scale reading ${daysSinceScale} days ago — check scale listener`;
    }
    return null;
  })();

  /** Move an entry (or a default-meal item, for this day only) to another meal slot. */
  const moveEntryToSlot = (entry: LogEntryResponse, targetSlotId: string) => {
    if (entry.slotId === targetSlotId) return;
    if (entry.fromDefault && entry.defaultItemId) {
      materializeDefault.mutate({
        slotId: entry.slotId,
        date,
        defaultItemId: entry.defaultItemId,
        action: 'update',
        targetSlotId,
      });
    } else {
      update.mutate({ id: entry.id, grams: entry.grams, slotId: targetSlotId, loggedOn: date });
    }
  };

  const drag = useMealDrag(
    (entryId, targetSlotId) => {
      const entry = day.data?.slots
        .flatMap((s) => s.entries)
        .find((e) => e.id === entryId);
      if (!entry) return;
      moveEntryToSlot(entry, targetSlotId);
    },
    (entryId) => {
      const entry = day.data?.slots
        .flatMap((s) => s.entries)
        .find((e) => e.id === entryId);
      if (!entry) return;
      setLongPressMoving(false);
      setLongPressEntry(entry);
    },
  );

  usePrefetchAdjacentDays(date);

  const [editing, setEditing] = useState<LogEntryResponse | null>(null);
  const [copyTarget, setCopyTarget] = useState<{ slot?: DaySlotResponse } | null>(null);
  const [savingFavorite, setSavingFavorite] = useState<DaySlotResponse | null>(null);
  const [applyingFavorite, setApplyingFavorite] = useState<
    import('@eats/shared').SavedMealResponse | null
  >(null);
  const [collapsed, setCollapsed] = useState<string[]>(loadCollapsed);
  const [openMenuSlot, setOpenMenuSlot] = useState<string | null>(null);
  const [focus, setFocus] = useState<MacroFocus>('kcal');

  const setFolded = (slotId: string, folded: boolean) =>
    setCollapsed((prev) => {
      const rest = prev.filter((id) => id !== slotId);
      const next = folded ? [...rest, slotId] : rest;
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota issues.
      }
      return next;
    });

  const allEntries = day.data?.slots.flatMap((s) => s.entries) ?? [];
  const entryIds = allEntries.map((e) => e.id);

  const go = (delta: number) => {
    const next = addDays(date, delta);
    navigate(next === today ? '/' : `/day/${next}`);
  };

  const jumpToDate = (next: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) return;
    navigate(next === today ? '/' : `/day/${next}`);
  };

  const {
    swipe,
    ref: swipeRef,
    handlers,
  } = useSwipe({
    onLeft: () => go(1),
    onRight: () => go(-1),
    canLeft: true,
    canRight: true,
    enabled: drag.state === null,
  });

  const peekDate = swipe?.direction === 'right' ? addDays(date, -1) : addDays(date, 1);

  /** One-tap mark a single planned item as eaten. */
  const markItemEaten = (entry: LogEntryResponse) => {
    if (entry.fromDefault && entry.defaultItemId) {
      materializeDefault.mutate({
        slotId: entry.slotId,
        date,
        defaultItemId: entry.defaultItemId,
        action: 'confirm',
      });
    } else {
      update.mutate({ id: entry.id, status: 'eaten', loggedOn: date });
    }
  };

  return (
    <div {...handlers} className="swipe-area relative">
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
        <div className="mb-2 flex items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Calendar view"
            className="bg-card border-line inline-flex rounded-full border p-0.5 text-[12px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected
              className="bg-accent text-surface min-h-8 rounded-full px-3.5 font-medium"
            >
              Day
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={false}
              onClick={() => navigate(`/week/${date}`)}
              className="text-muted min-h-8 rounded-full px-3.5 font-medium"
            >
              Week
            </button>
          </div>
          <div className="flex items-center gap-2">
            {date !== today && (
              <button
                type="button"
                onClick={() => navigate('/')}
                className="border-accent/40 bg-accent-soft text-accent min-h-8 rounded-full border px-3 text-[12px] font-medium"
              >
                Today
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/favorites')}
              className="border-line text-muted min-h-8 rounded-full border px-3 text-[12px]"
            >
              Meals
            </button>
          </div>
        </div>

        <header className="mb-3 flex items-center justify-between">
          <StepButton label="Previous day" onClick={() => go(-1)} d="M15 18l-6-6 6-6" />
          <label className="relative cursor-pointer text-center">
            <h1 className="text-ink text-[17px] leading-tight font-semibold">
              {humanDate(date, today)}
            </h1>
            <p className="text-faint figure text-[11px]">
              {date > today ? `${date} · Planned` : date}
            </p>
            <input
              type="date"
              aria-label="Jump to date"
              value={date}
              onChange={(e) => jumpToDate(e.target.value)}
              className="absolute inset-0 cursor-pointer opacity-0"
            />
          </label>
          <StepButton label="Next day" onClick={() => go(1)} d="M9 18l6-6-6-6" />
        </header>

        {notice && (
          <div
            role="status"
            className="bg-accent-soft text-accent mb-3 flex items-center justify-center gap-3 rounded-xl px-3 py-2 text-center text-[12px] font-medium"
          >
            <span>{notice}</span>
            {repeatUndo && repeatUndo.entryIds.length > 0 && (
              <button
                type="button"
                disabled={undoRepeat.isPending}
                onClick={() => undoRepeat.mutate(repeatUndo)}
                className="underline underline-offset-4 disabled:opacity-50"
              >
                {undoRepeat.isPending ? 'Undoing…' : 'Undo'}
              </button>
            )}
          </div>
        )}

        {(() => {
          try {
            const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
            if (deviceTz && deviceTz !== 'America/Chicago') {
              return (
                <p className="bg-raised border-line text-muted mb-3 rounded-xl border px-3 py-2 text-center text-[12px]">
                  Logging uses Chicago dates (today is <span className="text-ink nums">{today}</span>).
                </p>
              );
            }
          } catch {
            // ignore Intl errors
          }
          return null;
        })()}

        {date === today && !dismissedStalePlanBanner && stalePlannedDays.length > 0 && (
          <div className="bg-accent-soft border-accent/30 mb-3 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[12px]">
            <span className="text-ink">
              {stalePlannedDays.length} past{' '}
              {stalePlannedDays.length === 1 ? 'day still has' : 'days still have'} planned
              meals — eaten?
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => navigate(`/day/${stalePlannedDays[0]!.date}`)}
                className="text-accent font-semibold underline underline-offset-4"
              >
                Review
              </button>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => setDismissedStalePlanBanner(true)}
                className="text-faint px-1"
              >
                ×
              </button>
            </div>
          </div>
        )}

        {voicePending.data && voicePending.data.totalCount > 0 && (
        <div className="border-accent/40 bg-accent-soft/40 mb-3 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[12px]">
          <span className="text-ink font-medium">
            {voicePending.data.totalCount} voice{' '}
            {voicePending.data.totalCount === 1 ? 'item' : 'items'} pending approval
          </span>
          <button
            type="button"
            onClick={() => setPendingVoiceOpen(true)}
            className="text-accent shrink-0 font-semibold underline underline-offset-4"
          >
            Review
          </button>
        </div>
      )}

      {weighInAlert && (
          <div className="bg-raised border-line mb-3 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[12px]">
            <span className="text-muted">{weighInAlert}</span>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => navigate('/trends')}
                className="text-accent font-semibold underline underline-offset-4"
              >
                Trends
              </button>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => setDismissedWeighBanner(true)}
                className="text-faint px-1"
              >
                ×
              </button>
            </div>
          </div>
        )}

        {day.isPending && <Spinner />}
        {day.isError && <ErrorNote>Couldn't load this day.</ErrorNote>}

        {day.data && (
          <div className="space-y-3">
            <Card>
              <DaySummary
                totals={day.data.totals}
                eaten={day.data.eaten}
                planned={day.data.planned}
                missing={day.data.missing}
                goal={day.data.goal}
                maintenance={maintenance}
                focus={focus}
                onFocus={setFocus}
              />
              <DayTimeline entries={allEntries} date={date} />
            </Card>

            <div className="space-y-2">
              {day.data.slots.map((slot) => {
                const entries = slot.entries;
                const meta = MACRO_META[focus];
                const total = round(
                  entries.reduce((a, e) => a + (e[focus] ?? 0), 0),
                  focus === 'kcal' ? 0 : 1,
                );
                const plannedCount = entries.filter((e) => e.status === 'planned').length;
                const eatenTotal = round(
                  entries
                    .filter((e) => e.status === 'eaten')
                    .reduce((a, e) => a + (e[focus] ?? 0), 0),
                  focus === 'kcal' ? 0 : 1,
                );
                const targeted =
                  drag.state !== null &&
                  drag.state.over === slot.id &&
                  drag.state.from !== slot.id;
                const split = {
                  fatG: entries.reduce((a, e) => a + e.fatG, 0),
                  carbsG: entries.reduce((a, e) => a + e.carbsG, 0),
                  proteinG: entries.reduce((a, e) => a + e.proteinG, 0),
                };
                const foldable = entries.length > 0;
                const folded = foldable && collapsed.includes(slot.id);
                const timeLabel = formatTime12h(slot.defaultTime);

                return (
                  <section
                    key={slot.id}
                    ref={drag.register(slot.id, slot.id)}
                    className={`rounded-card px-3 py-1 ${
                      targeted ? 'bg-accent-soft' : 'bg-card'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 pl-1">
                      <h2 className="min-w-0 shrink text-sm font-semibold">
                        <button
                          type="button"
                          onClick={() => setFolded(slot.id, !folded)}
                          disabled={!foldable}
                          aria-expanded={foldable ? !folded : undefined}
                          aria-controls={`slot-${slot.id}-entries`}
                          className="text-ink flex min-h-11 items-center gap-1.5 py-2 text-left"
                        >
                          <span className="truncate">{slot.name}</span>
                          {timeLabel && (
                            <span className="text-faint shrink-0 text-[11px] font-normal">
                              {timeLabel}
                            </span>
                          )}
                          {slot.defaultState === 'active' && (
                            <span className="bg-surface text-faint shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium">
                              Default
                            </span>
                          )}
                          {foldable && (
                            <svg
                              viewBox="0 0 24 24"
                              className={`text-faint size-3 shrink-0 ${folded ? '' : 'rotate-180'}`}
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
                        <MacroSplit {...split} className="hidden w-12 shrink-0 sm:flex" />
                      )}

                      <div className="ml-auto flex shrink-0 items-center gap-1">
                        {entries.length > 0 && (
                          <span
                            className="figure text-xs font-medium"
                            style={{ color: meta.color }}
                          >
                            {plannedCount > 0 && eatenTotal > 0 ? `${eatenTotal}/` : ''}
                            {total} {meta.unit}
                          </span>
                        )}

                        {plannedCount > 0 && (
                          <button
                            type="button"
                            aria-label={`Mark all in ${slot.name} as eaten`}
                            title="Mark meal eaten"
                            disabled={confirmSlot.isPending}
                            onClick={() => confirmSlot.mutate(slot.id)}
                            className="press border-accent/40 bg-accent-soft text-accent inline-flex min-h-8 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium"
                          >
                            <CheckIcon className="size-3.5" />
                            Eat
                          </button>
                        )}

                        <SlotOverflowMenu
                          slot={slot}
                          prevDayLabel={date === today ? "yesterday's" : "previous day's"}
                          open={openMenuSlot === slot.id}
                          onToggle={() =>
                            setOpenMenuSlot((prev) => (prev === slot.id ? null : slot.id))
                          }
                          onClose={() => setOpenMenuSlot(null)}
                          onSaveFavorite={() => setSavingFavorite(slot)}
                          onSaveDefault={() => saveAsDefault.mutate(slot)}
                          onEditDefault={() => navigate(`/defaults/${slot.id}`)}
                          onSkipDefault={() =>
                            overrideDefault.mutate({ slotId: slot.id, mode: 'skip' })
                          }
                          onRestoreDefault={() =>
                            overrideDefault.mutate({ slotId: slot.id, mode: 'restore' })
                          }
                          onCopyMeal={() => setCopyTarget({ slot })}
                          onRepeatYesterday={() => handleRepeatSlot(slot)}
                        />

                        <button
                          type="button"
                          aria-label={`Add to ${slot.name}`}
                          onClick={() => {
                            setFolded(slot.id, false);
                            navigate(
                              `/add?date=${date}&slot=${slot.id}&focus=${Date.now()}`,
                            );
                          }}
                          className="press text-accent active:bg-accent-soft -mr-1 grid size-10 shrink-0 place-items-center rounded-full"
                        >
                          <PlusIcon className="size-5" />
                        </button>
                      </div>
                    </div>

                    {slot.defaultState === 'skipped' && (
                      <div className="mb-2 flex items-center justify-between rounded-xl bg-surface/70 px-3 py-1.5 text-[12px]">
                        <span className="text-faint">Default meal skipped for today</span>
                        <button
                          type="button"
                          onClick={() =>
                            overrideDefault.mutate({ slotId: slot.id, mode: 'restore' })
                          }
                          className="text-accent font-medium underline underline-offset-4"
                        >
                          Restore
                        </button>
                      </div>
                    )}

                    {entries.length > 0 && !folded && (
                      <ul
                        id={`slot-${slot.id}-entries`}
                        className="grid grid-cols-2 gap-1.5 pb-2"
                      >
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
                              slotId: slot.id,
                            })}
                            onMarkEaten={() => markItemEaten(entry)}
                            onOpen={() => {
                              if (drag.consumeClick()) return;
                              setEditing(entry);
                            }}
                          />
                        ))}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>

            <DayNoteCard
              key={date}
              note={day.data.note}
              pending={setDayNote.isPending}
              onSave={(next) => setDayNote.mutate(next)}
            />

            {allEntries.length > 0 && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  onClick={() => setCopyTarget({})}
                  className="text-muted active:text-ink border-line rounded-full border px-3.5 py-1.5 text-[12px]"
                >
                  Copy day to dates…
                </button>
              </div>
            )}

            {allEntries.length === 0 && (
              <div className="flex justify-center pt-1">
                <Button type="button" onClick={() => navigate(`/add?date=${date}`)}>
                  Add food
                </Button>
              </div>
            )}

            {day.data.totals.kcal === 0 && !day.data.goal && (
              <div className="space-y-2 text-center">
                <Empty title="No goal set yet">
                  Set one in Settings to see how the day is tracking.
                </Empty>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => navigate('/settings')}
                >
                  Set daily goal
                </Button>
              </div>
            )}

            <p className="text-faint pt-0.5 text-center text-[11px]">
              Swipe to change day · Tap date to jump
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
        <Suspense fallback={null}>
          <EntrySheet entry={editing} date={date} onClose={() => setEditing(null)} />
        </Suspense>
      )}

      {confirmRepeatSlot && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setConfirmRepeatSlot(null)}
        >
          <div
            className="bg-card border-line w-full max-w-xs space-y-4 rounded-2xl border p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h2 className="text-ink text-base font-semibold">
                Repeat {date === today ? "yesterday's" : "previous day's"} {confirmRepeatSlot.name}?
              </h2>
              <p className="text-muted text-[13px]">
                {confirmRepeatSlot.defaultState === 'active'
                  ? `${confirmRepeatSlot.name} already has your default meal active ${date === today ? 'today' : 'on this day'}. Replace the default or add alongside?`
                  : `${confirmRepeatSlot.name} already has ${confirmRepeatSlot.entries.length} ${confirmRepeatSlot.entries.length === 1 ? 'item' : 'items'} ${date === today ? 'today' : 'on this day'}.`}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              {confirmRepeatSlot.defaultState === 'active' && (
                <button
                  type="button"
                  disabled={repeatYesterday.isPending}
                  onClick={() =>
                    repeatYesterday.mutate({
                      slotId: confirmRepeatSlot.id,
                      replaceDefault: true,
                    })
                  }
                  className="bg-accent text-surface min-h-11 rounded-xl text-sm font-semibold disabled:opacity-50"
                >
                  Replace default
                </button>
              )}
              <button
                type="button"
                disabled={repeatYesterday.isPending}
                onClick={() =>
                  repeatYesterday.mutate({ slotId: confirmRepeatSlot.id })
                }
                className={`min-h-11 rounded-xl text-sm font-semibold disabled:opacity-50 ${
                  confirmRepeatSlot.defaultState === 'active'
                    ? 'border-line text-ink border'
                    : 'bg-accent text-surface'
                }`}
              >
                {confirmRepeatSlot.defaultState === 'active'
                  ? 'Add alongside'
                  : 'Add anyway'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmRepeatSlot(null)}
                className="border-line text-muted min-h-11 rounded-xl border text-sm font-medium"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {longPressEntry && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="entry-actions-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={closeLongPress}
        >
          <div
            className="bg-card border-line w-full max-w-xs space-y-4 rounded-2xl border p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h2
                id="entry-actions-title"
                className="text-ink text-base font-semibold"
              >
                {longPressEntry.food.name}
              </h2>
              <p className="text-muted text-[13px]">
                {formatAmount(longPressEntry.grams, longPressEntry.food.gramsUnknown)} ·{' '}
                {Math.round(longPressEntry.kcal)} kcal
              </p>
              {longPressEntry.fromDefault && (
                <p className="text-faint text-[12px]">
                  Default meal item. Move and Remove apply to this day only.
                </p>
              )}
            </div>
            {longPressMoving ? (
              <div className="space-y-2">
                <p className="text-muted text-[13px] font-medium">Move to</p>
                {(day.data?.slots ?? [])
                  .filter((s) => s.id !== longPressEntry.slotId)
                  .map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      disabled={update.isPending || materializeDefault.isPending}
                      onClick={() => {
                        const target = longPressEntry;
                        closeLongPress();
                        moveEntryToSlot(target, s.id);
                        showNotice(`Moved ${target.food.name} to ${s.name}`);
                      }}
                      className="bg-accent text-surface min-h-11 w-full rounded-xl text-sm font-semibold disabled:opacity-50"
                    >
                      {s.name}
                    </button>
                  ))}
                <button
                  type="button"
                  onClick={() => setLongPressMoving(false)}
                  className="border-line text-muted active:bg-surface min-h-11 w-full rounded-xl border text-sm font-medium"
                >
                  Back
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <button
                  type="button"
                  disabled={add.isPending}
                  onClick={() => {
                    const target = longPressEntry;
                    closeLongPress();
                    add.mutate({
                      foodId: target.food.id,
                      grams: target.grams,
                      slotId: target.slotId,
                      loggedOn: date,
                      status: target.status,
                      ...(target.gramsEstimated ? { gramsEstimated: true } : {}),
                    });
                  }}
                  className="bg-accent text-surface min-h-11 w-full rounded-xl text-sm font-semibold disabled:opacity-50"
                >
                  Add another
                </button>
                {(day.data?.slots.length ?? 0) > 1 && (
                  <button
                    type="button"
                    onClick={() => setLongPressMoving(true)}
                    className="border-accent/50 text-accent active:bg-surface min-h-11 w-full rounded-xl border text-sm font-semibold"
                  >
                    Move to…
                  </button>
                )}
                <button
                  type="button"
                  disabled={remove.isPending || materializeDefault.isPending}
                  onClick={() => {
                    const target = longPressEntry;
                    closeLongPress();
                    if (target.fromDefault && target.defaultItemId) {
                      // Removes this default item for this day only; the default meal is unchanged.
                      materializeDefault.mutate({
                        slotId: target.slotId,
                        date,
                        defaultItemId: target.defaultItemId,
                        action: 'delete',
                      });
                    } else {
                      remove.mutate(target.id);
                    }
                  }}
                  className="bg-danger text-surface min-h-11 w-full rounded-xl text-sm font-semibold disabled:opacity-50"
                >
                  Remove
                </button>
                <button
                  type="button"
                  onClick={closeLongPress}
                  className="border-line text-muted active:bg-surface min-h-11 w-full rounded-xl border text-sm font-medium"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {copyTarget && day.data && (
        <Suspense fallback={null}>
          <CopySheet
            fromDate={date}
            slots={copyTarget.slot ? [copyTarget.slot] : day.data.slots}
            singleSlot={copyTarget.slot}
            onClose={() => setCopyTarget(null)}
          />
        </Suspense>
      )}

      {savingFavorite && (
        <Suspense fallback={null}>
          <SaveFavoriteSheet
            slot={savingFavorite}
            onSaved={(created) => {
              showNotice(`Saved "${created.name}" to Favorite meals`);
              setApplyingFavorite(created);
            }}
            onClose={() => setSavingFavorite(null)}
          />
        </Suspense>
      )}

      {applyingFavorite && (
        <Suspense fallback={null}>
          <ApplyFavoriteSheet
            meal={applyingFavorite}
            initialDate={date}
            initialSlotId={applyingFavorite.defaultSlotId ?? undefined}
            defaultMultiDay
            onApplied={(res) =>
              showNotice(
                `Planned "${applyingFavorite.name}" across ${res.days} ${res.days === 1 ? 'day' : 'days'}`,
              )
            }
            onClose={() => setApplyingFavorite(null)}
          />
        </Suspense>
      )}
      {day.data?.slots.some((s) => s.entries.some((e) => e.food.source === 'fatsecret')) && (
        <div className="pt-2 text-center">
          <SourceCredit source="fatsecret" />
        </div>
      )}

      {pendingVoiceOpen && voicePending.data && (
        <Suspense fallback={null}>
          <VoicePendingSheet
            queue={voicePending.data}
            today={today}
            onClose={() => setPendingVoiceOpen(false)}
            onNotice={showNotice}
          />
        </Suspense>
      )}

      {/* Pinned bottom-left barcode scanner FAB, mirroring VoiceLogButton on bottom-right */}
      <div className="pointer-events-none fixed bottom-24 left-4 z-20">
        <button
          type="button"
          onClick={() => navigate(`/add?date=${date}&scan=1`)}
          aria-label="Scan a barcode"
          title="Scan a barcode"
          className="bg-accent text-surface pointer-events-auto grid size-14 select-none place-items-center rounded-full shadow-lg transition-transform active:scale-95"
        >
          <svg
            viewBox="0 0 24 24"
            className="size-6"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden
          >
            <path
              d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M11 8v8M15 8v8"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>

      <VoiceLogButton date={date} onLogged={showNotice} />
    </div>
  );
}

function SlotOverflowMenu({
  slot,
  prevDayLabel,
  open,
  onToggle,
  onClose,
  onSaveFavorite,
  onSaveDefault,
  onEditDefault,
  onSkipDefault,
  onRestoreDefault,
  onCopyMeal,
  onRepeatYesterday,
}: {
  slot: DaySlotResponse;
  prevDayLabel: string;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onSaveFavorite: () => void;
  onSaveDefault: () => void;
  onEditDefault: () => void;
  onSkipDefault: () => void;
  onRestoreDefault: () => void;
  onCopyMeal: () => void;
  onRepeatYesterday: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  const items: { label: string; onClick: () => void }[] = [
    { label: `Repeat ${prevDayLabel} ${slot.name}`, onClick: onRepeatYesterday },
  ];
  if (slot.entries.length > 0) {
    items.push({ label: 'Save as favorite meal…', onClick: onSaveFavorite });
    items.push({ label: 'Copy meal to dates…', onClick: onCopyMeal });
    if (slot.defaultState !== 'active') {
      items.push({ label: 'Save as default meal', onClick: onSaveDefault });
    }
  }
  items.push({ label: 'Edit default meal', onClick: onEditDefault });
  if (slot.defaultState === 'active') {
    items.push({ label: 'Skip default today', onClick: onSkipDefault });
  } else if (slot.defaultState === 'skipped' || slot.defaultState === 'overridden') {
    items.push({ label: 'Restore default meal', onClick: onRestoreDefault });
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={`${slot.name} options`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={onToggle}
        className="press text-faint active:bg-surface grid size-9 place-items-center rounded-full"
      >
        <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
          <circle cx="5" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="19" cy="12" r="1.8" />
        </svg>
      </button>
      {open && (
        <ul
          role="menu"
          className="bg-raised border-line absolute right-0 top-full z-30 mt-1 min-w-48 overflow-hidden rounded-xl border py-1 shadow-lg"
        >
          {items.map((item) => (
            <li key={item.label} role="none">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClose();
                  item.onClick();
                }}
                className="text-ink active:bg-surface flex min-h-11 w-full items-center px-4 text-left text-[13px]"
              >
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function EntryTile({
  entry,
  focus,
  arriving,
  dragging,
  dragProps,
  onMarkEaten,
  onOpen,
}: {
  entry: LogEntryResponse;
  focus: MacroFocus;
  arriving: boolean;
  dragging: boolean;
  dragProps: { onPointerDown: (e: React.PointerEvent) => void };
  onMarkEaten: () => void;
  onOpen: () => void;
}) {
  const meta = MACRO_META[focus];
  const isPlanned = entry.status === 'planned';
  return (
    <li
      className={`relative ${dragging ? 'opacity-40' : ''} ${arriving ? 'animate-entry-in' : ''}`}
    >
      <div
        className={`flex h-full min-h-14 w-full items-stretch rounded-xl ${
          isPlanned
            ? 'border-accent/45 bg-surface/80 border border-dashed'
            : 'bg-raised/60'
        }`}
      >
        <button
          type="button"
          {...dragProps}
          onClick={onOpen}
          className={`press no-callout active:bg-raised flex min-w-0 flex-1 items-center rounded-xl py-1.5 text-left select-none ${
            isPlanned ? 'gap-1.5 px-1.5' : 'gap-2 px-2'
          }`}
        >
          <FoodIcon
            size={isPlanned ? 'xs' : 'sm'}
            foodId={entry.food.id}
            hasPhoto={entry.food.hasPhoto}
            hasManualPhoto={entry.food.hasManualPhoto}
            photoVersion={entry.food.photoVersion}
            barcode={entry.food.barcode}
            iconOverride={entry.food.iconOverride}
            attributes={entry.food.attributes}
            name={entry.food.name}
            brand={entry.food.brand}
          />
          <span className="flex min-w-0 flex-1 flex-col justify-between gap-1">
            <span className="flex items-start gap-1">
              <span className="text-ink line-clamp-2 text-[13px] leading-snug">
                {entry.food.name}
              </span>
              {entry.note && (
                <NoteIcon
                  title={entry.note}
                  className="text-faint mt-0.5 size-3 shrink-0"
                />
              )}
            </span>
            <span className="flex items-center gap-1.5 text-[11px]">
              {!isPlanned && (
                <span className="text-faint nums mr-auto flex min-w-0 items-center gap-1 truncate">
                  <AboutMark show={entry.gramsEstimated} />
                  {formatAmount(entry.grams, entry.food.gramsUnknown)}
                  {(entry.food.estimated || entry.food.oneOff) && (
                    <SourceBadge
                      source={entry.food.source}
                      estimated={entry.food.estimated}
                      oneOff={entry.food.oneOff}
                    />
                  )}
                </span>
              )}
              <BalanceDot entry={entry} />
              <span
                className="figure shrink-0 text-[12px]"
                style={{ color: focus === 'kcal' ? 'var(--color-muted)' : meta.color }}
              >
                {entry[focus] === null ? (
                  <span className="text-faint">?</span>
                ) : (
                  <>
                    {round(entry[focus], focus === 'kcal' ? 0 : 1)}
                    <span className="text-faint text-[10px]"> {meta.unit}</span>
                  </>
                )}
                {focus === 'netCarbsG' && (
                  <span className="text-faint text-[10px]">
                    {' '}
                    · tot {round(entry.carbsG)}
                  </span>
                )}
              </span>
            </span>
          </span>
        </button>

        {isPlanned && (
          <button
            type="button"
            aria-label={`Mark ${entry.food.name} as eaten`}
            title="Mark as eaten"
            onClick={(e) => {
              e.stopPropagation();
              onMarkEaten();
            }}
            className="press border-accent/25 text-accent active:bg-accent-soft grid w-8 shrink-0 place-items-center rounded-r-xl border-l border-dashed"
          >
            <CheckIcon className="size-4" />
          </button>
        )}
      </div>
    </li>
  );
}

function BalanceDot({ entry }: { entry: LogEntryResponse }) {
  if (!isHighProtein(entry)) return null;
  const label = 'High protein (10+ g per 100 kcal)';
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="size-1.5 shrink-0 rounded-full"
      style={{ background: 'var(--color-lean)' }}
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

function CheckIcon({ className }: { className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M5 13l4 4L19 7" />
    </svg>
  );
}

function NoteIcon({ className, title }: { className: string; title: string }) {
  return (
    <span role="img" aria-label={`Note: ${title}`} title={title} className="inline-flex">
      <svg
        viewBox="0 0 24 24"
        className={className}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M4 6h16M4 12h16M4 18h10" />
      </svg>
    </span>
  );
}

function DayNoteCard({
  note,
  pending,
  onSave,
}: {
  note: string | null;
  pending: boolean;
  onSave: (next: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note ?? '');

  useEffect(() => {
    if (!editing) setDraft(note ?? '');
  }, [note, editing]);

  const commit = () => {
    const clean = draft.trim();
    const next = clean.length > 0 ? clean : null;
    setEditing(false);
    if (next !== (note ?? null)) onSave(next);
  };

  if (!editing && !note) {
    return (
      <div className="flex justify-center">
        <button
          type="button"
          onClick={() => {
            setDraft('');
            setEditing(true);
          }}
          className="text-faint active:text-ink text-[12px] underline underline-offset-4"
        >
          + Add day note
        </button>
      </div>
    );
  }

  return (
    <Card>
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted text-[12px] font-medium">Day note</span>
        {!editing ? (
          <button
            type="button"
            onClick={() => {
              setDraft(note ?? '');
              setEditing(true);
            }}
            className="text-accent text-[12px] font-medium"
          >
            Edit
          </button>
        ) : (
          <div className="flex items-center gap-3">
            {note && (
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setEditing(false);
                  onSave(null);
                }}
                className="text-danger text-[12px]"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setDraft(note ?? '');
                setEditing(false);
              }}
              className="text-muted text-[12px]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={commit}
              className="text-accent text-[12px] font-medium"
            >
              {pending ? 'Saving…' : 'Save'}
            </button>
          </div>
        )}
      </div>

      {editing ? (
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={3}
          maxLength={2000}
          placeholder="Travel, workout, dining out, how you felt…"
          className="bg-surface border-line text-ink focus:border-accent mt-2 w-full rounded-xl border px-3 py-2 text-[13px] focus:outline-none"
        />
      ) : (
        <p className="text-ink mt-1.5 whitespace-pre-wrap text-[13px] leading-relaxed">
          {note}
        </p>
      )}
    </Card>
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
