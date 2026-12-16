import {
  netCarbs,
  round,
  type EntryStatus,
  type MealSlotResponse,
} from '@eats/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError } from '../lib/api.ts';
import { keys } from '../lib/queries.ts';
import { useToday } from '../lib/useToday.ts';
import { Sheet } from './Sheet.tsx';
import { Button, ErrorNote, Field } from './ui.tsx';

/**
 * Quick-add sheet (Phase 12 workstream 2): log calories and macros with an
 * optional label, not tied to any food. Stored as a labeled estimate entry,
 * excluded from food search and recents.
 */
export function QuickAddSheet({
  date,
  slot,
  eatenAt,
  onClose,
  onLogged,
}: {
  date: string;
  slot: MealSlotResponse;
  eatenAt?: string | undefined;
  onClose: () => void;
  onLogged?: (label: string, kcal: number) => void;
}) {
  const qc = useQueryClient();
  const today = useToday();
  const [label, setLabel] = useState('');
  const [kcal, setKcal] = useState('');
  const [fatG, setFatG] = useState('0');
  const [carbsG, setCarbsG] = useState('0');
  const [proteinG, setProteinG] = useState('0');
  const [fiberG, setFiberG] = useState('');
  const [status, setStatus] = useState<EntryStatus>(date > today ? 'planned' : 'eaten');
  const [note, setNote] = useState('');

  const kcalNum = Number(kcal);
  const fatNum = Number(fatG || 0);
  const carbsNum = Number(carbsG || 0);
  const proteinNum = Number(proteinG || 0);
  const fiberNum = fiberG.trim() === '' ? null : Number(fiberG);

  const valid =
    kcal.trim() !== '' &&
    Number.isFinite(kcalNum) &&
    kcalNum >= 0 &&
    Number.isFinite(fatNum) &&
    fatNum >= 0 &&
    Number.isFinite(carbsNum) &&
    carbsNum >= 0 &&
    Number.isFinite(proteinNum) &&
    proteinNum >= 0 &&
    (fiberNum === null || (Number.isFinite(fiberNum) && fiberNum >= 0));

  const previewNetCarbs =
    Number.isFinite(carbsNum)
      ? round(netCarbs({ carbsG: carbsNum, fiberG: fiberNum }), 1)
      : 0;

  const save = useMutation({
    mutationFn: () =>
      api.quickAdd({
        label: label.trim() || undefined,
        kcal: kcalNum,
        fatG: fatNum,
        carbsG: carbsNum,
        proteinG: proteinNum,
        fiberG: fiberNum,
        slotId: slot.id,
        loggedOn: date,
        status,
        ...(eatenAt ? { eatenAt } : {}),
        note: note.trim() || null,
      }),
    onSuccess: (entry) => {
      void qc.invalidateQueries({ queryKey: keys.day(date) });
      void qc.invalidateQueries({ queryKey: ['summary'] });
      onLogged?.(entry.food.name, entry.kcal);
      onClose();
    },
  });

  return (
    <Sheet title={`Quick add · ${slot.name}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !save.isPending) save.mutate();
        }}
        className="space-y-4"
      >
        <p className="text-muted text-xs leading-relaxed">
          Log calories and macros directly without creating a reusable food. Saved as a{' '}
          <span className="text-amber-700 font-medium dark:text-amber-300">labeled estimate</span>{' '}
          and excluded from search and recents.
        </p>

        {save.error && (
          <ErrorNote>
            {save.error instanceof ApiError ? save.error.message : "Couldn't save quick add."}
          </ErrorNote>
        )}

        <Field
          label="Label (optional)"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="e.g. Restaurant estimate, bite of cake"
          autoSelect={false}
        />

        {/* Canonical macro order: calories, fat, carbs, protein (+ optional fiber) */}
        <div className="grid grid-cols-2 gap-3">
          <Field
            label="Calories (kcal)"
            type="number"
            inputMode="decimal"
            step="any"
            min={0}
            required
            value={kcal}
            onChange={(e) => setKcal(e.target.value)}
            placeholder="0"
          />
          <Field
            label="Fat (g)"
            type="number"
            inputMode="decimal"
            step="any"
            min={0}
            value={fatG}
            onChange={(e) => setFatG(e.target.value)}
            placeholder="0"
          />
          <Field
            label="Total carbs (g)"
            type="number"
            inputMode="decimal"
            step="any"
            min={0}
            value={carbsG}
            onChange={(e) => setCarbsG(e.target.value)}
            placeholder="0"
          />
          <Field
            label="Protein (g)"
            type="number"
            inputMode="decimal"
            step="any"
            min={0}
            value={proteinG}
            onChange={(e) => setProteinG(e.target.value)}
            placeholder="0"
          />
        </div>

        <div className="grid grid-cols-2 items-end gap-3">
          <Field
            label="Fiber (g, optional)"
            type="number"
            inputMode="decimal"
            step="any"
            min={0}
            value={fiberG}
            onChange={(e) => setFiberG(e.target.value)}
            placeholder="Unknown"
          />
          <div className="bg-surface rounded-xl px-3 py-2.5 text-xs">
            <span className="text-faint block text-[10px]">Net carbs</span>
            <span className="figure text-ink text-[14px] font-semibold">
              {previewNetCarbs} g
            </span>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-muted text-xs font-medium">Status</span>
          <div className="bg-surface border-line inline-flex rounded-full border p-0.5 text-xs">
            {(['eaten', 'planned'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatus(s)}
                className={`min-h-8 rounded-full px-3 font-medium capitalize ${
                  status === s ? 'bg-accent text-surface' : 'text-muted'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        <Field
          label="Note (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Menu board, rough guess, etc."
          autoSelect={false}
        />

        <div className="flex gap-2 pt-1">
          <Button type="button" variant="ghost" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" className="flex-[2]" disabled={!valid || save.isPending}>
            {save.isPending ? 'Saving…' : `Log to ${slot.name}`}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
