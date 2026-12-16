import {
  adjustedKcalPer100g,
  formatAmount,
  netCarbsPer100g,
  round,
  type ExternalCandidate,
  type FoodResponse,
  type SavedMealResponse,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApplyFavoriteSheet } from '../components/FavoriteMealSheets.tsx';
import { FoodIcon } from '../components/FoodIcon.tsx';
import { Button, Card, Empty, ErrorNote, Field, Spinner, StepperField } from '../components/ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { keys, useMealSlots, useRecentFoods, useSavedMeals } from '../lib/queries.ts';

interface DraftItem {
  key: string;
  foodId: string;
  name: string;
  brand: string | null;
  gramsUnknown: boolean;
  kcal100g: number;
  fat100g: number;
  carbs100g: number;
  netCarbs100g: number;
  protein100g: number;
  amount: string;
}

const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

function draftFromFood(food: FoodResponse): DraftItem {
  const byServing = food.gramsUnknown;
  const defaultAmount = byServing
    ? 1
    : round(food.usualGrams ?? food.servings[0]?.grams ?? 100);
  return {
    key: uid(),
    foodId: food.id,
    name: food.name,
    brand: food.brand,
    gramsUnknown: byServing,
    kcal100g: adjustedKcalPer100g(food),
    fat100g: food.fat100g,
    carbs100g: food.carbs100g,
    netCarbs100g: netCarbsPer100g(food),
    protein100g: food.protein100g,
    amount: String(defaultAmount),
  };
}

function draftFromMeal(meal: SavedMealResponse): DraftItem[] {
  return meal.items.map((item) => {
    const byServing = item.food.gramsUnknown ?? false;
    const factor = item.grams > 0 ? 100 / item.grams : 0;
    return {
      key: item.id,
      foodId: item.food.id,
      name: item.food.name,
      brand: item.food.brand,
      gramsUnknown: byServing,
      kcal100g: item.kcal * factor,
      fat100g: item.fatG * factor,
      carbs100g: item.carbsG * factor,
      netCarbs100g: item.netCarbsG * factor,
      protein100g: item.proteinG * factor,
      amount: String(byServing ? round(item.grams / 100, 2) : round(item.grams)),
    };
  });
}

/**
 * Reusable Favorite Meals manager: build multi-component meals (or save them
 * directly from any slot on Today), then plan or log them for 1 day or the
 * next N days in two taps.
 */
