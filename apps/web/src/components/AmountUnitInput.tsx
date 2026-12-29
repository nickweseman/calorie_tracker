import {
  densityForFood,
  FOOD_INPUT_UNIT_META,
  FOOD_INPUT_UNITS,
  gramsToInputUnit,
  inputUnitToGrams,
  parseStrictNumber,
  round,
  type FoodInputUnit,
} from '@eats/shared';
import { useEffect, useRef, useState } from 'react';
import { StepperField } from './ui.tsx';

const UNIT_PREF_PREFIX = 'bt.foodUnit.';

function loadRememberedUnit(foodId?: string): FoodInputUnit {
  if (!foodId) return 'g';
  try {
    const saved = localStorage.getItem(`${UNIT_PREF_PREFIX}${foodId}`);
    if (saved && (FOOD_INPUT_UNITS as readonly string[]).includes(saved)) {
      return saved as FoodInputUnit;
    }
  } catch {
    // ignore storage errors
  }
  return 'g';
}

function saveRememberedUnit(foodId: string | undefined, unit: FoodInputUnit) {
  if (!foodId) return;
  try {
    localStorage.setItem(`${UNIT_PREF_PREFIX}${foodId}`, unit);
  } catch {
    // ignore storage errors
  }
}

/**
 * Grams-first amount input with a compact unit switcher (`g`, `oz`, `lb:oz`,
 * `mL`, `mL milk`). Always emits grams to the parent so storage, previews, and
 * scale sync remain gram-based.
 */
export function AmountUnitInput({
  grams,
  onChangeGrams,
  invalid,
  foodId,
  foodName,
  onUnit,
}: {
  grams: string;
  onChangeGrams: (nextGrams: string) => void;
  invalid?: boolean;
  foodId?: string;
  foodName?: string;
  /** Told which unit is showing, so the scale can show the same one. */
  onUnit?: (unit: FoodInputUnit) => void;
}) {
  const density = densityForFood(foodName);
  const [unit, setUnit] = useState<FoodInputUnit>(() => loadRememberedUnit(foodId));
  const [primary, setPrimary] = useState(() => {
    const initialUnit = loadRememberedUnit(foodId);
    if (initialUnit === 'g') return grams;
    const g = parseStrictNumber(grams);
    return Number.isFinite(g) && g > 0 ? String(gramsToInputUnit(g, initialUnit, density).primary) : grams;
  });
  const [secondaryOz, setSecondaryOz] = useState(() => {
    const initialUnit = loadRememberedUnit(foodId);
    if (initialUnit !== 'lb_oz') return '0';
    const g = parseStrictNumber(grams);
    return Number.isFinite(g) && g > 0 ? String(gramsToInputUnit(g, initialUnit, density).secondaryOz) : '0';
  });
  const lastEmittedGrams = useRef(grams);
  useEffect(() => onUnit?.(unit), [onUnit, unit]);

  // Sync display inputs when grams is updated externally (e.g. food scale or serving chip).
  useEffect(() => {
    if (grams === lastEmittedGrams.current) return;
    lastEmittedGrams.current = grams;
    const g = parseStrictNumber(grams);
    if (unit === 'g') {
      setPrimary(grams);
      return;
    }
    if (!Number.isFinite(g) || g <= 0) {
      setPrimary('');
      setSecondaryOz('0');
      return;
    }
    const conv = gramsToInputUnit(g, unit, density);
    setPrimary(String(conv.primary));
    setSecondaryOz(String(conv.secondaryOz));
  }, [grams, unit, density]);

  const switchUnit = (next: FoodInputUnit) => {
    if (next === unit) return;
    const g = parseStrictNumber(grams);
    setUnit(next);
    saveRememberedUnit(foodId, next);
    if (next === 'g') {
      setPrimary(grams);
      return;
    }
    if (Number.isFinite(g) && g > 0) {
      const conv = gramsToInputUnit(g, next, density);
      setPrimary(String(conv.primary));
      setSecondaryOz(String(conv.secondaryOz));
    } else {
      setPrimary('');
      setSecondaryOz('0');
    }
  };

  const emitFrom = (u: FoodInputUnit, pStr: string, ozStr: string) => {
    if (u === 'g') {
      lastEmittedGrams.current = pStr;
      onChangeGrams(pStr);
      return;
    }
    const p = pStr.trim() === '' ? 0 : parseStrictNumber(pStr);
    const oz = ozStr.trim() === '' ? 0 : parseStrictNumber(ozStr);
    const empty = u === 'lb_oz' ? pStr.trim() === '' && ozStr.trim() === '' : pStr.trim() === '';
    if (empty || !Number.isFinite(p) || (u === 'lb_oz' && !Number.isFinite(oz))) {
      lastEmittedGrams.current = '';
      onChangeGrams('');
      return;
    }
    const g = inputUnitToGrams(u, p, oz, density);
    const out = Number.isFinite(g) && g > 0 ? String(g) : '';
    lastEmittedGrams.current = out;
    onChangeGrams(out);
  };

  const meta = FOOD_INPUT_UNIT_META[unit];
  const parsedGrams = parseStrictNumber(grams);

  return (
    <div className="space-y-2">
      {unit === 'lb_oz' ? (
        <div>
          <span className="text-muted mb-1.5 block text-[13px] font-medium">Amount</span>
          <div className="grid grid-cols-2 gap-2">
            <StepperField
              label="Pounds"
              value={primary}
              onChange={(next) => {
                setPrimary(next);
                emitFrom('lb_oz', next, secondaryOz);
              }}
              step={1}
              min={0}
              dp={0}
              inputMode="numeric"
              suffix="lb"
              invalid={invalid}
            />
            <StepperField
              label="Ounces"
              value={secondaryOz}
              onChange={(next) => {
                setSecondaryOz(next);
                emitFrom('lb_oz', primary, next);
              }}
              step={0.5}
              min={0}
              max={15.9}
              dp={1}
              inputMode="decimal"
              suffix="oz"
              invalid={invalid}
            />
          </div>
        </div>
      ) : (
        <StepperField
          label="Amount"
          value={unit === 'g' ? grams : primary}
          onChange={(next) => {
            setPrimary(next);
            emitFrom(unit, next, secondaryOz);
          }}
          step={meta.step}
          min={meta.min}
          dp={meta.dp}
          inputMode="decimal"
          suffix={meta.suffix}
          invalid={invalid}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label="Weight unit"
          className="inline-flex flex-wrap gap-1"
        >
          {FOOD_INPUT_UNITS.map((u) => {
            const active = unit === u;
            return (
              <button
                key={u}
                type="button"
                aria-pressed={active}
                onClick={() => switchUnit(u)}
                className={`min-h-10 rounded-full border px-3 text-[12px] font-medium ${
                  active
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-line text-muted'
                }`}
              >
                {FOOD_INPUT_UNIT_META[u].label}
              </button>
            );
          })}
        </div>
        {unit !== 'g' && Number.isFinite(parsedGrams) && parsedGrams > 0 && (
          <span className="text-faint nums text-[12px]">
            = {round(parsedGrams, 1)} g
            {unit === 'ml' && density !== 1 ? ` (${density} g/mL)` : ''}
          </span>
        )}
      </div>
    </div>
  );
}
