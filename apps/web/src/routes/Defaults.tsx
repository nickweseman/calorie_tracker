import {
  adjustedKcalPer100g,
  formatAmount,
  netCarbsPer100g,
  round,
  type DefaultMealResponse,
  type ExternalCandidate,
  type FoodResponse,
  type MealSlotResponse,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { FoodIcon } from '../components/FoodIcon.tsx';
import { Button, Card, ErrorNote, Field, Spinner, StepperField } from '../components/ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { keys, useDefaultMeals, useMealSlots, useRecentFoods } from '../lib/queries.ts';
import { useToday } from '../lib/useToday.ts';

interface DraftItem {
  key: string;
  foodId: string;
  name: string;
  brand: string | null;
  gramsUnknown: boolean;
  /** Live per-100g macros for preview when adjusting grams. */
  kcal100g: number;
  fat100g: number;
  carbs100g: number;
  netCarbs100g: number;
  protein100g: number;
  /** Typed amount (grams, or servings when gramsUnknown). */
  amount: string;
}

const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

function draftFromDefault(dm: DefaultMealResponse | undefined): DraftItem[] {
  if (!dm) return [];
  return dm.items.map((item) => {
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

/**
 * Manage default meals per meal slot. Defaults fill every day automatically
 * from their effective-from date forward with no date limit; changing one
 * leaves past days untouched.
 */
export function Defaults() {
  const { slotId } = useParams<{ slotId?: string }>();
  const navigate = useNavigate();
  const today = useToday();
  const slots = useMealSlots();
  const defaults = useDefaultMeals(today);

  if (slots.isPending || defaults.isPending) return <Spinner />;
  if (slots.isError || defaults.isError) {
    return <ErrorNote>Couldn&apos;t load default meals.</ErrorNote>;
  }

  const slotList = slots.data ?? [];
  const defaultBySlot = new Map((defaults.data ?? []).map((d) => [d.slotId, d]));
  const editingSlot = slotId ? slotList.find((s) => s.id === slotId) : undefined;

  if (editingSlot) {
    return (
      <SlotDefaultEditor
        key={editingSlot.id}
        slot={editingSlot}
        current={defaultBySlot.get(editingSlot.id)}
        today={today}
        onBack={() => navigate('/defaults')}
      />
    );
  }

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
            aria-selected={false}
            onClick={() => navigate('/favorites')}
            className="text-muted min-h-8 rounded-full px-3.5 font-medium"
          >
            Favorites
          </button>
          <button
            type="button"
            role="tab"
            aria-selected
            className="bg-accent text-surface min-h-8 rounded-full px-3.5 font-medium"
          >
            Defaults
          </button>
        </div>
        <button
          type="button"
          onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/favorites'))}
          className="border-line text-muted min-h-8 shrink-0 rounded-full border px-3 text-[12px]"
        >
          Back
        </button>
      </div>

      <div>
        <h1 className="text-ink text-lg font-semibold">Default meals</h1>
        <p className="text-muted text-[13px]">
          Fill every day automatically with no date limit. Changing a default only
          applies from its effective date forward.
        </p>
      </div>

      <div className="space-y-3">
        {slotList.map((slot) => {
          const dm = defaultBySlot.get(slot.id);
          const hasItems = (dm?.items.length ?? 0) > 0;
          return (
            <Card key={slot.id}>
              <div className="mb-2 flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-ink text-[15px] font-semibold">{slot.name}</h2>
                  <p className="text-faint text-[11px]">
                    {hasItems && dm?.effectiveFrom
                      ? `Active since ${dm.effectiveFrom}`
                      : 'No default set'}
                  </p>
                </div>
                <Button
                  type="button"
                  variant={hasItems ? 'ghost' : 'primary'}
                  onClick={() => navigate(`/defaults/${slot.id}`)}
                >
                  {hasItems ? 'Edit' : 'Set default'}
                </Button>
              </div>

              {hasItems && dm && (
                <>
                  <ul className="divide-line mb-3 divide-y text-[13px]">
                    {dm.items.map((item) => (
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
                  <dl className="bg-surface figure grid grid-cols-4 gap-2 rounded-xl p-2.5 text-center text-[12px]">
                    <div>
                      <dt className="text-faint text-[10px]">Calories</dt>
                      <dd className="text-ink font-semibold">
                        {Math.round(dm.totals.kcal)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-faint text-[10px]">Fat</dt>
                      <dd className="text-ink font-semibold">
                        {round(dm.totals.fatG, 0)} g
                      </dd>
                    </div>
                    <div>
                      <dt className="text-faint text-[10px]">Net carbs</dt>
                      <dd className="text-ink font-semibold">
                        {round(dm.totals.netCarbsG, 0)} g
                      </dd>
                      <dd className="text-faint text-[9px]">
                        tot {round(dm.totals.carbsG, 0)} g
                      </dd>
                    </div>
                    <div>
                      <dt className="text-faint text-[10px]">Protein</dt>
                      <dd className="text-ink font-semibold">
                        {round(dm.totals.proteinG, 0)} g
                      </dd>
                    </div>
                  </dl>
                </>
              )}
            </Card>
          );
        })}
      </div>

      <p className="text-faint text-center text-[12px]">
        Want to rename, reorder, or remove meal slots?{' '}
        <button
          type="button"
          onClick={() => navigate('/settings')}
          className="text-accent underline underline-offset-4"
        >
          Manage meal slots in Settings
        </button>
      </p>
    </div>
  );
}

function SlotDefaultEditor({
  slot,
  current,
  today,
  onBack,
}: {
  slot: MealSlotResponse;
  current: DefaultMealResponse | undefined;
  today: string;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const [items, setItems] = useState<DraftItem[]>(() => draftFromDefault(current));
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const recent = useRecentFoods(slot.id);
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

  const save = useMutation({
    mutationFn: (clear: boolean) =>
      api.saveDefaultMeal(slot.id, {
        effectiveFrom,
        items: clear
          ? []
          : items.map((item) => {
              const n = Number.parseFloat(item.amount.replace(',', '.'));
              const grams = item.gramsUnknown ? n * 100 : n;
              return { foodId: item.foodId, grams };
            }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['default-meals'] });
      void qc.invalidateQueries({ queryKey: ['day'] });
      void qc.invalidateQueries({ queryKey: ['summary'] });
      onBack();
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
      kcal: item.kcal100g * f,
      fatG: item.fat100g * f,
      carbsG: item.carbs100g * f,
      netCarbsG: item.netCarbs100g * f,
      proteinG: item.protein100g * f,
    };
  });

  const allValid = parsedItems.every((p) => p.valid);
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

  const localHits = localSearch.data?.local ?? [];
  const externalHits = [
    ...(remoteSearch.data?.fatsecret ?? []),
    ...(remoteSearch.data?.usda ?? []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-ink text-lg font-semibold">Default · {slot.name}</h1>
          <p className="text-muted text-[13px]">
            Applies from the effective date forward; past days keep what they had.
          </p>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="border-line text-muted min-h-9 shrink-0 rounded-full border px-3 text-[12px]"
        >
          Back
        </button>
      </div>

      <Card>
        <Field
          label="Effective from"
          type="date"
          value={effectiveFrom}
          onChange={(e) => setEffectiveFrom(e.target.value || today)}
          hint="Every day on or after this date will fill with these foods automatically."
        />
      </Card>

      <Card>
        <h2 className="text-ink mb-2 text-[14px] font-semibold">
          Items ({items.length})
        </h2>

        {items.length === 0 ? (
          <p className="text-faint py-3 text-[13px]">
            No items yet. Search or tap a recent food below to add it.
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
                    ariaLabel={`${item.name} ${item.gramsUnknown ? 'servings' : 'grams'}`}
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
          aria-label="Search foods to add to default meal"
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
              <div className="max-h-56 divide-line divide-y overflow-y-auto">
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

      <div className="space-y-2">
        <Button
          className="w-full"
          disabled={!allValid || save.isPending}
          onClick={() => save.mutate(false)}
        >
          {save.isPending
            ? 'Saving…'
            : items.length === 0
              ? `Clear default from ${effectiveFrom}`
              : `Save default from ${effectiveFrom}`}
        </Button>

        {(current?.items.length ?? 0) > 0 && items.length > 0 && (
          <Button
            variant="danger"
            className="w-full"
            disabled={save.isPending}
            onClick={() => save.mutate(true)}
          >
            Clear default from {effectiveFrom} forward
          </Button>
        )}
      </div>
    </div>
  );
}
