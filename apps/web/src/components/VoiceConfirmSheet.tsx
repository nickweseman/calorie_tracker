import {
  adjustedKcalPer100g,
  round,
  type FoodResponse,
  type VoiceExternalCandidate,
  type VoiceMatchedItem,
  type VoiceParseResponse,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api, ApiError } from '../lib/api.ts';
import { keys, useMealSlots } from '../lib/queries.ts';
import { FoodIcon } from './FoodIcon.tsx';
import { Sheet } from './Sheet.tsx';
import { SourceBadge } from './SourceBadge.tsx';
import { Button, ErrorNote, Field } from './ui.tsx';

type EditableUnit = 'g' | 'oz' | 'lb' | 'serving';

interface EditableRow {
  key: string;
  spokenQuery: string;
  qualifier: string | null;
  unit: EditableUnit;
  /** User-facing quantity in `unit`. */
  qtyText: string;
  /** Resolved grams (derived from unit + qtyText). */
  grams: number;
  matched: boolean;
  isNewFoodCandidate: boolean;
  confidence: 'high' | 'ambiguous' | 'low';
  confidenceReason: string | null;
  /** For genuinely new external foods: 'approve' logs now, 'skip' saves to Today's pending queue. */
  newDecision: 'approve' | 'skip';
  food: FoodResponse | null;
  externalCandidate: VoiceExternalCandidate | null;
  note: string | null;
}

function toInitialUnit(item: VoiceMatchedItem): { unit: EditableUnit; qtyText: string } {
  if (item.food?.gramsUnknown || item.externalCandidate?.gramsUnknown) {
    return { unit: 'serving', qtyText: String(round(item.grams / 100, 2)) };
  }
  if (item.unit === 'oz') return { unit: 'oz', qtyText: String(round(item.quantity, 2)) };
  if (item.unit === 'lb') return { unit: 'lb', qtyText: String(round(item.quantity, 2)) };
  return { unit: 'g', qtyText: String(round(item.grams, 0)) };
}

