import {
  adjustedKcal,
  netCarbs,
  round,
  toDateKey,
  type EntryStatus,
  type ExternalSource,
  type LogMealItem,
  type MealPhotoCandidate,
  type MealPhotoDetectedItem,
  type MealPhotoScanResponse,
  type MealSlotResponse,
} from '@eats/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api.ts';
import { keys } from '../lib/queries.ts';
import { prepareLabelPhoto } from '../lib/scanner.ts';
import { Sheet } from './Sheet.tsx';
import { Button, ErrorNote, Spinner, StepperField, selectInputContents } from './ui.tsx';

interface ReviewItem {
  id: string;
  included: boolean;
  name: string;
  searchQuery: string;
  grams: number;
  portionDescription: string | null;
  confidence: 'high' | 'medium' | 'low';
  /** Selected database candidate (null = use AI estimate). */
  selectedCandidate: MealPhotoCandidate | null;
  /** Candidates returned by scan (and any hydrated external hits). */
  candidates: MealPhotoCandidate[];
  /** Editable AI estimate macros (for the whole portion, used when selectedCandidate is null). */
  estKcal: number;
  estFatG: number;
  estCarbsG: number;
  estProteinG: number;
  estFiberG: number;
  estSugarsG: number | null;
  estSodiumMg: number | null;
  /** Original AI grams so scaling grams scales AI estimates proportionally. */
  baseGrams: number;
}

const SOURCE_LABEL: Record<string, string> = {
  custom: 'Your food',
  fatsecret: 'FatSecret',
  usda: 'USDA',
  off: 'Open Food Facts',
};

function itemMacros(item: ReviewItem): {
  kcal: number;
  fatG: number;
  carbsG: number;
  netCarbsG: number;
  proteinG: number;
  fiberG: number;
} {
  const c = item.selectedCandidate;
  if (c && c.kcal100g !== null && c.fat100g !== null && c.carbs100g !== null && c.protein100g !== null) {
    const f = item.grams / 100;
    const rawKcal = c.kcal100g * f;
    const fatG = c.fat100g * f;
    const carbsG = c.carbs100g * f;
    const proteinG = c.protein100g * f;
    const fiberG = (c.fiber100g ?? 0) * f;
    const alluloseG = (c.allulose100g ?? 0) * f;
    const sugarAlcoholsG = (c.sugarAlcohols100g ?? 0) * f;
    const nc = netCarbs(
      { carbsG, fiberG, alluloseG, sugarAlcoholsG },
      c.sugarAlcoholFactor ?? 0,
    );
    const kcal = adjustedKcal(
      { kcal: rawKcal, fatG, carbsG, proteinG, fiberG, alluloseG, sugarAlcoholsG },
      c.sugarAlcoholFactor ?? 0,
    );
    return {
      kcal: round(kcal, 0),
      fatG: round(fatG, 1),
      carbsG: round(carbsG, 1),
      netCarbsG: round(nc, 1),
      proteinG: round(proteinG, 1),
      fiberG: round(fiberG, 1),
    };
  }
  const nc = Math.max(0, round(item.estCarbsG - item.estFiberG, 1));
  return {
    kcal: round(item.estKcal, 0),
    fatG: round(item.estFatG, 1),
    carbsG: round(item.estCarbsG, 1),
    netCarbsG: nc,
    proteinG: round(item.estProteinG, 1),
    fiberG: round(item.estFiberG, 1),
  };
}

function toReviewItems(detected: MealPhotoDetectedItem[]): ReviewItem[] {
  return detected.map((d, idx) => {
    const sel =
      d.recommendedIndex !== null && d.candidates[d.recommendedIndex]
        ? d.candidates[d.recommendedIndex]!
        : null;
    return {
      id: `${idx}-${d.name}`,
      included: true,
      name: d.name,
      searchQuery: d.searchQuery,
      grams: d.grams,
      baseGrams: d.grams,
      portionDescription: d.portionDescription,
      confidence: d.confidence,
      selectedCandidate: sel,
      candidates: d.candidates,
      estKcal: d.estimated.kcal,
      estFatG: d.estimated.fatG,
      estCarbsG: d.estimated.carbsG,
      estProteinG: d.estimated.proteinG,
      estFiberG: d.estimated.fiberG ?? 0,
      estSugarsG: d.estimated.sugarsG,
      estSodiumMg: d.estimated.sodiumMg,
    };
  });
}

