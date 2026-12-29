import type { FoodInputUnit } from '@eats/shared';
import {
  addDays,
  adjustedKcalPer100g,
  matchServingPortion,
  netCarbsPer100g,
  originLabel,
  parseStrictNumber,
  round,
  toDateKey,
  type EntryStatus,
  type LogEntryResponse,
  type ServingPortionSelection,
} from '@eats/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Sheet } from './Sheet.tsx';
import { AmountUnitInput } from './AmountUnitInput.tsx';
import { FoodScalePanel } from './FoodScale.tsx';
import { ServingChips } from './ServingChips.tsx';
import { SourceBadge } from './SourceBadge.tsx';
import { SourceCredit } from './SourceCredit.tsx';
import { Button, ErrorNote, EstimatedMark, OneOffMark, Field, StepperField, Toggle } from './ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { removeEntry } from '../lib/pendingRemoval.ts';
import { useLogMutations, useMealSlots } from '../lib/queries.ts';

const FoodCurationEditor = lazy(() =>
  import('./FoodCurationEditor.tsx').then((m) => ({ default: m.FoodCurationEditor })),
);
const EditNutritionSheet = lazy(() =>
  import('./EditNutritionSheet.tsx').then((m) => ({ default: m.EditNutritionSheet })),
);

/** "15:05", in local time. */
const clockOf = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * Correct a logged or planned entry (including virtual default-meal items for
 * this single day), mark planned -> eaten with optional gram edit, move to
 * another slot or date (past or future), or duplicate it.
 */
