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

export function AppleHealthCard() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<string | null>(null);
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
      const raw = await file.text();
      const isXml =
        file.name.toLowerCase().endsWith('.xml') ||
        raw.trimStart().startsWith('<');
      const content = isXml ? filterAppleHealthXml(raw) : raw;
      setPendingFile({ name: file.name, content });
      dryRunMut.mutate(content);
    } catch {
      setFileError('Could not read that file.');
    }
  };

  const errorMessage =
    fileError ??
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
              {syncStatus.data?.hasApiToken ? 'API key ready' : 'Add a secret phrase first'}
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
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

        {/* Step-by-step iOS Shortcuts build checklist */}
        <div className="space-y-3">
          <p className="text-ink text-xs font-semibold uppercase tracking-wide">
            iOS Shortcuts setup checklist
          </p>
          <p className="text-muted text-xs leading-relaxed">
            Create a secret phrase under <strong className="text-ink">Agent access</strong>{' '}
            (e.g. named &quot;Apple Health Shortcut&quot;) and pass it in the{' '}
            <code className="bg-surface-2 rounded px-1 py-0.5 text-[11px]">X-API-Key</code>{' '}
            header. Waist &amp; caliper biometrics stay app-only and are never synced.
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
              <ol className="text-muted list-decimal space-y-1.5 pl-4 text-[11px] leading-relaxed">
                <li>
                  <strong className="text-ink">Adjust Date:</strong> Subtract{' '}
                  <code>1 day</code> from Current Date →{' '}
                  <strong className="text-ink">Format Date</strong> as Custom{' '}
                  <code>yyyy-MM-dd</code> (call it <code>Yesterday</code>).
                </li>
                <li>
                  <strong className="text-ink">Get Contents of URL:</strong>{' '}
                  <code>{exportUrl}?date=[Yesterday]</code>, Method <code>GET</code>, Header{' '}
                  <code>X-API-Key: &lt;your secret phrase&gt;</code>.
                </li>
                <li>
                  <strong className="text-ink">Get Dictionary from Input</strong> → Get Value
                  for <code>days</code> → Get First Item → Get Value for <code>nutrition</code>.
                </li>
                <li>
                  For each non-empty field (<code>kcal</code>, <code>fatG</code>,{' '}
                  <code>carbsG</code>, <code>fiberG</code>, <code>proteinG</code>,{' '}
                  <code>sodiumMg</code>, <code>cholesterolMg</code>, <code>sugarsG</code>),
                  add <strong className="text-ink">Log Health Sample</strong> dated{' '}
                  <code>Yesterday</code> at 11:55 PM.
                </li>
                <li>
                  If <code>weight.weightLb</code> is present, add{' '}
                  <strong className="text-ink">Log Health Sample → Weight</strong> (lb).
                  Body Tracker automatically omits weights that originated from Apple Health so
                  there is no loop.
                </li>
                <li>
                  <strong className="text-ink">Automation trigger:</strong> Time of Day{' '}
                  <code>6:30 AM</code> daily, <em>Run Immediately</em>,{' '}
                  <em>Notify When Run: Off</em>.
                </li>
              </ol>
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
              <ol className="text-muted list-decimal space-y-1.5 pl-4 text-[11px] leading-relaxed">
                <li>
                  For each metric (<strong>Steps</strong>, <strong>Active Energy</strong>,{' '}
                  <strong>Sleep</strong>, <strong>Resting Heart Rate</strong>,{' '}
                  <strong>Workouts</strong>, and optional <strong>Weight</strong>), add{' '}
                  <strong className="text-ink">Find Health Samples</strong> filtered to{' '}
                  <em>Start Date is in the last 3 days</em> (re-sending 3 days makes missed runs
                  self-healing; the server dedupes repeats and always keeps Bluetooth scale
                  weigh-ins on conflicts).
                </li>
                <li>
                  Build a JSON dictionary with <code>metrics</code> (array of{' '}
                  <code>
                    {'{ type, measuredOn, value, unit, sourceName }'}
                  </code>{' '}
                  where <code>type</code> is <code>steps</code>, <code>active_kcal</code>,{' '}
                  <code>sleep_min</code>, <code>resting_hr</code>, or <code>workout</code>) and
                  optional <code>weights</code> (array of{' '}
                  <code>{'{ measuredOn, weightLb, sourceName }'}</code>).
                </li>
                <li>
                  <strong className="text-ink">Get Contents of URL:</strong>{' '}
                  <code>{importUrl}</code>, Method <code>POST</code>, Headers{' '}
                  <code>X-API-Key: &lt;your secret phrase&gt;</code> and{' '}
                  <code>Content-Type: application/json</code>, Request Body: File/Text of JSON.
                </li>
                <li>
                  <strong className="text-ink">Automation triggers:</strong> Time of Day{' '}
                  <code>6:35 AM</code> (overnight sleep + yesterday&apos;s totals) and{' '}
                  <code>9:00 PM</code> (today&apos;s activity), <em>Run Immediately</em>,{' '}
                  <em>Notify When Run: Off</em>. Activity appears on Trends for context only
                  and never alters targets.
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
