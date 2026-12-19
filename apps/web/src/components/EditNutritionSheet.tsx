import {
  atwaterAgrees,
  DETAIL_NUTRIENTS,
  netCarbs,
  round,
  type DetailPer100gKey,
  type FoodResponse,
  type LogEntryResponse,
} from '@eats/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError } from '../lib/api.ts';
import { keys } from '../lib/queries.ts';
import { Button, Disclosure, ErrorNote, Field } from './ui.tsx';

type CoreKey = 'kcal100g' | 'fat100g' | 'carbs100g' | 'protein100g';

const CORE_FIELDS: { key: CoreKey; label: string; suffix: string }[] = [
  { key: 'kcal100g', label: 'Calories', suffix: 'kcal' },
  { key: 'fat100g', label: 'Fat', suffix: 'g' },
  { key: 'carbs100g', label: 'Carbs', suffix: 'g' },
  { key: 'protein100g', label: 'Protein', suffix: 'g' },
];

const EXTRA_DETAILS = DETAIL_NUTRIENTS.filter((d) => d.per100g !== 'fiber100g');

const num = (v: string): number => Number.parseFloat(v.replace(',', '.'));

/**
 * Inline nutrition editor opened from Today's EntrySheet.
 *
 * Lets the user fix any macro or label detail (with Fiber prominently visible
 * alongside Calories / Fat / Carbs / Protein) and makes the scope explicit:
 *  - Custom foods: "Update food & this entry" vs "Update food for future logs only"
 *  - Public/shared foods: "Save my copy & update this entry" vs "Save my copy for future logs only"
 *  - One-off entries: updates this logged entry only
 */