export function Favorites() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const meals = useSavedMeals();
  const slots = useMealSlots();
  const [applying, setApplying] = useState<SavedMealResponse | null>(null);
  const [editing, setEditing] = useState<SavedMealResponse | 'new' | null>(null);
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null);

  const remove = useMutation({
    mutationFn: api.deleteSavedMeal,
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.savedMeals }),
  });

  if (editing) {
    return (
      <FavoriteMealEditor
        meal={editing === 'new' ? null : editing}
        onBack={() => setEditing(null)}
      />
    );
  }

  const slotName = new Map((slots.data ?? []).map((s) => [s.id, s.name]));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Meal templates"
          className="bg-card border-line inline-flex rounded-full border p-0.5 text-[12px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected
            className="bg-accent text-surface min-h-8 rounded-full px-3.5 font-medium"
          >
            Favorites
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={false}
            onClick={() => navigate('/defaults')}
            className="text-muted min-h-8 rounded-full px-3.5 font-medium"
          >
            Defaults
          </button>
        </div>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="border-line text-muted min-h-8 shrink-0 rounded-full border px-3 text-[12px]"
        >
          Back
        </button>
      </div>

      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-ink text-lg font-semibold">Favorite meals</h1>
          <p className="text-muted text-[13px]">
            Save multi-component meals and plan or log them for any meal slot and date
            range (like Dinner for the next 3 days).
          </p>
        </div>
        <Button type="button" onClick={() => setEditing('new')} className="shrink-0">
          + New
        </Button>
      </div>

      {meals.isPending && <Spinner />}
      {meals.isError && <ErrorNote>Couldn&apos;t load favorite meals.</ErrorNote>}

      {meals.data && meals.data.length === 0 && (
        <div className="space-y-3 text-center">
          <Empty title="No favorite meals yet">
            Build one here, or tap ⋯ → &ldquo;Save as favorite meal&rdquo; on any meal on
            Today.
          </Empty>
          <Button type="button" onClick={() => setEditing('new')}>
            New favorite meal
          </Button>
        </div>
      )}

      {meals.data && meals.data.length > 0 && (
        <div className="space-y-3">
          {meals.data.map((meal) => (
            <Card key={meal.id}>
              <div className="mb-2 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-ink truncate text-[15px] font-semibold">
                    {meal.name}
                  </h2>
                  <p className="text-faint text-[11px]">
                    {meal.items.length} {meal.items.length === 1 ? 'item' : 'items'}
                    {meal.defaultSlotId && slotName.get(meal.defaultSlotId)
                      ? ` · Usually ${slotName.get(meal.defaultSlotId)}`
                      : ''}
                  </p>
                </div>
                <Button type="button" onClick={() => setApplying(meal)}>
                  Plan / Log
                </Button>
              </div>

              <ul className="divide-line mb-3 divide-y text-[13px]">
                {meal.items.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-2 py-1.5"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <FoodIcon
                        foodId={item.food.id}
                        hasPhoto={item.food.hasPhoto}
                        hasManualPhoto={item.food.hasManualPhoto}
                        photoVersion={item.food.photoVersion}
                        barcode={item.food.barcode}
                        iconOverride={item.food.iconOverride}
                        attributes={item.food.attributes}
                        name={item.food.name}
                        brand={item.food.brand}
                        size="xs"
                      />
                      <span className="text-ink min-w-0 truncate">
                        {item.food.name}
                        <span className="text-faint nums ml-1.5 text-[11px]">
                          {formatAmount(item.grams, item.food.gramsUnknown)}
                        </span>
                      </span>
                    </span>
                    <span className="figure text-muted shrink-0 text-[12px]">
                      {Math.round(item.kcal)} kcal
                    </span>
                  </li>
                ))}
              </ul>

              <dl className="bg-surface figure mb-3 grid grid-cols-4 gap-2 rounded-xl p-2.5 text-center text-[12px]">
                <div>
                  <dt className="text-faint text-[10px]">Calories</dt>
                  <dd className="text-ink font-semibold">
                    {Math.round(meal.totals.kcal)}
                  </dd>
                </div>
                <div>
                  <dt className="text-faint text-[10px]">Fat</dt>
                  <dd className="text-ink font-semibold">
                    {round(meal.totals.fatG, 0)} g
                  </dd>
                </div>
                <div>
                  <dt className="text-faint text-[10px]">Net carbs</dt>
                  <dd className="text-ink font-semibold">
                    {round(meal.totals.netCarbsG, 0)} g
                  </dd>
                  <dd className="text-faint text-[9px]">
                    tot {round(meal.totals.carbsG, 0)} g
                  </dd>
                </div>
                <div>
                  <dt className="text-faint text-[10px]">Protein</dt>
                  <dd className="text-ink font-semibold">
                    {round(meal.totals.proteinG, 0)} g
                  </dd>
                </div>
              </dl>

              <div className="flex items-center justify-end gap-4 text-[12px]">
                <button
                  type="button"
                  onClick={() => setEditing(meal)}
                  className="text-accent underline underline-offset-4"
                >
                  Edit
                </button>
                <button
                  type="button"
                  disabled={remove.isPending}
                  onClick={() => {
                    if (armedDeleteId !== meal.id) {
                      setArmedDeleteId(meal.id);
                      window.setTimeout(
                        () => setArmedDeleteId((cur) => (cur === meal.id ? null : cur)),
                        4000,
                      );
                      return;
                    }
                    setArmedDeleteId(null);
                    remove.mutate(meal.id);
                  }}
                  className={`underline underline-offset-4 ${
                    armedDeleteId === meal.id ? 'text-danger font-semibold' : 'text-danger'
                  }`}
                >
                  {armedDeleteId === meal.id ? 'Tap again to delete' : 'Delete'}
                </button>
              </div>
            </Card>
          ))}
        </div>
      )}

      {applying && (
        <ApplyFavoriteSheet
          meal={applying}
          defaultMultiDay
          onClose={() => setApplying(null)}
        />
      )}
    </div>
  );
}

