import {
  addDays,
  daysBetween,
  formatAmount,
  round,
  toDateKey,
  type DaySlotResponse,
  type SavedMealResponse,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Sheet } from './Sheet.tsx';
import { Button, ErrorNote, Field } from './ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { keys, useMealSlots } from '../lib/queries.ts';

/**
 * Save the items from a meal slot on a day as a named Favorite Meal that can
 * be re-logged or planned across multiple days in one tap.
 */
export function SaveFavoriteSheet({
  slot,
  onSaved,
  onClose,
}: {
  slot: DaySlotResponse;
  onSaved?: (meal: SavedMealResponse) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(
    slot.entries.length === 1 ? slot.entries[0]!.food.name : '',
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(slot.entries.map((e) => e.id)),
  );

  const chosen = slot.entries.filter((e) => selectedIds.has(e.id));
  const totals = chosen.reduce(
    (acc, e) => ({
      kcal: acc.kcal + e.kcal,
      fatG: acc.fatG + e.fatG,
      carbsG: acc.carbsG + e.carbsG,
      netCarbsG: acc.netCarbsG + e.netCarbsG,
      proteinG: acc.proteinG + e.proteinG,
    }),
    { kcal: 0, fatG: 0, carbsG: 0, netCarbsG: 0, proteinG: 0 },
  );

  const toggle = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const save = useMutation({
    mutationFn: () =>
      api.createSavedMeal({
        name: name.trim(),
        defaultSlotId: slot.id,
        items: chosen.map((e) => ({
          foodId: e.food.id,
          grams: e.grams,
          gramsEstimated: e.gramsEstimated,
        })),
      }),
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: keys.savedMeals });
      onSaved?.(created);
      onClose();
    },
  });

  const valid = name.trim().length > 0 && chosen.length > 0;

  return (
    <Sheet title="Save as favorite meal" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) save.mutate();
        }}
      >
        <Field
          label="Favorite meal name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Steak & Rice Dinner"
          autoFocus
          required
        />

        <div>
          <p className="text-muted mb-1.5 text-[13px] font-medium">
            Components ({chosen.length} of {slot.entries.length})
          </p>
          <ul className="bg-surface border-line max-h-52 divide-y divide-line overflow-y-auto rounded-xl border px-3">
            {slot.entries.map((entry) => (
              <li key={entry.id} className="py-1.5">
                <label className="flex min-h-8 cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={selectedIds.has(entry.id)}
                    onChange={() => toggle(entry.id)}
                    className="accent-accent size-4 shrink-0 rounded"
                  />
                  <span className="text-ink min-w-0 flex-1 truncate">
                    {entry.food.name}
                  </span>
                  <span className="figure text-faint shrink-0 text-[11px]">
                    {formatAmount(entry.grams, entry.food.gramsUnknown)} ·{' '}
                    {Math.round(entry.kcal)} kcal
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>

        <dl className="bg-surface figure grid grid-cols-4 gap-2 rounded-xl p-2.5 text-center text-[12px]">
          <div>
            <dt className="text-faint text-[10px]">Calories</dt>
            <dd className="text-ink font-semibold">{Math.round(totals.kcal)}</dd>
          </div>
          <div>
            <dt className="text-faint text-[10px]">Fat</dt>
            <dd className="text-ink font-semibold">{round(totals.fatG, 0)} g</dd>
          </div>
          <div>
            <dt className="text-faint text-[10px]">Net carbs</dt>
            <dd className="text-ink font-semibold">{round(totals.netCarbsG, 0)} g</dd>
            <dd className="text-faint text-[9px]">tot {round(totals.carbsG, 0)} g</dd>
          </div>
          <div>
            <dt className="text-faint text-[10px]">Protein</dt>
            <dd className="text-ink font-semibold">{round(totals.proteinG, 0)} g</dd>
          </div>
        </dl>

        {save.error instanceof ApiError && <ErrorNote>{save.error.message}</ErrorNote>}

        <Button type="submit" className="w-full" disabled={!valid || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save favorite meal'}
        </Button>
      </form>
    </Sheet>
  );
}

/**
 * Plan or log a Favorite Meal onto 1 day OR any multi-day range (e.g. "Dinner
 * for the next 3 days"), with optional per-item gram tweaks.
 */
export function ApplyFavoriteSheet({
  meal,
  initialDate,
  initialSlotId,
  defaultMultiDay = false,
  onApplied,
  onClose,
}: {
  meal: SavedMealResponse;
  initialDate?: string;
  initialSlotId?: string;
  /** True when opened from the Favorites hub (defaults to Next 3 days). */
  defaultMultiDay?: boolean;
  onApplied?: (res: { logged: number; days: number }) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const today = toDateKey();
  const baseDate = initialDate ?? today;
  const slots = useMealSlots();
  const slotList = slots.data ?? [];

  const [slotId, setSlotId] = useState(
    initialSlotId ?? meal.defaultSlotId ?? slotList[0]?.id ?? '',
  );
  const effectiveSlotId =
    slotList.some((s) => s.id === slotId) ? slotId : (slotList[0]?.id ?? '');

  const [from, setFrom] = useState(() =>
    defaultMultiDay ? addDays(today, 1) : baseDate,
  );
  const [to, setTo] = useState(() =>
    defaultMultiDay ? addDays(today, 3) : baseDate,
  );
  const [status, setStatus] = useState<'auto' | 'planned' | 'eaten'>('auto');
  const [amounts, setAmounts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      meal.items.map((item) => [
        item.id,
        String(
          item.food.gramsUnknown ? round(item.grams / 100, 2) : round(item.grams),
        ),
      ]),
    ),
  );
  const [result, setResult] = useState<{ logged: number; days: number } | null>(null);
  const [confirmOccupiedKey, setConfirmOccupiedKey] = useState<string | null>(null);
  const currentRangeKey = `${from}:${to}:${effectiveSlotId}`;
  const confirmOccupied = confirmOccupiedKey === currentRangeKey;
  const setConfirmOccupied = (v: boolean) =>
    setConfirmOccupiedKey(v ? currentRangeKey : null);

  const rangeValid = Boolean(from && to && from <= to && daysBetween(from, to) <= 366);
  const occupiedQ = useQuery({
    queryKey: ['occupied', from, to, effectiveSlotId],
    queryFn: ({ signal }) =>
      api.occupiedDates(from, to, { slotId: effectiveSlotId }, signal),
    enabled: rangeValid && Boolean(effectiveSlotId),
  });
  const occupiedDays = occupiedQ.data?.occupiedDates.length ?? 0;

  const parsedItems = meal.items.map((item) => {
    const raw = Number.parseFloat((amounts[item.id] ?? '').replace(',', '.'));
    const valid = Number.isFinite(raw) && raw > 0 && raw <= 5000;
    const grams = valid ? (item.food.gramsUnknown ? raw * 100 : raw) : 0;
    const ratio = item.grams > 0 ? grams / item.grams : 0;
    return {
      item,
      valid,
      grams,
      kcal: item.kcal * ratio,
      fatG: item.fatG * ratio,
      carbsG: item.carbsG * ratio,
      netCarbsG: item.netCarbsG * ratio,
      proteinG: item.proteinG * ratio,
    };
  });

  const totals = parsedItems.reduce(
    (acc, p) => ({
      kcal: acc.kcal + p.kcal,
      fatG: acc.fatG + p.fatG,
      carbsG: acc.carbsG + p.carbsG,
      netCarbsG: acc.netCarbsG + p.netCarbsG,
      proteinG: acc.proteinG + p.proteinG,
    }),
    { kcal: 0, fatG: 0, carbsG: 0, netCarbsG: 0, proteinG: 0 },
  );

  const dayCount = from && to && from <= to ? daysBetween(from, to) : 0;
  const valid =
    Boolean(effectiveSlotId) &&
    parsedItems.length > 0 &&
    parsedItems.every((p) => p.valid) &&
    dayCount >= 1 &&
    dayCount <= 366;

  const apply = useMutation({
    mutationFn: () =>
      api.applySavedMeal(meal.id, {
        slotId: effectiveSlotId,
        dateRange: { from, to },
        status,
        items: parsedItems.map((p) => ({
          foodId: p.item.food.id,
          grams: p.grams,
          gramsEstimated: p.item.gramsEstimated,
        })),
      }),
    onSuccess: (res) => {
      setResult(res);
      void qc.invalidateQueries({ queryKey: ['day'] });
      void qc.invalidateQueries({ queryKey: ['summary'] });
      void qc.invalidateQueries({ queryKey: ['recent'] });
      onApplied?.(res);
      setTimeout(onClose, 500);
    },
  });

  const targetSlotName =
    slotList.find((s) => s.id === effectiveSlotId)?.name ?? 'meal';

  const applyPreset = (startOffset: number, days: number) => {
    const start = addDays(today, startOffset);
    setFrom(start);
    setTo(addDays(start, days - 1));
  };

  return (
    <Sheet title={meal.name} onClose={onClose}>
      <div className="space-y-4">
        <fieldset>
          <legend className="text-muted mb-1.5 text-[13px] font-medium">Meal slot</legend>
          <div className="flex flex-wrap gap-1.5">
            {slotList.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={effectiveSlotId === s.id}
                onClick={() => setSlotId(s.id)}
                className={`min-h-10 rounded-lg border px-3 text-xs ${
                  effectiveSlotId === s.id
                    ? 'border-accent bg-accent-soft text-accent font-medium'
                    : 'border-line text-muted'
                }`}
              >
                {s.name}
              </button>
            ))}
          </div>
        </fieldset>

        <div>
          <p className="text-muted mb-1.5 text-[13px] font-medium">Dates</p>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {(
              [
                ['Today', 0, 1],
                ['Tomorrow', 1, 1],
                ['Next 3 days', 1, 3],
                ['Today + next 2', 0, 3],
                ['Next 5 days', 1, 5],
                ['Next 7 days', 1, 7],
              ] as const
            ).map(([label, offset, count]) => (
              <button
                key={label}
                type="button"
                onClick={() => applyPreset(offset, count)}
                className="border-line text-muted active:bg-surface rounded-full border px-3 py-1.5 text-[12px]"
              >
                {label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field
              label="From"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            <Field
              label="To"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              invalid={Boolean(from && to && from > to)}
            />
          </div>
        </div>

        <fieldset>
          <legend className="text-muted mb-1.5 text-[13px] font-medium">Status</legend>
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                ['auto', 'Auto'],
                ['planned', 'Planned'],
                ['eaten', 'Eaten'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                aria-pressed={status === k}
                onClick={() => setStatus(k)}
                className={`min-h-10 rounded-lg border text-xs ${
                  status === k
                    ? 'border-accent bg-accent-soft text-accent font-medium'
                    : 'border-line text-muted'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="text-faint mt-1 text-[11px]">
            Auto marks future days as Planned and today/past as Eaten.
          </p>
        </fieldset>

        <div>
          <p className="text-muted mb-1.5 text-[13px] font-medium">
            Components ({meal.items.length})
          </p>
          <ul className="bg-surface border-line max-h-44 divide-y divide-line overflow-y-auto rounded-xl border px-3">
            {parsedItems.map(({ item, valid: itemValid, kcal }) => (
              <li key={item.id} className="flex items-center gap-2 py-1.5">
                <div className="min-w-0 flex-1">
                  <p className="text-ink truncate text-[13px]">{item.food.name}</p>
                  <p className="figure text-faint text-[11px]">{Math.round(kcal)} kcal</p>
                </div>
                <div className="flex w-24 items-center gap-1">
                  <input
                    value={amounts[item.id] ?? ''}
                    inputMode="decimal"
                    aria-label={`${item.food.name} amount`}
                    onChange={(e) =>
                      setAmounts((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    className={`bg-raised text-ink nums min-h-8 w-full rounded-lg border px-2 text-right text-[12px] focus:outline-none ${
                      itemValid ? 'border-line focus:border-accent' : 'border-danger'
                    }`}
                  />
                  <span className="text-faint text-[11px]">
                    {item.food.gramsUnknown ? 'srv' : 'g'}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <dl className="bg-surface figure grid grid-cols-4 gap-2 rounded-xl p-2.5 text-center text-[12px]">
          <div>
            <dt className="text-faint text-[10px]">Calories</dt>
            <dd className="text-ink font-semibold">{Math.round(totals.kcal)}</dd>
          </div>
          <div>
            <dt className="text-faint text-[10px]">Fat</dt>
            <dd className="text-ink font-semibold">{round(totals.fatG, 0)} g</dd>
          </div>
          <div>
            <dt className="text-faint text-[10px]">Net carbs</dt>
            <dd className="text-ink font-semibold">{round(totals.netCarbsG, 0)} g</dd>
            <dd className="text-faint text-[9px]">tot {round(totals.carbsG, 0)} g</dd>
          </div>
          <div>
            <dt className="text-faint text-[10px]">Protein</dt>
            <dd className="text-ink font-semibold">{round(totals.proteinG, 0)} g</dd>
          </div>
        </dl>

        {apply.error instanceof ApiError && <ErrorNote>{apply.error.message}</ErrorNote>}

        {result && (
          <p className="bg-accent-soft text-accent rounded-xl px-3 py-2 text-[13px] font-medium">
            Added {result.logged} {result.logged === 1 ? 'item' : 'items'} across{' '}
            {result.days} {result.days === 1 ? 'day' : 'days'}.
          </p>
        )}

        {confirmOccupied && occupiedDays > 0 && (
          <div className="border-amber-500/40 bg-amber-500/10 space-y-2 rounded-xl border p-3 text-[12px]">
            <p className="text-ink font-medium">
              {occupiedDays} of {dayCount} target {dayCount === 1 ? 'day' : 'days'} already{' '}
              {occupiedDays === 1 ? 'has' : 'have'} logged entries. Add anyway?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmOccupied(false)}
                className="text-muted min-h-9 px-3 font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={apply.isPending}
                onClick={() => {
                  setConfirmOccupied(false);
                  apply.mutate();
                }}
                className="bg-accent text-surface min-h-9 rounded-lg px-3 font-medium"
              >
                Add anyway
              </button>
            </div>
          </div>
        )}

        <Button
          className="w-full"
          disabled={!valid || apply.isPending || occupiedQ.isPending}
          onClick={() => {
            if (occupiedDays > 0 && !confirmOccupied) {
              setConfirmOccupied(true);
              return;
            }
            apply.mutate();
          }}
        >
          {apply.isPending
            ? 'Adding…'
            : dayCount === 1
              ? `Add to ${targetSlotName}`
              : `Plan ${dayCount} days in ${targetSlotName}`}
        </Button>
      </div>
    </Sheet>
  );
}
