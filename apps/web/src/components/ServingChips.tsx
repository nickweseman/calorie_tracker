import {
  parseStrictNumber,
  round,
  stepPortionCount,
  type ServingPortionSelection,
} from '@eats/shared';
import { selectInputContents } from './ui.tsx';

export interface ServingOption {
  id: string;
  label: string;
  grams: number;
}

/**
 * Serving chips shared between the Add quantity sheet and the Today entry
 * editor. The chosen serving expands into a `− [count] × label · grams +`
 * stepper whose count can be stepped or typed (e.g. `2`, `1.5`, `1/2`),
 * syncing grams in both directions. Other servings stay plain chips; tapping
 * one selects it at count `1`.
 */
export function ServingChips({
  servings,
  portion,
  onSelect,
}: {
  servings: readonly ServingOption[];
  portion: ServingPortionSelection | null;
  /** Called whenever a serving is selected, stepped, or its count is edited. */
  onSelect: (next: ServingPortionSelection, grams: number | null) => void;
}) {
  if (servings.length === 0) return null;

  const active = portion ? servings.find((s) => s.id === portion.id) : undefined;
  const counted = parseStrictNumber(portion?.count ?? '');

  const setCount = (count: string, of: ServingOption | undefined = active) => {
    if (!of) return;
    const n = parseStrictNumber(count);
    const nextGrams = Number.isFinite(n) && n > 0 ? round(n * of.grams) : null;
    onSelect({ id: of.id, count }, nextGrams);
  };

  const step = (by: 1 | -1) => {
    if (!active) return;
    const next = stepPortionCount(counted, by);
    setCount(String(next), active);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {servings.map((s) =>
        active?.id === s.id && portion ? (
          <div
            key={s.id}
            role="group"
            aria-label={`${s.label}, ${round(s.grams)} g each`}
            className="border-accent bg-accent-soft text-accent flex min-h-11 items-center rounded-full border text-[13px] font-medium"
          >
            <button
              type="button"
              onClick={() => step(-1)}
              disabled={Number.isFinite(counted) && counted <= 0.5}
              aria-label="Fewer"
              className="grid size-11 shrink-0 place-items-center rounded-full text-lg active:bg-accent/15 disabled:opacity-40"
            >
              −
            </button>
            <input
              value={portion.count}
              onChange={(e) => setCount(e.target.value, s)}
              onFocus={(e) => selectInputContents(e.currentTarget)}
              inputMode="decimal"
              aria-label={`Number of ${s.label}`}
              aria-invalid={!(counted > 0) || undefined}
              className={`bg-raised text-ink nums focus:border-accent h-8 w-10 rounded-lg border text-center focus:outline-none ${
                counted > 0 ? 'border-line' : 'border-danger'
              }`}
            />
            <span className="px-1.5 whitespace-nowrap">
              × {s.label} · {round(s.grams)} g
            </span>
            <button
              type="button"
              onClick={() => step(1)}
              aria-label="One more"
              className="grid size-11 shrink-0 place-items-center rounded-full text-lg active:bg-accent/15"
            >
              +
            </button>
          </div>
        ) : (
          <button
            key={s.id}
            type="button"
            aria-pressed={false}
            onClick={() => setCount('1', s)}
            className="border-line text-muted active:bg-surface rounded-full border px-3 py-1.5 text-[13px]"
          >
            {s.label} · {round(s.grams)} g
          </button>
        ),
      )}
    </div>
  );
}
