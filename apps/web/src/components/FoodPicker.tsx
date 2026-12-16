import {
  FOOD_STATE_LABELS,
  inferFoodState,
  matchFoods,
  netCarbsPer100g,
  parseStrictNumber,
  round,
  formatAmount,
  type AllergenKey,
  type BarcodeConflictItem,
  type BarcodeScanItem,
  type EntryStatus,
  type ExternalCandidate,
  type FoodResponse,
  type FoodSearchResponse,
  type MealSlotResponse,
  toDateKey,
} from '@eats/shared';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { BarcodeScanner } from './BarcodeScanner.tsx';
import { BottomBar, BottomBarSpacer } from './BottomBar.tsx';
import { Sheet } from './Sheet.tsx';
import { SourceBadge } from './SourceBadge.tsx';
import { FoodName, ROW } from './FoodRow.tsx';
import { AmountUnitInput } from './AmountUnitInput.tsx';
import { FoodScalePanel } from './FoodScale.tsx';
import {
  AvoidAllergenBadge,
  FoodAttributesDetail,
} from './FoodAttributes.tsx';
import { FoodCurationEditor } from './FoodCurationEditor.tsx';
import { FoodIcon } from './FoodIcon.tsx';
import { SourceCredit } from './SourceCredit.tsx';
import { Button, Empty, ErrorNote, EstimatedMark, Field, Spinner, StepperField, selectInputContents } from './ui.tsx';
import { AddSplitButton } from './MealMenu.tsx';
import { AddPlate, WeighList } from './WeighIn.tsx';
import { api, ApiError } from '../lib/api.ts';
import {
  keys,
  useLogMutations,
  useProfile,
  useUsuals,
} from '../lib/queries.ts';
import { useWeighIn, type Slot } from '../lib/useWeighIn.ts';

/** Compute the one-tap quantity in grams shown on a food row (Phase 13 WS1). */
function defaultRowGrams(f: FoodResponse): number {
  if (f.gramsUnknown) return f.lastLoggedGrams ?? 100;
  return f.lastLoggedGrams ?? f.servings[0]?.grams ?? 100;
}

/** Format a food row's one-tap quantity + label kcal preview. */
function formatRowPreview(f: FoodResponse): { grams: number; label: string; kcal: number } {
  const grams = defaultRowGrams(f);
  const kcal = Math.round((f.kcal100g * grams) / 100);
  const label = f.gramsUnknown
    ? `${round(grams / 100, 2)} ${grams === 100 ? 'serving' : 'servings'}`
    : `${round(grams)} g`;
  return { grams, label, kcal };
}

/**
 * Search, scan, recents and the amount sheet -- everything needed to put a
 * food on the log (eaten or planned).
 */
