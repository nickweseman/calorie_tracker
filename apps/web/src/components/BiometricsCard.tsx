import {
  cmToIn,
  computeCaliperBodyFat,
  inToCm,
  type CaliperMethod,
  type WeightEntryResponse,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api, ApiError } from '../lib/api.ts';
import { keys, useProfile } from '../lib/queries.ts';
import { useToday } from '../lib/useToday.ts';
import { Button, Card, ErrorNote, Field } from './ui.tsx';

function ageFromBirthDate(birthDate: string | null | undefined, onDate: string): number {
  if (!birthDate) return 35;
  const [by, bm, bd] = birthDate.split('-').map(Number) as [number, number, number];
  const [oy, om, od] = onDate.split('-').map(Number) as [number, number, number];
  let age = oy - by;
  if (om < bm || (om === bm && od < bd)) age -= 1;
  return Math.max(18, Math.min(90, age));
}

function shortDateLabel(date: string): string {
  const [, m, d] = date.split('-').map(Number) as [number, number, number];
  return `${m}/${d}`;
}

/**
 * App-only waist circumference (inches, stored cm) and caliper skinfolds
 * (raw mm per site + computed BF% via Jackson-Pollock / Siri).
 * Never exported to or imported from Apple Health.
 * Caliper BF% and scale BIA BF% are charted as separate series and never averaged.
 */
