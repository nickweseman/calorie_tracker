import {
  addDays,
  daysBetween,
  formatAmount,
  type DaySlotResponse,
} from '@eats/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Sheet } from './Sheet.tsx';
import { Button, ErrorNote, Field } from './ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { keys, useLogMutations, useMealSlots } from '../lib/queries.ts';

/**
 * Copy selected meals and individual items from a day (or a single meal slot)
 * to any target date range (no 5-day limit).
 */
export function CopySheet({
  fromDate,
  slots,
  singleSlot,
  onClose,
}: {
  fromDate: string;
  /** Non-empty slots to choose from (all slots for a day, or [slot] for one meal). */
  slots: DaySlotResponse[];
  /** Set when copying a single slot (enables picking a different destination slot). */
  singleSlot?: DaySlotResponse | undefined;
  onClose: () => void;
}) {
  const { copyRange } = useLogMutations(fromDate);
  const allSlots = useMealSlots();
  const nonEmptySlots = slots.filter((s) => s.entries.length > 0);
  const allEntryIds = nonEmptySlots.flatMap((s) => s.entries.map((e) => e.id));

  const [selected, setSelected] = useState<Set<string>>(() => {
    if (singleSlot) return new Set(singleSlot.entries.map((e) => e.id));
    const nonDefaults = nonEmptySlots.flatMap((s) =>
      s.entries.filter((e) => !e.fromDefault).map((e) => e.id),
    );
    return new Set(nonDefaults.length > 0 ? nonDefaults : allEntryIds);
  });

  const [from, setFrom] = useState(addDays(fromDate, 1));
  const [to, setTo] = useState(addDays(fromDate, 3));
  const [toSlotId, setToSlotId] = useState(singleSlot?.id ?? '');
  const [status, setStatus] = useState<'auto' | 'planned' | 'eaten'>('auto');
  const [result, setResult] = useState<{ copied: number; days: number } | null>(null);
  const [confirmOccupiedKey, setConfirmOccupiedKey] = useState<string | null>(null);
  const currentRangeKey = `${from}:${to}:${toSlotId}`;
  const confirmOccupied = confirmOccupiedKey === currentRangeKey;
  const setConfirmOccupied = (v: boolean) =>
    setConfirmOccupiedKey(v ? currentRangeKey : null);

  const selectedSlotIds = singleSlot
    ? [toSlotId || singleSlot.id]
    : [
        ...new Set(
          nonEmptySlots
            .filter((s) => s.entries.some((e) => selected.has(e.id)))
            .map((s) => s.id),
        ),
      ];
  const rangeValid = Boolean(from && to && from <= to && daysBetween(from, to) <= 366);
  const occupiedQ = useQuery({
    queryKey: ['occupied', from, to, selectedSlotIds.join(',')],
    queryFn: ({ signal }) =>
      api.occupiedDates(from, to, { slotIds: selectedSlotIds }, signal),
    enabled: rangeValid && selectedSlotIds.length > 0,
  });
  const occupiedDays = occupiedQ.data?.occupiedDates.length ?? 0;

  const toggleItem = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleSlot = (slot: DaySlotResponse) =>
    setSelected((prev) => {
      const next = new Set(prev);
      const ids = slot.entries.map((e) => e.id);
      const allOn = ids.every((id) => next.has(id));
      for (const id of ids) {
        if (allOn) next.delete(id);
        else next.add(id);
      }
      return next;
    });

  const selectedCount = selected.size;
  const dayCount = from && to && from <= to ? daysBetween(from, to) : 0;
  const valid =
    selectedCount > 0 && Boolean(from && to && from <= to && dayCount <= 366);

  const applyPreset = (days: number) => {
    const start = addDays(fromDate, 1);
    setFrom(start);
    setTo(addDays(start, days - 1));
  };

  return (
    <Sheet
      title={singleSlot ? `Copy ${singleSlot.name}` : `Copy from ${fromDate}`}
      onClose={onClose}
    >
      <div className="space-y-4">
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-muted text-[13px] font-medium">
              Items to copy ({selectedCount} of {allEntryIds.length})
            </span>
            <div className="flex gap-3 text-[12px]">
              <button
                type="button"
                onClick={() => setSelected(new Set(allEntryIds))}
                className="text-accent underline underline-offset-4"
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setSelected(new Set())}
                className="text-muted underline underline-offset-4"
              >
                None
              </button>
            </div>
          </div>

          <div className="bg-surface border-line max-h-56 space-y-2 overflow-y-auto rounded-xl border p-2.5">
            {nonEmptySlots.map((slot) => {
              const ids = slot.entries.map((e) => e.id);
              const checkedCount = ids.filter((id) => selected.has(id)).length;
              const allChecked = checkedCount === ids.length;
              return (
                <div key={slot.id} className="space-y-1">
                  <label className="flex min-h-9 cursor-pointer items-center gap-2 text-[13px] font-semibold">
                    <input
                      type="checkbox"
                      checked={allChecked}
                      ref={(el) => {
                        if (el) el.indeterminate = checkedCount > 0 && !allChecked;
                      }}
                      onChange={() => toggleSlot(slot)}
                      className="accent-accent size-4 rounded"
                    />
                    <span className="text-ink flex-1 truncate">{slot.name}</span>
                    <span className="text-faint text-[11px] font-normal">
                      {checkedCount}/{ids.length}
                    </span>
                  </label>

                  <ul className="space-y-0.5 pl-6">
                    {slot.entries.map((entry) => (
                      <li key={entry.id}>
                        <label className="flex min-h-8 cursor-pointer items-center gap-2 text-[12px]">
                          <input
                            type="checkbox"
                            checked={selected.has(entry.id)}
                            onChange={() => toggleItem(entry.id)}
                            className="accent-accent size-4 shrink-0 rounded"
                          />
                          <span className="text-ink min-w-0 flex-1 truncate">
                            {entry.food.name}
                            {entry.fromDefault && (
                              <span className="text-faint ml-1 text-[10px]">(Default)</span>
                            )}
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
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['Tomorrow', 1],
              ['Next 3 days', 3],
              ['Next 7 days', 7],
              ['Next 14 days', 14],
              ['Next 30 days', 30],
            ] as const
          ).map(([label, n]) => (
            <button
              key={label}
              type="button"
              onClick={() => applyPreset(n)}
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

        {singleSlot && (allSlots.data?.length ?? 0) > 1 && (
          <div>
            <label
              htmlFor="copy-dest-slot"
              className="text-muted mb-1.5 block text-[13px] font-medium"
            >
              Destination meal slot
            </label>
            <select
              id="copy-dest-slot"
              value={toSlotId}
              onChange={(e) => setToSlotId(e.target.value)}
              className="bg-raised border-line text-ink min-h-11 w-full rounded-xl border px-3 text-[14px]"
            >
              {allSlots.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <fieldset>
          <legend className="text-muted mb-1.5 text-[13px] font-medium">
            Status on copied days
          </legend>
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
                className={`min-h-11 rounded-lg border text-xs ${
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
            Auto marks future dates as Planned and today/past as Eaten.
          </p>
        </fieldset>

        {copyRange.error instanceof ApiError && (
          <ErrorNote>{copyRange.error.message}</ErrorNote>
        )}

        {result && (
          <p className="bg-accent-soft text-accent rounded-xl px-3 py-2 text-[13px] font-medium">
            {result.copied === 0
              ? 'No items matched to copy.'
              : `Copied ${result.copied} ${result.copied === 1 ? 'item' : 'items'} across ${result.days} ${result.days === 1 ? 'day' : 'days'}.`}
          </p>
        )}

        {confirmOccupied && occupiedDays > 0 && (
          <div className="border-amber-500/40 bg-amber-500/10 space-y-2 rounded-xl border p-3 text-[12px]">
            <p className="text-ink font-medium">
              {occupiedDays} of {dayCount} target {dayCount === 1 ? 'day' : 'days'} already{' '}
              {occupiedDays === 1 ? 'has' : 'have'} logged entries. Copy anyway?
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
                disabled={copyRange.isPending}
                onClick={() => {
                  setConfirmOccupied(false);
                  copyRange.mutate(
                    {
                      fromDate,
                      ...(singleSlot ? { fromSlotId: singleSlot.id } : {}),
                      ...(singleSlot && toSlotId && toSlotId !== singleSlot.id
                        ? { toSlotId }
                        : {}),
                      entryIds: [...selected],
                      toRange: { from, to },
                      status,
                      includeDefaults: true,
                    },
                    {
                      onSuccess: (res) => {
                        setResult(res);
                        if (res.copied > 0) setTimeout(onClose, 700);
                      },
                    },
                  );
                }}
                className="bg-accent text-surface min-h-9 rounded-lg px-3 font-medium"
              >
                Copy anyway
              </button>
            </div>
          </div>
        )}

        <Button
          className="w-full"
          disabled={!valid || copyRange.isPending || occupiedQ.isPending}
          onClick={() => {
            if (occupiedDays > 0 && !confirmOccupied) {
              setConfirmOccupied(true);
              return;
            }
            copyRange.mutate(
              {
                fromDate,
                ...(singleSlot ? { fromSlotId: singleSlot.id } : {}),
                ...(singleSlot && toSlotId && toSlotId !== singleSlot.id
                  ? { toSlotId }
                  : {}),
                entryIds: [...selected],
                toRange: { from, to },
                status,
                includeDefaults: true,
              },
              {
                onSuccess: (res) => {
                  setResult(res);
                  if (res.copied > 0) setTimeout(onClose, 700);
                },
              },
            );
          }}
        >
          {copyRange.isPending
            ? 'Copying…'
            : `Copy ${selectedCount} ${selectedCount === 1 ? 'item' : 'items'} to ${dayCount} ${dayCount === 1 ? 'day' : 'days'}`}
        </Button>
      </div>
    </Sheet>
  );
}