export function FoodPicker({
  date,
  slot,
  slots,
  autoFocusToken,
  initialFoodId,
  onInitialFoodHandled,
  scanning,
  onScanClose,
  onDone,
  eatenAt,
}: {
  date: string;
  slot: MealSlotResponse;
  slots: MealSlotResponse[];
  /** When it was eaten, if not now. */
  eatenAt?: string;
  /** Changing this refocuses the search field; undefined never focuses. */
  autoFocusToken?: string | number;
  /** Food ID just created from an unknown barcode or copy-to-edit: open straight into amount entry. */
  initialFoodId?: string;
  onInitialFoodHandled?: () => void;
  /** The barcode scanner is open; the page has the button for it. */
  scanning: boolean;
  onScanClose: () => void;
  onDone: () => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<{
    food: FoodResponse;
    barcode?: string;
    conflicts?: BarcodeConflictItem[];
  } | null>(null);
  const weighIn = useWeighIn(date, slot.id);

  // One-flow scan-to-log: after saving a newly created food from an unknown
  // barcode, open it straight into the amount sheet ready to log.
  const initialFood = useQuery({
    queryKey: ['food', initialFoodId],
    queryFn: () => api.food(initialFoodId as string),
    enabled: Boolean(initialFoodId),
  });
  useEffect(() => {
    if (!initialFood.data) return;
    setPicked({ food: initialFood.data, barcode: initialFood.data.barcode ?? undefined });
    onInitialFoodHandled?.();
  }, [initialFood.data, onInitialFoodHandled]);

  /** Back to search, empty, ready for the next thing on the plate. */
  const toSearch = () => {
    setQuery('');
    searchRef.current?.focus();
  };

  const { add, addMany, remove, overrideDefault } = useLogMutations(date);
  /** The last quick-logged item or plate, while it can still be undone. */
  const [last, setLast] = useState<{
    entryIds: string[];
    label: string;
    slots?: Slot[];
    replacedDefaultSlotId?: string;
  } | null>(null);

  const defaultStatus: EntryStatus = date > toDateKey() ? 'planned' : 'eaten';

  /** One-tap inline + on any local/recent row: logs exactly the shown quantity. */
  const quickLog = (food: FoodResponse) => {
    const grams = defaultRowGrams(food);
    add.mutate(
      {
        foodId: food.id,
        grams,
        slotId: slot.id,
        status: defaultStatus,
        loggedOn: date,
        eatenAt,
      },
      {
        onSuccess: (entry) => {
          const amt = food.gramsUnknown
            ? `${round(grams / 100, 2)} srv`
            : `${round(grams)} g`;
          setLast({
            entryIds: [entry.id],
            label: `${amt} ${food.name}${entry.staleRefresh ? ' (checking label update…)' : ''}`,
          });
        },
      },
    );
  };

  /** Picking a food row opens the quantity/detail sheet (or fills a weigh-in slot). */
  const choose = (food: FoodResponse, barcode?: string) => {
    if (food.gramsUnknown || !weighIn.take(food, new Map())) {
      setPicked({ food, barcode });
      return;
    }
    setLast(null);
    toSearch();
  };

  /** The whole plate onto the log in one go. */
  const confirm = (plateSlots: Slot[]) => {
    addMany.mutate(
      {
        entries: plateSlots.map((s) => ({
          foodId: s.food!.id,
          grams: s.grams,
          slotId: slot.id,
          status: defaultStatus,
          loggedOn: date,
          eatenAt,
        })),
      },
      {
        onSuccess: (entries) => {
          const label =
            plateSlots.length === 1
              ? `${round(plateSlots[0]!.grams)} g ${plateSlots[0]!.food!.name}`
              : `${plateSlots.length} foods`;
          setLast({ entryIds: entries.map((e) => e.id), label, slots: plateSlots });
          weighIn.clear(plateSlots);
        },
      },
    );
  };

  /** Not what you meant: off the log. Sequentially deletes entries BEFORE restoring any skipped default. */
  const undoMutation = useMutation({
    mutationFn: async (target: NonNullable<typeof last>) => {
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
      return target;
    },
    onSuccess: (target) => {
      void qc.invalidateQueries({ queryKey: keys.day(date) });
      void qc.invalidateQueries({ queryKey: ['summary'] });
      void qc.invalidateQueries({ queryKey: ['recent'] });
      if (target.slots) weighIn.restore(target.slots);
      setLast(null);
    },
  });

  const undo = () => {
    if (!last || undoMutation.isPending) return;
    undoMutation.mutate(last);
  };

  const guesses = new Map<string, FoodResponse>();
  const open = weighIn.slots.filter((s) => !s.food);
  const next = weighIn.tapped ?? open[0] ?? null;

  // Pinned staples + frequency-ranked usuals + strictly last-logged recents (Phase 14 WS2).
  const usualsQuery = useUsuals();
  const pinnedList = usualsQuery.data?.pinned ?? [];
  const usualList = usualsQuery.data?.usuals ?? [];
  const recentList = usualsQuery.data?.recents ?? [];
  const [listMode, setListMode] = useState<'usuals' | 'recents'>('usuals');
  const [reorderingPins, setReorderingPins] = useState(false);
  const [dragPinId, setDragPinId] = useState<string | null>(null);
  const [dragOverPinId, setDragOverPinId] = useState<string | null>(null);

  const togglePin = useMutation({
    mutationFn: (vars: { id: string; pinned: boolean }) =>
      api.updateFoodPrefs(vars.id, { pinned: vars.pinned }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.usuals });
      void qc.invalidateQueries({ queryKey: keys.myFoods });
    },
  });

  const reorderPins = useMutation({
    mutationFn: (foodIds: string[]) => api.reorderPinnedFoods(foodIds),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.usuals }),
  });

  const dropPinOn = (sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    const ids = pinnedList.map((f) => f.id);
    const fromIdx = ids.indexOf(sourceId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved!);
    reorderPins.mutate(ids);
  };

  const movePin = (idx: number, delta: number) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= pinnedList.length) return;
    const ids = pinnedList.map((f) => f.id);
    const [moved] = ids.splice(idx, 1);
    ids.splice(nextIdx, 0, moved!);
    reorderPins.mutate(ids);
  };

  const currentDay = useQuery({
    queryKey: keys.day(date),
    queryFn: ({ signal }) => api.day(date, signal),
    staleTime: 30_000,
  });
  const curSlotOnDay = currentDay.data?.slots.find((s) => s.id === slot.id);
  const [confirmRepeat, setConfirmRepeat] = useState<'occupied' | 'default' | null>(null);

  const repeatYesterday = useMutation({
    mutationFn: (opts?: { replaceDefault?: boolean }) =>
      api.repeatYesterday({ date, slotId: slot.id, ...opts }),
    onSuccess: (res) => {
      setConfirmRepeat(null);
      void qc.invalidateQueries({ queryKey: keys.day(date) });
      void qc.invalidateQueries({ queryKey: ['summary'] });
      void qc.invalidateQueries({ queryKey: ['recent'] });
      if (res.copied > 0) {
        setLast({
          label: `${res.copied} ${res.copied === 1 ? 'item' : 'items'} from yesterday`,
          entryIds: res.entryIds,
          replacedDefaultSlotId: res.replacedDefault ? slot.id : undefined,
        });
      }
    },
  });

  const handleRepeatClick = () => {
    if (currentDay.isPending || !currentDay.data) return;
    if (curSlotOnDay?.defaultState === 'active') {
      setConfirmRepeat('default');
      return;
    }
    if ((curSlotOnDay?.entries.length ?? 0) > 0) {
      setConfirmRepeat('occupied');
      return;
    }
    repeatYesterday.mutate({});
  };

  // Runs again on every repeat tap, because the token changes each time.
  useEffect(() => {
    if (autoFocusToken === undefined) return;
    searchRef.current?.focus();
  }, [autoFocusToken]);

  // Your foods are searched on the device, as you type. With Open Food Facts
  // on, nothing is shown until it has answered too, so the list arrives once
  // and whole; with it off, there is nothing to wait for.
  //
  // Trimmed, so "Lin " is the same search as "Lin" and not a second one.
  const typed = query.trim();
  const debounced = useDebounced(query, 200).trim();
  // Not while the field has moved on: these are answers to what is in it.
  const asking = typed.length >= 2 && debounced === typed;
  const mine = useQuery({ queryKey: keys.myFoods, queryFn: api.myFoods });
  const profile = useProfile();
  // On until known to be off.
  const useOff = profile.data?.useOff ?? true;
  // Any network source on: USDA, FatSecret, Open Food Facts.
  const useRemote =
    useOff || (profile.data?.useUsda ?? true) || (profile.data?.useFatsecret ?? true);
  const held = useQuery({
    queryKey: keys.search(typed, 'local'),
    queryFn: ({ signal }) => api.searchFoods(typed, 'local', signal),
    enabled: asking,
  });
  const remote = useQuery({
    queryKey: keys.search(typed, 'remote'),
    queryFn: ({ signal }) => api.searchFoods(typed, 'remote', signal),
    enabled: asking && useRemote,
  });
  const useFatsecret = profile.data?.useFatsecret ?? true;
  const autocomplete = useQuery({
    queryKey: keys.autocomplete(typed),
    queryFn: ({ signal }) => api.autocompleteFoods(typed, 8, signal),
    enabled: asking && useFatsecret && !/^\d{6,14}$/.test(typed.replace(/[\s-]/g, '')),
    staleTime: 10 * 60_000,
    retry: false,
  });
  // Nothing from the device until the source switches are known, or a food
  // from a source switched off could flash up.
  const instant = useMemo(
    () => (mine.data && profile.data ? matchFoods(mine.data, typed, profile.data) : []),
    [mine.data, profile.data, typed],
  );
  // The server's extras go underneath, so a row never moves from under a
  // finger already on its way to it.
  const instantIds = new Set(instant.map((f) => f.id));
  const found: FoodResponse[] = [
    ...instant,
    ...(held.data?.local ?? []).filter((f) => !instantIds.has(f.id)),
  ];

  // A new search, or back to suggestions, starts at the top: the list under
  // you has changed, and its best match is the first row.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [typed]);

  // Resolve a scanned or typed barcode. Both incomplete products AND completely
  // unknown barcodes (404) route straight to New Food bound to that barcode so
  // you can snap its nutrition label and log in one flow.
  const resolve = useMutation({
    mutationFn: async (barcode: string) => {
      try {
        const res = await api.barcode(barcode);
        void qc.invalidateQueries({ queryKey: keys.barcodeScans });
        if (res.status === 'ok')
          return { food: res.food, barcode, conflicts: res.conflicts };
        // Everything Open Food Facts did have is worth carrying over, including
        // what it was missing: landing on a blank form with no explanation is
        // the part that makes a dud scan feel like a dead end.
        navigate(
          `/foods/new?barcode=${res.prefill.barcode}` +
            `&name=${encodeURIComponent(res.prefill.name)}` +
            `&brand=${encodeURIComponent(res.prefill.brand ?? '')}` +
            `&missing=${encodeURIComponent(res.prefill.missing.join(','))}` +
            (res.prefill.servingG ? `&serving=${res.prefill.servingG}` : '') +
            `&slot=${slot.id}&date=${date}`,
        );
        return null;
      } catch (err) {
        void qc.invalidateQueries({ queryKey: keys.barcodeScans });
        if (err instanceof ApiError && err.status === 404) {
          navigate(
            `/foods/new?barcode=${encodeURIComponent(barcode)}&notFound=1&slot=${slot.id}&date=${date}`,
          );
          return null;
        }
        throw err;
      }
    },
    onSuccess: (hit) =>
      hit &&
      setPicked({
        food: hit.food,
        barcode: hit.barcode,
        conflicts: hit.conflicts,
      }),
  });

  const typedBarcode = (() => {
    const cleaned = typed.replace(/[\s-]/g, '');
    return /^\d{6,14}$/.test(cleaned) ? cleaned : null;
  })();

  const handleContinuousDone = (items: { barcode: string; food: FoodResponse }[]) => {
    onScanClose();
    if (items.length === 0) return;
    if (items.length === 1) {
      choose(items[0]!.food, items[0]!.barcode);
      return;
    }
    const slots: Slot[] = items.map(({ food }) => ({
      id:
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : Math.random().toString(36).slice(2),
      grams: food.gramsUnknown
        ? 100
        : round(food.usualGrams ?? food.servings[0]?.grams ?? 100),
      food,
    }));
    weighIn.restore(slots);
  };

  const handlePickHistory = (item: BarcodeScanItem) => {
    onScanClose();
    if (item.food) choose(item.food, item.barcode);
    else resolve.mutate(item.barcode);
  };

  // A USDA or FatSecret hit is stored as a food when opened, then picked
  // like any other.
  const openExternal = useMutation({
    mutationFn: (c: ExternalCandidate) => api.openExternal(c.source, c.sourceId),
    onSuccess: (food) => choose(food),
  });

  /** One-tap + on a FatSecret/USDA search hit: opens/caches it and logs its default serving immediately. */
  const quickLogExternal = useMutation({
    mutationFn: (c: ExternalCandidate) => api.openExternal(c.source, c.sourceId),
    onSuccess: (food) => quickLog(food),
  });

  /** One-tap + on an OFF search hit: resolves barcode and logs its default serving immediately. */
  const quickLogOff = useMutation({
    mutationFn: async (barcode: string) => {
      const res = await api.barcode(barcode);
      void qc.invalidateQueries({ queryKey: keys.barcodeScans });
      if (res.status === 'ok') return res.food;
      navigate(
        `/foods/new?barcode=${res.prefill.barcode}` +
          `&name=${encodeURIComponent(res.prefill.name)}` +
          `&brand=${encodeURIComponent(res.prefill.brand ?? '')}` +
          `&missing=${encodeURIComponent(res.prefill.missing.join(','))}` +
          (res.prefill.servingG ? `&serving=${res.prefill.servingG}` : '') +
          `&slot=${slot.id}&date=${date}`,
      );
      return null;
    },
    onSuccess: (food) => {
      if (food) quickLog(food);
    },
  });

  const manual = () => navigate(`/foods/new?slot=${slot.id}&date=${date}`);

  const searchBar = (
    <div className="mb-3 space-y-2">
      <div className="bg-raised border-line focus-within:border-accent flex min-w-0 items-center overflow-hidden rounded-full border">
        <span className="text-faint pl-3.5" aria-hidden>
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        </span>
        <input
          ref={searchRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && typedBarcode) {
              e.preventDefault();
              resolve.mutate(typedBarcode);
            }
          }}
          placeholder={next ? `${round(next.grams)} g of…` : 'Search foods or barcode…'}
          type="search"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-label="Search foods"
          className="text-ink placeholder:text-faint min-h-11 min-w-0 flex-1 bg-transparent px-3 text-base focus:outline-none"
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              searchRef.current?.focus();
            }}
            aria-label="Clear search"
            className="text-faint grid size-10 shrink-0 place-items-center"
          >
            ×
          </button>
        )}
      </div>
      {weighIn.slots.length > 0 && (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <WeighList
              weighIn={weighIn}
              guesses={guesses}
              nextId={next?.id ?? null}
              onNext={toSearch}
            />
          </div>
          <AddPlate
            weighIn={weighIn}
            guesses={guesses}
            settling={false}
            mealLabel={slot.name}
            pending={addMany.isPending}
            onConfirm={confirm}
          />
        </div>
      )}
    </div>
  );

  const searching = typed.length >= 2;

  const results = searching ? (
    <SearchResults
      query={typed}
      local={found}
      localPending={held.isPending}
      localFailed={held.isError}
      remotePending={useRemote && remote.isPending}
      remote={remote}
      suggestions={autocomplete.data?.suggestions ?? []}
      avoidAllergens={profile.data?.avoidAllergens}
      typedBarcode={typedBarcode}
      onLookupBarcode={(code) => resolve.mutate(code)}
      onPickSuggestion={(term) => {
        setQuery(term);
        searchRef.current?.focus();
      }}
      onPickLocal={choose}
      onQuickLog={quickLog}
      quickLogging={add.isPending || quickLogExternal.isPending || quickLogOff.isPending}
      onPickOff={(barcode) => resolve.mutate(barcode)}
      onQuickLogOff={(barcode) => quickLogOff.mutate(barcode)}
      onPickExternal={(c) => openExternal.mutate(c)}
      onQuickLogExternal={(c) => quickLogExternal.mutate(c)}
      onAddManually={manual}
    />
  ) : (
    <div className="space-y-4">
      {/* Repeat yesterday one-tap action (Phase 14 WS2) */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={repeatYesterday.isPending || currentDay.isPending || !currentDay.data}
          onClick={handleRepeatClick}
          className="border-line bg-card active:bg-raised text-ink inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium disabled:opacity-50"
        >
          <span aria-hidden>↺</span>
          {repeatYesterday.isPending
            ? 'Copying…'
            : `Repeat yesterday’s ${slot.name}`}
        </button>
        <button
          type="button"
          onClick={manual}
          className="text-accent shrink-0 text-[12px] font-medium underline underline-offset-4"
        >
          New food
        </button>
      </div>

      {confirmRepeat && (
        <div className="border-amber-500/40 bg-amber-500/10 space-y-2 rounded-xl border p-3 text-[12px]">
          <p className="text-ink font-medium">
            {confirmRepeat === 'default'
              ? `${slot.name} already has your default meal active today. Replace today’s default or add alongside?`
              : `${slot.name} already has ${curSlotOnDay?.entries.length ?? 0} logged ${(curSlotOnDay?.entries.length ?? 0) === 1 ? 'item' : 'items'} today. Add yesterday’s items anyway?`}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmRepeat(null)}
              className="text-muted min-h-9 px-2.5 font-medium"
            >
              Cancel
            </button>
            {confirmRepeat === 'default' && (
              <button
                type="button"
                disabled={repeatYesterday.isPending}
                onClick={() => repeatYesterday.mutate({ replaceDefault: true })}
                className="bg-accent text-surface min-h-9 rounded-lg px-3 font-medium"
              >
                Replace default
              </button>
            )}
            <button
              type="button"
              disabled={repeatYesterday.isPending}
              onClick={() => repeatYesterday.mutate({})}
              className={`min-h-9 rounded-lg px-3 font-medium ${
                confirmRepeat === 'default'
                  ? 'border-line bg-surface text-ink border'
                  : 'bg-accent text-surface'
              }`}
            >
              {confirmRepeat === 'default' ? 'Add alongside' : 'Add anyway'}
            </button>
          </div>
        </div>
      )}

      {repeatYesterday.isSuccess && repeatYesterday.data.copied === 0 && (
        <p className="text-faint text-[12px]">
          Nothing to copy from yesterday&apos;s {slot.name}.
        </p>
      )}

      {/* Pinned staples grid (Phase 14 WS2) */}
      {pinnedList.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-muted text-[13px] font-medium">Pinned staples</h2>
            {pinnedList.length > 1 && (
              <button
                type="button"
                onClick={() => setReorderingPins((v) => !v)}
                className="text-accent text-[12px] font-medium underline underline-offset-4"
              >
                {reorderingPins ? 'Done' : 'Reorder'}
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            {pinnedList.map((f, idx) => {
              const preview = formatRowPreview(f);
              const isDropTarget = dragOverPinId === f.id && dragPinId !== f.id;
              return (
                <div
                  key={f.id}
                  data-pin-id={f.id}
                  className={`bg-card relative flex items-center gap-2 rounded-2xl border p-2 transition-colors ${
                    isDropTarget
                      ? 'border-accent bg-accent-soft'
                      : dragPinId === f.id
                        ? 'border-line opacity-50'
                        : 'border-line'
                  }`}
                >
                  <button
                    type="button"
                    disabled={reorderingPins}
                    onClick={() => !reorderingPins && choose(f)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:pointer-events-none"
                  >
                    <FoodIcon
                      foodId={f.id}
                      hasPhoto={f.hasPhoto}
                      hasManualPhoto={f.hasManualPhoto}
                      photoVersion={f.photoVersion}
                      barcode={f.barcode}
                      iconOverride={f.iconOverride}
                      attributes={f.attributes}
                      name={f.name}
                      brand={f.brand}
                      size="sm"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="text-ink line-clamp-2 block text-[12px] leading-tight font-medium">
                        {f.name}
                      </span>
                      <span className="text-faint nums block truncate text-[11px]">
                        {preview.label} · {preview.kcal}
                      </span>
                    </span>
                  </button>
                  {reorderingPins ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label={`Drag to reorder ${f.name}`}
                        onPointerDown={(e) => {
                          e.currentTarget.setPointerCapture(e.pointerId);
                          setDragPinId(f.id);
                          setDragOverPinId(f.id);
                        }}
                        onPointerMove={(e) => {
                          if (dragPinId !== f.id) return;
                          const hit = document
                            .elementFromPoint(e.clientX, e.clientY)
                            ?.closest<HTMLElement>('[data-pin-id]');
                          const overId = hit?.dataset.pinId ?? null;
                          if (overId && overId !== dragOverPinId) {
                            setDragOverPinId(overId);
                          }
                        }}
                        onPointerUp={(e) => {
                          if (dragPinId !== f.id) return;
                          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                            e.currentTarget.releasePointerCapture(e.pointerId);
                          }
                          const hit = document
                            .elementFromPoint(e.clientX, e.clientY)
                            ?.closest<HTMLElement>('[data-pin-id]');
                          const finalOverId = hit?.dataset.pinId ?? dragOverPinId;
                          if (finalOverId && finalOverId !== f.id) {
                            dropPinOn(f.id, finalOverId);
                          }
                          setDragPinId(null);
                          setDragOverPinId(null);
                        }}
                        onPointerCancel={() => {
                          setDragPinId(null);
                          setDragOverPinId(null);
                        }}
                        className="text-muted grid h-11 w-6 touch-none select-none cursor-grab place-items-center rounded text-base active:cursor-grabbing"
                      >
                        ⠿
                      </span>
                      <div className="flex flex-col gap-0.5">
                        <button
                          type="button"
                          data-pin-step
                          disabled={idx === 0 || reorderPins.isPending}
                          onClick={() => movePin(idx, -1)}
                          aria-label={`Move ${f.name} earlier`}
                          className="border-line text-muted grid size-6 place-items-center rounded border text-[11px] disabled:opacity-30"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          data-pin-step
                          disabled={idx === pinnedList.length - 1 || reorderPins.isPending}
                          onClick={() => movePin(idx, 1)}
                          aria-label={`Move ${f.name} later`}
                          className="border-line text-muted grid size-6 place-items-center rounded border text-[11px] disabled:opacity-30"
                        >
                          ↓
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={add.isPending}
                      onClick={() => quickLog(f)}
                      aria-label={`Log ${preview.label} of ${f.name}`}
                      className="bg-accent-soft text-accent active:bg-accent active:text-surface grid size-9 shrink-0 place-items-center rounded-full text-lg font-medium disabled:opacity-40"
                    >
                      +
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Frequency-ranked Usuals + strictly-last-logged Recents (Phase 14 WS2) */}
      <section>
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="bg-card border-line inline-flex rounded-full border p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => setListMode('usuals')}
              className={`min-h-8 rounded-full px-3 font-medium ${
                listMode === 'usuals' ? 'bg-accent text-surface' : 'text-muted'
              }`}
            >
              Usuals
            </button>
            <button
              type="button"
              onClick={() => setListMode('recents')}
              className={`min-h-8 rounded-full px-3 font-medium ${
                listMode === 'recents' ? 'bg-accent text-surface' : 'text-muted'
              }`}
            >
              Recent
            </button>
          </div>
          <span className="text-faint text-[11px]">
            {listMode === 'usuals' ? 'Most logged first' : 'Last logged first'}
          </span>
        </div>

        {usualsQuery.isPending && <Spinner />}
        {!usualsQuery.isPending &&
          (listMode === 'usuals' ? usualList : recentList).length === 0 && (
            <Empty title="Nothing logged yet">
              <p className="mb-3">Search, scan a barcode, or add a food yourself.</p>
              <Button variant="ghost" onClick={manual}>
                Add a new food
              </Button>
            </Empty>
          )}
        {(listMode === 'usuals' ? usualList : recentList).length > 0 && (
          <FoodList
            foods={listMode === 'usuals' ? usualList : recentList}
            onPick={choose}
            onQuickLog={quickLog}
            onTogglePin={(f) =>
              togglePin.mutate({
                id: f.id,
                pinned: f.pinnedOrder === null || f.pinnedOrder === undefined,
              })
            }
            quickLogging={add.isPending}
            avoidAllergens={profile.data?.avoidAllergens}
          />
        )}
      </section>
    </div>
  );

  return (
    <>
      {searchBar}

      {(resolve.isPending || openExternal.isPending) && <Spinner label="Looking it up…" />}
      {resolve.error instanceof ApiError && (
        <ErrorNote>{resolve.error.message}</ErrorNote>
      )}
      {openExternal.error instanceof ApiError && (
        <ErrorNote>{openExternal.error.message}</ErrorNote>
      )}
      {(add.error instanceof ApiError || addMany.error instanceof ApiError) && (
        <ErrorNote>
          {add.error instanceof ApiError
            ? add.error.message
            : (addMany.error as ApiError).message}
        </ErrorNote>
      )}

      {results}

      {last && (
        <>
          <BottomBarSpacer />
          <BottomBar>
            <p role="status" className="flex min-h-11 items-center gap-2 text-[13px]">
              <span className="text-accent" aria-hidden>
                ✓
              </span>
              <span className="text-muted min-w-0 flex-1 truncate">
                <span className="text-ink">{last.label}</span> added to {slot.name}
              </span>
              <button
                type="button"
                onClick={undo}
                className="text-accent min-h-11 shrink-0 px-1 font-medium underline underline-offset-4"
              >
                Undo
              </button>
            </p>
          </BottomBar>
        </>
      )}

      {scanning && (
        <BarcodeScanner
          allowContinuous
          showHistory
          onClose={onScanClose}
          onFound={(code) => {
            onScanClose();
            resolve.mutate(code);
          }}
          onContinuousDone={handleContinuousDone}
          onPickHistory={handlePickHistory}
        />
      )}

      {picked && (
        <QuantitySheet
          key={picked.food.id}
          food={picked.food}
          scannedBarcode={picked.barcode}
          conflicts={picked.conflicts}
          date={date}
          initialSlot={slot}
          slots={slots}
          eatenAt={eatenAt}
          onReassigned={(nextFood) =>
            setPicked({ food: nextFood, barcode: picked.barcode })
          }
          onClose={() => setPicked(null)}
          onDone={() => {
            setPicked(null);
            onDone();
          }}
        />
      )}
    </>
  );
}

function SearchResults({
  query,
  local,
  localPending,
  localFailed,
  remotePending,
  remote,
  suggestions,
  avoidAllergens,
  typedBarcode,
  onLookupBarcode,
  onPickSuggestion,
  onPickLocal,
  onQuickLog,
  quickLogging,
  onPickOff,
  onQuickLogOff,
  onPickExternal,
  onQuickLogExternal,
  onAddManually,
}: {
  query: string;
  local: FoodResponse[];
  localPending: boolean;
  localFailed: boolean;
  /** A network source is on and still loading; local results render immediately. */
  remotePending: boolean;
  /** USDA, FatSecret and Open Food Facts, in that order. */
  remote: UseQueryResult<FoodSearchResponse>;
  /** Autocomplete query suggestions from FatSecret Premier; empty in Basic mode. */
  suggestions: string[];
  avoidAllergens?: readonly AllergenKey[] | undefined;
  /** Non-null when the user typed 6–14 barcode digits into the search box. */
  typedBarcode: string | null;
  onLookupBarcode: (code: string) => void;
  onPickSuggestion: (term: string) => void;
  onPickLocal: (f: FoodResponse) => void;
  onQuickLog: (f: FoodResponse) => void;
  quickLogging: boolean;
  onPickOff: (barcode: string) => void;
  onQuickLogOff: (barcode: string) => void;
  onPickExternal: (c: ExternalCandidate) => void;
  onQuickLogExternal: (c: ExternalCandidate) => void;
  onAddManually: () => void;
}) {
  // Only consulted when nothing was found: a search that worked does not
  // need to explain itself.
  const profile = useProfile();

  const cleanSuggestions = useMemo(() => {
    const qLower = query.trim().toLowerCase();
    return suggestions.filter((s) => s.trim().toLowerCase() !== qLower).slice(0, 6);
  }, [query, suggestions]);

  const suggestionStrip =
    cleanSuggestions.length > 0 ? (
      <div className="space-y-1.5">
        <p className="text-faint text-[11px] font-medium">Suggestions</p>
        <div className="flex flex-wrap gap-1.5">
          {cleanSuggestions.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onPickSuggestion(s)}
              className="bg-surface border-line text-muted active:bg-raised min-h-8 rounded-full border px-3 py-1 text-[12px]"
            >
              {s}
            </button>
          ))}
        </div>
      </div>
    ) : null;

  const barcodeBanner = typedBarcode ? (
    <Button
      type="button"
      variant="ghost"
      className="mb-4 w-full"
      onClick={() => onLookupBarcode(typedBarcode)}
    >
      Look up barcode <span className="nums">{typedBarcode}</span>
    </Button>
  ) : null;

  if (local.length === 0 && localPending)
    return (
      <>
        {barcodeBanner}
        <Spinner />
      </>
    );
  if (local.length === 0 && localFailed)
    return (
      <>
        {barcodeBanner}
        <ErrorNote>Search failed. Try again.</ErrorNote>
      </>
    );
  const usda = remote.data?.usda ?? [];
  const fatsecret = remote.data?.fatsecret ?? [];
  const candidates = remote.data?.off ?? [];
  const down = [
    (remote.isError || remote.data?.usdaUnavailable) &&
      (profile.data?.useUsda ?? true) &&
      'USDA',
    (remote.isError || remote.data?.fatsecretUnavailable) &&
      (profile.data?.useFatsecret ?? true) &&
      'FatSecret',
    (remote.isError || remote.data?.offUnavailable) && (profile.data?.useOff ?? true) &&
      'Open Food Facts',
  ].filter((s): s is string => typeof s === 'string');

  const kept = local.filter((f) => !f.oneOff);
  const dishes = local.filter((f) => f.oneOff);
  const nothing =
    !remotePending &&
    local.length === 0 &&
    usda.length === 0 &&
    fatsecret.length === 0 &&
    candidates.length === 0;
  const allOff =
    profile.data &&
    !profile.data.useOff &&
    profile.data.useUsda === false &&
    profile.data.useFatsecret === false;
  if (nothing)
    return (
      <>
        {barcodeBanner}
        <Empty title="No matches">
          <p className="mb-3">Try a shorter search, or enter it yourself.</p>
          {allOff && (
            <p className="text-faint mb-3 text-xs">
              The food databases are switched off in Settings, so this searched only
              your own foods.
            </p>
          )}
          {/* Offered here as well as in the bar, because a search that found
              nothing is exactly when you want it. */}
          <Button variant="ghost" onClick={onAddManually}>
            Add a new food
          </Button>
        </Empty>
      </>
    );

  return (
    <div className="space-y-5">
      {barcodeBanner}
      {kept.length > 0 && (
        <section>
          <h2 className="text-muted mb-2 text-[13px] font-medium">Your foods</h2>
          <FoodList
            foods={kept}
            onPick={onPickLocal}
            onQuickLog={onQuickLog}
            quickLogging={quickLogging}
            avoidAllergens={avoidAllergens}
          />
        </section>
      )}
      {suggestionStrip}
      {remotePending && <Spinner label="Searching food databases…" />}
      {/* Only ever when nothing kept matched: the server sends them then. */}
      {dishes.length > 0 && (
        <section>
          <h2 className="text-muted mb-2 text-[13px] font-medium">
            Dishes you logged once
          </h2>
          <FoodList
            foods={dishes}
            onPick={onPickLocal}
            onQuickLog={onQuickLog}
            quickLogging={quickLogging}
            avoidAllergens={avoidAllergens}
          />
        </section>
      )}
      {fatsecret.length > 0 && (
        <section>
          <h2 className="text-muted mb-2 text-[13px] font-medium">FatSecret</h2>
          <CandidateList
            candidates={fatsecret}
            onPick={onPickExternal}
            onQuickLog={onQuickLogExternal}
            quickLogging={quickLogging}
            avoidAllergens={avoidAllergens}
          />
        </section>
      )}
      {usda.length > 0 && (
        <section>
          <h2 className="text-muted mb-2 text-[13px] font-medium">USDA</h2>
          <CandidateList
            candidates={usda}
            onPick={onPickExternal}
            onQuickLog={onQuickLogExternal}
            quickLogging={quickLogging}
            avoidAllergens={avoidAllergens}
          />
        </section>
      )}
      {candidates.length > 0 && (
        <section>
          <h2 className="text-muted mb-2 text-[13px] font-medium">Open Food Facts</h2>
          <ul className="divide-line divide-y">
            {candidates.map((c) => (
              <li key={c.barcode} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onPickOff(c.barcode)}
                  className={`${ROW} min-w-0 flex-1 gap-3`}
                >
                  <FoodIcon
                    attributes={c.thumb ? { images: { thumb: c.thumb } } : null}
                    name={c.name}
                    brand={c.brand}
                  />
                  <span className="min-w-0 flex-1 space-y-1 text-left">
                    <FoodName name={c.name} brand={c.brand} />
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="text-muted text-[12px]">Default serving</span>
                      <SourceBadge source="off" />
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  disabled={quickLogging}
                  onClick={() => onQuickLogOff(c.barcode)}
                  aria-label={`Log default serving of ${c.name}`}
                  className="bg-accent-soft text-accent active:bg-accent active:text-surface grid size-11 shrink-0 place-items-center rounded-full text-xl font-medium transition-colors disabled:opacity-40"
                >
                  +
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {down.length > 0 && (
        <p className="text-faint text-xs">
          {down.join(', ')} didn't respond, so {down.length === 1 ? 'its' : 'their'}{' '}
          foods are missing here.
        </p>
      )}
      {(fatsecret.length > 0 ||
        cleanSuggestions.length > 0 ||
        kept.some((f) => f.source === 'fatsecret') ||
        usda.length > 0) && (
        <div className="flex flex-wrap items-center justify-center gap-x-2 pt-1 text-center">
          {(fatsecret.length > 0 ||
            cleanSuggestions.length > 0 ||
            kept.some((f) => f.source === 'fatsecret')) && (
            <SourceCredit source="fatsecret" />
          )}
          {usda.length > 0 && <SourceCredit source="usda" />}
        </div>
      )}
    </div>
  );
}

/** USDA or FatSecret hits: not stored yet, so tapping one opens it first. */
function CandidateList({
  candidates,
  onPick,
  onQuickLog,
  quickLogging,
  avoidAllergens,
}: {
  candidates: ExternalCandidate[];
  onPick: (c: ExternalCandidate) => void;
  onQuickLog: (c: ExternalCandidate) => void;
  quickLogging: boolean;
  avoidAllergens?: readonly AllergenKey[] | undefined;
}) {
  return (
    <ul className="divide-line divide-y">
      {candidates.map((c) => {
        const state = inferFoodState(c.name, c.attributes);
        return (
          <li key={`${c.source}:${c.sourceId}`} className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onPick(c)}
              className={`${ROW} min-w-0 flex-1 gap-3`}
            >
              <FoodIcon attributes={c.attributes} name={c.name} brand={c.brand} />
              <span className="min-w-0 flex-1 space-y-1 text-left">
                <FoodName name={c.name} brand={c.brand} />
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-muted nums text-[12px]">
                    {c.summary ?? '100 g'}
                  </span>
                  <SourceBadge source={c.source} />
                  {state && (
                    <span className="bg-raised border-line text-faint rounded-full border px-1.5 py-0.5 text-[10px] leading-none">
                      {FOOD_STATE_LABELS[state]}
                    </span>
                  )}
                </span>
                {avoidAllergens && avoidAllergens.length > 0 && (
                  <span className="block pt-0.5">
                    <AvoidAllergenBadge
                      attributes={c.attributes}
                      avoidAllergens={avoidAllergens}
                    />
                  </span>
                )}
              </span>
            </button>
            <button
              type="button"
              disabled={quickLogging}
              onClick={() => onQuickLog(c)}
              aria-label={`Log default serving of ${c.name}`}
              className="bg-accent-soft text-accent active:bg-accent active:text-surface grid size-11 shrink-0 place-items-center rounded-full text-xl font-medium transition-colors disabled:opacity-40"
            >
              +
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function FoodList({
  foods,
  onPick,
  onQuickLog,
  onTogglePin,
  quickLogging = false,
  avoidAllergens,
}: {
  foods: FoodResponse[];
  onPick: (f: FoodResponse) => void;
  onQuickLog?: (f: FoodResponse) => void;
  onTogglePin?: (f: FoodResponse) => void;
  quickLogging?: boolean;
  avoidAllergens?: readonly AllergenKey[] | undefined;
}) {
  const longPressTimer = useRef<number | null>(null);
  const longPressFired = useRef(false);

  return (
    <ul className="divide-line divide-y">
      {foods.map((f) => {
        const preview = formatRowPreview(f);
        const state = inferFoodState(f.name, f.attributes);
        return (
          <li key={f.id} className="flex items-center gap-2">
            <button
              type="button"
              onPointerDown={() => {
                if (!onTogglePin) return;
                longPressFired.current = false;
                longPressTimer.current = window.setTimeout(() => {
                  longPressFired.current = true;
                  onTogglePin(f);
                }, 550);
              }}
              onPointerUp={() => {
                if (longPressTimer.current) {
                  window.clearTimeout(longPressTimer.current);
                  longPressTimer.current = null;
                }
              }}
              onPointerCancel={() => {
                if (longPressTimer.current) {
                  window.clearTimeout(longPressTimer.current);
                  longPressTimer.current = null;
                }
              }}
              onClick={() => {
                if (longPressFired.current) {
                  longPressFired.current = false;
                  return;
                }
                onPick(f);
              }}
              className={`${ROW} min-w-0 flex-1 gap-3`}
            >
              <FoodIcon
                foodId={f.id}
                hasPhoto={f.hasPhoto}
                hasManualPhoto={f.hasManualPhoto}
                photoVersion={f.photoVersion}
                barcode={f.barcode}
                iconOverride={f.iconOverride}
                attributes={f.attributes}
                name={f.name}
                brand={f.brand}
              />
              <span className="min-w-0 flex-1 space-y-1 text-left">
                <FoodName
                  name={f.name}
                  brand={f.brand}
                  estimated={f.estimated}
                  oneOff={f.oneOff}
                />
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-muted nums text-[12px]">
                    {preview.label} · {preview.kcal.toLocaleString('en-US')} kcal
                  </span>
                  <SourceBadge
                    source={f.source}
                    estimated={f.estimated}
                    oneOff={f.oneOff}
                  />
                  {state && (
                    <span className="bg-raised border-line text-faint rounded-full border px-1.5 py-0.5 text-[10px] leading-none">
                      {FOOD_STATE_LABELS[state]}
                    </span>
                  )}
                </span>
                {avoidAllergens && avoidAllergens.length > 0 && (
                  <span className="block pt-0.5">
                    <AvoidAllergenBadge
                      attributes={f.attributes}
                      avoidAllergens={avoidAllergens}
                    />
                  </span>
                )}
              </span>
            </button>
            {onQuickLog && (
              <button
                type="button"
                disabled={quickLogging}
                onClick={() => onQuickLog(f)}
                aria-label={`Log ${preview.label} of ${f.name}`}
                title={`Log ${preview.label} (${preview.kcal} kcal)`}
                className="bg-accent-soft text-accent active:bg-accent active:text-surface grid size-11 shrink-0 place-items-center rounded-full text-xl font-medium transition-colors disabled:opacity-40"
              >
                +
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function QuantitySheet({
  food,
  scannedBarcode,
  conflicts,
  date,
  initialSlot,
  slots,
  eatenAt,
  onReassigned,
  onClose,
  onDone,
}: {
  food: FoodResponse;
  /** The barcode that resolved to this food, when opened via scan. */
  scannedBarcode?: string;
  /** Alternate-source matches for the same barcode whose macros differ by >15%. */
  conflicts?: BarcodeConflictItem[];
  date: string;
  initialSlot: MealSlotResponse;
  slots: MealSlotResponse[];
  eatenAt?: string;
  onReassigned?: (food: FoodResponse) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [reassigning, setReassigning] = useState(false);
  const [curating, setCurating] = useState(false);
  const pickConflict = useMutation({
    mutationFn: (altFood: FoodResponse) =>
      scannedBarcode
        ? api.assignBarcode(scannedBarcode, altFood.id)
        : Promise.resolve(altFood),
    onSuccess: (chosen) => {
      void qc.invalidateQueries({ queryKey: keys.barcodeScans });
      onReassigned?.(chosen);
    },
  });
  const initialStatus: EntryStatus = date > toDateKey() ? 'planned' : 'eaten';
  const [status, setStatus] = useState<EntryStatus>(initialStatus);
  const curationDirtyRef = useRef(false);
  // A food with a portion saved is nearly always eaten by the portion -- one
  // slice, one tub, one scoop -- so offer that. 100 g is the fallback for
  // foods that have no portion worth naming.
  // A food with no known weight is counted in servings, its nominal 100 g
  // never shown: the field then holds servings, not grams.
  const byServing = food.gramsUnknown;
  const initialGrams = byServing
    ? food.lastLoggedGrams
      ? String(round(food.lastLoggedGrams / 100, 2))
      : '1'
    : food.lastLoggedGrams
      ? String(round(food.lastLoggedGrams))
      : food.servings[0]
        ? String(round(food.servings[0].grams))
        : food.usualGrams
          ? String(round(food.usualGrams))
          : '100';
  const [grams, setGrams] = useState(initialGrams);
  const [portion, setPortion] = useState<{ id: string; count: string } | null>(() => {
    if (byServing || !food.servings[0]) return null;
    if (food.lastLoggedGrams) {
      const ratio = round(food.lastLoggedGrams / food.servings[0].grams, 2);
      if (Math.abs(ratio - Math.round(ratio * 2) / 2) < 0.02 && ratio > 0) {
        return { id: food.servings[0].id, count: String(ratio) };
      }
      return null;
    }
    return { id: food.servings[0].id, count: '1' };
  });
  const [scaleSynced, setScaleSynced] = useState(true);
  const [showNote, setShowNote] = useState(false);
  const [note, setNote] = useState('');
  const serving = food.servings.find((s) => s.id === portion?.id);
  const { add } = useLogMutations(date);

  const setCount = (count: string, of = serving) => {
    if (!of) return;
    setScaleSynced(false);
    setPortion({ id: of.id, count });
    const n = parseStrictNumber(count);
    if (Number.isFinite(n) && n > 0) setGrams(String(round(n * of.grams)));
  };
  const counted = parseStrictNumber(portion?.count ?? '');
  const step = (by: 1 | -1) => {
    const n = Number.isFinite(counted) ? counted : 1;
    const next =
      by > 0
        ? n < 1
          ? round(n + 0.5, 2)
          : Math.floor(n) + 1
        : n <= 1
          ? Math.max(0.5, round(n - 0.5, 2))
          : Math.max(0.5, Math.ceil(n) - 1);
    setCount(String(next));
  };

  const typedValue = parseStrictNumber(grams);
  const valid = Number.isFinite(typedValue) && typedValue > 0;
  const value = valid ? (byServing ? typedValue * 100 : typedValue) : 0;
  const factor = value / 100;
  const isDirty = grams !== initialGrams || note.trim() !== '' || status !== initialStatus;
  const handleClose = () => {
    if (isDirty && !window.confirm('Discard changes?')) return;
    onClose();
  };

  if (curating) {
    return (
      <Sheet
        key="curate"
        title="Customize name & icon"
        beforeClose={() => {
          if (curationDirtyRef.current && !window.confirm('Discard unsaved changes?')) {
            return false;
          }
          return true;
        }}
        onClose={() => {
          curationDirtyRef.current = false;
          setCurating(false);
        }}
      >
        <FoodCurationEditor
          food={food}
          onDirtyChange={(dirty) => {
            curationDirtyRef.current = dirty;
          }}
          onSaved={(updated) => {
            curationDirtyRef.current = false;
            setCurating(false);
            onReassigned?.(updated);
          }}
        />
      </Sheet>
    );
  }

  if (reassigning && scannedBarcode) {
    return (
      <ReassignBarcodeSheet
        key="reassign"
        barcode={scannedBarcode}
        currentFood={food}
        date={date}
        slotId={initialSlot.id}
        onCancel={() => setReassigning(false)}
        onAssigned={(nextFood) => {
          setReassigning(false);
          onReassigned?.(nextFood);
        }}
      />
    );
  }

  return (
    <Sheet
      key="quantity"
      title={food.name}
      titleMark={<EstimatedMark show={food.estimated} />}
      beforeClose={() => {
        if (isDirty && !window.confirm('Discard unsaved changes?')) return false;
        return true;
      }}
      onClose={onClose}
    >
      <div className="space-y-4">
        <div className="bg-surface flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-[12px]">
          <div className="flex min-w-0 items-center gap-2.5">
            <FoodIcon
              foodId={food.id}
              hasPhoto={food.hasPhoto}
              hasManualPhoto={food.hasManualPhoto}
              photoVersion={food.photoVersion}
              barcode={food.barcode}
              iconOverride={food.iconOverride}
              attributes={food.attributes}
              name={food.name}
              brand={food.brand}
              size="sm"
            />
            <div className="min-w-0">
              {food.originalName && (
                <p className="text-faint truncate text-[11px]">
                  Original: {food.originalName}
                </p>
              )}
              <p className="text-muted truncate text-[11px]">
                {food.pinnedOrder !== null && food.pinnedOrder !== undefined
                  ? '★ Pinned staple'
                  : 'Tap Customize to rename, pin, or change icon'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setCurating(true)}
            className="text-accent shrink-0 font-medium underline underline-offset-4"
          >
            Customize
          </button>
        </div>
        {scannedBarcode && (
          <div className="bg-surface flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-[12px]">
            <span className="text-muted nums truncate">
              Barcode {scannedBarcode} ·{' '}
              {food.source === 'fatsecret'
                ? 'FatSecret'
                : food.source === 'usda'
                  ? 'USDA'
                  : food.source === 'off'
                    ? 'Open Food Facts'
                    : 'Your food'}
            </span>
            <button
              type="button"
              onClick={() => setReassigning(true)}
              className="text-accent shrink-0 font-medium underline underline-offset-4"
            >
              Wrong food?
            </button>
          </div>
        )}
        {conflicts && conflicts.length > 0 && (
          <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
            <p className="font-semibold text-amber-800 dark:text-amber-200">
              Source conflict (&gt;15% macro difference)
            </p>
            <p className="text-muted text-[11px]">
              Showing <strong className="text-ink">{food.source.toUpperCase()}</strong>:{' '}
              <span className="figure">
                {Math.round(food.kcal100g)} kcal · F {round(food.fat100g, 1)}g · C{' '}
                {round(food.carbs100g, 1)}g · P {round(food.protein100g, 1)}g
              </span>{' '}
              / 100g
            </p>
            {conflicts.map((c) => (
              <div
                key={c.food.id}
                className="bg-surface border-line flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <SourceBadge source={c.food.source} />
                    <span className="text-ink truncate font-medium">{c.food.name}</span>
                    <span className="text-faint text-[10px]">
                      ({Math.round(c.maxDiffPct * 100)}% diff)
                    </span>
                  </div>
                  <p className="figure text-muted text-[11px]">
                    {Math.round(c.food.kcal100g)} kcal · F {round(c.food.fat100g, 1)}g · C{' '}
                    {round(c.food.carbs100g, 1)}g · P {round(c.food.protein100g, 1)}g / 100g
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  className="!min-h-8 shrink-0 !px-2.5 !text-[11px]"
                  disabled={pickConflict.isPending}
                  onClick={() => pickConflict.mutate(c.food)}
                >
                  Use this
                </Button>
              </div>
            ))}
          </div>
        )}
        {byServing ? (
          <StepperField
            label="Servings"
            value={grams}
            onChange={(next) => {
              setScaleSynced(false);
              setGrams(next);
              setPortion(null);
            }}
            step={0.5}
            min={0.5}
            dp={2}
            inputMode="decimal"
            suffix={typedValue === 1 ? 'srv' : 'srvs'}
            invalid={grams !== '' && !valid}
          />
        ) : (
          <AmountUnitInput
            grams={grams}
            foodId={food.id}
            foodName={food.name}
            onChangeGrams={(next) => {
              setScaleSynced(false);
              setGrams(next);
              setPortion(null);
            }}
            invalid={grams !== '' && !valid}
          />
        )}

        {!byServing && (
          <FoodScalePanel
            synced={scaleSynced}
            onResumeSync={() => setScaleSynced(true)}
            onUseGrams={(g) => {
              setGrams(String(g));
              setPortion(null);
            }}
          />
        )}

        {byServing && (
          <div className="bg-surface flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-[12px]">
            <span className="text-muted">
              No gram weight listed by source.
            </span>
            <button
              type="button"
              onClick={() => {
                const code = scannedBarcode ?? food.barcode;
                navigate(
                  `/foods/new?copyFrom=${encodeURIComponent(food.id)}` +
                    (code ? `&barcode=${encodeURIComponent(code)}` : '') +
                    `&slot=${initialSlot.id}&date=${date}`,
                );
              }}
              className="text-accent shrink-0 font-medium underline underline-offset-4"
            >
              Add gram weight
            </button>
          </div>
        )}

        {/* The chosen portion counts itself: step it with − and +, or tap
            the number and type one -- 2, or 1,5 for half again. The others
            stay plain chips; tapping one switches to it, at one. */}
        {!byServing && food.servings.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {food.servings.map((s) =>
              serving?.id === s.id && portion ? (
                <div
                  key={s.id}
                  role="group"
                  aria-label={`${s.label}, ${round(s.grams)} g each`}
                  className="border-accent bg-accent-soft text-accent flex min-h-11 items-center rounded-full border text-[13px] font-medium"
                >
                  <button
                    type="button"
                    onClick={() => step(-1)}
                    disabled={Number.isFinite(counted) && counted <= 0.5}
                    aria-label="Fewer"
                    className="grid size-11 shrink-0 place-items-center rounded-full text-lg active:bg-accent/15 disabled:opacity-40"
                  >
                    −
                  </button>
                  <input
                    value={portion.count}
                    onChange={(e) => setCount(e.target.value)}
                    onFocus={(e) => selectInputContents(e.currentTarget)}
                    inputMode="decimal"
                    aria-label={`Number of ${s.label}`}
                    aria-invalid={!(counted > 0) || undefined}
                    className={`bg-raised text-ink nums focus:border-accent h-8 w-10 rounded-lg border text-center focus:outline-none ${
                      counted > 0 ? 'border-line' : 'border-danger'
                    }`}
                  />
                  <span className="px-1.5 whitespace-nowrap">
                    × {s.label} · {round(s.grams)} g
                  </span>
                  <button
                    type="button"
                    onClick={() => step(1)}
                    aria-label="One more"
                    className="grid size-11 shrink-0 place-items-center rounded-full text-lg active:bg-accent/15"
                  >
                    +
                  </button>
                </div>
              ) : (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={false}
                  onClick={() => setCount('1', s)}
                  className="border-line text-muted active:bg-surface rounded-full border px-3 py-1.5 text-[13px]"
                >
                  {s.label} · {round(s.grams)} g
                </button>
              ),
            )}
          </div>
        )}

        <div className="bg-surface space-y-2 rounded-xl p-3">
          <p className="text-muted text-center text-[11px] font-medium">
            {!valid || (portion && !(counted > 0))
              ? 'Enter an amount'
              : serving && counted !== 1
                ? `In ${round(counted)} × ${serving.label} · ${round(value)} g`
                : `In ${formatAmount(value, byServing)}`}
          </p>
          <dl className="figure grid grid-cols-5 gap-1 text-center">
            {(
              [
                ['kcal', String(Math.round(food.kcal100g * factor))],
                ['fat', String(round(food.fat100g * factor))],
                [
                  'net c.',
                  String(round(netCarbsPer100g(food) * factor)),
                  `tot ${round(food.carbs100g * factor)}`,
                ],
                ['pro', String(round(food.protein100g * factor))],
                [
                  'fiber',
                  food.fiber100g === null ? '—' : String(round(food.fiber100g * factor)),
                ],
              ] as readonly (readonly [string, string, string?])[]
            ).map(([label, v, sub]) => (
              <div key={label}>
                <dt className="text-faint text-[11px]">{label}</dt>
                <dd className="text-ink text-sm font-medium">{v}</dd>
                {sub !== undefined && (
                  <dd className="text-faint text-[10px]">{sub}</dd>
                )}
              </div>
            ))}
          </dl>

          {/* The basis for the figures above. Without it there is no way to
              tell whether 297 kcal is the food or the portion. */}
          <p className="text-faint nums border-line border-t pt-2 text-center text-[11px]">
            {byServing ? 'Per serving (weight unknown)' : 'Per 100 g'}:{' '}
            {Math.round(food.kcal100g)} kcal · {round(food.fat100g)} g fat ·{' '}
            {round(netCarbsPer100g(food))} g net carbs (tot {round(food.carbs100g)} g) ·{' '}
            {round(food.protein100g)} g protein
            {food.fiber100g !== null ? ` · ${round(food.fiber100g)} g fiber` : ''}
            {food.estimated && (
              <>
                <br />
                <span className="text-accent">*</span> Estimated, not from a label
              </>
            )}
          </p>
          <div className="text-center">
            <SourceCredit source={food.source} />
            {food.source !== 'fatsecret' &&
              conflicts?.some((c) => c.food.source === 'fatsecret') && (
                <SourceCredit source="fatsecret" />
              )}
          </div>
        </div>

        <QuantityFoodAttributes food={food} />

        {add.error instanceof ApiError && <ErrorNote>{add.error.message}</ErrorNote>}

        <div
          role="group"
          aria-label="Log status"
          className="bg-surface grid grid-cols-2 gap-1 rounded-xl p-1"
        >
          {(
            [
              ['eaten', 'Eaten'],
              ['planned', 'Planned'],
            ] as const
          ).map(([s, label]) => (
            <button
              key={s}
              type="button"
              aria-pressed={status === s}
              onClick={() => setStatus(s)}
              className={`min-h-9 rounded-lg text-[13px] font-medium transition-colors ${
                status === s
                  ? 'bg-raised text-ink shadow-sm'
                  : 'text-muted'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {showNote ? (
          <Field
            label="Note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional (e.g. restaurant, extra sauce)"
            maxLength={1000}
            autoSelect={false}
          />
        ) : (
          <button
            type="button"
            onClick={() => setShowNote(true)}
            className="text-muted text-[12px] underline underline-offset-4"
          >
            + Add note
          </button>
        )}

        <AddSplitButton
          slot={initialSlot}
          slots={slots}
          label={(m) => (status === 'planned' ? `Plan for ${m}` : `Add to ${m}`)}
          disabled={!valid || (portion !== null && !(counted > 0))}
          pending={add.isPending}
          onAdd={(toSlotId) =>
            add.mutate(
              {
                foodId: food.id,
                grams: value,
                slotId: toSlotId,
                status,
                loggedOn: date,
                ...(toSlotId === initialSlot.id ? { eatenAt } : {}),
                ...(note.trim() ? { note: note.trim() } : {}),
              },
              { onSuccess: onDone },
            )
          }
        />

        {/* Custom foods can be edited directly; shared USDA/FatSecret/OFF
            foods can be forked into a personal copy with updated numbers. */}
        {food.source === 'custom' ? (
          <button
            type="button"
            onClick={() => navigate(`/foods/${food.id}/edit?date=${date}&slot=${initialSlot.id}`)}
            className="text-muted min-h-11 w-full text-center text-[13px] underline underline-offset-4"
          >
            Edit this food
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              const code = scannedBarcode ?? food.barcode;
              navigate(
                `/foods/new?copyFrom=${encodeURIComponent(food.id)}` +
                  (code ? `&barcode=${encodeURIComponent(code)}` : '') +
                  `&slot=${initialSlot.id}&date=${date}`,
              );
            }}
            className="text-muted min-h-11 w-full text-center text-[13px] underline underline-offset-4"
          >
            {byServing
              ? 'Edit a copy (add gram weight)'
              : 'Edit a copy (fix nutrition)'}
          </button>
        )}
      </div>
    </Sheet>
  );
}

/**
 * Reassign a scanned barcode that matched the wrong food: pick any existing
 * food (yours, USDA or FatSecret), or create a new custom food bound to it.
 */
function ReassignBarcodeSheet({
  barcode,
  currentFood,
  date,
  slotId,
  onCancel,
  onAssigned,
}: {
  barcode: string;
  currentFood: FoodResponse;
  date: string;
  slotId: string;
  onCancel: () => void;
  onAssigned: (food: FoodResponse) => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [query, setQuery] = useState('');
  const typed = query.trim();
  const debounced = useDebounced(query, 250).trim();
  const asking = typed.length >= 2 && debounced === typed;

  const local = useQuery({
    queryKey: keys.search(typed, 'local'),
    queryFn: ({ signal }) => api.searchFoods(typed, 'local', signal),
    enabled: asking,
  });
  const remote = useQuery({
    queryKey: keys.search(typed, 'remote'),
    queryFn: ({ signal }) => api.searchFoods(typed, 'remote', signal),
    enabled: asking,
  });

  const assign = useMutation({
    mutationFn: async (target: { foodId: string } | { external: ExternalCandidate }) => {
      const foodId =
        'foodId' in target
          ? target.foodId
          : (await api.openExternal(target.external.source, target.external.sourceId)).id;
      return api.assignBarcode(barcode, foodId);
    },
    onSuccess: (food) => {
      void qc.invalidateQueries({ queryKey: keys.barcodeScans });
      void qc.invalidateQueries({ queryKey: keys.myFoods });
      onAssigned(food);
    },
  });

  const localHits = (local.data?.local ?? []).filter(
    (f) => !f.oneOff && f.id !== currentFood.id,
  );
  const externalHits = [...(remote.data?.fatsecret ?? []), ...(remote.data?.usda ?? [])];

  return (
    <Sheet title={`Reassign ${barcode}`} onClose={onCancel}>
      <div className="space-y-4">
        <p className="text-muted text-[13px]">
          Currently linked to <span className="text-ink">{currentFood.name}</span>.
          Right product with outdated nutrition? Edit a prefilled copy. Wrong product?
          Search below or start blank.
        </p>

        <div className="space-y-2">
          <Button
            className="w-full"
            onClick={() =>
              navigate(
                `/foods/new?copyFrom=${encodeURIComponent(currentFood.id)}` +
                  `&barcode=${encodeURIComponent(barcode)}&slot=${slotId}&date=${date}`,
              )
            }
          >
            Edit a copy of this food (fix nutrition)
          </Button>
          <Button
            variant="ghost"
            className="w-full"
            onClick={() =>
              navigate(
                `/foods/new?barcode=${encodeURIComponent(barcode)}&slot=${slotId}&date=${date}`,
              )
            }
          >
            Create blank food for this barcode
          </Button>
        </div>

        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          type="search"
          autoComplete="off"
          placeholder="Search foods to link…"
          aria-label="Search foods to link"
          className="bg-raised border-line text-ink placeholder:text-faint focus:border-accent min-h-11 w-full rounded-full border px-4 focus:outline-none"
        />

        {assign.error instanceof ApiError && <ErrorNote>{assign.error.message}</ErrorNote>}
        {(assign.isPending || (asking && (local.isPending || remote.isPending))) && (
          <Spinner label={assign.isPending ? 'Saving…' : 'Searching…'} />
        )}

        {asking && (localHits.length > 0 || externalHits.length > 0) && (
          <ul className="divide-line max-h-60 divide-y overflow-y-auto">
            {localHits.map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  disabled={assign.isPending}
                  onClick={() => assign.mutate({ foodId: f.id })}
                  className={ROW}
                >
                  <FoodName name={f.name} brand={f.brand} estimated={f.estimated} />
                </button>
              </li>
            ))}
            {externalHits.map((c) => (
              <li key={`${c.source}:${c.sourceId}`}>
                <button
                  type="button"
                  disabled={assign.isPending}
                  onClick={() => assign.mutate({ external: c })}
                  className={ROW}
                >
                  <FoodName name={c.name} brand={c.brand} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <Button variant="ghost" className="w-full" onClick={onCancel}>
          Back
        </Button>
      </div>
    </Sheet>
  );
}

function QuantityFoodAttributes({ food }: { food: FoodResponse }) {
  const profile = useProfile();
  return (
    <FoodAttributesDetail
      foodId={food.id}
      hasPhoto={food.hasPhoto}
      iconOverride={food.iconOverride}
      brand={food.brand}
      attributes={food.attributes}
      name={food.name}
      avoidAllergens={profile.data?.avoidAllergens}
    />
  );
}

/** Lunch at midday, dinner in the evening -- saves a tap most of the time. */
function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}