export function EditNutritionSheet({
  food,
  entry,
  date,
  onSaved,
  onCancel,
}: {
  food: FoodResponse;
  entry: LogEntryResponse;
  date: string;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();

  const isCustom = food.source === 'custom';
  const isOneOff = Boolean(food.oneOff);
  const firstServing = !food.gramsUnknown ? food.servings[0] : undefined;
  const hasServing = Boolean(firstServing && firstServing.grams > 0);
  const servingG = firstServing?.grams ?? 100;
  const servingLabel = firstServing?.label ?? '1 serving';

  // Default to per-serving when the food has a known serving weight so it matches the package label.
  const [mode, setMode] = useState<'100g' | 'serving'>(
    hasServing && !food.gramsUnknown ? 'serving' : '100g',
  );
  const initMult = mode === 'serving' && hasServing ? servingG / 100 : 1;

  const [core, setCore] = useState<Record<CoreKey, string>>(() => ({
    kcal100g: String(mode === 'serving' ? round(food.kcal100g * initMult, 0) : food.kcal100g),
    fat100g: String(mode === 'serving' ? round(food.fat100g * initMult, 1) : food.fat100g),
    carbs100g: String(mode === 'serving' ? round(food.carbs100g * initMult, 1) : food.carbs100g),
    protein100g: String(
      mode === 'serving' ? round(food.protein100g * initMult, 1) : food.protein100g,
    ),
  }));

  const [details, setDetails] = useState<Record<DetailPer100gKey, string>>(
    () =>
      Object.fromEntries(
        DETAIL_NUTRIENTS.map((d) => {
          const v = food[d.per100g];
          return [
            d.per100g,
            v === null ? '' : String(mode === 'serving' ? round(v * initMult, 1) : v),
          ];
        }),
      ) as Record<DetailPer100gKey, string>,
  );

  // Scope: update both food definition AND this logged entry, or future logs only.
  const [applyToEntry, setApplyToEntry] = useState(true);

  const switchMode = (nextMode: '100g' | 'serving') => {
    if (nextMode === mode || !hasServing) return;
    const mult = nextMode === 'serving' ? servingG / 100 : 100 / servingG;
    const toServing = nextMode === 'serving';
    setCore((prev) => ({
      kcal100g: prev.kcal100g.trim()
        ? String(round(num(prev.kcal100g) * mult, toServing ? 0 : 1))
        : '',
      fat100g: prev.fat100g.trim()
        ? String(round(num(prev.fat100g) * mult, toServing ? 1 : 2))
        : '',
      carbs100g: prev.carbs100g.trim()
        ? String(round(num(prev.carbs100g) * mult, toServing ? 1 : 2))
        : '',
      protein100g: prev.protein100g.trim()
        ? String(round(num(prev.protein100g) * mult, toServing ? 1 : 2))
        : '',
    }));
    setDetails((prev) => {
      const next = { ...prev };
      for (const d of DETAIL_NUTRIENTS) {
        const raw = prev[d.per100g];
        if (raw.trim()) {
          const v = num(raw);
          if (Number.isFinite(v)) {
            next[d.per100g] = String(round(v * mult, toServing ? 1 : 2));
          }
        }
      }
      return next;
    });
    setMode(nextMode);
  };

  const toPer100g = mode === 'serving' && hasServing ? 100 / servingG : 1;

  const parsedCore = useMemo(
    () =>
      Object.fromEntries(
        CORE_FIELDS.map(({ key }) => {
          const raw = num(core[key]);
          return [key, Number.isFinite(raw) ? round(raw * toPer100g, 2) : NaN];
        }),
      ) as Record<CoreKey, number>,
    [core, toPer100g],
  );

  const parsedDetails = useMemo(
    () =>
      Object.fromEntries(
        DETAIL_NUTRIENTS.map((d) => {
          if (!details[d.per100g].trim()) return [d.per100g, null];
          const raw = num(details[d.per100g]);
          return [d.per100g, Number.isFinite(raw) ? round(raw * toPer100g, 2) : NaN];
        }),
      ) as Record<DetailPer100gKey, number | null>,
    [details, toPer100g],
  );

  const badDetail = DETAIL_NUTRIENTS.find((d) => {
    const v = parsedDetails[d.per100g];
    return v !== null && !(Number.isFinite(v) && v >= 0 && v <= d.max100g);
  });

  const valid =
    CORE_FIELDS.every(({ key }) => Number.isFinite(parsedCore[key]) && parsedCore[key] >= 0) &&
    !badDetail;

  const netPer100g = Number.isFinite(parsedCore.carbs100g)
    ? netCarbs(
        {
          carbsG: parsedCore.carbs100g,
          fiberG: parsedDetails.fiber100g,
          alluloseG: parsedDetails.allulose100g,
          sugarAlcoholsG: parsedDetails.sugarAlcohols100g,
        },
        food.sugarAlcoholFactor ?? 0,
      )
    : null;

  const reconciles =
    valid &&
    atwaterAgrees({
      kcal: parsedCore.kcal100g,
      fatG: parsedCore.fat100g,
      carbsG: parsedCore.carbs100g,
      proteinG: parsedCore.protein100g,
    });

  const save = useMutation({
    mutationFn: async () => {
      const barcodes =
        food.barcodes && food.barcodes.length > 0
          ? food.barcodes
          : food.barcode
            ? [food.barcode]
            : [];
      const body = {
        name: food.originalName ?? food.name,
        brand: food.brand ?? null,
        barcode: barcodes[0] ?? null,
        barcodes,
        kcal100g: parsedCore.kcal100g,
        fat100g: parsedCore.fat100g,
        carbs100g: parsedCore.carbs100g,
        protein100g: parsedCore.protein100g,
        ...parsedDetails,
        sugarAlcoholFactor: food.sugarAlcoholFactor ?? 0,
        estimated: food.estimated,
        servings: food.servings.map((s) => ({ label: s.label, grams: s.grams })),
      };

      // 1. Update custom food in place, or create a personal copy for public/shared foods.
      const savedFood = isCustom
        ? await api.updateFood(food.id, body)
        : await api.createFood(body);

      // 2. If updating this logged entry as well, re-snapshot it (or switch to the new copy).
      if (applyToEntry || isOneOff) {
        if (entry.fromDefault && entry.defaultItemId) {
          // Materialize the default item on this date, then point/refresh it on the updated food.
          const mat = await api.materializeDefaultItem({
            slotId: entry.slotId,
            date,
            defaultItemId: entry.defaultItemId,
            action: 'update',
            grams: entry.grams,
            gramsEstimated: entry.gramsEstimated,
            status: entry.status,
            note: entry.note ?? null,
          });
          if (mat.entryId) {
            await api.updateEntry(mat.entryId, {
              foodId: savedFood.id,
              refreshNutrition: true,
            });
          }
        } else {
          await api.updateEntry(entry.id, {
            foodId: savedFood.id,
            refreshNutrition: true,
          });
        }
      }
      return savedFood;
    },
    onSuccess: (savedFood) => {
      void qc.invalidateQueries({ queryKey: ['food', food.id] });
      void qc.invalidateQueries({ queryKey: ['food', savedFood.id] });
      void qc.invalidateQueries({ queryKey: keys.day(date) });
      void qc.invalidateQueries({ queryKey: ['summary'] });
      void qc.invalidateQueries({ queryKey: ['recent'] });
      void qc.invalidateQueries({ queryKey: ['search'] });
      void qc.invalidateQueries({ queryKey: keys.myFoods });
      onSaved();
    },
  });

  const knownExtraCount = EXTRA_DETAILS.filter(
    (d) => parsedDetails[d.per100g] !== null,
  ).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted text-[12px]">
          {food.gramsUnknown
            ? 'Values per 1 serving'
            : mode === 'serving' && hasServing
              ? `Values per ${servingLabel} (${round(servingG)} g)`
              : 'Values per 100 g'}
        </p>
        {hasServing && !food.gramsUnknown && (
          <div className="bg-surface border-line inline-flex rounded-full border p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => switchMode('serving')}
              className={`rounded-full px-2.5 py-1 font-medium ${
                mode === 'serving' ? 'bg-accent text-surface' : 'text-muted'
              }`}
            >
              Per serving
            </button>
            <button
              type="button"
              onClick={() => switchMode('100g')}
              className={`rounded-full px-2.5 py-1 font-medium ${
                mode === '100g' ? 'bg-accent text-surface' : 'text-muted'
              }`}
            >
              Per 100 g
            </button>
          </div>
        )}
      </div>

      {/* Core macros + Fiber prominently editable */}
      <div className="grid grid-cols-2 gap-3">
        {CORE_FIELDS.map(({ key, label, suffix }) => (
          <Field
            key={key}
            label={label}
            suffix={suffix}
            type="text"
            inputMode="decimal"
            value={core[key]}
            onChange={(e) => setCore((prev) => ({ ...prev, [key]: e.target.value }))}
            invalid={core[key] !== '' && !(Number.isFinite(parsedCore[key]) && parsedCore[key] >= 0)}
          />
        ))}
        <Field
          label="Fiber"
          suffix="g"
          type="text"
          inputMode="decimal"
          placeholder="blank = unknown"
          value={details.fiber100g}
          onChange={(e) =>
            setDetails((prev) => ({ ...prev, fiber100g: e.target.value }))
          }
          invalid={
            details.fiber100g.trim() !== '' &&
            !(
              parsedDetails.fiber100g !== null &&
              Number.isFinite(parsedDetails.fiber100g) &&
              parsedDetails.fiber100g >= 0 &&
              parsedDetails.fiber100g <= 100
            )
          }
        />
        <div className="bg-surface border-line/60 flex flex-col justify-center rounded-xl border px-3 py-2">
          <span className="text-faint text-[11px]">Net carbs</span>
          <span className="figure text-ink text-sm font-medium">
            {netPer100g !== null
              ? `${round(mode === 'serving' && hasServing ? (netPer100g * servingG) / 100 : netPer100g, 1)} g`
              : '—'}
          </span>
        </div>
      </div>

      <p className="text-faint -mt-1 text-[11px]">
        Leave a detail blank for unknown; type <span className="figure text-muted">0</span> for zero.
      </p>

      {valid && !reconciles && (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-200">
          Macros don&apos;t quite match calories (fat × 9 + carbs × 4 + protein × 4). Double-check before saving.
        </p>
      )}

      <Disclosure
        title="More label details"
        hint={knownExtraCount > 0 ? `${knownExtraCount} set` : undefined}
      >
        <div className="grid grid-cols-2 gap-3 pt-1">
          {EXTRA_DETAILS.map((d) => {
            const val = details[d.per100g];
            const parsedVal = parsedDetails[d.per100g];
            const bad =
              val.trim() !== '' &&
              !(parsedVal !== null && Number.isFinite(parsedVal) && parsedVal >= 0 && parsedVal <= d.max100g);
            return (
              <Field
                key={d.per100g}
                label={d.label}
                suffix={d.unit}
                type="text"
                inputMode="decimal"
                placeholder="—"
                value={val}
                onChange={(e) =>
                  setDetails((prev) => ({ ...prev, [d.per100g]: e.target.value }))
                }
                invalid={bad}
              />
            );
          })}
        </div>
      </Disclosure>

      {/* Explicit scope explanation */}
      {isOneOff ? (
        <p className="bg-surface text-muted rounded-xl px-3 py-2 text-[12px]">
          Updates the nutrition on this logged entry.
        </p>
      ) : (
        <fieldset className="space-y-2">
          <legend className="text-muted text-[12px] font-medium">
            {isCustom ? 'What should this update?' : 'Public food — saves as your own copy'}
          </legend>
          <div className="space-y-1.5">
            <label
              className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 text-[12px] ${
                applyToEntry
                  ? 'border-accent bg-accent-soft/50'
                  : 'border-line bg-surface'
              }`}
            >
              <input
                type="radio"
                name="nutrition-scope"
                checked={applyToEntry}
                onChange={() => setApplyToEntry(true)}
                className="accent-accent mt-0.5"
              />
              <span>
                <span className="text-ink block font-medium">
                  {isCustom
                    ? 'Update food & this logged entry'
                    : 'Save my copy & update this entry'}
                </span>
                <span className="text-muted block text-[11px]">
                  {isCustom
                    ? `Saves the food for future logs and recalculates this entry on ${date}. Past days stay unchanged.`
                    : `Creates your editable copy for future logs and switches this entry on ${date} to use it. Past days stay unchanged.`}
                </span>
              </span>
            </label>
            <label
              className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 text-[12px] ${
                !applyToEntry
                  ? 'border-accent bg-accent-soft/50'
                  : 'border-line bg-surface'
              }`}
            >
              <input
                type="radio"
                name="nutrition-scope"
                checked={!applyToEntry}
                onChange={() => setApplyToEntry(false)}
                className="accent-accent mt-0.5"
              />
              <span>
                <span className="text-ink block font-medium">
                  {isCustom
                    ? 'Update food for future logs only'
                    : 'Save my copy for future logs only'}
                </span>
                <span className="text-muted block text-[11px]">
                  Leaves today&apos;s logged entry as-is.
                </span>
              </span>
            </label>
          </div>
        </fieldset>
      )}

      {save.error instanceof ApiError && <ErrorNote>{save.error.message}</ErrorNote>}

      <div className="space-y-2">
        <Button
          type="button"
          className="w-full"
          disabled={!valid || save.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending
            ? 'Saving…'
            : isOneOff
              ? 'Save nutrition'
              : applyToEntry
                ? isCustom
                  ? 'Save food & update entry'
                  : 'Save copy & update entry'
                : isCustom
                  ? 'Save for future logs'
                  : 'Save copy for future logs'}
        </Button>
        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="text-muted min-h-9 px-2 text-[12px]"
          >
            Back to entry
          </button>
          {!isOneOff && (
            <button
              type="button"
              onClick={() =>
                navigate(
                  isCustom
                    ? `/foods/${food.id}/edit?from=foods`
                    : `/foods/new?copyFrom=${food.id}&from=foods`,
                )
              }
              className="text-accent min-h-9 px-2 text-[12px] font-medium"
            >
              Full food editor →
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