function FavoriteMealEditor({
  meal,
  onBack,
}: {
  meal: SavedMealResponse | null;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const slots = useMealSlots();
  const [name, setName] = useState(meal?.name ?? '');
  const [defaultSlotId, setDefaultSlotId] = useState(meal?.defaultSlotId ?? '');
  const [items, setItems] = useState<DraftItem[]>(() =>
    meal ? draftFromMeal(meal) : [],
  );
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const recent = useRecentFoods();
  const asking = debounced.length >= 2;
  const localSearch = useQuery({
    queryKey: keys.search(debounced, 'local'),
    queryFn: ({ signal }) => api.searchFoods(debounced, 'local', signal),
    enabled: asking,
  });
  const remoteSearch = useQuery({
    queryKey: keys.search(debounced, 'remote'),
    queryFn: ({ signal }) => api.searchFoods(debounced, 'remote', signal),
    enabled: asking,
  });

  const openExternal = useMutation({
    mutationFn: (c: ExternalCandidate) => api.openExternal(c.source, c.sourceId),
    onSuccess: (food) => {
      setItems((prev) => [...prev, draftFromFood(food)]);
      setQuery('');
    },
  });

  const parsedItems = items.map((item) => {
    const n = Number.parseFloat(item.amount.replace(',', '.'));
    const valid = Number.isFinite(n) && n > 0 && n <= 5000;
    const grams = valid ? (item.gramsUnknown ? n * 100 : n) : 0;
    const f = grams / 100;
    return {
      item,
      valid,
      grams,
      kcal: item.kcal100g * f,
      fatG: item.fat100g * f,
      carbsG: item.carbs100g * f,
      netCarbsG: item.netCarbs100g * f,
      proteinG: item.protein100g * f,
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

  const canSave =
    name.trim().length > 0 && items.length > 0 && parsedItems.every((p) => p.valid);

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        name: name.trim(),
        defaultSlotId: defaultSlotId || null,
        items: parsedItems.map((p) => ({
          foodId: p.item.foodId,
          grams: p.grams,
        })),
      };
      return meal
        ? api.updateSavedMeal(meal.id, payload)
        : api.createSavedMeal(payload);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.savedMeals });
      onBack();
    },
  });

  const localHits = localSearch.data?.local ?? [];
  const externalHits = [
    ...(remoteSearch.data?.fatsecret ?? []),
    ...(remoteSearch.data?.usda ?? []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-ink text-lg font-semibold">
          {meal ? `Edit ${meal.name}` : 'New favorite meal'}
        </h1>
        <button
          type="button"
          onClick={onBack}
          className="border-line text-muted min-h-9 shrink-0 rounded-full border px-3 text-[12px]"
        >
          Back
        </button>
      </div>

      <Card className="space-y-3">
        <Field
          label="Meal name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Steak & Rice Dinner"
          autoFocus={!meal}
          required
        />
        {(slots.data?.length ?? 0) > 0 && (
          <div>
            <label
              htmlFor="fav-default-slot"
              className="text-muted mb-1.5 block text-[13px] font-medium"
            >
              Usual meal slot (optional)
            </label>
            <select
              id="fav-default-slot"
              value={defaultSlotId}
              onChange={(e) => setDefaultSlotId(e.target.value)}
              className="bg-raised border-line text-ink min-h-11 w-full rounded-xl border px-3 text-[14px]"
            >
              <option value="">Any slot</option>
              {slots.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </Card>

      <Card>
        <h2 className="text-ink mb-2 text-[14px] font-semibold">
          Components ({items.length})
        </h2>

        {items.length === 0 ? (
          <p className="text-faint py-3 text-[13px]">
            Add foods below to build this favorite meal.
          </p>
        ) : (
          <ul className="divide-line mb-3 divide-y">
            {parsedItems.map(({ item, valid, kcal, proteinG }) => (
              <li key={item.key} className="flex items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-ink truncate text-[13px] font-medium">
                    {item.name}
                  </p>
                  <p className="figure text-faint text-[11px]">
                    {Math.round(kcal)} kcal · {round(proteinG, 0)} g pro
                  </p>
                </div>
                <div className="w-36 shrink-0">
                  <StepperField
                    compact
                    value={item.amount}
                    step={item.gramsUnknown ? 0.5 : 10}
                    min={item.gramsUnknown ? 0.5 : 1}
                    dp={item.gramsUnknown ? 2 : 1}
                    suffix={item.gramsUnknown ? 'srv' : 'g'}
                    ariaLabel={`${item.name} amount`}
                    invalid={!valid}
                    onChange={(next) =>
                      setItems((prev) =>
                        prev.map((x) =>
                          x.key === item.key ? { ...x, amount: next } : x,
                        ),
                      )
                    }
                  />
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${item.name}`}
                  onClick={() =>
                    setItems((prev) => prev.filter((x) => x.key !== item.key))
                  }
                  className="text-faint active:text-danger grid size-9 shrink-0 place-items-center rounded-full"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}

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
      </Card>

      <Card>
        <h2 className="text-ink mb-2 text-[14px] font-semibold">Add a food</h2>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          type="search"
          placeholder="Search foods…"
          aria-label="Search foods to add"
          className="bg-raised border-line text-ink placeholder:text-faint focus:border-accent mb-2 min-h-11 w-full rounded-full border px-4 text-[14px] focus:outline-none"
        />

        {openExternal.isPending && <Spinner label="Loading food…" />}
        {openExternal.error instanceof ApiError && (
          <ErrorNote>{openExternal.error.message}</ErrorNote>
        )}

        {asking ? (
          <div className="max-h-64 space-y-1 overflow-y-auto">
            {(localSearch.isPending || remoteSearch.isPending) && (
              <p className="text-faint py-2 text-[12px]">Searching…</p>
            )}
            {localHits.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => {
                  setItems((prev) => [...prev, draftFromFood(f)]);
                  setQuery('');
                }}
                className="active:bg-surface flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-2 text-left text-[13px]"
              >
                <span className="text-ink min-w-0 truncate">
                  {f.name}
                  {f.brand && <span className="text-faint"> · {f.brand}</span>}
                </span>
                <span className="text-accent shrink-0 text-[12px] font-medium">+ Add</span>
              </button>
            ))}
            {externalHits.map((c) => (
              <button
                key={`${c.source}:${c.sourceId}`}
                type="button"
                disabled={openExternal.isPending}
                onClick={() => openExternal.mutate(c)}
                className="active:bg-surface flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-2 text-left text-[13px]"
              >
                <span className="text-ink min-w-0 truncate">
                  {c.name}
                  {c.brand && <span className="text-faint"> · {c.brand}</span>}
                </span>
                <span className="text-accent shrink-0 text-[12px] font-medium">+ Add</span>
              </button>
            ))}
          </div>
        ) : (
          (recent.data?.length ?? 0) > 0 && (
            <div>
              <p className="text-faint mb-1 text-[11px]">Recent foods</p>
              <div className="divide-line max-h-56 divide-y overflow-y-auto">
                {recent.data?.slice(0, 10).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setItems((prev) => [...prev, draftFromFood(f)])}
                    className="active:bg-surface flex min-h-11 w-full items-center justify-between gap-2 px-1 text-left text-[13px]"
                  >
                    <span className="text-ink min-w-0 truncate">
                      {f.name}
                      {f.brand && <span className="text-faint"> · {f.brand}</span>}
                    </span>
                    <span className="text-accent shrink-0 text-[12px] font-medium">
                      + Add
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )
        )}
      </Card>

      {save.error instanceof ApiError && <ErrorNote>{save.error.message}</ErrorNote>}

      <Button
        className="w-full"
        disabled={!canSave || save.isPending}
        onClick={() => save.mutate()}
      >
        {save.isPending ? 'Saving…' : meal ? 'Save changes' : 'Save favorite meal'}
      </Button>
    </div>
  );
}