export function BiometricsCard({
  from,
  to,
  weights,
}: {
  from: string;
  to: string;
  weights: WeightEntryResponse[];
}) {
  const qc = useQueryClient();
  const today = useToday();
  const profile = useProfile();

  const list = useQuery({
    queryKey: keys.biometrics(from, to),
    queryFn: () => api.biometrics(from, to),
  });

  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(today);
  const [waistIn, setWaistIn] = useState('');
  const [method, setMethod] = useState<CaliperMethod>('jp3_men');
  const [supraMm, setSupraMm] = useState('');
  const [chestMm, setChestMm] = useState('');
  const [abdomenMm, setAbdomenMm] = useState('');
  const [thighMm, setThighMm] = useState('');
  const [note, setNote] = useState('');

  const age = ageFromBirthDate(profile.data?.birthDate, date);

  const previewBf = useMemo(() => {
    const parsePos = (s: string) => {
      const n = Number(s);
      return s.trim() !== '' && Number.isFinite(n) && n > 0 ? n : null;
    };
    return computeCaliperBodyFat({
      method,
      ageYears: age,
      suprailiacMm: parsePos(supraMm),
      chestMm: parsePos(chestMm),
      abdomenMm: parsePos(abdomenMm),
      thighMm: parsePos(thighMm),
    });
  }, [method, age, supraMm, chestMm, abdomenMm, thighMm]);

  const waistNum = waistIn.trim() === '' ? null : Number(waistIn);
  const waistValid =
    waistNum === null || (Number.isFinite(waistNum) && waistNum >= 15 && waistNum <= 95);
  const canSave = waistValid && (waistNum !== null || previewBf !== null);

  const save = useMutation({
    mutationFn: () => {
      const parsePos = (s: string) => {
        const n = Number(s);
        return s.trim() !== '' && Number.isFinite(n) && n > 0 ? n : null;
      };
      const hasCaliper = previewBf !== null;
      return api.upsertBiometric({
        measuredOn: date,
        waistCm: waistNum !== null ? inToCm(waistNum) : undefined,
        ...(hasCaliper
          ? {
              caliperMethod: method,
              caliperSuprailiacMm: method === 'suprailiac_1' ? parsePos(supraMm) : null,
              caliperChestMm: method === 'jp3_men' ? parsePos(chestMm) : null,
              caliperAbdomenMm: method === 'jp3_men' ? parsePos(abdomenMm) : null,
              caliperThighMm: method === 'jp3_men' ? parsePos(thighMm) : null,
            }
          : {}),
        note: note.trim() || null,
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['biometrics'] });
      setWaistIn('');
      setSupraMm('');
      setChestMm('');
      setAbdomenMm('');
      setThighMm('');
      setNote('');
      setOpen(false);
    },
  });

  const del = useMutation({
    mutationFn: (d: string) => api.deleteBiometric(d),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['biometrics'] }),
  });

  const entries = list.data ?? [];
  const waistSeries = useMemo(
    () =>
      entries
        .filter((e) => e.waistCm !== null)
        .map((e) => ({
          date: e.measuredOn,
          label: shortDateLabel(e.measuredOn),
          waistIn: cmToIn(e.waistCm!),
        })),
    [entries],
  );

  // Separate series for Caliper BF% and Scale BIA BF% — NEVER averaged together.
  const bfSeries = useMemo(() => {
    const byDate = new Map<
      string,
      { date: string; label: string; caliperBf?: number; scaleBf?: number }
    >();
    for (const e of entries) {
      if (e.caliperBodyFatPct !== null) {
        byDate.set(e.measuredOn, {
          date: e.measuredOn,
          label: shortDateLabel(e.measuredOn),
          caliperBf: e.caliperBodyFatPct,
        });
      }
    }
    for (const w of weights) {
      if (w.bodyFatPct !== null) {
        const cur = byDate.get(w.measuredOn) ?? {
          date: w.measuredOn,
          label: shortDateLabel(w.measuredOn),
        };
        cur.scaleBf = w.bodyFatPct;
        byDate.set(w.measuredOn, cur);
      }
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }, [entries, weights]);

  const latestWaist = waistSeries.at(-1) ?? null;
  const latestCaliper = [...entries].reverse().find((e) => e.caliperBodyFatPct !== null) ?? null;
  const latestScaleBf = [...weights].reverse().find((w) => w.bodyFatPct !== null) ?? null;

  return (
    <Card>
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h2 className="text-ink text-[15px] font-semibold">Waist &amp; calipers</h2>
          <p className="text-faint text-[11px]">
            App-only · never synced to Apple Health
          </p>
        </div>
        <Button
          type="button"
          variant={open ? 'ghost' : 'primary'}
          className="!min-h-9 !px-3 !text-xs"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? 'Cancel' : '+ Log'}
        </Button>
      </div>

      {/* Latest summary strip */}
      <dl className="figure mb-3 grid grid-cols-3 gap-2 text-center">
        <div className="bg-surface rounded-xl py-2">
          <dt className="text-faint text-[10px]">Waist</dt>
          <dd className="text-ink text-[14px] font-semibold">
            {latestWaist ? `${latestWaist.waistIn}"` : '—'}
          </dd>
        </div>
        <div className="bg-surface rounded-xl py-2">
          <dt className="text-faint text-[10px]">Caliper BF%</dt>
          <dd className="text-ink text-[14px] font-semibold">
            {latestCaliper?.caliperBodyFatPct != null
              ? `${latestCaliper.caliperBodyFatPct}%`
              : '—'}
          </dd>
        </div>
        <div className="bg-surface rounded-xl py-2">
          <dt className="text-faint text-[10px]">Scale BIA BF%</dt>
          <dd className="text-muted text-[14px] font-semibold">
            {latestScaleBf?.bodyFatPct != null ? `${latestScaleBf.bodyFatPct}%` : '—'}
          </dd>
        </div>
      </dl>

      {open && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (canSave && !save.isPending) save.mutate();
          }}
          className="bg-surface border-line mb-4 space-y-3 rounded-xl border p-3"
        >
          {save.error && (
            <ErrorNote>
              {save.error instanceof ApiError
                ? save.error.message
                : "Couldn't save measurement."}
            </ErrorNote>
          )}

          <div className="space-y-3">
            <Field
              label="Date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            <Field
              label="Waist (inches)"
              type="number"
              inputMode="decimal"
              step="0.1"
              value={waistIn}
              onChange={(e) => setWaistIn(e.target.value)}
              placeholder="e.g. 34.5"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted text-xs font-medium">Caliper skinfolds (mm)</span>
              <div className="bg-card border-line inline-flex rounded-full border p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setMethod('jp3_men')}
                  className={`rounded-full px-2.5 py-1 font-medium ${
                    method === 'jp3_men' ? 'bg-accent text-surface' : 'text-muted'
                  }`}
                >
                  JP 3-site
                </button>
                <button
                  type="button"
                  onClick={() => setMethod('suprailiac_1')}
                  className={`rounded-full px-2.5 py-1 font-medium ${
                    method === 'suprailiac_1' ? 'bg-accent text-surface' : 'text-muted'
                  }`}
                >
                  1-site
                </button>
              </div>
            </div>

            {method === 'jp3_men' ? (
              <div className="grid grid-cols-3 gap-2 [&>*]:min-w-0">
                <Field
                  label="Chest (mm)"
                  type="number"
                  inputMode="decimal"
                  step="0.5"
                  value={chestMm}
                  onChange={(e) => setChestMm(e.target.value)}
                  placeholder="mm"
                />
                <Field
                  label="Abdomen (mm)"
                  type="number"
                  inputMode="decimal"
                  step="0.5"
                  value={abdomenMm}
                  onChange={(e) => setAbdomenMm(e.target.value)}
                  placeholder="mm"
                />
                <Field
                  label="Thigh (mm)"
                  type="number"
                  inputMode="decimal"
                  step="0.5"
                  value={thighMm}
                  onChange={(e) => setThighMm(e.target.value)}
                  placeholder="mm"
                />
              </div>
            ) : (
              <Field
                label="Suprailiac (mm)"
                type="number"
                inputMode="decimal"
                step="0.5"
                value={supraMm}
                onChange={(e) => setSupraMm(e.target.value)}
                placeholder="e.g. 14"
              />
            )}

            {previewBf !== null && (
              <p className="figure text-xs text-emerald-700 dark:text-emerald-300">
                Computed caliper BF%: <strong>{previewBf}%</strong> (age {age}, raw mm saved)
              </p>
            )}
          </div>

          <Field
            label="Note (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Morning, fasted, etc."
            autoSelect={false}
          />

          <Button type="submit" className="w-full" disabled={!canSave || save.isPending}>
            {save.isPending ? 'Saving…' : 'Save measurement'}
          </Button>
        </form>
      )}

      {waistSeries.length >= 2 && (
        <div className="mb-3">
          <p className="text-muted mb-1 text-[11px] font-medium">Waist (in)</p>
          <div className="h-36 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={waistSeries} margin={{ top: 6, right: 8, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--color-line)" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--color-faint)' }} />
                <YAxis
                  domain={['dataMin - 0.5', 'dataMax + 0.5']}
                  tick={{ fontSize: 10, fill: 'var(--color-faint)' }}
                />
                <Tooltip
                  formatter={(v) => [`${v}"`, 'Waist']}
                  contentStyle={{
                    background: 'var(--color-card)',
                    border: '1px solid var(--color-line)',
                    borderRadius: 10,
                    fontSize: 12,
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="waistIn"
                  stroke="#0ea5e9"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                  connectNulls
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {bfSeries.length >= 2 && (
        <div className="mb-3">
          <div className="mb-1 flex items-center justify-between">
            <p className="text-muted text-[11px] font-medium">
              Body fat % (separate series, never averaged)
            </p>
            <div className="flex items-center gap-2 text-[10px]">
              <span className="text-emerald-600 dark:text-emerald-400">● Caliper</span>
              <span className="text-violet-500">● Scale BIA</span>
            </div>
          </div>
          <div className="h-36 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={bfSeries} margin={{ top: 6, right: 8, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--color-line)" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--color-faint)' }} />
                <YAxis
                  domain={['auto', 'auto']}
                  tick={{ fontSize: 10, fill: 'var(--color-faint)' }}
                />
                <Tooltip
                  formatter={(v, name) => [
                    `${v}%`,
                    name === 'caliperBf' ? 'Caliper BF%' : 'Scale BIA BF%',
                  ]}
                  contentStyle={{
                    background: 'var(--color-card)',
                    border: '1px solid var(--color-line)',
                    borderRadius: 10,
                    fontSize: 12,
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="caliperBf"
                  stroke="#10b981"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                  connectNulls
                />
                <Line
                  type="monotone"
                  dataKey="scaleBf"
                  stroke="#8b5cf6"
                  strokeWidth={2}
                  strokeDasharray="4 3"
                  dot={{ r: 2.5 }}
                  connectNulls
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {entries.length > 0 && (
        <ul className="divide-line border-line divide-y border-t pt-1 text-xs">
          {[...entries]
            .reverse()
            .slice(0, 5)
            .map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <span className="figure text-ink font-medium">{e.measuredOn}</span>
                  <span className="figure text-muted ml-2">
                    {e.waistCm !== null ? `Waist ${cmToIn(e.waistCm)}"` : ''}
                    {e.waistCm !== null && e.caliperBodyFatPct !== null ? ' · ' : ''}
                    {e.caliperBodyFatPct !== null
                      ? `Caliper ${e.caliperBodyFatPct}%`
                      : ''}
                  </span>
                  {e.caliperMethod === 'jp3_men' && (
                    <span className="figure text-faint block text-[10px]">
                      Chest {e.caliperChestMm} / Abd {e.caliperAbdomenMm} / Thigh{' '}
                      {e.caliperThighMm} mm
                    </span>
                  )}
                  {e.caliperMethod === 'suprailiac_1' && (
                    <span className="figure text-faint block text-[10px]">
                      Suprailiac {e.caliperSuprailiacMm} mm
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => del.mutate(e.measuredOn)}
                  className="text-faint active:text-danger shrink-0 px-2 py-1 text-[11px]"
                >
                  Remove
                </button>
              </li>
            ))}
        </ul>
      )}
    </Card>
  );
}
