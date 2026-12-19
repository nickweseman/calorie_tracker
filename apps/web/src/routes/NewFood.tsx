import {
  atwaterAgrees,
  barcodeKey,
  DETAIL_NUTRIENTS,
  inferSugarAlcoholFactor,
  netCarbs,
  round,
  toDateKey,
  type DetailPer100gKey,
  type LabelScanResponse,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { BarcodeScanner } from '../components/BarcodeScanner.tsx';
import { FoodCurationEditor } from '../components/FoodCurationEditor.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { Button, Disclosure, ErrorNote, Field, Toggle, selectInputContents } from '../components/ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { keys, useBrands } from '../lib/queries.ts';
import { prepareLabelPhoto } from '../lib/scanner.ts';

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
  const copyFromId = !editingId ? params.get('copyFrom') : null;
  const sourceFoodId = editingId ?? copyFromId;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const date = params.get('date') ?? toDateKey();
  const slot = params.get('slot');
  const meal = params.get('meal');
  const fromFoods = params.get('from') === 'foods';
  const slotQuery = slot
    ? `&slot=${encodeURIComponent(slot)}`
    : meal
      ? `&meal=${encodeURIComponent(meal)}`
      : '';
  // Back where you came from: the Foods tab, or the Add page you left.
  const back = fromFoods ? '/foods' : `/add?date=${date}${slotQuery}`;

  /** What the barcode lookup came back without, if it came back short. */
  const missing = (params.get('missing') ?? '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  const notFound = params.get('notFound') === '1';

  const [name, setName] = useState(params.get('name') ?? '');
  const [brand, setBrand] = useState(params.get('brand') ?? '');
  const [barcodes, setBarcodes] = useState<string[]>(() => {
    const initial = params.get('barcode')?.trim();
    return initial ? [initial] : [];
  });
  const [typedBarcode, setTypedBarcode] = useState('');
  /** Whether the form inputs currently hold per-100 g or per-serving values. */
  const [entryMode, setEntryMode] = useState<'100g' | 'serving'>('100g');
  /** Serving weight (g) used when entering values per serving; synced with servings[0]. */
  const [basisServingG, setBasisServingG] = useState(params.get('serving') ?? '');
  /** The numbers are a guess rather than read off a label. */
  const [estimated, setEstimated] = useState(false);
  const [scanningBarcode, setScanningBarcode] = useState(false);
  const labelInputRef = useRef<HTMLInputElement>(null);
  const [labelScan, setLabelScan] = useState<LabelScanResponse | null>(null);
  const [manualServingG, setManualServingG] = useState('');
  const [detailsOpenKey, setDetailsOpenKey] = useState(0);
  const [detailsExpanded, setDetailsExpanded] = useState(false);

  const labelStatus = useQuery({
    queryKey: keys.labelStatus,
    queryFn: api.labelStatus,
    staleTime: 5 * 60_000,
  });

  const addBarcode = (raw: string) => {
    const clean = raw.replace(/[\s-]/g, '');
    if (!/^\d{6,14}$/.test(clean)) return;
    setBarcodes((prev) =>
      prev.some((b) => barcodeKey(b) === barcodeKey(clean)) ? prev : [...prev, clean],
    );
  };

  /** Scale every filled macro and detail input by `mult` (used when toggling 100 g <-> serving). */
  const scaleInputs = (mult: number, toServing: boolean) => {
    setValues((prev) => ({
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
  };

  /** Apply per-100 g numbers read from a label (either directly or scaled from servingGrams). */
  const applyPer100g = (
    p: NonNullable<LabelScanResponse['per100g']>,
    serving?: { label: string; grams: number },
  ) => {
    setEntryMode('100g');
    setValues((prev) => ({
      kcal100g: p.kcal100g !== null ? String(p.kcal100g) : prev.kcal100g,
      fat100g: p.fat100g !== null ? String(p.fat100g) : prev.fat100g,
      carbs100g: p.carbs100g !== null ? String(p.carbs100g) : prev.carbs100g,
      protein100g: p.protein100g !== null ? String(p.protein100g) : prev.protein100g,
    }));
    let filledAnyDetail = false;
    setDetails((prev) => {
      const next = { ...prev };
      for (const d of DETAIL_NUTRIENTS) {
        const v = p[d.per100g] ?? null;
        if (v !== null) {
          next[d.per100g] = String(v);
          filledAnyDetail = true;
        }
      }
      return next;
    });
    if (filledAnyDetail) {
      setDetailsExpanded(true);
      setDetailsOpenKey((k) => k + 1);
    }
    if (serving && serving.grams > 0) {
      setBasisServingG(String(serving.grams));
      setServings((prev) => {
        const exists = prev.some(
          (s) => s.label.trim().toLowerCase() === serving.label.toLowerCase(),
        );
        return exists
          ? prev
          : [...prev, { label: serving.label, grams: String(serving.grams) }];
      });
    }
  };

  const scanLabel = useMutation({
    mutationFn: async (file: File) => {
      const prepared = await prepareLabelPhoto(file);
      return api.scanLabel(prepared);
    },
    onSuccess: (res) => {
      setLabelScan(res);
      setManualServingG('');
      if (res.name && !name.trim()) setName(res.name);
      if (res.brand && !brand.trim()) setBrand(res.brand);
      if (
        res.suggestedSugarAlcoholFactor !== null &&
        res.suggestedSugarAlcoholFactor !== undefined &&
        !factor.trim()
      ) {
        setFactor(String(res.suggestedSugarAlcoholFactor));
      }
      if (res.per100g) {
        applyPer100g(
          res.per100g,
          res.servingGrams
            ? { label: res.servingLabel || '1 serving', grams: res.servingGrams }
            : undefined,
        );
      }
    },
  });

  const scalePendingServing = () => {
    if (!labelScan) return;
    const g = num(manualServingG);
    if (!Number.isFinite(g) || g <= 0 || g > 5000) return;
    const factor = 100 / g;
    const s = labelScan.perServing;
    const scaled = {
      kcal100g: s.kcal !== null ? round(s.kcal * factor, 0) : null,
      fat100g: s.fatG !== null ? round(s.fatG * factor, 2) : null,
      carbs100g: s.carbsG !== null ? round(s.carbsG * factor, 2) : null,
      protein100g: s.proteinG !== null ? round(s.proteinG * factor, 2) : null,
      satFat100g: s.satFatG !== null ? round(s.satFatG * factor, 2) : null,
      transFat100g: s.transFatG !== null ? round(s.transFatG * factor, 2) : null,
      cholesterolMg100g:
        s.cholesterolMg !== null ? round(s.cholesterolMg * factor, 2) : null,
      sodiumMg100g: s.sodiumMg !== null ? round(s.sodiumMg * factor, 2) : null,
      fiber100g: s.fiberG !== null ? round(s.fiberG * factor, 2) : null,
      sugars100g: s.sugarsG !== null ? round(s.sugarsG * factor, 2) : null,
      addedSugars100g: s.addedSugarsG !== null ? round(s.addedSugarsG * factor, 2) : null,
      sugarAlcohols100g:
        s.sugarAlcoholsG !== null ? round(s.sugarAlcoholsG * factor, 2) : null,
      allulose100g: s.alluloseG !== null ? round(s.alluloseG * factor, 2) : null,
      vitaminDMcg100g: s.vitaminDMcg !== null ? round(s.vitaminDMcg * factor, 2) : null,
      calciumMg100g: s.calciumMg !== null ? round(s.calciumMg * factor, 2) : null,
      ironMg100g: s.ironMg !== null ? round(s.ironMg * factor, 2) : null,
      potassiumMg100g: s.potassiumMg !== null ? round(s.potassiumMg * factor, 2) : null,
    };
    applyPer100g(scaled, { label: labelScan.servingLabel || '1 serving', grams: round(g, 1) });
    setLabelScan({ ...labelScan, servingGrams: round(g, 1), per100g: scaled, warnings: [] });
  };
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

  // Editing or copying a shared food loads it into the same form.
  const existing = useQuery({
    queryKey: ['food', sourceFoodId],
    queryFn: () => api.food(sourceFoodId as string),
    enabled: Boolean(sourceFoodId),
  });

  const hydratedId = useRef<string | null>(null);
  useEffect(() => {
    const food = existing.data;
    if (!food || hydratedId.current === food.id) return;
    hydratedId.current = food.id;

    setName(food.originalName ?? food.name);
    setBrand(food.brand ?? '');
    const fromFood =
      food.barcodes && food.barcodes.length > 0
        ? food.barcodes
        : food.barcode
          ? [food.barcode]
          : [];
    const fromParam = params.get('barcode')?.trim();
    const mergedCodes: string[] = [];
    for (const c of [fromParam, ...fromFood]) {
      if (!c) continue;
      if (!mergedCodes.some((x) => barcodeKey(x) === barcodeKey(c))) mergedCodes.push(c);
    }
    setBarcodes(mergedCodes);

    const isGramsUnknownCopy = Boolean(copyFromId && food.gramsUnknown);
    const firstServing = !food.gramsUnknown ? food.servings[0] : undefined;
    // When copying a shared food:
    // - If it has a known serving weight, open in "Per serving" mode so numbers match the label.
    // - If it is gramsUnknown (e.g. a FatSecret fast-food item with no weight), its stored
    //   "per-100g" numbers are actually 1 serving's macros: open in "Per serving" mode with
    //   empty serving weight so typing the weighed grams converts it to a per-100 g food!
    const startPerServing =
      isGramsUnknownCopy || Boolean(copyFromId && firstServing && firstServing.grams > 0);
    const mult = isGramsUnknownCopy
      ? 1
      : startPerServing && firstServing
        ? firstServing.grams / 100
        : 1;
    setEntryMode(startPerServing ? 'serving' : '100g');
    if (firstServing) setBasisServingG(String(round(firstServing.grams)));
    else if (isGramsUnknownCopy) setBasisServingG('');

    setValues({
      kcal100g: String(
        startPerServing ? round(food.kcal100g * mult, 0) : food.kcal100g,
      ),
      fat100g: String(
        startPerServing ? round(food.fat100g * mult, 1) : food.fat100g,
      ),
      carbs100g: String(
        startPerServing ? round(food.carbs100g * mult, 1) : food.carbs100g,
      ),
      protein100g: String(
        startPerServing ? round(food.protein100g * mult, 1) : food.protein100g,
      ),
    });
    setDetails(
      Object.fromEntries(
        DETAIL_NUTRIENTS.map((d) => {
          const v = food[d.per100g];
          return [
            d.per100g,
            v === null
              ? ''
              : String(startPerServing ? round(v * mult, 1) : v),
          ];
        }),
      ) as Record<DetailPer100gKey, string>,
    );
    setFactor(food.sugarAlcoholFactor ? String(food.sugarAlcoholFactor) : '');
    // Drop the nominal 100 g placeholder serving when converting a gramsUnknown food.
    setServings(
      isGramsUnknownCopy
        ? []
        : food.servings.map((s) => ({ label: s.label, grams: String(s.grams) })),
    );
    setEstimated(food.estimated);
  }, [existing.data, copyFromId, params]);

  const servingGNum = num(basisServingG);
  const servingGValid = Number.isFinite(servingGNum) && servingGNum > 0 && servingGNum <= 5000;
  const hasAnyValues =
    Object.values(values).some((v) => v.trim() !== '') ||
    Object.values(details).some((v) => v.trim() !== '');
  const canSwitchTo100g = !hasAnyValues || servingGValid;

  const switchEntryMode = (nextMode: '100g' | 'serving') => {
    if (nextMode === entryMode) return;
    if (nextMode === '100g' && !canSwitchTo100g) return;
    const g = num(basisServingG || servings[0]?.grams || '');
    if (nextMode === 'serving') {
      if (!basisServingG && servings[0]?.grams) setBasisServingG(servings[0].grams);
      if (Number.isFinite(g) && g > 0) scaleInputs(g / 100, true);
    } else if (Number.isFinite(g) && g > 0) {
      scaleInputs(100 / g, false);
    }
    setEntryMode(nextMode);
  };

  const toPer100g = entryMode === 'serving' ? (servingGValid ? 100 / servingGNum : NaN) : 1;

  const parsed = Object.fromEntries(
    NUMERIC.map(({ name: k }) => {
      const raw = num(values[k]);
      return [k, Number.isFinite(raw) && Number.isFinite(toPer100g) ? round(raw * toPer100g, 2) : NaN];
    }),
  ) as Record<FieldName, number>;

  // Blank is unknown (null); anything typed has to be a sensible amount per 100 g.
  const parsedDetails = Object.fromEntries(
    DETAIL_NUTRIENTS.map((d) => {
      if (!details[d.per100g].trim()) return [d.per100g, null];
      const raw = num(details[d.per100g]);
      return [
        d.per100g,
        Number.isFinite(raw) && Number.isFinite(toPer100g) ? round(raw * toPer100g, 2) : NaN,
      ];
    }),
  ) as Record<DetailPer100gKey, number | null>;
  const badDetail = DETAIL_NUTRIENTS.find((d) => {
    const v = parsedDetails[d.per100g];
    return v !== null && !(Number.isFinite(v) && v >= 0 && v <= d.max100g);
  });
  const inferredFactor =
    (parsedDetails.sugarAlcohols100g ?? 0) > 0
      ? inferSugarAlcoholFactor(name, brand)
      : null;
  const parsedFactor = factor.trim() ? num(factor) : (inferredFactor ?? 0);
  const badFactor = !(Number.isFinite(parsedFactor) && parsedFactor >= 0 && parsedFactor <= 1);
  const knownDetails = DETAIL_NUTRIENTS.filter((d) => parsedDetails[d.per100g] !== null).length;

  const complete =
    name.trim().length > 0 &&
    (entryMode === '100g' || servingGValid) &&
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
      const cleanedServings = servings.flatMap((s) => {
        const grams = Number.parseFloat(s.grams.replace(',', '.'));
        return s.label.trim() && Number.isFinite(grams) && grams > 0
          ? [{ label: s.label.trim(), grams }]
          : [];
      });
      // If values were entered per serving and no portion row yet carries that weight, keep it.
      if (
        entryMode === 'serving' &&
        servingGValid &&
        !cleanedServings.some((s) => Math.abs(s.grams - servingGNum) < 0.05)
      ) {
        cleanedServings.unshift({ label: '1 serving', grams: round(servingGNum, 1) });
      }
      const body = {
        name: name.trim(),
        brand: brand.trim() || null,
        barcode: barcodes[0] ?? null,
        barcodes,
        kcal100g: parsed.kcal100g,
        fat100g: parsed.fat100g,
        carbs100g: parsed.carbs100g,
        protein100g: parsed.protein100g,
        ...parsedDetails,
        sugarAlcoholFactor: factor.trim()
          ? parsedFactor
          : (inferredFactor ?? (editingId ? 0 : undefined)),
        estimated,
        servings: cleanedServings,
      };
      return editingId ? api.updateFood(editingId, body) : api.createFood(body);
    },
    onSuccess: (savedFood) => {
      // The edited food may be sitting in a search result or the recent list.
      void qc.invalidateQueries({ queryKey: ['food', editingId] });
      void qc.invalidateQueries({ queryKey: ['recent'] });
      void qc.invalidateQueries({ queryKey: ['search'] });
      void qc.invalidateQueries({ queryKey: keys.myFoods });
      void qc.invalidateQueries({ queryKey: keys.barcodeScans });
      // Creating a food from Add (e.g. after scanning an unknown barcode) lands
      // straight back into amount entry for that food: scan-to-log in one flow.
      if (!editingId && !fromFoods) {
        navigate(`/add?date=${date}${slotQuery}&picked=${savedFood.id}`);
      } else {
        navigate(back);
      }
    },
  });

  // Two taps, like removing an entry: deleting cannot be undone.
  const [arming, setArming] = useState(false);
  const [curating, setCurating] = useState(false);
  const curationDirtyRef = useRef(false);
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
      <div className="mb-1 flex items-center justify-between gap-2">
        <h1 className="text-ink text-lg font-medium">
          {editingId ? 'Edit food' : copyFromId ? 'Edit your copy' : 'New food'}
        </h1>
        {editingId && existing.data && (
          <button
            type="button"
            onClick={() => setCurating(true)}
            className="text-accent text-[13px] font-medium underline underline-offset-4"
          >
            Polish / Customize
          </button>
        )}
      </div>
      {curating && editingId && existing.data && (
        <Sheet
          key={`curate-${editingId}`}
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
          <FoodCurationEditor
            food={existing.data}
            onDirtyChange={(d) => {
              curationDirtyRef.current = d;
            }}
            onSaved={() => {
              curationDirtyRef.current = false;
              setCurating(false);
            }}
          />
        </Sheet>
      )}
      <p className="text-muted mb-4 text-[13px]">
        {copyFromId && existing.data?.gramsUnknown
          ? 'The 1-serving nutrition from the database is prefilled below. Weigh 1 serving (or enter its weight in grams) and save to log this food in grams from now on.'
          : copyFromId
            ? 'Prefilled from the database. Change whatever the label updated and save — scanning this barcode will use your copy from now on.'
            : 'Enter numbers per serving (like a US label) or per 100 g. Stored per 100 g automatically.'}
      </p>

      {notFound && barcodes[0] && (
        <p className="text-muted bg-surface mb-4 rounded-xl p-3 text-[13px]">
          Barcode <span className="nums text-ink">{barcodes[0]}</span> wasn&apos;t found in
          USDA or Open Food Facts. Snap a photo of the Nutrition Facts label or type the
          numbers below — next time it will scan right away.
        </p>
      )}

      {missing.length > 0 && (
        <p className="text-muted bg-surface mb-4 rounded-xl p-3 text-[13px]">
          {missing.includes('lookup switched off')
            ? 'This barcode is new here, and looking barcodes up in Open Food Facts is switched off in Settings.'
            : missing.some((m) => m.startsWith('plausible'))
              ? "Open Food Facts has numbers for this barcode, but they don't look like per-100 g values."
              : `Open Food Facts knows this barcode but not its ${listed(missing)}.`}{' '}
          Snap the nutrition label or type the numbers in yourself — they are saved against
          the barcode, so the next scan will find them.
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

      {/* Vision-API nutrition-label photo scanner (Gemini or Claude). */}
      {labelStatus.data?.enabled !== false && (
        <div className="mb-5 space-y-2">
          <input
            ref={labelInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) scanLabel.mutate(file);
            }}
          />
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            disabled={scanLabel.isPending}
            onClick={() => labelInputRef.current?.click()}
          >
            {scanLabel.isPending
              ? 'Reading nutrition label…'
              : labelScan
                ? 'Retake nutrition label photo'
                : 'Scan nutrition label'}
          </Button>
          {scanLabel.error && (
            <ErrorNote>
              {scanLabel.error instanceof ApiError
                ? scanLabel.error.message
                : scanLabel.error instanceof Error
                  ? scanLabel.error.message
                  : "Couldn't read that nutrition label."}
            </ErrorNote>
          )}
          {labelScan && (
            <div className="bg-surface border-line space-y-2 rounded-xl border p-3 text-[13px]">
              <p className="text-ink font-medium">
                {labelScan.per100g
                  ? labelScan.basis === 'per_100g'
                    ? 'Filled from per-100 g label — check the numbers before saving.'
                    : `Filled from ${labelScan.servingLabel ?? '1 serving'} (${labelScan.servingGrams} g), scaled to 100 g — check before saving.`
                  : 'Label numbers read, but no serving weight in grams was found.'}
              </p>
              {labelScan.warnings.map((w, i) => (
                <p key={i} className="text-muted text-xs">
                  {w}
                </p>
              ))}
              {!labelScan.per100g && (
                <div className="flex items-end gap-2 pt-1">
                  <div className="flex-1">
                    <Field
                      label="Serving weight"
                      suffix="g"
                      inputMode="decimal"
                      placeholder="e.g. 28"
                      value={manualServingG}
                      onChange={(e) => setManualServingG(e.target.value)}
                    />
                  </div>
                  <Button
                    type="button"
                    disabled={!(num(manualServingG) > 0)}
                    onClick={scalePendingServing}
                  >
                    Convert to 100 g
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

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
          placeholder="Cottage cheese"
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

        <div className="space-y-3">
          <div
            role="group"
            aria-label="Enter nutrition values per"
            className="bg-card grid grid-cols-2 gap-1 rounded-2xl p-1"
          >
            {(
              [
                ['serving', servings[0]?.label ? `Per ${servings[0].label}` : 'Per serving'],
                ['100g', 'Per 100 g'],
              ] as const
            ).map(([mode, label]) => {
              const disabled = mode === '100g' && entryMode === 'serving' && !canSwitchTo100g;
              return (
                <button
                  key={mode}
                  type="button"
                  disabled={disabled}
                  aria-pressed={entryMode === mode}
                  onClick={() => switchEntryMode(mode)}
                  className={`min-h-10 truncate rounded-xl px-3 text-[13px] font-medium disabled:opacity-40 ${
                    entryMode === mode
                      ? 'bg-accent-soft text-accent'
                      : 'text-muted'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {entryMode === 'serving' && (
            <Field
              label={
                copyFromId && existing.data?.gramsUnknown
                  ? 'Weight of 1 serving'
                  : servings[0]?.label
                    ? `Serving weight (${servings[0].label})`
                    : 'Serving weight'
              }
              suffix="g"
              inputMode="decimal"
              placeholder={copyFromId && existing.data?.gramsUnknown ? 'e.g. 215' : 'e.g. 30'}
              autoFocus={Boolean(copyFromId && existing.data?.gramsUnknown)}
              value={basisServingG}
              invalid={basisServingG !== '' && !servingGValid}
              onChange={(e) => {
                const nextG = e.target.value;
                setBasisServingG(nextG);
                if (servings.length > 0) {
                  setServings((prev) =>
                    prev.map((s, idx) => (idx === 0 ? { ...s, grams: nextG } : s)),
                  );
                }
              }}
              hint={
                copyFromId && existing.data?.gramsUnknown
                  ? 'Required to convert this item from servings-only into grams (per 100 g).'
                  : 'From the Nutrition Facts serving size line, e.g. 2 tbsp (30 g).'
              }
            />
          )}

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
        </div>
        {entryMode === 'serving' && !servingGValid ? (
          <p className="text-muted -mt-2 text-xs">
            Enter the weight of 1 serving in grams above to calculate per-100 g values.
          </p>
        ) : entryMode === 'serving' && complete ? (
          <p className="text-faint nums -mt-2 text-xs">
            Per 100 g: {Math.round(parsed.kcal100g)} kcal · {round(parsed.fat100g)} g fat ·{' '}
            {round(parsed.carbs100g)} g carbs
            {net !== null ? ` (net ${round(net)} g)` : ''} · {round(parsed.protein100g)} g
            protein
          </p>
        ) : (
          net !== null && (
            <p className="text-faint nums -mt-2 text-xs">
              Net carbs {round(net)} g per 100 g
            </p>
          )
        )}

        <Disclosure
          key={detailsOpenKey}
          title="More nutrients"
          hint={knownDetails > 0 ? `${knownDetails} filled in` : undefined}
          description={
            entryMode === 'serving'
              ? "Optional, per serving. Leave blank what the label doesn't say: blank means unknown, not zero."
              : "Optional, per 100 g. Leave blank what the label doesn't say: blank means unknown, not zero."
          }
          defaultOpen={
            detailsExpanded ||
            Boolean(
              existing.data &&
                DETAIL_NUTRIENTS.some((d) => existing.data[d.per100g] !== null),
            )
          }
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
            {(parsedDetails.sugarAlcohols100g ?? 0) > 2 && parsedFactor === 0 && (
              <div className="bg-warn/10 border-warn/30 mt-2 space-y-1.5 rounded-xl border p-2.5 text-[12px]">
                <p className="text-ink font-medium">
                  This food has {round(parsedDetails.sugarAlcohols100g ?? 0, 1)} g sugar alcohols per 100 g — set subtraction factor?
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setFactor('1')}
                    className="bg-raised border-line text-ink rounded-full border px-2.5 py-1 text-[11px] font-medium"
                  >
                    Erythritol / Monk fruit (1.0)
                  </button>
                  <button
                    type="button"
                    onClick={() => setFactor('0.5')}
                    className="bg-raised border-line text-ink rounded-full border px-2.5 py-1 text-[11px] font-medium"
                  >
                    Maltitol / Sorbitol (0.5)
                  </button>
                </div>
              </div>
            )}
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
            {barcodes.length > 1 ? 'Barcodes' : 'Barcode'}
          </span>
          {barcodes.length > 0 && (
            <ul className="mb-2 space-y-1.5">
              {barcodes.map((code) => (
                <li
                  key={code}
                  className="border-line flex items-center justify-between gap-3 rounded-xl border px-3 py-1.5"
                >
                  <span className="nums text-ink text-[13px]">{code}</span>
                  <button
                    type="button"
                    onClick={() => setBarcodes((prev) => prev.filter((c) => c !== code))}
                    className="text-muted min-h-11 px-1 text-[13px] underline underline-offset-4"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            <input
              value={typedBarcode}
              onChange={(e) => setTypedBarcode(e.target.value)}
              onFocus={(e) => selectInputContents(e.currentTarget)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const clean = typedBarcode.replace(/[\s-]/g, '');
                  if (/^\d{6,14}$/.test(clean)) {
                    addBarcode(clean);
                    setTypedBarcode('');
                  }
                }
              }}
              inputMode="numeric"
              autoComplete="off"
              placeholder="Type barcode digits…"
              aria-label="Type barcode digits"
              className="bg-surface border-line text-ink placeholder:text-faint nums focus:border-accent min-h-11 min-w-0 flex-1 rounded-xl border px-3 text-[14px] focus:outline-none"
            />
            {typedBarcode.replace(/[\s-]/g, '').length >= 6 && (
              <Button
                type="button"
                variant="ghost"
                disabled={!/^\d{6,14}$/.test(typedBarcode.replace(/[\s-]/g, ''))}
                onClick={() => {
                  addBarcode(typedBarcode);
                  setTypedBarcode('');
                }}
              >
                Add
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              onClick={() => setScanningBarcode(true)}
            >
              Scan
            </Button>
          </div>
          <span className="text-faint mt-1 block text-xs">
            Optional. Attach one or more pack sizes or regional codes so scanning any of
            them finds this food.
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
                  onFocus={(e) => selectInputContents(e.currentTarget)}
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
                  onFocus={(e) => selectInputContents(e.currentTarget)}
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
            addBarcode(code);
          }}
        />
      )}
    </>
  );
}
