import {
  addDays,
  MEALS,
  netCarbsPer100g,
  originLabel,
  round,
  toDateKey,
  type LogEntryResponse,
  type Meal,
} from '@eats/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Sheet } from './Sheet.tsx';
import { Button, ErrorNote, EstimatedMark, OneOffMark, Field, Toggle } from './ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { removeEntry } from '../lib/pendingRemoval.ts';
import { useLogMutations } from '../lib/queries.ts';

/**
 * Correct a logged entry, or put a copy of it on another day.
 *
 * Changing the date moves the entry; Duplicate leaves the original where it is
 * and logs the same food again at the chosen day and meal -- which is the
 * quicker path for something eaten on several days running.
 */
/** "15:05", in local time. */
const clockOf = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export function EntrySheet({
  entry,
  date,
  onClose,
}: {
  entry: LogEntryResponse;
  date: string;
  onClose: () => void;
}) {
  // A food with no known weight is edited in servings: grams / 100.
  const byServing = entry.food.gramsUnknown ?? false;
  const [grams, setGrams] = useState(
    String(byServing ? round(entry.grams / 100, 2) : round(entry.grams)),
  );
  const [guessed, setGuessed] = useState(entry.gramsEstimated);
  /** A new amount is taken as weighed, until you say it is not. */
  const changeGrams = (next: string) => {
    setGrams(next);
    setGuessed(false);
  };
  const [meal, setMeal] = useState<Meal>(entry.meal);
  const [loggedOn, setLoggedOn] = useState(entry.loggedOn);
  // When it was eaten, as a time of day on the entry's day. Rarely exact --
  // it is when it was logged until corrected -- but close is what is needed.
  const [time, setTime] = useState(() => clockOf(entry.eatenAt));
  // Only sent when it would change something, so a stored time nobody
  // touched is kept to the second.
  const retimed = time !== clockOf(entry.eatenAt) || loggedOn !== entry.loggedOn;
  const eatenAt =
    retimed && time ? new Date(`${loggedOn}T${time}`).toISOString() : undefined;
  const { update, copy } = useLogMutations(date);
  const qc = useQueryClient();

  // Fetched for the portion chips and a live preview; the server recomputes
  // the stored values from the food regardless.
  const food = useQuery({
    queryKey: ['food', entry.food.id],
    queryFn: () => api.food(entry.food.id),
  });

  const typedValue = Number.parseFloat(grams.replace(',', '.'));
  const valid = Number.isFinite(typedValue) && typedValue > 0;
  // Always grams from here on.
  const value = valid ? (byServing ? typedValue * 100 : typedValue) : 0;
  const factor = value / 100;
  const moved = loggedOn !== entry.loggedOn;
  const busy = update.isPending || copy.isPending;

  const error = [update.error, copy.error].find((e) => e instanceof ApiError);

  return (
    <Sheet
      title={entry.food.name}
      titleMark={
        <>
          <OneOffMark show={entry.food.oneOff} />
          <EstimatedMark show={entry.food.estimated} />
        </>
      }
      onClose={onClose}
    >
      <div className="space-y-4">
        {entry.origin !== 'web' && (
          <p className="text-faint -mt-2 text-[12px]">Logged via {originLabel(entry.origin)}</p>
        )}
        <Field
          label={byServing ? 'Servings' : 'Amount'}
          value={grams}
          onChange={(e) => changeGrams(e.target.value)}
          inputMode="decimal"
          suffix={byServing ? (typedValue === 1 ? 'serving' : 'servings') : 'g'}
          invalid={grams !== '' && !valid}
        />

        {!byServing && (food.data?.servings.length ?? 0) > 0 && (
          <div className="flex flex-wrap gap-2">
            {food.data?.servings.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => changeGrams(String(s.grams))}
                className="border-line text-muted active:bg-surface rounded-full border px-3 py-1.5 text-[13px]"
              >
                {s.label} · {round(s.grams)} g
              </button>
            ))}
          </div>
        )}

        <Toggle
          label="Estimated weight"
          hint="Judged by eye, not weighed. Shown with a ~ on the day."
          checked={guessed}
          onChange={setGuessed}
        />

        <fieldset>
          <legend className="text-muted mb-1.5 text-[13px] font-medium">Meal</legend>
          <div className="grid grid-cols-4 gap-1.5">
            {MEALS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMeal(m)}
                aria-pressed={meal === m}
                className={`min-h-11 rounded-lg border text-xs capitalize ${
                  meal === m
                    ? 'border-accent bg-accent-soft text-accent font-medium'
                    : 'border-line text-muted'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </fieldset>

        <div className="grid grid-cols-[1fr_auto] gap-3">
          <Field
            label="Date"
            type="date"
            value={loggedOn}
            max={toDateKey()}
            onChange={(e) => setLoggedOn(e.target.value || entry.loggedOn)}
          />
          <Field
            label="Eaten at"
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className="w-28"
          />
          <div className="col-span-2 -mt-1 flex gap-2">
            {[
              ['Yesterday', addDays(toDateKey(), -1)],
              ['Today', toDateKey()],
            ].map(([label, value]) => (
              <button
                key={label}
                type="button"
                onClick={() => setLoggedOn(value as string)}
                className="border-line text-muted active:bg-surface rounded-full border px-3 py-1.5 text-[13px]"
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {food.data && (
          <dl className="bg-surface figure grid grid-cols-4 gap-2 rounded-xl p-3 text-center">
            {(
              [
                ['kcal', Math.round(food.data.kcal100g * factor)],
                ['fat', round(food.data.fat100g * factor)],
                ['carbs', round(food.data.carbs100g * factor), round(netCarbsPer100g(food.data) * factor)],
                ['protein', round(food.data.protein100g * factor)],
              ] as const
            ).map(([label, v, net]) => (
              <div key={label}>
                <dt className="text-faint text-[11px]">{label}</dt>
                <dd className="text-ink text-sm font-medium">{v}</dd>
                {net !== undefined && (
                  <dd className="text-faint text-[10px]">net {net}</dd>
                )}
              </div>
            ))}
          </dl>
        )}

        {error instanceof ApiError && <ErrorNote>{error.message}</ErrorNote>}

        <div className="space-y-2">
          <Button
            className="w-full"
            disabled={!valid || busy}
            onClick={() =>
              update.mutate(
                {
                  id: entry.id,
                  grams: value,
                  gramsEstimated: guessed,
                  meal,
                  loggedOn,
                  eatenAt,
                },
                { onSuccess: onClose },
              )
            }
          >
            {update.isPending ? 'Saving…' : moved ? 'Move entry' : 'Save changes'}
          </Button>

          <Button
            variant="ghost"
            className="w-full"
            disabled={!valid || busy}
            onClick={() =>
              copy.mutate(
                {
                  foodId: entry.food.id,
                  grams: value,
                  gramsEstimated: guessed,
                  meal,
                  loggedOn,
                  // A copy is eaten when you say, or now.
                  ...(retimed && eatenAt ? { eatenAt } : {}),
                },
                { onSuccess: onClose },
              )
            }
          >
            {copy.isPending ? 'Copying…' : 'Duplicate to this day and meal'}
          </Button>

          {/* Goes at once; a notice offers Undo for a few seconds. */}
          <Button
            variant="danger"
            className="w-full"
            disabled={busy}
            onClick={() => {
              removeEntry(qc, entry, date);
              onClose();
            }}
          >
            Remove from the log
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
