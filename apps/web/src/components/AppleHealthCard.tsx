import type { HealthExportResponse, HistoryImportResponse } from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, ApiError } from '../lib/api.ts';
import { keys } from '../lib/queries.ts';
import { Button, Disclosure, ErrorNote } from './ui.tsx';

/**
 * Filter a potentially huge Apple Health `export.xml` (often 100+ MB) down to
 * only the weight / body-fat / BMI `<Record ...>` elements in the browser so
 * the upload stays tiny and fast.
 */
function filterAppleHealthXml(raw: string): string {
  if (!raw.includes('<Record')) return raw;
  const matches = raw.match(
    /<Record\b[^>]*type="HKQuantityTypeIdentifier(?:BodyMass|BodyFatPercentage|BodyMassIndex)"[^>]*\/?>/g,
  );
  if (!matches || matches.length === 0) return raw.slice(0, 2000);
  return `<HealthData>\n${matches.join('\n')}\n</HealthData>`;
}

function formatSyncTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

const EXPORT_FIELD_MAP = [
  ['kcal', 'Dietary Energy', 'kcal'],
  ['fatG', 'Total Fat', 'g'],
  ['carbsG', 'Carbohydrates', 'g'],
  ['fiberG', 'Fiber', 'g'],
  ['proteinG', 'Protein', 'g'],
  ['sodiumMg', 'Sodium', 'mg'],
  ['cholesterolMg', 'Cholesterol', 'mg'],
  ['sugarsG', 'Dietary Sugar', 'g'],
] as const;