export function MealPhotoSheet({
  open,
  photo,
  onClose,
  date,
  slot,
  eatenAt,
  onDone,
}: {
  open: boolean;
  /** Already taken elsewhere: read at once. */
  photo?: File | null;
  onClose: () => void;
  date: string;
  slot: MealSlotResponse;
  eatenAt?: string | undefined;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const today = toDateKey();

  const [hint, setHint] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<MealPhotoScanResponse | null>(null);
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [status, setStatus] = useState<EntryStatus>(() => (date > today ? 'planned' : 'eaten'));
  const [note, setNote] = useState('');
  const [editingMatchId, setEditingMatchId] = useState<string | null>(null);
  const [manualQuery, setManualQuery] = useState('');
  const [manualHits, setManualHits] = useState<MealPhotoCandidate[]>([]);
  const [manualSearching, setManualSearching] = useState(false);
  const manualSearchAbortRef = useRef<AbortController | null>(null);
  const [hydratingRef, setHydratingRef] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const scanMutation = useMutation({
    mutationFn: async (file: File) => {
      const prepared = await prepareLabelPhoto(file);
      return api.scanMealPhoto({
        imageBase64: prepared.imageBase64,
        mimeType: prepared.mimeType,
        hint: hint.trim() || undefined,
      });
    },
    onSuccess: (res) => {
      setScanResult(res);
      setItems(toReviewItems(res.items));
      setLocalError(null);
    },
  });

  const logMutation = useMutation({
    mutationFn: async () => {
      const active = items.filter((it) => it.included && it.grams > 0);
      if (active.length === 0) {
        throw new Error('Select at least one food item to log.');
      }
      const mealItems: LogMealItem[] = active.map((it) => {
        if (it.selectedCandidate) {
          return {
            foodId: it.selectedCandidate.foodRef,
            grams: round(it.grams, 1),
            gramsEstimated: true,
            note: note.trim() || undefined,
          };
        }
        return {
          name: it.name,
          grams: round(it.grams, 1),
          kcal: round(it.estKcal, 0),
          fatG: round(it.estFatG, 1),
          carbsG: round(it.estCarbsG, 1),
          proteinG: round(it.estProteinG, 1),
          ...(it.estFiberG > 0 ? { fiberG: round(it.estFiberG, 1) } : {}),
          ...(it.estSugarsG !== null ? { sugarsG: round(it.estSugarsG, 1) } : {}),
          ...(it.estSodiumMg !== null ? { sodiumMg: round(it.estSodiumMg, 0) } : {}),
          estimated: true,
          gramsEstimated: true,
          note: note.trim() || undefined,
        };
      });
      return api.logMeal({
        slotId: slot.id,
        date,
        status,
        eatenAt,
        items: mealItems,
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.day(date) });
      void qc.invalidateQueries({ queryKey: ['summary'] });
      void qc.invalidateQueries({ queryKey: ['recent'] });
      reset();
      onDone();
    },
  });

  const reset = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setScanResult(null);
    setItems([]);
    setEditingMatchId(null);
    setManualQuery('');
    setManualHits([]);
    setNote('');
    setLocalError(null);
    scanMutation.reset();
    logMutation.reset();
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const onFileSelected = (file: File | undefined) => {
    if (!file) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));
    setScanResult(null);
    setItems([]);
    setLocalError(null);
    scanMutation.mutate(file);
  };

  const given = useRef<File | null>(null);
  useEffect(() => {
    if (!photo) given.current = null;
    if (!open || !photo || given.current === photo) return;
    given.current = photo;
    onFileSelected(photo);
  });

  const updateItem = (id: string, patch: Partial<ReviewItem>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const updateGrams = (item: ReviewItem, nextGrams: number) => {
    const clamped = Math.max(1, Math.min(5000, Math.round(nextGrams)));
    if (!item.selectedCandidate && item.grams > 0) {
      const ratio = clamped / item.grams;
      updateItem(item.id, {
        grams: clamped,
        estKcal: round(item.estKcal * ratio, 0),
        estFatG: round(item.estFatG * ratio, 1),
        estCarbsG: round(item.estCarbsG * ratio, 1),
        estProteinG: round(item.estProteinG * ratio, 1),
        estFiberG: round(item.estFiberG * ratio, 1),
      });
    } else {
      updateItem(item.id, { grams: clamped });
    }
  };

  const pickCandidate = async (itemId: string, candidate: MealPhotoCandidate | null) => {
    if (!candidate) {
      updateItem(itemId, { selectedCandidate: null });
      setEditingMatchId(null);
      return;
    }
    // If external hit isn't hydrated yet, fetch exact per-100g values once.
    if (candidate.kcal100g === null && candidate.foodRef.includes(':')) {
      const [src, srcId] = candidate.foodRef.split(':') as [string, string];
      setHydratingRef(candidate.foodRef);
      setLocalError(null);
      try {
        let opened;
        if (src === 'off') {
          const res = await api.barcode(srcId);
          if (res.status !== 'ok') {
            throw new Error('That Open Food Facts item is missing nutrition facts.');
          }
          opened = res.food;
        } else {
          opened = await api.openExternal(src as ExternalSource, srcId);
        }
        const hydrated: MealPhotoCandidate = {
          foodRef: opened.id,
          name: opened.name,
          brand: opened.brand,
          source: opened.source,
          kcal100g: opened.kcal100g,
          fat100g: opened.fat100g,
          carbs100g: opened.carbs100g,
          protein100g: opened.protein100g,
          fiber100g: opened.fiber100g,
          allulose100g: opened.allulose100g,
          sugarAlcohols100g: opened.sugarAlcohols100g,
          sugarAlcoholFactor: opened.sugarAlcoholFactor,
          gramsUnknown: opened.gramsUnknown,
        };
        setItems((prev) =>
          prev.map((it) => {
            if (it.id !== itemId) return it;
            const nextCandidates = it.candidates.some((c) => c.foodRef === candidate.foodRef)
              ? it.candidates.map((c) => (c.foodRef === candidate.foodRef ? hydrated : c))
              : [hydrated, ...it.candidates];
            return { ...it, selectedCandidate: hydrated, candidates: nextCandidates };
          }),
        );
        setEditingMatchId(null);
      } catch (err) {
        setLocalError(err instanceof Error ? err.message : 'Could not load that food.');
      } finally {
        setHydratingRef(null);
      }
      return;
    }
    updateItem(itemId, { selectedCandidate: candidate });
    setEditingMatchId(null);
  };

  const runManualSearch = async (query: string) => {
    const q = query.trim();
    if (q.length < 2) return;
    manualSearchAbortRef.current?.abort();
    const controller = new AbortController();
    manualSearchAbortRef.current = controller;
    setManualSearching(true);
    setLocalError(null);
    try {
      const [localRes, remoteRes] = await Promise.all([
        api.searchFoods(q, 'local', controller.signal),
        api.searchFoods(q, 'remote', controller.signal),
      ]);
      const hits: MealPhotoCandidate[] = [
        ...localRes.local.slice(0, 4).map((f) => ({
          foodRef: f.id,
          name: f.name,
          brand: f.brand,
          source: f.source,
          kcal100g: f.kcal100g,
          fat100g: f.fat100g,
          carbs100g: f.carbs100g,
          protein100g: f.protein100g,
          fiber100g: f.fiber100g,
          allulose100g: f.allulose100g,
          sugarAlcohols100g: f.sugarAlcohols100g,
          sugarAlcoholFactor: f.sugarAlcoholFactor,
          gramsUnknown: f.gramsUnknown,
        })),
        ...[...remoteRes.fatsecret.slice(0, 3), ...remoteRes.usda.slice(0, 3)].map((h) => ({
          foodRef: `${h.source}:${h.sourceId}`,
          name: h.name,
          brand: h.brand,
          source: h.source,
          kcal100g: null,
          fat100g: null,
          carbs100g: null,
          protein100g: null,
          fiber100g: null,
          allulose100g: null,
          sugarAlcohols100g: null,
        })),
        ...remoteRes.off.slice(0, 2).map((h) => ({
          foodRef: `off:${h.barcode}`,
          name: h.name,
          brand: h.brand,
          source: 'off' as const,
          kcal100g: null,
          fat100g: null,
          carbs100g: null,
          protein100g: null,
          fiber100g: null,
          allulose100g: null,
          sugarAlcohols100g: null,
        })),
      ];
      setManualHits(hits);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setManualSearching(false);
    }
  };

  const totals = useMemo(() => {
    let kcal = 0;
    let fatG = 0;
    let carbsG = 0;
    let netCarbsG = 0;
    let proteinG = 0;
    let fiberG = 0;
    let count = 0;
    let estimateCount = 0;
    for (const it of items) {
      if (!it.included) continue;
      count++;
      if (!it.selectedCandidate) estimateCount++;
      const m = itemMacros(it);
      kcal += m.kcal;
      fatG += m.fatG;
      carbsG += m.carbsG;
      netCarbsG += m.netCarbsG;
      proteinG += m.proteinG;
      fiberG += m.fiberG;
    }
    return {
      count,
      estimateCount,
      kcal: round(kcal, 0),
      fatG: round(fatG, 1),
      carbsG: round(carbsG, 1),
      netCarbsG: round(netCarbsG, 1),
      proteinG: round(proteinG, 1),
      fiberG: round(fiberG, 1),
    };
  }, [items]);

  const errorMessage =
    localError ??
    (scanMutation.error instanceof ApiError
      ? scanMutation.error.message
      : scanMutation.error instanceof Error
        ? scanMutation.error.message
        : null) ??
    (logMutation.error instanceof ApiError
      ? logMutation.error.message
      : logMutation.error instanceof Error
        ? logMutation.error.message
        : null);

  if (!open) return null;

  return (
    <Sheet onClose={handleClose} title="Scan a meal photo">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          onFileSelected(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {errorMessage && <ErrorNote>{errorMessage}</ErrorNote>}

      {!scanResult && !scanMutation.isPending && (
        <div className="space-y-4">
          <p className="text-muted text-sm leading-relaxed">
            Take or pick a photo of your plate. AI identifies each food and portion, matches it
            to the database, and lets you review every item before logging. Unmatched items are
            clearly labeled as estimates.
          </p>

          <div>
            <label className="text-muted mb-1 block text-xs font-medium">
              Optional hint (cooking oil, sauce, restaurant, weights)
            </label>
            <input
              type="text"
              value={hint}
              onChange={(e) => setHint(e.target.value)}
              placeholder="e.g. cooked in 1 tbsp olive oil, 6 oz chicken breast"
              className="border-line bg-surface text-ink placeholder:text-faint focus:border-accent w-full rounded-xl border px-3.5 py-2.5 text-sm outline-none"
            />
          </div>

          <Button onClick={() => fileInputRef.current?.click()} className="w-full">
            Take or choose meal photo
          </Button>
        </div>
      )}

      {scanMutation.isPending && (
        <div className="space-y-4 py-4 text-center">
          {previewUrl && (
            <img
              src={previewUrl}
              alt="Meal being analyzed"
              className="mx-auto max-h-48 rounded-xl object-cover"
            />
          )}
          <Spinner />
          <p className="text-muted text-sm">
            Identifying foods & matching database…
          </p>
        </div>
      )}

      {scanResult && !scanMutation.isPending && (
        <div className="space-y-4">
          {/* Header preview + summary */}
          <div className="flex items-start gap-3">
            {previewUrl && (
              <img
                src={previewUrl}
                alt="Scanned meal"
                className="size-16 shrink-0 rounded-xl object-cover"
              />
            )}
            <div className="min-w-0 flex-1">
              {scanResult.summary && (
                <p className="text-ink text-sm font-medium leading-snug">
                  {scanResult.summary}
                </p>
              )}
              <p className="text-muted mt-0.5 text-xs">
                Adding to <span className="text-ink font-medium">{slot.name}</span> · {date}
              </p>
            </div>
          </div>

          {scanResult.warnings.length > 0 && (
            <div className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
              {scanResult.warnings.map((w, i) => (
                <p key={i}>{w}</p>
              ))}
            </div>
          )}

          {/* Status toggle */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted text-xs font-medium">Log as</span>
            <div className="bg-surface-2 inline-flex rounded-lg p-0.5 text-xs font-medium">
              {(['eaten', 'planned'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatus(st)}
                  className={`rounded-md px-3 py-1 capitalize ${
                    status === st ? 'bg-surface text-ink shadow-xs' : 'text-muted'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {/* Live meal totals (canonical order: calories, fat, net carbs, protein, fiber) */}
          <div className="bg-surface-2 rounded-xl px-3.5 py-2.5">
            <div className="flex items-baseline justify-between">
              <span className="text-ink text-base font-semibold tabular-nums">
                {totals.kcal} kcal
              </span>
              <span className="text-muted text-xs tabular-nums">
                F {totals.fatG}g · NC {totals.netCarbsG}g · P {totals.proteinG}g · Fib {totals.fiberG}g
              </span>
            </div>
            {totals.estimateCount > 0 && (
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                {totals.estimateCount} item{totals.estimateCount === 1 ? '' : 's'} will be saved
                as a labeled AI estimate.
              </p>
            )}
          </div>

          {/* Editable detected items */}
          <div className="space-y-3">
            {items.map((item) => {
              const m = itemMacros(item);
              const isEditingMatch = editingMatchId === item.id;
              return (
                <div
                  key={item.id}
                  className={`border-line rounded-xl border p-3 transition-opacity ${
                    item.included ? 'bg-surface' : 'bg-surface-2/50 opacity-60'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={item.included}
                      onChange={(e) => updateItem(item.id, { included: e.target.checked })}
                      aria-label={`Include ${item.name}`}
                      className="accent-accent mt-1 size-4 shrink-0 rounded"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-ink text-sm font-medium">
                          {item.selectedCandidate ? item.selectedCandidate.name : item.name}
                        </span>
                        {item.selectedCandidate ? (
                          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            {SOURCE_LABEL[item.selectedCandidate.source] ?? item.selectedCandidate.source}
                          </span>
                        ) : (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            AI estimate
                          </span>
                        )}
                      </div>
                      {item.selectedCandidate?.brand && (
                        <p className="text-muted text-xs">{item.selectedCandidate.brand}</p>
                      )}
                      {item.portionDescription && (
                        <p className="text-faint text-xs">
                          AI saw: {item.name} ({item.portionDescription})
                        </p>
                      )}
                      <p className="text-muted mt-1 text-xs tabular-nums">
                        {m.kcal} kcal · F {m.fatG}g · NC {m.netCarbsG}g · P {m.proteinG}g
                        {m.fiberG > 0 ? ` · Fib ${m.fiberG}g` : ''}
                      </p>
                    </div>
                  </div>

                  {item.included && (
                    <div className="mt-2.5 space-y-2.5 pl-6">
                      <div className="flex items-center justify-between gap-2">
                        <div className="w-36">
                          <StepperField
                            label="Grams"
                            suffix="g"
                            value={String(item.grams)}
                            onChange={(v) => {
                              const parsed = Number.parseFloat(v);
                              if (Number.isFinite(parsed) && parsed > 0) {
                                updateGrams(item, parsed);
                              }
                            }}
                            step={10}
                            min={1}
                            max={5000}
                            inputMode="numeric"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (isEditingMatch) {
                              setEditingMatchId(null);
                            } else {
                              setEditingMatchId(item.id);
                              setManualQuery(item.searchQuery);
                              setManualHits([]);
                            }
                          }}
                          className="text-accent text-xs font-medium underline underline-offset-2"
                        >
                          {isEditingMatch ? 'Done' : 'Change match'}
                        </button>
                      </div>

                      {/* Editable macro inputs when saved as AI estimate */}
                      {!item.selectedCandidate && (
                        <div className="grid grid-cols-5 gap-1.5">
                          {(
                            [
                              ['kcal', 'estKcal', item.estKcal],
                              ['Fat', 'estFatG', item.estFatG],
                              ['Carbs', 'estCarbsG', item.estCarbsG],
                              ['Pro', 'estProteinG', item.estProteinG],
                              ['Fib', 'estFiberG', item.estFiberG],
                            ] as const
                          ).map(([lbl, field, val]) => (
                            <label key={field} className="block">
                              <span className="text-faint block text-[10px]">{lbl}</span>
                              <input
                                type="number"
                                inputMode="decimal"
                                min={0}
                                value={val}
                                onFocus={(e) => selectInputContents(e.currentTarget)}
                                onChange={(e) => {
                                  const n = Number.parseFloat(e.target.value);
                                  updateItem(item.id, {
                                    [field]: Number.isFinite(n) && n >= 0 ? n : 0,
                                  });
                                }}
                                className="border-line bg-surface-2 text-ink w-full rounded-lg border px-1.5 py-1 text-xs tabular-nums outline-none"
                              />
                            </label>
                          ))}
                        </div>
                      )}

                      {/* Inline database match switcher */}
                      {isEditingMatch && (
                        <div className="bg-surface-2 space-y-2 rounded-xl p-2.5">
                          <div className="flex gap-1.5">
                            <input
                              type="search"
                              value={manualQuery}
                              onChange={(e) => setManualQuery(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void runManualSearch(manualQuery);
                                }
                              }}
                              placeholder="Search foods…"
                              className="border-line bg-surface text-ink flex-1 rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => void runManualSearch(manualQuery)}
                              disabled={manualSearching}
                              className="bg-accent text-surface rounded-lg px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
                            >
                              {manualSearching ? '…' : 'Search'}
                            </button>
                          </div>

                          <div className="max-h-48 space-y-1 overflow-y-auto">
                            {(manualHits.length > 0 ? manualHits : item.candidates).map((cand) => {
                              const active = item.selectedCandidate?.foodRef === cand.foodRef;
                              const loading = hydratingRef === cand.foodRef;
                              return (
                                <button
                                  key={cand.foodRef}
                                  type="button"
                                  disabled={loading}
                                  onClick={() => void pickCandidate(item.id, cand)}
                                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs ${
                                    active
                                      ? 'bg-accent/15 text-ink font-medium'
                                      : 'bg-surface text-ink active:bg-surface-2'
                                  }`}
                                >
                                  <span className="min-w-0 flex-1 truncate">
                                    {cand.name}
                                    {cand.brand ? (
                                      <span className="text-muted"> · {cand.brand}</span>
                                    ) : null}
                                  </span>
                                  <span className="text-faint ml-2 shrink-0 text-[11px]">
                                    {loading
                                      ? 'Loading…'
                                      : cand.kcal100g !== null
                                        ? `${round(cand.kcal100g, 0)} kcal/100g`
                                        : SOURCE_LABEL[cand.source] ?? cand.source}
                                  </span>
                                </button>
                              );
                            })}

                            <button
                              type="button"
                              onClick={() => void pickCandidate(item.id, null)}
                              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs ${
                                item.selectedCandidate === null
                                  ? 'bg-amber-500/20 font-medium text-amber-800 dark:text-amber-200'
                                  : 'bg-surface text-muted'
                              }`}
                            >
                              <span>Use AI estimate (no database match)</span>
                              <span className="tabular-nums">{round(item.estKcal, 0)} kcal</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Optional shared note */}
          <div>
            <label className="text-muted mb-1 block text-xs font-medium">
              Note (optional, applied to logged items)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Restaurant dinner, extra sauce"
              className="border-line bg-surface text-ink placeholder:text-faint focus:border-accent w-full rounded-xl border px-3 py-2 text-sm outline-none"
            />
          </div>

          <div className="flex gap-2 pt-1">
            <Button
              variant="ghost"
              onClick={() => fileInputRef.current?.click()}
              className="flex-1"
            >
              Retake
            </Button>
            <Button
              onClick={() => logMutation.mutate()}
              disabled={totals.count === 0 || logMutation.isPending}
              className="flex-[2]"
            >
              {logMutation.isPending
                ? 'Logging…'
                : `Log ${totals.count} item${totals.count === 1 ? '' : 's'}`}
            </Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
