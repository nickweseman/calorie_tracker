import {
  FOOD_INPUT_UNIT_META,
  FOOD_INPUT_UNITS,
  gramsToInputUnit,
  inputUnitToGrams,
  round,
  type FoodInputUnit,
} from '@eats/shared';
import { useEffect, useRef, useState } from 'react';
import { StepperField } from './ui.tsx';

/**
 * Grams-first amount input with a compact unit switcher (`g`, `oz`, `lb:oz`,
 * `mL`, `mL milk`). Always emits grams to the parent so storage, previews, and
 * scale sync remain gram-based.
 */
export function AmountUnitInput({
  grams,
  onChangeGrams,
  invalid,
}: {
  grams: string;
  onChangeGrams: (nextGrams: string) => void;
  invalid?: boolean;
}) {
  const [unit, setUnit] = useState<FoodInputUnit>('g');
  const [primary, setPrimary] = useState(grams);
  const [secondaryOz, setSecondaryOz] = useState('0');
  const lastEmittedGrams = useRef(grams);

  // Sync display inputs when grams is updated externally (e.g. food scale or serving chip).
  useEffect(() => {
    if (grams === lastEmittedGrams.current) return;
    lastEmittedGrams.current = grams;
    const g = Number.parseFloat(grams.replace(',', '.'));
    if (unit === 'g') {
      setPrimary(grams);
      return;
    }
    if (!Number.isFinite(g) || g <= 0) {
      setPrimary('');
      setSecondaryOz('0');
      return;
    }
    const conv = gramsToInputUnit(g, unit);
    setPrimary(String(conv.primary));
    setSecondaryOz(String(conv.secondaryOz));
  }, [grams, unit]);

  const switchUnit = (next: FoodInputUnit) => {
    if (next === unit) return;
    const g = Number.parseFloat(grams.replace(',', '.'));
    setUnit(next);
    if (next === 'g') {
      setPrimary(grams);
      return;
    }
    if (Number.isFinite(g) && g > 0) {
      const conv = gramsToInputUnit(g, next);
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
    const p = pStr.trim() === '' ? 0 : Number.parseFloat(pStr.replace(',', '.'));
    const oz = ozStr.trim() === '' ? 0 : Number.parseFloat(ozStr.replace(',', '.'));
    const empty = u === 'lb_oz' ? pStr.trim() === '' && ozStr.trim() === '' : pStr.trim() === '';
    if (empty || !Number.isFinite(p) || (u === 'lb_oz' && !Number.isFinite(oz))) {
      lastEmittedGrams.current = '';
      onChangeGrams('');
      return;
    }
    const g = inputUnitToGrams(u, p, oz);
    const out = Number.isFinite(g) && g > 0 ? String(g) : '';
    lastEmittedGrams.current = out;
    onChangeGrams(out);
  };

  const meta = FOOD_INPUT_UNIT_META[unit];
  const parsedGrams = Number.parseFloat(grams.replace(',', '.'));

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
                className={`min-h-7 rounded-full border px-2.5 text-[11px] font-medium ${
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
          <span className="text-faint nums text-[11px]">
            = {round(parsedGrams, 1)} g
          </span>
        )}
      </div>
    </div>
  );
}