function qtyToGrams(
  qtyText: string,
  unit: EditableUnit,
  food: FoodResponse | null,
  ext: VoiceExternalCandidate | null,
): number {
  const n = Number.parseFloat(qtyText.replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (food?.gramsUnknown || ext?.gramsUnknown) {
    return round(n * 100, 1);
  }
  if (unit === 'oz') return round(n * 28.3495, 1);
  if (unit === 'lb') return round(n * 453.592, 1);
  if (unit === 'serving') {
    const srvG = food?.servings[0]?.grams ?? ext?.servings[0]?.grams ?? 100;
    return round(n * srvG, 1);
  }
  return round(n, 1);
}

function gramsToQtyText(
  grams: number,
  unit: EditableUnit,
  food: FoodResponse | null,
  ext: VoiceExternalCandidate | null,
): string {
  if (food?.gramsUnknown || ext?.gramsUnknown) return String(round(grams / 100, 2));
  if (unit === 'oz') return String(round(grams / 28.3495, 1));
  if (unit === 'lb') return String(round(grams / 453.592, 2));
  if (unit === 'serving') {
    const srvG = food?.servings[0]?.grams ?? ext?.servings[0]?.grams ?? 100;
    return String(round(grams / srvG, 2));
  }
  return String(round(grams, 0));
}

function rowKcal(row: EditableRow): number {
  if (row.grams <= 0) return 0;
  if (row.food) return Math.round(adjustedKcalPer100g(row.food) * (row.grams / 100));
  if (row.externalCandidate && typeof row.externalCandidate.kcal100g === 'number') {
    return Math.round(row.externalCandidate.kcal100g * (row.grams / 100));
  }
  return 0;
}

/**
 * Confirmation sheet for voice-logged foods.
 * Shows the transcript at the top, editable food rows with icons/quantities/units/kcal,
 * clear flagging for new-food candidates (requiring explicit approval) and unmatched items,
 * inline food swap/search, and one big Log button that commits everything atomically.
 */
export function VoiceConfirmSheet({
  result,
  onClose,
  onLogged,
}: {
  result: VoiceParseResponse;
  onClose: () => void;
  onLogged: (count: number, totalKcal: number, slotName: string) => void;
}) {
  const qc = useQueryClient();
  const slots = useMealSlots();
  const [date, setDate] = useState(result.date);
  const [slotId, setSlotId] = useState(result.slotId);
  const [rows, setRows] = useState<EditableRow[]>(() =>
    result.items.map((item, idx) => {
      const { unit, qtyText } = toInitialUnit(item);
      return {
        key: `${idx}-${item.spokenQuery}`,
        spokenQuery: item.spokenQuery,
        qualifier: item.qualifier,
        unit,
        qtyText,
        grams: item.grams,
        matched: item.matched,
        isNewFoodCandidate: item.isNewFoodCandidate,
        confidence: item.confidence,
        confidenceReason: item.confidenceReason,
        newDecision: 'approve',
        food: item.food,
        externalCandidate: item.externalCandidate,
        note: item.note,
      };
    }),
  );
  const [swappingKey, setSwappingKey] = useState<string | null>(null);

  const slotOptions = slots.data ?? [
    {
      id: result.slotId,
      name: result.slotName,
      slug: null,
      sortOrder: 0,
      defaultTime: null,
      archivedAt: null,
    },
  ];
  const activeSlotName =
    slotOptions.find((s) => s.id === slotId)?.name ?? result.slotName;

  const committableRows = useMemo(
    () =>
      rows.filter(
        (r) =>
          r.grams > 0 &&
          ((r.matched && r.food) ||
            (r.isNewFoodCandidate && r.externalCandidate && r.newDecision === 'approve')),
      ),
    [rows],
  );
  const skippedNewRows = useMemo(
    () =>
      rows.filter(
        (r) =>
          r.grams > 0 &&
          r.isNewFoodCandidate &&
          r.externalCandidate &&
          r.newDecision === 'skip',
      ),
    [rows],
  );
  const unmatchedCount = rows.filter(
    (r) => !r.matched && !r.isNewFoodCandidate,
  ).length;
  const totalKcal = useMemo(
    () => committableRows.reduce((acc, r) => acc + rowKcal(r), 0),
    [committableRows],
  );

  const commit = useMutation({
    mutationFn: async () => {
      const entries: {
        foodId: string;
        grams: number;
        slotId: string;
        loggedOn: string;
        gramsEstimated: boolean;
      }[] = [];

      for (const r of committableRows) {
        let foodId = r.food?.id;
        if (!foodId && r.isNewFoodCandidate && r.externalCandidate) {
          if (r.externalCandidate.source === 'off') {
            const looked = await api.barcode(r.externalCandidate.sourceId);
            if (looked.status === 'ok') {
              foodId = looked.food.id;
            }
          } else {
            const opened = await api.openExternal(
              r.externalCandidate.source,
              r.externalCandidate.sourceId,
            );
            foodId = opened.id;
          }
        }
        if (foodId) {
          entries.push({
            foodId,
            grams: r.grams,
            slotId,
            loggedOn: date,
            gramsEstimated: true,
          });
        }
      }

      if (entries.length > 0) {
        await api.addEntries({ entries });
      }

      if (skippedNewRows.length > 0) {
        await api.enqueueVoicePending({
          transcript: result.transcript,
          loggedOn: date,
          slotId,
          items: skippedNewRows.map((r) => ({
            spokenQuery: r.spokenQuery,
            grams: r.grams,
            quantity: Number.parseFloat(r.qtyText) || 1,
            unit: r.unit,
            qualifier: r.qualifier,
            externalSource: r.externalCandidate!.source,
            externalSourceId: r.externalCandidate!.sourceId,
            candidateName: r.externalCandidate!.name,
            candidateBrand: r.externalCandidate!.brand,
            candidateKcal100g: r.externalCandidate!.kcal100g ?? null,
            candidateSummary: r.externalCandidate!.summary ?? null,
            gramsUnknown: r.externalCandidate!.gramsUnknown ?? false,
          })),
        });
      }

      if (entries.length === 0 && skippedNewRows.length === 0) {
        throw new Error('No matched foods to log.');
      }
      return { loggedCount: entries.length, queuedCount: skippedNewRows.length };
    },
    onSuccess: ({ loggedCount, queuedCount }) => {
      void qc.invalidateQueries({ queryKey: keys.day(date) });
      void qc.invalidateQueries({ queryKey: ['summary'] });
      void qc.invalidateQueries({ queryKey: ['recent'] });
      void qc.invalidateQueries({ queryKey: ['voice', 'pending'] });
      onLogged(loggedCount, totalKcal, activeSlotName);
      if (loggedCount === 0 && queuedCount > 0) {
        onLogged(0, 0, `${activeSlotName} (${queuedCount} saved to pending)`);
      }
      onClose();
    },
  });

  const updateRow = (key: string, patch: Partial<EditableRow>) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  const removeRow = (key: string) => {
    setRows((prev) => prev.filter((r) => r.key !== key));
    if (swappingKey === key) setSwappingKey(null);
  };

  return (
    <Sheet title="Confirm voice log" onClose={onClose}>
      <div className="space-y-4">
        {/* Transcript preview */}
        <p className="bg-surface text-muted rounded-xl px-3 py-2 text-[12px] italic">
          &ldquo;{result.transcript}&rdquo;
        </p>

        {/* Date & meal slot */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted text-[12px] font-medium">Meal &amp; date</span>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value || result.date)}
              aria-label="Log date"
              className="border-line bg-surface text-ink figure focus:border-accent min-h-8 rounded-lg border px-2 text-[12px] outline-none"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {slotOptions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSlotId(s.id)}
                className={`min-h-9 rounded-lg border px-3 text-xs ${
                  slotId === s.id
                    ? 'border-accent bg-accent-soft text-accent font-medium'
                    : 'border-line text-muted'
                }`}
              >
                {s.name}
              </button>
            ))}
          </div>
        </div>

        {/* Parsed food rows */}
        <div className="space-y-2.5">
          {rows.map((row) => {
            const isUnmatched = !row.matched && !row.isNewFoodCandidate;
            const displayName =
              row.food?.name ?? row.externalCandidate?.name ?? row.spokenQuery;
            const displayBrand =
              row.food?.brand ?? row.externalCandidate?.brand ?? null;
            const kcal = rowKcal(row);
            const isSwapping = swappingKey === row.key;
            const gramsUnknown = Boolean(
              row.food?.gramsUnknown || row.externalCandidate?.gramsUnknown,
            );

            return (
              <div
                key={row.key}
                className={`rounded-xl border p-2.5 ${
                  isUnmatched
                    ? 'border-amber-500/50 bg-amber-500/10'
                    : row.isNewFoodCandidate
                      ? 'border-accent/40 bg-accent-soft/20'
                      : 'border-line bg-surface'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <FoodIcon
                    foodId={row.food?.id}
                    hasPhoto={row.food?.hasPhoto}
                    hasManualPhoto={row.food?.hasManualPhoto}
                    photoVersion={row.food?.photoVersion}
                    barcode={row.food?.barcode}
                    iconOverride={row.food?.iconOverride}
                    attributes={row.food?.attributes}
                    name={displayName}
                    brand={displayBrand}
                    size="xs"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-1.5">
                      <p className="text-ink line-clamp-2 text-[13px] font-medium leading-snug">
                        {displayName}
                      </p>
                      <button
                        type="button"
                        aria-label={`Remove ${displayName}`}
                        onClick={() => removeRow(row.key)}
                        className="text-faint active:text-danger -mr-1 -mt-0.5 shrink-0 px-1.5 py-0.5 text-sm"
                      >
                        ✕
                      </button>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      {row.food && (
                        <SourceBadge
                          source={row.food.source}
                          estimated={row.food.estimated}
                        />
                      )}
                      {row.matched && row.confidence !== 'high' && row.confidenceReason && (
                        <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                          {row.confidenceReason}
                        </span>
                      )}
                      {row.isNewFoodCandidate && row.externalCandidate && (
                        <>
                          <SourceBadge source={row.externalCandidate.source} />
                          <span className="bg-accent/15 text-accent rounded-full px-1.5 py-0.5 text-[10px] font-medium">
                            New
                          </span>
                          <div className="bg-card border-line ml-auto inline-flex rounded-full border p-0.5 text-[10px]">
                            <button
                              type="button"
                              onClick={() => updateRow(row.key, { newDecision: 'approve' })}
                              className={`rounded-full px-2 py-0.5 font-medium ${
                                row.newDecision === 'approve'
                                  ? 'bg-accent text-surface'
                                  : 'text-muted'
                              }`}
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => updateRow(row.key, { newDecision: 'skip' })}
                              className={`rounded-full px-2 py-0.5 font-medium ${
                                row.newDecision === 'skip'
                                  ? 'bg-amber-500/25 text-amber-200'
                                  : 'text-muted'
                              }`}
                            >
                              Skip
                            </button>
                          </div>
                        </>
                      )}
                      {isUnmatched && (
                        <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                          Unmatched
                        </span>
                      )}
                      {row.qualifier && (
                        <span className="text-faint text-[11px]">({row.qualifier})</span>
                      )}
                    </div>

                    {/* Quantity + unit + kcal row */}
                    {!isUnmatched && (
                      <div className="mt-2 flex items-center gap-1.5">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={row.qtyText}
                          onChange={(e) => {
                            const qtyText = e.target.value;
                            const grams = qtyToGrams(
                              qtyText,
                              row.unit,
                              row.food,
                              row.externalCandidate,
                            );
                            updateRow(row.key, { qtyText, grams });
                          }}
                          aria-label={`Quantity for ${displayName}`}
                          className="border-line bg-card text-ink figure focus:border-accent min-h-9 w-20 rounded-lg border px-2 text-center text-[13px] outline-none"
                        />
                        {gramsUnknown ? (
                          <span className="text-muted text-[12px]">srv</span>
                        ) : (
                          <select
                            value={row.unit}
                            onChange={(e) => {
                              const nextUnit = e.target.value as EditableUnit;
                              const qtyText = gramsToQtyText(
                                row.grams,
                                nextUnit,
                                row.food,
                                row.externalCandidate,
                              );
                              updateRow(row.key, { unit: nextUnit, qtyText });
                            }}
                            aria-label={`Unit for ${displayName}`}
                            className="border-line bg-card text-ink min-h-9 rounded-lg border px-2 text-[12px] outline-none"
                          >
                            <option value="g">g</option>
                            <option value="oz">oz</option>
                            <option value="lb">lb</option>
                            <option value="serving">srv</option>
                          </select>
                        )}
                        <span className="figure text-muted ml-auto text-[12px] font-medium">
                          {kcal} kcal
                        </span>
                        <button
                          type="button"
                          onClick={() => setSwappingKey(isSwapping ? null : row.key)}
                          className="text-accent ml-1 text-[12px] font-medium underline underline-offset-4"
                        >
                          {isSwapping ? 'Done' : 'Swap'}
                        </button>
                      </div>
                    )}

                    {isUnmatched && (
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <span className="text-muted text-[11px]">
                          {row.note ?? 'No match found in your foods.'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSwappingKey(isSwapping ? null : row.key)}
                          className="text-accent shrink-0 text-[12px] font-medium underline underline-offset-4"
                        >
                          {isSwapping ? 'Close' : 'Search'}
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {isSwapping && (
                  <InlineFoodSwap
                    initialQuery={row.spokenQuery}
                    onPickLocal={(picked) => {
                      const nextGrams = row.grams > 0 ? row.grams : 100;
                      const nextUnit: EditableUnit = picked.gramsUnknown
                        ? 'serving'
                        : row.unit;
                      updateRow(row.key, {
                        food: picked,
                        externalCandidate: null,
                        matched: true,
                        isNewFoodCandidate: false,
                        unit: nextUnit,
                        grams: nextGrams,
                        qtyText: gramsToQtyText(nextGrams, nextUnit, picked, null),
                        note: null,
                      });
                      setSwappingKey(null);
                    }}
                    onPickExternal={(ext) => {
                      const nextGrams = row.grams > 0 ? row.grams : 100;
                      const nextUnit: EditableUnit = ext.gramsUnknown
                        ? 'serving'
                        : row.unit;
                      updateRow(row.key, {
                        food: null,
                        externalCandidate: ext,
                        matched: false,
                        isNewFoodCandidate: true,
                        unit: nextUnit,
                        grams: nextGrams,
                        qtyText: gramsToQtyText(nextGrams, nextUnit, null, ext),
                        note: 'New food from external database — confirm to add.',
                      });
                      setSwappingKey(null);
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>

        {unmatchedCount > 0 && (
          <p className="text-[12px] text-amber-300">
            {unmatchedCount} unmatched {unmatchedCount === 1 ? 'item' : 'items'} won&apos;t be
            logged unless you pick a food via Search (or remove it).
          </p>
        )}

        {commit.error && (
          <ErrorNote>
            {commit.error instanceof ApiError
              ? commit.error.message
              : "Couldn't log those foods."}
          </ErrorNote>
        )}

        <div className="space-y-2 pt-1">
          <Button
            type="button"
            className="w-full"
            disabled={
              (committableRows.length === 0 && skippedNewRows.length === 0) ||
              commit.isPending
            }
            onClick={() => commit.mutate()}
          >
            {commit.isPending
              ? 'Saving…'
              : committableRows.length > 0
                ? `Log ${committableRows.length} ${committableRows.length === 1 ? 'item' : 'items'} (${totalKcal} kcal)${
                    skippedNewRows.length > 0
                      ? ` · ${skippedNewRows.length} to pending`
                      : ''
                  }`
                : `Save ${skippedNewRows.length} to pending queue`}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            disabled={commit.isPending}
            onClick={onClose}
          >
            Cancel
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

function InlineFoodSwap({
  initialQuery,
  onPickLocal,
  onPickExternal,
}: {
  initialQuery: string;
  onPickLocal: (food: FoodResponse) => void;
  onPickExternal: (ext: VoiceExternalCandidate) => void;
}) {
  const [q, setQ] = useState(initialQuery);
  const trimmed = q.trim();

  const local = useQuery({
    queryKey: ['voice-swap-local', trimmed],
    queryFn: ({ signal }) => api.searchFoods(trimmed, 'local', signal),
    enabled: trimmed.length >= 2,
  });
  const remote = useQuery({
    queryKey: ['voice-swap-remote', trimmed],
    queryFn: ({ signal }) => api.searchFoods(trimmed, 'remote', signal),
    enabled: trimmed.length >= 2,
  });

  const localHits = local.data?.local ?? [];
  const extHits: VoiceExternalCandidate[] = [
    ...(remote.data?.fatsecret ?? []).slice(0, 4).map((c) => {
      const m = c.summary?.match(/(\d+(?:\.\d+)?)\s*kcal/i);
      return {
        source: c.source,
        sourceId: c.sourceId,
        name: c.name,
        brand: c.brand,
        summary: c.summary,
        kcal100g: m ? Number(m[1]) : null,
        gramsUnknown: false,
        servings: [],
      };
    }),
    ...(remote.data?.usda ?? []).slice(0, 4).map((c) => {
      const m = c.summary?.match(/(\d+(?:\.\d+)?)\s*kcal/i);
      return {
        source: c.source,
        sourceId: c.sourceId,
        name: c.name,
        brand: c.brand,
        summary: c.summary,
        kcal100g: m ? Number(m[1]) : null,
        gramsUnknown: false,
        servings: [],
      };
    }),
    ...(remote.data?.off ?? []).slice(0, 4).map((o) => ({
      source: 'off' as const,
      sourceId: o.barcode,
      name: o.name,
      brand: o.brand,
      summary: null,
      kcal100g: null,
      gramsUnknown: false,
      servings: [],
    })),
  ];

  return (
    <div className="border-line mt-2.5 space-y-2 border-t pt-2.5">
      <Field
        label="Search food"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Type food name…"
        autoSelect={false}
      />
      <div className="max-h-48 space-y-1 overflow-y-auto">
        {localHits.slice(0, 6).map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => onPickLocal(f)}
            className="bg-card active:bg-surface flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs"
          >
            <span className="min-w-0 flex-1 truncate text-ink font-medium">{f.name}</span>
            <SourceBadge source={f.source} />
            <span className="figure text-faint shrink-0">{Math.round(f.kcal100g)} kcal</span>
          </button>
        ))}
        {extHits.map((c) => (
          <button
            key={`${c.source}:${c.sourceId}`}
            type="button"
            onClick={() => onPickExternal(c)}
            className="bg-card active:bg-surface flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs"
          >
            <span className="min-w-0 flex-1 truncate text-ink">{c.name}</span>
            <SourceBadge source={c.source} />
            <span className="figure text-faint shrink-0">
              {typeof c.kcal100g === 'number' ? `${Math.round(c.kcal100g)} kcal` : ''}
            </span>
          </button>
        ))}
        {trimmed.length >= 2 &&
          !local.isFetching &&
          !remote.isFetching &&
          localHits.length === 0 &&
          extHits.length === 0 && (
            <p className="text-faint py-2 text-center text-[11px]">No matches found.</p>
          )}
      </div>
    </div>
  );
}
