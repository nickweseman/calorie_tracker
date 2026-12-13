import {
  atwaterAgrees,
  DETAIL_NUTRIENTS,
  netCarbs,
  round,
  toDateKey,
  type DetailPer100gKey,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { BarcodeScanner } from '../components/BarcodeScanner.tsx';
import { Button, Disclosure, ErrorNote, Field, Toggle } from '../components/ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { keys, useBrands } from '../lib/queries.ts';

type FieldName = 'kcal100g' | 'fat100g' | 'carbs100g' | 'protein100g';

const NUMERIC: { name: FieldName; label: string; suffix: string }[] = [
  { name: 'kcal100g', label: 'Calories', suffix: 'kcal' },
  { name: 'fat100g', label: 'Fat', suffix: 'g' },
  { name: 'carbs100g', label: 'Carbs', suffix: 'g' },
  { name: 'protein100g', label: 'Protein', suffix: 'g' },
];

const NO_DETAILS = Object.fromEntries(
  DETAIL_NUTRIENTS.map((d) => [d.per100g, '']),
) as Record<DetailPer100gKey, string>;

const num = (v: string): number => Number.parseFloat(v.replace(',', '.'));

/** "calories, protein and fat" -- a list a sentence can hold. */
function listed(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

export function NewFood() {
  const [params] = useSearchParams();
  const { id: editingId } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const date = params.get('date') ?? toDateKey();
  // Back where you came from: the Foods tab, or the Add page you left.
  const back = params.get('from') === 'foods' ? '/foods' : `/add?date=${date}`;

  /** What the barcode lookup came back without, if it came back short. */
  const missing = (params.get('missing') ?? '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

  const [name, setName] = useState(params.get('name') ?? '');
  const [brand, setBrand] = useState(params.get('brand') ?? '');
  const [barcode, setBarcode] = useState(params.get('barcode') ?? '');
  /** The numbers are a guess rather than read off a label. */
  const [estimated, setEstimated] = useState(false);
  const [scanningBarcode, setScanningBarcode] = useState(false);
  /** label + grams pairs, e.g. "1 egg" -> 60. */
  const [servings, setServings] = useState<{ label: string; grams: string }[]>(() => {
    // A portion Open Food Facts declared for a barcode it had nothing else
    // for. It is the one useful thing in an otherwise empty record, and it
    // becomes the default amount once this food is saved.
    const declared = params.get('serving');
    return declared ? [{ label: '1 portion', grams: declared }] : [];
  });
  const [values, setValues] = useState<Record<FieldName, string>>({
    kcal100g: '',
    fat100g: '',
    carbs100g: '',
    protein100g: '',
  });
  /** The rest of the label; blank is unknown, not zero. */
  const [details, setDetails] = useState(NO_DETAILS);
  /** Share of the sugar alcohols net carbs subtracts, 0..1; blank is 0. */
  const [factor, setFactor] = useState('');
  const brands = useBrands();

  // Editing loads the food and fills the same form; there is no second screen.
  const existing = useQuery({
    queryKey: ['food', editingId],
    queryFn: () => api.food(editingId as string),
    enabled: Boolean(editingId),
  });

  useEffect(() => {
    const food = existing.data;
    if (!food) return;
    setName(food.name);
    setBrand(food.brand ?? '');
    setBarcode(food.barcode ?? '');
    setValues({
      kcal100g: String(food.kcal100g),
      fat100g: String(food.fat100g),
      carbs100g: String(food.carbs100g),
      protein100g: String(food.protein100g),
    });
    setDetails(
      Object.fromEntries(
        DETAIL_NUTRIENTS.map((d) => [d.per100g, food[d.per100g]?.toString() ?? '']),
      ) as Record<DetailPer100gKey, string>,
    );
    setFactor(food.sugarAlcoholFactor ? String(food.sugarAlcoholFactor) : '');
    setServings(food.servings.map((s) => ({ label: s.label, grams: String(s.grams) })));
    setEstimated(food.estimated);
  }, [existing.data]);

  const parsed = Object.fromEntries(
    NUMERIC.map(({ name: k }) => [k, num(values[k])]),
  ) as Record<FieldName, number>;

  // Blank is unknown (null); anything typed has to be a sensible amount.
  const parsedDetails = Object.fromEntries(
    DETAIL_NUTRIENTS.map((d) => [d.per100g, details[d.per100g].trim() ? num(details[d.per100g]) : null]),
  ) as Record<DetailPer100gKey, number | null>;
  const badDetail = DETAIL_NUTRIENTS.find((d) => {
    const v = parsedDetails[d.per100g];
    return v !== null && !(Number.isFinite(v) && v >= 0 && v <= d.max100g);
  });
  const parsedFactor = factor.trim() ? num(factor) : 0;
  const badFactor = !(Number.isFinite(parsedFactor) && parsedFactor >= 0 && parsedFactor <= 1);
  const knownDetails = DETAIL_NUTRIENTS.filter((d) => parsedDetails[d.per100g] !== null).length;

  const complete =
    name.trim().length > 0 &&
    NUMERIC.every(({ name: k }) => Number.isFinite(parsed[k]) && parsed[k] >= 0) &&
    !badDetail &&
    !badFactor;

  const net =
    Number.isFinite(parsed.carbs100g) && !badFactor
      ? netCarbs(
          {
            carbsG: parsed.carbs100g,
            fiberG: parsedDetails.fiber100g,
            alluloseG: parsedDetails.allulose100g,
            sugarAlcoholsG: parsedDetails.sugarAlcohols100g,
          },
          parsedFactor,
        )
      : null;

  // Do the macros add up to the calories? Run live as you type the numbers.
  const reconciles =
    complete &&
    atwaterAgrees({
      kcal: parsed.kcal100g,
      fatG: parsed.fat100g,
      carbsG: parsed.carbs100g,
      proteinG: parsed.protein100g,
    });

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        brand: brand.trim() || null,
        barcode: barcode || null,
        kcal100g: parsed.kcal100g,
        fat100g: parsed.fat100g,
        carbs100g: parsed.carbs100g,
        protein100g: parsed.protein100g,
        ...parsedDetails,
        sugarAlcoholFactor: parsedFactor,
        estimated,
        servings: [
          ...servings.flatMap((s) => {
            const grams = Number.parseFloat(s.grams.replace(',', '.'));
            return s.label.trim() && Number.isFinite(grams) && grams > 0
              ? [{ label: s.label.trim(), grams }]
              : [];
          }),
        ],
      };
      return editingId ? api.updateFood(editingId, body) : api.createFood(body);
    },
    onSuccess: () => {
      // The edited food may be sitting in a search result or the recent list.
      void qc.invalidateQueries({ queryKey: ['food', editingId] });
      void qc.invalidateQueries({ queryKey: ['recent'] });
      void qc.invalidateQueries({ queryKey: ['search'] });
      void qc.invalidateQueries({ queryKey: keys.myFoods });
      navigate(back);
    },
  });

  // Two taps, like removing an entry: deleting cannot be undone.
  const [arming, setArming] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.deleteFood(editingId as string),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.myFoods });
      void qc.invalidateQueries({ queryKey: ['recent'] });
      void qc.invalidateQueries({ queryKey: ['search'] });
      void qc.invalidateQueries({ queryKey: ['duplicates'] });
      navigate(back);
    },
    onError: () => setArming(false),
  });

  return (
    <>
      <h1 className="text-ink mb-1 text-lg font-medium">
        {editingId ? 'Edit food' : 'New food'}
      </h1>
      <p className="text-muted mb-4 text-[13px]">
        Values are per 100 g, the way labels state them.
      </p>

      {missing.length > 0 && (
        <p className="text-muted bg-surface mb-4 rounded-xl p-3 text-[13px]">
          {missing.includes('lookup switched off')
            ? 'This barcode is new here, and looking barcodes up in Open Food Facts is switched off in Settings.'
            : missing.some((m) => m.startsWith('plausible'))
              ? "Open Food Facts has numbers for this barcode, but they don't look like per-100 g values."
              : `Open Food Facts knows this barcode but not its ${listed(missing)}.`}{' '}
          Type the numbers in yourself — they are saved against the barcode, so the next scan will find them.
        </p>
      )}

      {existing.isError && (
        <p className="mb-4">
          <ErrorNote>Couldn&apos;t load that food.</ErrorNote>
        </p>
      )}

      {editingId && (
        <p className="text-faint mb-4 text-xs">
          Entries you have already logged keep the values they were logged with; editing
          only changes this food going forward.
        </p>
      )}

      {/* The "Scan nutrition label" button sat here. A vision-API label
          reader replaces it in Phase 3. */}

      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Havregryn"
          required
        />
        {/* A datalist rather than a custom dropdown: it autocompletes as you
            type, still accepts a brand nobody has entered before, and uses the
            platform's own picker on a phone. */}
        <Field
          label="Brand"
          value={brand}
          onChange={(e) => setBrand(e.target.value)}
          placeholder="Optional"
          list="known-brands"
          autoComplete="off"
          hint={
            brands.data && brands.data.length > 0
              ? 'Start typing to pick one you have used before.'
              : undefined
          }
        />
        <datalist id="known-brands">
          {(brands.data ?? []).map((b) => (
            <option key={b} value={b} />
          ))}
        </datalist>

        <div className="grid grid-cols-2 gap-3">
          {NUMERIC.map(({ name: key, label, suffix }) => (
            <Field
              key={key}
              label={label}
              suffix={suffix}
              inputMode="decimal"
              value={values[key]}
              onChange={(e) => setValues({ ...values, [key]: e.target.value })}
              required
            />
          ))}
        </div>
        {net !== null && (
          <p className="text-faint nums -mt-2 text-xs">
            Net carbs {round(net)} g per 100 g
          </p>
        )}

        <Disclosure
          title="More nutrients"
          hint={knownDetails > 0 ? `${knownDetails} filled in` : undefined}
          description="Optional, per 100 g. Leave blank what the label doesn't say: blank means unknown, not zero."
          defaultOpen={Boolean(
            existing.data &&
              DETAIL_NUTRIENTS.some((d) => existing.data[d.per100g] !== null),
          )}
        >
          <div className="grid grid-cols-2 gap-3">
            {DETAIL_NUTRIENTS.map((d) => (
              <Field
                key={d.per100g}
                label={d.label}
                suffix={d.unit}
                inputMode="decimal"
                value={details[d.per100g]}
                invalid={badDetail?.per100g === d.per100g}
                onChange={(e) => setDetails({ ...details, [d.per100g]: e.target.value })}
              />
            ))}
          </div>
          <div className="mt-3">
            <Field
              label="Sugar alcohols counted off net carbs"
              inputMode="decimal"
              placeholder="0"
              value={factor}
              invalid={badFactor}
              onChange={(e) => setFactor(e.target.value)}
              hint="0 to 1: 0 subtracts none of the sugar alcohols, 1 all of them (erythritol), 0.5 half (maltitol)."
            />
          </div>
        </Disclosure>

        <Toggle
          label="Estimated"
          hint="A guess, not read off a label. Marked with * wherever this food appears."
          checked={estimated}
          onChange={setEstimated}
        />

        {complete && !reconciles && (
          <p className="text-muted text-[13px]">
            These macros don't add up to the calories. That usually means one number was
            misread — worth a second look, but you can save anyway.
          </p>
        )}

        <div>
          <span className="text-muted mb-1.5 block text-[13px] font-medium">
            Barcode
          </span>
          {barcode ? (
            <div className="border-line flex items-center justify-between gap-3 rounded-xl border px-3 py-2">
              <span className="nums text-ink text-[13px]">{barcode}</span>
              <button
                type="button"
                onClick={() => setBarcode('')}
                className="text-muted min-h-11 px-1 text-[13px] underline underline-offset-4"
              >
                Remove
              </button>
            </div>
          ) : (
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              onClick={() => setScanningBarcode(true)}
            >
              Scan a barcode
            </Button>
          )}
          <span className="text-faint mt-1 block text-xs">
            Optional. Attaching one means scanning this packet finds it next time.
          </span>
        </div>

        {/* Portion shortcuts. Grams is still what gets stored -- these only
            save you working out what a portion weighs every time. */}
        <fieldset>
          <legend className="text-muted mb-1.5 text-[13px] font-medium">
            Portion sizes
          </legend>
          <p className="text-faint mb-2 text-xs">
            Optional. "1 egg" or "1 slice", so you can tap instead of weighing.
          </p>

          <div className="space-y-2">
            {servings.map((serving, i) => (
              <div key={i} className="flex items-end gap-2">
                <input
                  aria-label={`Portion ${i + 1} name`}
                  value={serving.label}
                  placeholder="1 egg"
                  onChange={(e) =>
                    setServings(
                      servings.map((s, j) =>
                        j === i ? { ...s, label: e.target.value } : s,
                      ),
                    )
                  }
                  className="bg-surface border-line text-ink placeholder:text-faint focus:border-accent min-h-11 flex-1 rounded-xl border px-3 focus:outline-none"
                />
                <input
                  aria-label={`Portion ${i + 1} weight in grams`}
                  value={serving.grams}
                  placeholder="60"
                  inputMode="decimal"
                  onChange={(e) =>
                    setServings(
                      servings.map((s, j) =>
                        j === i ? { ...s, grams: e.target.value } : s,
                      ),
                    )
                  }
                  className="bg-surface border-line text-ink placeholder:text-faint nums focus:border-accent min-h-11 w-20 rounded-xl border px-3 focus:outline-none"
                />
                <button
                  type="button"
                  aria-label={`Remove portion ${i + 1}`}
                  onClick={() => setServings(servings.filter((_, j) => j !== i))}
                  className="text-faint active:text-danger grid size-11 shrink-0 place-items-center"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="size-4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    aria-hidden
                  >
                    <path d="M18 6L6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setServings([...servings, { label: '', grams: '' }])}
            className="text-accent mt-2 min-h-11 px-1 text-[13px] underline underline-offset-4"
          >
            {servings.length === 0 ? 'Add a portion size' : 'Add another'}
          </button>
        </fieldset>

        {save.error instanceof ApiError && <ErrorNote>{save.error.message}</ErrorNote>}

        <Button type="submit" className="w-full" disabled={!complete || save.isPending}>
          {save.isPending ? 'Saving…' : editingId ? 'Save changes' : 'Save food'}
        </Button>
      </form>

      {editingId && (
        <div className="mt-6 text-center">
          {remove.error instanceof ApiError && (
            <p className="mb-2 text-left">
              <ErrorNote>{remove.error.message}</ErrorNote>
            </p>
          )}
          {arming ? (
            <div className="flex justify-center gap-2">
              <Button variant="ghost" onClick={() => setArming(false)}>
                Keep it
              </Button>
              <Button
                variant="danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
              >
                {remove.isPending ? 'Deleting…' : 'Delete for good'}
              </Button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setArming(true)}
              className="text-danger min-h-11 text-[13px] underline underline-offset-4"
            >
              Delete this food
            </button>
          )}
        </div>
      )}

      {scanningBarcode && (
        <BarcodeScanner
          hint="Hold the packet's barcode inside the frame."
          onClose={() => setScanningBarcode(false)}
          onFound={(code) => {
            setScanningBarcode(false);
            setBarcode(code);
          }}
        />
      )}
    </>
  );
}
