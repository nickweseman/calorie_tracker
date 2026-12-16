import {
  adjustedKcalPer100g,
  guessFoods,
  matchFoods,
  netCarbsPer100g,
  rankSuggestions,
  round,
  usualAmount,
  formatAmount,
  type AllergenKey,
  type BarcodeConflictItem,
  type BarcodeScanItem,
  type EntryStatus,
  type ExternalCandidate,
  type FoodResponse,
  type FoodSearchResponse,
  type MealSlotResponse,
  type SavedMealResponse,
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
import { ApplyFavoriteSheet } from './FavoriteMealSheets.tsx';
import { Sheet } from './Sheet.tsx';
import { SourceBadge } from './SourceBadge.tsx';
import { FoodName, ROW } from './FoodRow.tsx';
import { AmountUnitInput } from './AmountUnitInput.tsx';
import { FoodScalePanel } from './FoodScale.tsx';
import {
  AvoidAllergenBadge,
  FoodAttributesDetail,
  FoodThumbnail,
} from './FoodAttributes.tsx';
import { SourceCredit } from './SourceCredit.tsx';
import { Button, Empty, ErrorNote, EstimatedMark, Field, Spinner, StepperField, selectInputContents } from './ui.tsx';
import { AddSplitButton } from './MealMenu.tsx';
import { AddPlate, SEGMENT, WeighList } from './WeighIn.tsx';
import { api, ApiError } from '../lib/api.ts';
import {
  keys,
  useLogMutations,
  useProfile,
  useRecentFoods,
  useSavedMeals,
  useSuggestions,
} from '../lib/queries.ts';
import { useWeighIn, type Slot } from '../lib/useWeighIn.ts';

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
  const [applyingFavorite, setApplyingFavorite] = useState<SavedMealResponse | null>(null);
  const savedMeals = useSavedMeals();
  const weighIn = useWeighIn(date);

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

  const { addMany, remove } = useLogMutations(date);
  /** The last plate added, while it can still be undone. */
  const [last, setLast] = useState<{ entryIds: string[]; slots: Slot[] } | null>(null);

  /**
   * Picking a food. With nothing weighed this is the familiar amount sheet.
   * With a weight waiting, the food goes on that weight -- not on the log
   * yet -- and you are put straight back in an empty search: tapping a row
   * takes focus away from it, and the next food is the next thing you type.
   */
  const choose = (food: FoodResponse, barcode?: string) => {
    // A food with no known weight cannot go on a weighed amount.
    if (food.gramsUnknown || !weighIn.take(food, guesses)) {
      setPicked({ food, barcode });
      return;
    }
    setLast(null);
    toSearch();
  };

  const defaultStatus: EntryStatus = date > toDateKey() ? 'planned' : 'eaten';

  /** The whole plate onto the log in one go, guesses and all. */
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
          setLast({ entryIds: entries.map((e) => e.id), slots: plateSlots });
          weighIn.clear(plateSlots);
        },
      },
    );
  };

  /** Not what you meant: off the log, and back on the plate to fix. */
  const undo = () => {
    if (!last) return;
    for (const id of last.entryIds) remove.mutate(id);
    weighIn.restore(last.slots);
    setLast(null);
    toSearch();
  };

  // What you are likely to reach for next, before you type anything: what
  // this meal usually has, what goes with what is on the plate already --
  // picked or logged -- and what fits the weights still waiting, a number
  // half typed included, so the list settles as you type it.
  const onPlate = weighIn.slots.flatMap((s) => (s.food ? [s.food.id] : []));
  const suggest = useSuggestions(slot.id, date, onPlate);
  const open = weighIn.slots.filter((s) => !s.food);
  // What the open weights probably are. Worked out afresh from what is
  // picked, so filling one in updates the rest.
  const guesses = suggest.data
    ? guessFoods(suggest.data, open, onPlate)
    : new Map<string, FoodResponse>();
  // The row the next food goes to: the one you tapped, or the first with
  // neither a food nor a guess.
  const next =
    weighIn.tapped ?? open.find((s) => !guesses.has(s.id)) ?? open[0] ?? null;
  const waiting = open.map((s) => s.grams);
  const activeIndex = Math.max(
    0,
    open.findIndex((s) => s.id === next?.id),
  );
  const suggested = suggest.data
    ? rankSuggestions(suggest.data, { grams: waiting, activeIndex, exclude: onPlate })
    : [];
  const suggestedIds = new Set(suggested.map((f) => f.id));
  const context = suggest.data?.context ?? [];
  // Ranked so what you eat at this meal slot is at the top of the list.
  const recent = useRecentFoods(slot.id);
  // Recents, less what is suggested above or already on the plate: nothing
  // listed twice.
  const otherRecent = (recent.data ?? []).filter(
    (f) => !suggestedIds.has(f.id) && !onPlate.includes(f.id),
  );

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
    queryFn: () => api.searchFoods(typed, 'local'),
    enabled: asking,
  });
  const remote = useQuery({
    queryKey: keys.search(typed, 'remote'),
    queryFn: () => api.searchFoods(typed, 'remote'),
    enabled: asking && useRemote,
  });
  const useFatsecret = profile.data?.useFatsecret ?? true;
  const autocomplete = useQuery({
    queryKey: keys.autocomplete(typed),
    queryFn: () => api.autocompleteFoods(typed, 8),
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

  const manual = () => navigate(`/foods/new?slot=${slot.id}&date=${date}`);

  const controls = (
    <div className="space-y-2">
      {last && (
        <p role="status" className="flex min-h-11 items-center gap-2 text-[13px]">
          <span className="text-accent" aria-hidden>
            ✓
          </span>
          <span className="text-muted min-w-0 flex-1 truncate">
            {last.slots.length === 1 ? (
              <>
                <span className="nums text-ink">{round(last.slots[0]!.grams)} g</span>{' '}
                <span className="text-ink">{last.slots[0]!.food!.name}</span>
              </>
            ) : (
              <span className="text-ink">{last.slots.length} foods</span>
            )}{' '}
            added to {slot.name}
          </span>
          <button
            type="button"
            onClick={undo}
            className="text-accent min-h-11 shrink-0 px-1 font-medium underline underline-offset-4"
          >
            Undo
          </button>
        </p>
      )}
      {weighIn.slots.length > 0 && (
        <WeighList
          weighIn={weighIn}
          guesses={guesses}
          nextId={next?.id ?? null}
          onNext={toSearch}
        />
      )}
      <div className="flex gap-2">
        <div className="bg-raised border-line focus-within:border-accent flex min-w-0 flex-1 items-center overflow-hidden rounded-full border">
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
            aria-label="Search foods"
            className={`${SEGMENT} min-w-0 flex-1 rounded-full px-4`}
          />
        </div>
        {weighIn.slots.length > 0 && (
          <AddPlate
            weighIn={weighIn}
            guesses={guesses}
            settling={suggest.isPlaceholderData}
            mealLabel={slot.name}
            pending={addMany.isPending}
            onConfirm={confirm}
          />
        )}
      </div>
    </div>
  );

  const searching = typed.length >= 2;

  const results = searching ? (
    <SearchResults
      query={typed}
      local={found}
      localPending={held.isPending}
      localFailed={held.isError}
      waiting={useRemote && (held.isPending || remote.isPending)}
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
      onPickOff={(barcode) => resolve.mutate(barcode)}
      onPickExternal={(c) => openExternal.mutate(c)}
      onAddManually={manual}
    />
  ) : (
    <div className="space-y-5">
      {(savedMeals.data?.length ?? 0) > 0 && (
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-muted text-[13px] font-medium">Favorite meals</h2>
            <button
              type="button"
              onClick={() => navigate('/favorites')}
              className="text-accent text-[12px] underline underline-offset-4"
            >
              Manage
            </button>
          </div>
          <ul className="divide-line divide-y">
            {savedMeals.data?.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => setApplyingFavorite(m)}
                  className={`${ROW} justify-between gap-2`}
                >
                  <span className="min-w-0 flex-1 truncate text-left">
                    <span className="text-ink text-sm font-medium">{m.name}</span>
                    <span className="text-faint ml-1.5 text-[12px]">
                      {m.items.length} {m.items.length === 1 ? 'item' : 'items'}
                    </span>
                  </span>
                  <span className="figure text-muted shrink-0 text-[12px]">
                    {Math.round(m.totals.kcal)} kcal
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {suggested.length > 0 && (
        <section>
          <h2 className="text-muted mb-2 truncate text-[13px] font-medium">
            {context.length === 0
              ? `Usual for ${slot.name}`
              : context.length === 1
                ? `Goes with ${context[0]!.name}`
                : `Goes with ${slot.name}`}
          </h2>
          <FoodList foods={suggested} onPick={choose} showUsual={waiting.length > 0} />
        </section>
      )}
      {/* Hidden when everything in it is already listed above. */}
      {(recent.isPending || recent.data?.length === 0 || otherRecent.length > 0) && (
        <section>
          <h2 className="text-muted mb-2 text-[13px] font-medium">
            Recent · {slot.name} first
          </h2>
          {recent.isPending && <Spinner />}
          {recent.data?.length === 0 && (
            <Empty title="Nothing logged yet">
              Search, scan a barcode, or add a food yourself.
            </Empty>
          )}
          <FoodList foods={otherRecent} onPick={choose} />
        </section>
      )}
    </div>
  );

  return (
    <>
      {(resolve.isPending || openExternal.isPending) && <Spinner label="Looking it up…" />}
      {resolve.error instanceof ApiError && (
        <ErrorNote>{resolve.error.message}</ErrorNote>
      )}
      {openExternal.error instanceof ApiError && (
        <ErrorNote>{openExternal.error.message}</ErrorNote>
      )}
      {addMany.error instanceof ApiError && (
        <ErrorNote>{addMany.error.message}</ErrorNote>
      )}

      {results}

      <BottomBarSpacer />
      <BottomBar>{controls}</BottomBar>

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
      {applyingFavorite && (
        <ApplyFavoriteSheet
          meal={applyingFavorite}
          initialDate={date}
          initialSlotId={slot.id}
          onApplied={() => onDone()}
          onClose={() => setApplyingFavorite(null)}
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
  waiting,
  remote,
  suggestions,
  avoidAllergens,
  typedBarcode,
  onLookupBarcode,
  onPickSuggestion,
  onPickLocal,
  onPickOff,
  onPickExternal,
  onAddManually,
}: {
  query: string;
  local: FoodResponse[];
  localPending: boolean;
  localFailed: boolean;
  /** A network source is on and has yet to answer. */
  waiting: boolean;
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
  onPickOff: (barcode: string) => void;
  onPickExternal: (c: ExternalCandidate) => void;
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

  if (waiting || (local.length === 0 && localPending))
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
            showMacros
            avoidAllergens={avoidAllergens}
          />
        </section>
      )}
      {suggestionStrip}
      {/* Only ever when nothing kept matched: the server sends them then. */}
      {dishes.length > 0 && (
        <section>
          <h2 className="text-muted mb-2 text-[13px] font-medium">
            Dishes you logged once
          </h2>
          <FoodList
            foods={dishes}
            onPick={onPickLocal}
            showMacros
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
            avoidAllergens={avoidAllergens}
          />
        </section>
      )}
      {candidates.length > 0 && (
        <section>
          <h2 className="text-muted mb-2 text-[13px] font-medium">Open Food Facts</h2>
          <ul className="divide-line divide-y">
            {candidates.map((c) => (
              <li key={c.barcode}>
                <button
                  type="button"
                  onClick={() => onPickOff(c.barcode)}
                  className={ROW}
                >
                  <FoodName name={c.name} brand={c.brand} />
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
        <p className="text-faint pt-1 text-center text-[10px]">
          {(fatsecret.length > 0 ||
            cleanSuggestions.length > 0 ||
            kept.some((f) => f.source === 'fatsecret')) && (
            <>
              <a
                href="https://www.fatsecret.com"
                target="_blank"
                rel="noreferrer"
                className="underline decoration-dotted underline-offset-2"
              >
                Powered by fatsecret
              </a>
              {usda.length > 0 ? ' · ' : ''}
            </>
          )}
          {usda.length > 0 && 'USDA FoodData Central'}
        </p>
      )}
    </div>
  );
}

/** USDA or FatSecret hits: not stored yet, so tapping one opens it first. */
function CandidateList({
  candidates,
  onPick,
  avoidAllergens,
}: {
  candidates: ExternalCandidate[];
  onPick: (c: ExternalCandidate) => void;
  avoidAllergens?: readonly AllergenKey[] | undefined;
}) {
  return (
    <ul className="divide-line divide-y">
      {candidates.map((c) => (
        <li key={`${c.source}:${c.sourceId}`}>
          <button
            type="button"
            onClick={() => onPick(c)}
            className={`${ROW} gap-3`}
          >
            <FoodThumbnail attributes={c.attributes} name={c.name} />
            <span className="min-w-0 flex-1 space-y-0.5 text-left">
              <span className="flex items-center gap-1.5">
                <FoodName name={c.name} brand={c.brand} />
              </span>
              {c.summary && (
                <span className="text-faint nums block truncate text-[11px]">
                  {c.summary}
                </span>
              )}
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
        </li>
      ))}
    </ul>
  );
}

function FoodList({
  foods,
  onPick,
  showUsual = false,
  showMacros = false,
  avoidAllergens,
}: {
  foods: FoodResponse[];
  onPick: (f: FoodResponse) => void;
  /** With weights waiting, how much you usually have, to match them against. */
  showUsual?: boolean;
  /** Show compact per-100 g macro line in canonical order (calories, fat, carbs, protein). */
  showMacros?: boolean;
  avoidAllergens?: readonly AllergenKey[] | undefined;
}) {
  return (
    <ul className="divide-line divide-y">
      {foods.map((f) => {
        const usual = showUsual ? usualAmount(f) : null;
        return (
          <li key={f.id}>
            <button type="button" onClick={() => onPick(f)} className={`${ROW} gap-3`}>
              <FoodThumbnail attributes={f.attributes} name={f.name} />
              <span className="min-w-0 flex-1 space-y-0.5 text-left">
                <span className="flex items-center gap-1.5">
                  <FoodName
                    name={f.name}
                    brand={f.brand}
                    estimated={f.estimated}
                    oneOff={f.oneOff}
                  />
                  <SourceBadge
                    source={f.source}
                    estimated={f.estimated}
                    oneOff={f.oneOff}
                  />
                </span>
                {showMacros && (
                  <span className="text-faint nums block truncate text-[11px]">
                    {Math.round(adjustedKcalPer100g(f))} kcal · F {round(f.fat100g, 1)}g · C{' '}
                    {round(f.carbs100g, 1)}g · P {round(f.protein100g, 1)}g
                    {f.gramsUnknown ? ' / srv' : ' / 100 g'}
                  </span>
                )}
                {avoidAllergens && avoidAllergens.length > 0 && (
                  <span className="block pt-0.5">
                    <AvoidAllergenBadge
                      attributes={f.attributes}
                      avoidAllergens={avoidAllergens}
                    />
                  </span>
                )}
              </span>
              {usual !== null && (
                <span className="text-faint nums ml-auto shrink-0 text-[13px]">
                  ~{round(usual)} g
                </span>
              )}
            </button>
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
  const [status, setStatus] = useState<EntryStatus>(() =>
    date > toDateKey() ? 'planned' : 'eaten',
  );
  // A food with a portion saved is nearly always eaten by the portion -- one
  // slice, one tub, one scoop -- so offer that. 100 g is the fallback for
  // foods that have no portion worth naming.
  // A food with no known weight is counted in servings, its nominal 100 g
  // never shown: the field then holds servings, not grams.
  const byServing = food.gramsUnknown;
  const [grams, setGrams] = useState(
    byServing
      ? '1'
      : food.servings[0]
      ? String(round(food.servings[0].grams))
      : // A dish has no portions, but it has the weight it was logged at.
        food.oneOff && food.usualGrams
        ? String(round(food.usualGrams))
        : '100',
  );
  /**
   * The portion being counted, and how many of it -- two biscuits, three
   * slices. Kept as typed, so a half-typed count is not snapped back while
   * you type it. Typing grams yourself leaves portions behind.
   */
  const [portion, setPortion] = useState<{ id: string; count: string } | null>(
    !byServing && food.servings[0] ? { id: food.servings[0].id, count: '1' } : null,
  );
  // When a Bluetooth food scale is connected, track its live positive grams
  // automatically until the user manually types an amount or picks a serving.
  const [scaleSynced, setScaleSynced] = useState(true);
  const [showNote, setShowNote] = useState(false);
  const [note, setNote] = useState('');
  const serving = food.servings.find((s) => s.id === portion?.id);
  const { add } = useLogMutations(date);

  /**
   * n of a portion -- the chosen one, unless another is given; grams follow
   * whenever n is a usable number.
   */
  const setCount = (count: string, of = serving) => {
    if (!of) return;
    setScaleSynced(false);
    setPortion({ id: of.id, count });
    const n = Number.parseFloat(count.replace(',', '.'));
    if (Number.isFinite(n) && n > 0) setGrams(String(round(n * of.grams)));
  };
  const counted = Number.parseFloat((portion?.count ?? '').replace(',', '.'));
  // Stepping from 1.5 goes to the whole number either side, not to 2.5.
  const step = (by: 1 | -1) => {
    const n = Number.isFinite(counted) ? counted : 1;
    const next = by > 0 ? Math.floor(n) + 1 : Math.max(1, Math.ceil(n) - 1);
    setCount(String(next));
  };

  const typedValue = Number.parseFloat(grams.replace(',', '.'));
  const valid = Number.isFinite(typedValue) && typedValue > 0;
  // Always grams from here on: n servings of a grams-unknown food is n x 100.
  const value = valid ? (byServing ? typedValue * 100 : typedValue) : 0;
  const factor = value / 100;

  if (reassigning && scannedBarcode) {
    return (
      <ReassignBarcodeSheet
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
      title={food.name}
      titleMark={<EstimatedMark show={food.estimated} />}
      onClose={onClose}
    >
      <div className="space-y-4">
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
                    disabled={Number.isFinite(counted) && counted <= 1}
                    aria-label="One fewer"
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
                ['kcal', String(Math.round(adjustedKcalPer100g(food) * factor))],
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
            {Math.round(adjustedKcalPer100g(food))} kcal · {round(food.fat100g)} g fat ·{' '}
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
    queryFn: () => api.searchFoods(typed, 'local'),
    enabled: asking,
  });
  const remote = useQuery({
    queryKey: keys.search(typed, 'remote'),
    queryFn: () => api.searchFoods(typed, 'remote'),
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