export function EntrySheet({
  entry,
  date,
  onClose,
}: {
  entry: LogEntryResponse;
  date: string;
  onClose: () => void;
}) {
  const byServing = entry.food.gramsUnknown ?? false;
  const [grams, setGrams] = useState(
    String(byServing ? round(entry.grams / 100, 2) : round(entry.grams)),
  );
  const [portion, setPortion] = useState<ServingPortionSelection | null>(null);
  const portionInitRef = useRef(false);
  const userEditedGramsRef = useRef(false);
  const [guessed, setGuessed] = useState(entry.gramsEstimated);
  // Start paused when editing an existing entry so a bowl already on the scale
  // never silently overwrites a saved weight; tapping "Use scale" enables live sync.
  const [scaleSynced, setScaleSynced] = useState(false);
  const [scaleUnit, setScaleUnit] = useState<FoodInputUnit>('g');
  const changeGrams = (next: string, fromScale = false) => {
    if (!fromScale) setScaleSynced(false);
    userEditedGramsRef.current = true;
    setPortion(null);
    setGrams(next);
    setGuessed(false);
  };
  const [slotId, setSlotId] = useState(entry.slotId);
  const [status, setStatus] = useState<EntryStatus>(entry.status);
  const [loggedOn, setLoggedOn] = useState(entry.loggedOn);
  const [time, setTime] = useState(() => clockOf(entry.eatenAt));
  const [note, setNote] = useState(entry.note ?? '');
  const retimed = time !== clockOf(entry.eatenAt) || loggedOn !== entry.loggedOn;
  const eatenAt =
    retimed && time ? new Date(`${loggedOn}T${time}`).toISOString() : undefined;

  const slots = useMealSlots();
  const { update, copy, materializeDefault } = useLogMutations(date);
  const qc = useQueryClient();

  const [freshEntry, setFreshEntry] = useState<LogEntryResponse | null>(null);
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<string | undefined>(entry.updatedAt);
  const [staleConflict, setStaleConflict] = useState(false);
  const [discardWarn, setDiscardWarn] = useState(false);
  const [curating, setCurating] = useState(false);
  const [editingNutrition, setEditingNutrition] = useState(false);
  const curationDirtyRef = useRef(false);

  const initialGramsStr = String(
    byServing ? round(entry.grams / 100, 2) : round(entry.grams),
  );
  const dirty =
    grams !== initialGramsStr ||
    guessed !== entry.gramsEstimated ||
    slotId !== entry.slotId ||
    status !== entry.status ||
    loggedOn !== entry.loggedOn ||
    time !== clockOf(entry.eatenAt) ||
    note !== (entry.note ?? '');

  useEffect(() => {
    if (entry.fromDefault) return;
    let cancelled = false;
    api
      .day(date)
      .then((freshDay) => {
        if (cancelled) return;
        const match = freshDay.slots
          .flatMap((s) => s.entries)
          .find((e) => e.id === entry.id);
        if (!match) return;
        if (match.updatedAt && entry.updatedAt && match.updatedAt !== entry.updatedAt) {
          setFreshEntry(match);
          setStaleConflict(true);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [date, entry.id, entry.fromDefault, entry.updatedAt]);

  const applyFreshEntry = () => {
    if (!freshEntry) return;
    setGrams(
      String(
        freshEntry.food.gramsUnknown
          ? round(freshEntry.grams / 100, 2)
          : round(freshEntry.grams),
      ),
    );
    userEditedGramsRef.current = false;
    portionInitRef.current = true;
    setPortion(
      freshEntry.food.gramsUnknown || !food.data
        ? null
        : matchServingPortion(freshEntry.grams, food.data.servings),
    );
    setGuessed(freshEntry.gramsEstimated);
    setSlotId(freshEntry.slotId);
    setStatus(freshEntry.status);
    setLoggedOn(freshEntry.loggedOn);
    setTime(clockOf(freshEntry.eatenAt));
    setNote(freshEntry.note ?? '');
    setLoadedUpdatedAt(freshEntry.updatedAt);
    setStaleConflict(false);
  };

  const beforeClose = () => {
    if (dirty && !discardWarn) {
      setDiscardWarn(true);
      return false;
    }
    return true;
  };

  const food = useQuery({
    queryKey: ['food', entry.food.id],
    queryFn: () => api.food(entry.food.id),
  });

  useEffect(() => {
    if (byServing || portionInitRef.current || userEditedGramsRef.current || !food.data) {
      return;
    }
    portionInitRef.current = true;
    setPortion(matchServingPortion(entry.grams, food.data.servings));
  }, [byServing, entry.grams, food.data]);

  const typedValue = parseStrictNumber(grams);
  const counted = parseStrictNumber(portion?.count ?? '');
  const portionInvalid = portion !== null && !(counted > 0);
  const valid = Number.isFinite(typedValue) && typedValue > 0 && !portionInvalid;
  const value = valid ? (byServing ? typedValue * 100 : typedValue) : 0;
  const factor = value / 100;
  const moved = loggedOn !== entry.loggedOn;
  const busy = update.isPending || copy.isPending || materializeDefault.isPending;

  const error = [update.error, copy.error, materializeDefault.error].find(
    (e) => e instanceof ApiError,
  );

  const saveEntry = (overrideStatus?: EntryStatus) => {
    const nextStatus = overrideStatus ?? status;
    if (entry.fromDefault && entry.defaultItemId) {
      materializeDefault.mutate(
        {
          slotId: entry.slotId,
          date,
          defaultItemId: entry.defaultItemId,
          action: overrideStatus === 'eaten' && value === entry.grams ? 'confirm' : 'update',
          grams: value,
          gramsEstimated: guessed,
          status: nextStatus,
          targetSlotId: slotId,
          loggedOn,
          eatenAt,
          note: note.trim() || null,
        },
        { onSuccess: onClose },
      );
      return;
    }
    update.mutate(
      {
        id: entry.id,
        grams: value,
        gramsEstimated: guessed,
        slotId,
        status: nextStatus,
        loggedOn,
        eatenAt,
        note: note.trim() || null,
        expectedUpdatedAt: loadedUpdatedAt,
      },
      { onSuccess: onClose },
    );
  };

  const slotOptions = slots.data ?? [
    { id: entry.slotId, name: entry.slotName, slug: null, sortOrder: 0, defaultTime: null, archivedAt: null },
  ];

  if (editingNutrition && food.data) {
    return (
      <Sheet
        key="edit-nutrition"
        title={`Edit nutrition · ${food.data.name}`}
        onClose={() => setEditingNutrition(false)}
      >
        <Suspense fallback={null}>
          <EditNutritionSheet
            food={food.data}
            entry={entry}
            date={date}
            onSaved={() => {
              setEditingNutrition(false);
              onClose();
            }}
            onCancel={() => setEditingNutrition(false)}
          />
        </Suspense>
      </Sheet>
    );
  }

  if (curating && food.data) {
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
        <Suspense fallback={null}>
          <FoodCurationEditor
            food={food.data}
            onDirtyChange={(d) => {
              curationDirtyRef.current = d;
            }}
            onSaved={() => {
              curationDirtyRef.current = false;
              setCurating(false);
            }}
          />
        </Suspense>
      </Sheet>
    );
  }

  return (
    <Sheet
      key="entry"
      title={food.data?.name ?? entry.food.name}
      titleMark={
        <>
          <OneOffMark show={entry.food.oneOff} />
          <EstimatedMark show={entry.food.estimated} />
        </>
      }
      beforeClose={beforeClose}
      onClose={onClose}
    >
      <div className="space-y-4">
        {discardWarn && (
          <div className="border-amber-500/40 bg-amber-500/10 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[12px]">
            <span className="text-ink font-medium">Discard unsaved changes?</span>
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={() => setDiscardWarn(false)}
                className="border-line bg-surface text-muted active:text-ink min-h-9 rounded-lg border px-3 font-medium"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={onClose}
                className="bg-danger/15 text-danger min-h-9 rounded-lg px-3 font-semibold"
              >
                Discard
              </button>
            </div>
          </div>
        )}
        {staleConflict && freshEntry && (
          <div className="border-amber-500/40 bg-amber-500/10 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[12px]">
            <span className="text-ink">
              Updated elsewhere ({round(freshEntry.grams)} g · {freshEntry.status}).
            </span>
            <button
              type="button"
              onClick={applyFreshEntry}
              className="text-accent shrink-0 font-semibold underline underline-offset-4"
            >
              Load latest
            </button>
          </div>
        )}
        {entry.fromDefault && (
          <p className="bg-surface text-muted rounded-xl px-3 py-2 text-[12px]">
            From your default meal. Changes here apply to{' '}
            <span className="text-ink font-medium">{date}</span> only — other days keep
            the default.
          </p>
        )}
        <div className="-mt-1 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <SourceBadge
              source={entry.food.source}
              estimated={entry.food.estimated}
              oneOff={entry.food.oneOff}
            />
            {entry.origin !== 'web' && (
              <span className="text-faint text-[12px]">
                Logged via {originLabel(entry.origin)}
              </span>
            )}
          </div>
          {food.data && (
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setEditingNutrition(true)}
                className="text-accent text-[12px] font-medium underline underline-offset-4"
              >
                Edit nutrition
              </button>
              {!entry.food.oneOff && (
                <button
                  type="button"
                  onClick={() => setCurating(true)}
                  className="text-muted active:text-ink text-[12px] font-medium underline underline-offset-4"
                >
                  Polish / Customize
                </button>
              )}
            </div>
          )}
        </div>

        <fieldset>
          <legend className="text-muted mb-1.5 text-[13px] font-medium">Status</legend>
          <div className="grid grid-cols-2 gap-1.5">
            {(
              [
                ['eaten', 'Eaten'],
                ['planned', 'Planned'],
              ] as const
            ).map(([s, label]) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatus(s)}
                aria-pressed={status === s}
                className={`min-h-11 rounded-lg border text-xs ${
                  status === s
                    ? 'border-accent bg-accent-soft text-accent font-medium'
                    : 'border-line text-muted'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>

        {byServing ? (
          <StepperField
            label="Servings"
            value={grams}
            onChange={changeGrams}
            step={0.5}
            min={0.5}
            dp={2}
            inputMode="decimal"
            suffix={typedValue === 1 ? 'srv' : 'srvs'}
            invalid={grams !== '' && !valid}
          />
        ) : (
          <AmountUnitInput
            onUnit={setScaleUnit}
            grams={grams}
            onChangeGrams={(next) => changeGrams(next)}
            invalid={grams !== '' && !valid}
          />
        )}

        {!byServing && (
          <FoodScalePanel
            unit={scaleUnit}
            synced={scaleSynced}
            onResumeSync={() => setScaleSynced(true)}
            onUseGrams={(g) => changeGrams(String(g), true)}
          />
        )}

        {!byServing && (food.data?.servings.length ?? 0) > 0 && (
          <ServingChips
            servings={food.data?.servings ?? []}
            portion={portion}
            onSelect={(next, nextGrams) => {
              setScaleSynced(false);
              userEditedGramsRef.current = true;
              setPortion(next);
              setGuessed(false);
              if (nextGrams !== null) setGrams(String(nextGrams));
            }}
          />
        )}

        <Toggle
          label="Estimated weight"
          hint="Judged by eye, not weighed. Shown with a ~ on the day."
          checked={guessed}
          onChange={setGuessed}
        />

        <fieldset>
          <legend className="text-muted mb-1.5 text-[13px] font-medium">Meal slot</legend>
          <div className="flex flex-wrap gap-1.5">
            {slotOptions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSlotId(s.id)}
                aria-pressed={slotId === s.id}
                className={`min-h-11 rounded-lg border px-3 text-xs ${
                  slotId === s.id
                    ? 'border-accent bg-accent-soft text-accent font-medium'
                    : 'border-line text-muted'
                }`}
              >
                {s.name}
              </button>
            ))}
          </div>
        </fieldset>

        <div className="grid grid-cols-2 gap-3">
          <div className="min-w-0">
            <Field
              label="Date"
              type="date"
              value={loggedOn}
              onChange={(e) => setLoggedOn(e.target.value || entry.loggedOn)}
            />
          </div>
          <div className="min-w-0">
            <Field
              label="Time"
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
          </div>
          <div className="col-span-2 -mt-1 flex flex-wrap gap-2">
            {[
              ['Yesterday', addDays(toDateKey(), -1)],
              ['Today', toDateKey()],
              ['Tomorrow', addDays(toDateKey(), 1)],
            ].map(([label, v]) => (
              <button
                key={label}
                type="button"
                onClick={() => setLoggedOn(v as string)}
                className="border-line text-muted active:bg-surface rounded-full border px-3 py-1.5 text-[13px]"
              >
                {label}
              </button>
            ))}
          </div>
        </div>

          <Field
            label="Note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional (e.g. restaurant, extra sauce)"
            maxLength={1000}
            autoSelect={false}
          />

        {food.data && (
          <dl className="bg-surface figure grid grid-cols-5 gap-1 rounded-xl p-3 text-center">
            {(
              [
                ['kcal', String(Math.round(adjustedKcalPer100g(food.data) * factor))],
                ['fat', String(round(food.data.fat100g * factor))],
                [
                  'net c.',
                  String(round(netCarbsPer100g(food.data) * factor)),
                  `tot ${round(food.data.carbs100g * factor)}`,
                ],
                ['pro', String(round(food.data.protein100g * factor))],
                [
                  'fiber',
                  food.data.fiber100g === null
                    ? '—'
                    : String(round(food.data.fiber100g * factor)),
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
        )}

        {error instanceof ApiError && <ErrorNote>{error.message}</ErrorNote>}

        <div className="space-y-2">
          {entry.status === 'planned' && (
            <Button
              className="w-full"
              disabled={!valid || busy}
              onClick={() => saveEntry('eaten')}
            >
              {busy ? 'Saving…' : 'Mark as eaten'}
            </Button>
          )}

          <Button
            variant={entry.status === 'planned' ? 'ghost' : 'primary'}
            className="w-full"
            disabled={!valid || busy}
            onClick={() => saveEntry()}
          >
            {busy
              ? 'Saving…'
              : moved
                ? 'Move entry'
                : entry.status === 'planned' && status === 'planned'
                  ? 'Save plan'
                  : 'Save changes'}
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
                  slotId,
                  status,
                  loggedOn,
                  ...(retimed && eatenAt ? { eatenAt } : {}),
                  ...(note.trim() ? { note: note.trim() } : {}),
                },
                { onSuccess: onClose },
              )
            }
          >
            {copy.isPending ? 'Copying…' : 'Duplicate to this day and meal'}
          </Button>

          <Button
            variant="danger"
            className="w-full"
            disabled={busy}
            onClick={() => {
              removeEntry(qc, entry, date);
              onClose();
            }}
          >
            {entry.fromDefault ? 'Remove from this day' : 'Remove from the log'}
          </Button>
          {entry.food.source === 'fatsecret' && (
            <div className="pt-1 text-center">
              <SourceCredit source="fatsecret" />
            </div>
          )}
        </div>
      </div>
    </Sheet>
  );
}