export function AppleHealthCard() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [generatedKey, setGeneratedKey] = useState<string | null>(null);
  const [exportPreview, setExportPreview] = useState<HealthExportResponse | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [showExportGuide, setShowExportGuide] = useState(false);
  const [showImportGuide, setShowImportGuide] = useState(false);
  const [pendingFile, setPendingFile] = useState<{
    name: string;
    content: string;
  } | null>(null);
  const [preview, setPreview] = useState<HistoryImportResponse | null>(null);
  const [doneResult, setDoneResult] = useState<HistoryImportResponse | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const syncStatus = useQuery({
    queryKey: keys.healthSyncStatus,
    queryFn: api.healthSyncStatus,
  });

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://body.nickweseman.com';
  const exportUrl = `${origin}/v1/health/export`;
  const importUrl = `${origin}/v1/health/import`;

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied((cur) => (cur === label ? null : cur)), 2000);
    } catch {
      // Ignore clipboard permission errors.
    }
  };

  const createKeyMut = useMutation({
    mutationFn: async () => {
      const { secret } = await api.tokenSuggestion();
      const created = await api.createToken('Apple Health Shortcut', secret);
      return created.secret;
    },
    onSuccess: (secret) => {
      setGeneratedKey(secret);
      void qc.invalidateQueries({ queryKey: keys.healthSyncStatus });
      void qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });

  const previewExportMut = useMutation({
    mutationFn: () => api.healthExport(),
    onSuccess: (data) => {
      setExportPreview(data);
      setTestResult(
        `Connection OK · ${data.days.length} day ready (${Math.round(data.days[0]?.nutrition?.kcal ?? 0)} kcal eaten today)`,
      );
    },
  });

  const dryRunMut = useMutation({
    mutationFn: (content: string) =>
      api.importWeightHistory({ format: 'auto', content, dryRun: true }),
    onSuccess: (res) => {
      setPreview(res);
      setDoneResult(null);
    },
  });

  const commitMut = useMutation({
    mutationFn: (content: string) =>
      api.importWeightHistory({ format: 'auto', content, dryRun: false }),
    onSuccess: (res) => {
      setDoneResult(res);
      setPreview(null);
      setPendingFile(null);
      void qc.invalidateQueries({ queryKey: ['weights'] });
      void qc.invalidateQueries({ queryKey: keys.healthSyncStatus });
    },
  });

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setFileError(null);
    setDoneResult(null);
    setPreview(null);
    try {
      const looksXml = file.name.toLowerCase().endsWith('.xml');
      let content: string;
      if (looksXml && typeof file.stream === 'function') {
        // Stream potentially 100+ MB Apple Health export.xml chunk-by-chunk so
        // phone memory never spikes (Phase 14 WS8).
        const reader = file.stream().getReader();
        const decoder = new TextDecoder('utf-8');
        let leftover = '';
        const kept: string[] = [];
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const chunk = leftover + decoder.decode(value, { stream: true });
          const lines = chunk.split(/\r?\n/);
          leftover = lines.pop() ?? '';
          for (const line of lines) {
            if (
              line.includes('HKQuantityTypeIdentifierBodyMass') ||
              line.includes('HKQuantityTypeIdentifierBodyFatPercentage') ||
              line.includes('HKQuantityTypeIdentifierBodyMassIndex')
            ) {
              kept.push(line);
            }
          }
        }
        if (
          leftover &&
          (leftover.includes('HKQuantityTypeIdentifierBodyMass') ||
            leftover.includes('HKQuantityTypeIdentifierBodyFatPercentage') ||
            leftover.includes('HKQuantityTypeIdentifierBodyMassIndex'))
        ) {
          kept.push(leftover);
        }
        content = `<HealthData>\n${kept.join('\n')}\n</HealthData>`;
      } else {
        const raw = await file.text();
        const isXml = raw.trimStart().startsWith('<');
        content = isXml ? filterAppleHealthXml(raw) : raw;
      }
      setPendingFile({ name: file.name, content });
      dryRunMut.mutate(content);
    } catch {
      setFileError('Could not read that file.');
    }
  };

  const errorMessage =
    fileError ??
    (createKeyMut.error instanceof ApiError ? createKeyMut.error.message : null) ??
    (previewExportMut.error instanceof ApiError ? previewExportMut.error.message : null) ??
    (dryRunMut.error instanceof ApiError ? dryRunMut.error.message : null) ??
    (commitMut.error instanceof ApiError ? commitMut.error.message : null);

  return (
    <Disclosure
      title="Apple Health & history import"
      hint="Shortcuts guide + VeSync"
      description="Two-way iOS Shortcuts setup guide, live sync status, and VeSync / Apple Health weight history import."
    >
      <div className="space-y-5">
        {errorMessage && <ErrorNote>{errorMessage}</ErrorNote>}

        {/* Live sync status strip */}
        <div className="bg-surface border-line space-y-2 rounded-xl border p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink font-semibold">Sync status</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                syncStatus.data?.hasApiToken
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
              }`}
            >
              {syncStatus.data?.hasApiToken ? 'API key ready' : 'No API key yet'}
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
            <dt className="text-muted">Last export (Shortcut)</dt>
            <dd className="figure text-ink text-right">
              {formatSyncTime(syncStatus.data?.lastExportAt)}
            </dd>
            <dt className="text-muted">Last activity import</dt>
            <dd className="figure text-ink text-right">
              {formatSyncTime(syncStatus.data?.lastMetricSyncAt)}
            </dd>
            <dt className="text-muted">Last weight import</dt>
            <dd className="figure text-ink text-right">
              {formatSyncTime(syncStatus.data?.lastWeightImportAt)}
            </dd>
            <dt className="text-muted">Activity samples (30d)</dt>
            <dd className="figure text-ink text-right">
              {syncStatus.data?.metricCount30d ?? 0}
            </dd>
          </dl>
          <p className="text-faint text-[10px]">
            Last export updates only when the iOS Shortcut calls{' '}
            <code>/v1/health/export</code> (not when you tap Test below).
          </p>
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            disabled={previewExportMut.isPending}
            onClick={() => previewExportMut.mutate()}
          >
            {previewExportMut.isPending ? 'Testing…' : 'Test connection & preview export'}
          </Button>
          {testResult && (
            <p className="text-[11px] text-emerald-700 dark:text-emerald-300">{testResult}</p>
          )}
          {exportPreview && (
            <pre className="bg-card border-line text-ink max-h-44 overflow-auto rounded-lg border p-2 font-mono text-[10px] leading-relaxed">
              {JSON.stringify(exportPreview, null, 2)}
            </pre>
          )}
        </div>

        {/* Write-each-day-once rule (explicitly visible, not buried) */}
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs leading-relaxed">
          <p className="font-semibold text-amber-800 dark:text-amber-200">
            Important: write each day once
          </p>
          <p className="text-muted mt-1 text-[11px]">
            iOS Shortcuts can log Health samples, but cannot edit or delete them. Run{' '}
            <strong className="text-ink">Body Tracker → Apple Health</strong> once each morning
            for <em>yesterday&apos;s</em> finalized totals so Apple Health never double-counts.
            If you edit an older day after export, Apple Health keeps the earlier total
            (accepted limit).
          </p>
        </div>

        {/* Step 0: API key setup (copyable right here, with explicit cannot-retrieve-later note) */}
        <div className="bg-surface-2 space-y-2 rounded-xl p-3 text-xs">
          <p className="text-ink font-semibold">0. API key (X-API-Key header)</p>
          <p className="text-muted text-[11px] leading-relaxed">
            Secret phrases are stored hashed —{' '}
            <strong className="text-ink">
              copy it when you create it; it can&apos;t be shown again
            </strong>
            . Generate a dedicated phrase right here, or create one manually under{' '}
            <strong className="text-ink">
              Settings → Agent access → Secret phrases → Create phrase
            </strong>{' '}
            (name it <em>Apple Health Shortcut</em>).
          </p>
          {generatedKey ? (
            <div className="bg-surface border-line space-y-1.5 rounded-lg border p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                  New key created — copy now
                </span>
                <button
                  type="button"
                  onClick={() => void copyText('apikey', generatedKey)}
                  className="text-accent text-xs font-medium underline underline-offset-2"
                >
                  {copied === 'apikey' ? 'Copied' : 'Copy API key'}
                </button>
              </div>
              <p className="text-ink break-all font-mono text-[11px] select-all">
                {generatedKey}
              </p>
            </div>
          ) : (
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              disabled={createKeyMut.isPending}
              onClick={() => createKeyMut.mutate()}
            >
              {createKeyMut.isPending
                ? 'Generating…'
                : 'Generate new Apple Health API key'}
            </Button>
          )}
        </div>

        {/* Step-by-step iOS Shortcuts build checklist */}
        <div className="space-y-3">
          <p className="text-ink text-xs font-semibold uppercase tracking-wide">
            iOS Shortcuts setup checklist
          </p>
          <p className="text-muted text-xs leading-relaxed">
            Use the pre-filled URLs below with header{' '}
            <code className="bg-surface-2 rounded px-1 py-0.5 text-[11px]">X-API-Key</code>.
            Waist &amp; caliper biometrics stay app-only and are never synced.
          </p>

          {/* Shortcut 1 */}
          <div className="bg-surface-2 space-y-2 rounded-xl p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink font-medium">
                1. Body Tracker → Apple Health (GET)
              </span>
              <button
                type="button"
                onClick={() => void copyText('export', exportUrl)}
                className="text-accent text-xs font-medium underline underline-offset-2"
              >
                {copied === 'export' ? 'Copied' : 'Copy URL'}
              </button>
            </div>
            <p className="text-muted break-all font-mono text-[11px]">{exportUrl}</p>
            <button
              type="button"
              onClick={() => setShowExportGuide((v) => !v)}
              className="text-accent text-[11px] font-medium underline underline-offset-2"
            >
              {showExportGuide ? 'Hide action-by-action steps' : 'Show action-by-action steps'}
            </button>
            {showExportGuide && (
              <div className="space-y-3 text-[11px] leading-relaxed">
                <ol className="text-muted list-decimal space-y-1.5 pl-4">
                  <li>
                    <strong className="text-ink">Adjust Date:</strong> Subtract{' '}
                    <code>1 day</code> from <em>Current Date</em> →{' '}
                    <strong className="text-ink">Format Date</strong> (Date Format: Custom{' '}
                    <code>yyyy-MM-dd</code>) → <strong className="text-ink">Set Variable</strong>{' '}
                    <code>Yesterday</code>.
                  </li>
                  <li>
                    <strong className="text-ink">Text:</strong>{' '}
                    <code>[Yesterday] 23:55</code> →{' '}
                    <strong className="text-ink">Get Dates from Input</strong> →{' '}
                    <strong className="text-ink">Set Variable</strong> <code>SampleTime</code>{' '}
                    (11:55 PM on yesterday&apos;s date).
                  </li>
                  <li>
                    <strong className="text-ink">Get Contents of URL:</strong>{' '}
                    <code>{exportUrl}?date=[Yesterday]</code>, Method <code>GET</code>, Header{' '}
                    <code>X-API-Key: &lt;your API key&gt;</code>.
                  </li>
                  <li>
                    <strong className="text-ink">Get Dictionary from Input</strong> →{' '}
                    <strong className="text-ink">Get Dictionary Value</strong> for key{' '}
                    <code>days</code> → <strong className="text-ink">Get Item from List</strong>{' '}
                    (First Item) → <strong className="text-ink">Set Variable</strong>{' '}
                    <code>Day</code>.
                  </li>
                  <li>
                    <strong className="text-ink">Get Dictionary Value</strong> for{' '}
                    <code>nutrition</code> in <code>Day</code> →{' '}
                    <strong className="text-ink">Set Variable</strong> <code>Nutr</code>. For
                    each field below, add an <strong>If</strong> (<em>has any value</em>) →{' '}
                    <strong className="text-ink">Log Health Sample</strong> with{' '}
                    <em>Date = SampleTime</em>:
                  </li>
                </ol>

                <div className="bg-surface border-line overflow-hidden rounded-lg border">
                  <table className="w-full text-left text-[10px]">
                    <thead className="bg-surface-2 text-muted">
                      <tr>
                        <th className="px-2 py-1 font-medium">JSON key (Nutr)</th>
                        <th className="px-2 py-1 font-medium">Apple Health Type</th>
                        <th className="px-2 py-1 text-right font-medium">Unit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-line text-ink divide-y">
                      {EXPORT_FIELD_MAP.map(([field, type, unit]) => (
                        <tr key={field}>
                          <td className="px-2 py-1 font-mono">{field}</td>
                          <td className="px-2 py-1">{type}</td>
                          <td className="px-2 py-1 text-right font-mono">{unit}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <ol start={6} className="text-muted list-decimal space-y-1.5 pl-4">
                  <li>
                    <strong className="text-ink">Weight (optional):</strong> Get Dictionary
                    Value <code>weight</code> in <code>Day</code> → If <em>has any value</em>:
                    get <code>weightLb</code> and <code>measuredAt</code> →{' '}
                    <strong className="text-ink">Get Dates from Input</strong> on{' '}
                    <code>measuredAt</code> (or fall back to <code>[Yesterday] 07:00</code> if
                    empty) → <strong className="text-ink">Log Health Sample</strong> (Type:{' '}
                    <strong>Weight</strong>, Value: <code>weightLb</code>, Unit:{' '}
                    <code>lb</code>, Date: that parsed timestamp). Body Tracker omits
                    Apple-Health-originated weights so there is no loop.
                  </li>
                  <li>
                    <strong className="text-ink">Automation trigger:</strong> Time of Day{' '}
                    <code>6:30 AM</code> daily, <em>Run Immediately</em>,{' '}
                    <em>Notify When Run: Off</em>.
                  </li>
                </ol>
              </div>
            )}
          </div>

          {/* Shortcut 2 */}
          <div className="bg-surface-2 space-y-2 rounded-xl p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink font-medium">
                2. Apple Health → Body Tracker (POST)
              </span>
              <button
                type="button"
                onClick={() => void copyText('import', importUrl)}
                className="text-accent text-xs font-medium underline underline-offset-2"
              >
                {copied === 'import' ? 'Copied' : 'Copy URL'}
              </button>
            </div>
            <p className="text-muted break-all font-mono text-[11px]">{importUrl}</p>
            <button
              type="button"
              onClick={() => setShowImportGuide((v) => !v)}
              className="text-accent text-[11px] font-medium underline underline-offset-2"
            >
              {showImportGuide ? 'Hide action-by-action steps' : 'Show action-by-action steps'}
            </button>
            {showImportGuide && (
              <ol className="text-muted list-decimal space-y-2 pl-4 text-[11px] leading-relaxed">
                <li>
                  <strong className="text-ink">Initialize two empty lists:</strong> Add{' '}
                  <strong>Nothing</strong> → <strong>Set Variable</strong>{' '}
                  <code>MetricItems</code>; add <strong>Nothing</strong> →{' '}
                  <strong>Set Variable</strong> <code>WeightItems</code>. (Re-sending the last
                  3 days makes missed runs self-healing; server dedupes repeats and keeps
                  Bluetooth scale weigh-ins on conflicts.)
                </li>
                <li>
                  <strong className="text-ink">Steps (grouped by day):</strong>{' '}
                  <strong>Find Health Samples</strong> (Type: <em>Steps</em>, Filter:{' '}
                  <em>Start Date is in the last 3 days</em>, <strong>Group by: Day</strong>) →{' '}
                  <strong>Repeat with Each</strong> → <strong>Format Date</strong> on{' '}
                  <em>Repeat Item → Start Date</em> as <code>yyyy-MM-dd</code> →{' '}
                  <strong>Text</strong>:{' '}
                  <code className="break-all">
                    {`{"type":"steps","date":"[Formatted Date]","value":[Repeat Item Value],"unit":"count","sourceName":"[Repeat Item Source]"}`}
                  </code>{' '}
                  → <strong>Add to Variable</strong> <code>MetricItems</code>.
                </li>
                <li>
                  <strong className="text-ink">Active Energy (grouped by day):</strong>{' '}
                  <strong>Find Health Samples</strong> (Type: <em>Active Energy</em>, Unit:{' '}
                  <code>kcal</code>, Filter: <em>Start Date is in the last 3 days</em>,{' '}
                  <strong>Group by: Day</strong>) → <strong>Repeat with Each</strong> →{' '}
                  <strong>Format Date</strong> (<code>yyyy-MM-dd</code>) →{' '}
                  <strong>Text</strong>:{' '}
                  <code className="break-all">
                    {`{"type":"active_kcal","date":"[Formatted Date]","value":[Repeat Item Value],"unit":"kcal","sourceName":"[Repeat Item Source]"}`}
                  </code>{' '}
                  → <strong>Add to Variable</strong> <code>MetricItems</code>.
                </li>
                <li>
                  <strong className="text-ink">
                    Sleep (total Asleep minutes, attributed to wake-up morning date):
                  </strong>{' '}
                  Add a <strong>List</strong> of <code>0</code>, <code>1</code>, <code>2</code>{' '}
                  → <strong>Repeat with Each</strong> (days ago):{' '}
                  <strong>Adjust Date</strong> (Subtract <em>Repeat Item</em> days from Current
                  Date) → <strong>Format Date</strong> (<code>yyyy-MM-dd</code>) as{' '}
                  <code>WakeDate</code> → <strong>Find Health Samples</strong> (Type:{' '}
                  <em>Sleep</em>, Filter: <em>Start Date is in the last 4 days</em> AND{' '}
                  <em>Value is Asleep</em> — excludes In Bed &amp; Awake) →{' '}
                  <strong>Repeat with Each</strong> sample: format <em>End Date</em> as{' '}
                  <code>yyyy-MM-dd</code>; <strong>If</strong> it equals <code>WakeDate</code>,
                  run <strong>Get Time Between Dates</strong> (<em>Start Date</em> to{' '}
                  <em>End Date</em> in <strong>Minutes</strong>) and add to a temporary list{' '}
                  <code>NightMins</code>. After the inner loop, run{' '}
                  <strong>Calculate Statistics → Sum</strong> on <code>NightMins</code>;{' '}
                  <strong>If</strong> Sum &gt; 0, add <strong>Text</strong>:{' '}
                  <code className="break-all">
                    {`{"type":"sleep_min","date":"[WakeDate]","value":[Sum],"unit":"min","sourceName":"Apple Health"}`}
                  </code>{' '}
                  to <code>MetricItems</code>, then clear <code>NightMins</code> with{' '}
                  <strong>Nothing</strong>.
                </li>
                <li>
                  <strong className="text-ink">
                    Resting Heart Rate (latest reading per day):
                  </strong>{' '}
                  <strong>Find Health Samples</strong> (Type: <em>Resting Heart Rate</em>, Unit:{' '}
                  <code>count/min</code>, Filter: <em>Start Date is in the last 3 days</em>,{' '}
                  <strong>Sort by Start Date: Oldest First</strong> — so if a day has more than
                  one sample, the latest one wins on upsert) → <strong>Repeat with Each</strong>{' '}
                  → format <em>Start Date</em> as <code>yyyy-MM-dd</code> →{' '}
                  <strong>Text</strong>:{' '}
                  <code className="break-all">
                    {`{"type":"resting_hr","date":"[Formatted Date]","value":[Repeat Item Value],"unit":"bpm","sourceName":"[Repeat Item Source]"}`}
                  </code>{' '}
                  → <strong>Add to Variable</strong> <code>MetricItems</code>.
                </li>
                <li>
                  <strong className="text-ink">Workouts (one entry per workout):</strong>{' '}
                  <strong>Find Health Samples</strong> (Type: <em>Workouts</em>, Filter:{' '}
                  <em>Start Date is in the last 3 days</em>) → <strong>Repeat with Each</strong>{' '}
                  → format <em>Start Date</em> as <code>yyyy-MM-dd</code> (<code>WDate</code>)
                  and as <strong>ISO 8601</strong> (<code>WISO</code>) →{' '}
                  <strong>Text</strong>:{' '}
                  <code className="break-all">
                    {`{"type":"workout","date":"[WDate]","measuredAt":"[WISO]","value":[Duration in min],"unit":"min","externalId":"workout-[WISO]","sourceName":"[Source]","metadata":{"workoutType":"[Name]","kcal":[Calories]}}`}
                  </code>{' '}
                  → <strong>Add to Variable</strong> <code>MetricItems</code>.
                </li>
                <li>
                  <strong className="text-ink">Weight (optional fallback):</strong>{' '}
                  <strong>Find Health Samples</strong> (Type: <em>Weight</em>, Unit:{' '}
                  <code>lb</code>, Filter: <em>Start Date is in the last 3 days</em>,{' '}
                  <strong>Sort by Start Date: Oldest First</strong>) →{' '}
                  <strong>Repeat with Each</strong> → format <em>Start Date</em> as{' '}
                  <code>yyyy-MM-dd</code> (<code>WtDate</code>) and <strong>ISO 8601</strong> (
                  <code>WtISO</code>) → <strong>Text</strong>:{' '}
                  <code className="break-all">
                    {`{"measuredOn":"[WtDate]","measuredAt":"[WtISO]","weightLb":[Repeat Item Value],"sourceName":"[Repeat Item Source]"}`}
                  </code>{' '}
                  → <strong>Add to Variable</strong> <code>WeightItems</code>.
                </li>
                <li>
                  <strong className="text-ink">Assemble &amp; POST JSON:</strong>{' '}
                  <strong>Combine Text</strong> on <code>MetricItems</code> with Separator:
                  Custom <code>,</code> → <code>MetricsJSON</code>;{' '}
                  <strong>Combine Text</strong> on <code>WeightItems</code> with Separator:
                  Custom <code>,</code> → <code>WeightsJSON</code>; add a <strong>Text</strong>{' '}
                  action:{' '}
                  <code className="break-all">
                    {`{"metrics":[[MetricsJSON]],"weights":[[WeightsJSON]]}`}
                  </code>
                  ; pass it into <strong>Get Contents of URL</strong> ({' '}
                  <code>{importUrl}</code>, Method <code>POST</code>, Headers{' '}
                  <code>X-API-Key: &lt;your API key&gt;</code> and{' '}
                  <code>Content-Type: application/json</code>, Request Body:{' '}
                  <strong>File</strong> → that Text action).
                </li>
                <li>
                  <strong className="text-ink">Automation triggers:</strong> Time of Day{' '}
                  <code>6:35 AM</code> (overnight sleep + yesterday&apos;s totals) and{' '}
                  <code>9:00 PM</code> (today&apos;s activity), <em>Run Immediately</em>,{' '}
                  <em>Notify When Run: Off</em>. Synced activity appears on Trends for context
                  only and never alters targets.
                </li>
              </ol>
            )}
          </div>
        </div>

        {/* One-time history import */}
        <div className="border-line space-y-3 border-t pt-4">
          <p className="text-ink text-xs font-semibold uppercase tracking-wide">
            Import weight history (VeSync / Apple Health)
          </p>
          <p className="text-muted text-xs leading-relaxed">
            Import pre-Body-Tracker weigh-ins from a{' '}
            <span className="text-ink font-medium">VeSync CSV</span> (VeSync app → History →
            Download Data) or an{' '}
            <span className="text-ink font-medium">Apple Health export.xml</span>. Large Apple
            Health XML files are filtered locally in your browser before uploading. Existing
            Bluetooth scale weigh-ins are never overwritten.
          </p>

          <input
            ref={fileRef}
            type="file"
            accept=".csv,.xml,.txt,text/csv,application/xml,text/xml"
            className="hidden"
            onChange={(e) => {
              void handleFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />

          <Button
            type="button"
            variant="ghost"
            className="w-full"
            disabled={dryRunMut.isPending || commitMut.isPending}
            onClick={() => fileRef.current?.click()}
          >
            {dryRunMut.isPending ? 'Inspecting file…' : 'Choose VeSync CSV or Apple Health XML'}
          </Button>

          {preview && pendingFile && (
            <div className="border-line bg-surface space-y-2.5 rounded-xl border p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink font-medium truncate">{pendingFile.name}</span>
                <span className="bg-surface-2 text-muted shrink-0 rounded-full px-2 py-0.5 text-[11px]">
                  {preview.format === 'vesync_csv' ? 'VeSync CSV' : 'Apple Health XML'}
                </span>
              </div>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1 tabular-nums">
                <dt className="text-muted">Parsed readings</dt>
                <dd className="text-ink text-right font-medium">{preview.totalParsed}</dd>
                <dt className="text-muted">New weigh-ins to add</dt>
                <dd className="text-right font-semibold text-emerald-700 dark:text-emerald-300">
                  {preview.imported}
                </dd>
                <dt className="text-muted">Duplicates skipped</dt>
                <dd className="text-ink text-right">{preview.skippedDuplicates}</dd>
                <dt className="text-muted">Existing scale/app kept</dt>
                <dd className="text-ink text-right">{preview.skippedConflicts}</dd>
                {preview.earliestDate && preview.latestDate && (
                  <>
                    <dt className="text-muted">Date range</dt>
                    <dd className="text-ink text-right">
                      {preview.earliestDate} – {preview.latestDate}
                    </dd>
                  </>
                )}
              </dl>
              {preview.warnings.length > 0 && (
                <p className="text-amber-700 dark:text-amber-300">
                  {preview.warnings.join(' ')}
                </p>
              )}
              <div className="flex gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  className="flex-1"
                  onClick={() => {
                    setPreview(null);
                    setPendingFile(null);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  className="flex-[2]"
                  disabled={preview.imported === 0 || commitMut.isPending}
                  onClick={() => commitMut.mutate(pendingFile.content)}
                >
                  {commitMut.isPending
                    ? 'Importing…'
                    : `Import ${preview.imported} weigh-in${preview.imported === 1 ? '' : 's'}`}
                </Button>
              </div>
            </div>
          )}

          {doneResult && (
            <div className="rounded-xl bg-emerald-500/15 px-3 py-2.5 text-xs text-emerald-800 dark:text-emerald-200">
              Imported <span className="font-semibold">{doneResult.imported}</span> weigh-in
              {doneResult.imported === 1 ? '' : 's'}
              {doneResult.earliestDate && doneResult.latestDate
                ? ` (${doneResult.earliestDate} – ${doneResult.latestDate})`
                : ''}
              .{' '}
              {doneResult.skippedConflicts > 0
                ? `${doneResult.skippedConflicts} existing scale/app weigh-in${doneResult.skippedConflicts === 1 ? '' : 's'} kept.`
                : ''}
            </div>
          )}
        </div>
      </div>
    </Disclosure>
  );
}
