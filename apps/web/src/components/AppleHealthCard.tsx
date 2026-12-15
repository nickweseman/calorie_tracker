import type { HealthExportResponse, HistoryImportResponse } from '@eats/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, ApiError } from '../lib/api.ts';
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

export function AppleHealthCard() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [exportPreview, setExportPreview] = useState<HealthExportResponse | null>(null);
  const [pendingFile, setPendingFile] = useState<{
    name: string;
    content: string;
  } | null>(null);
  const [preview, setPreview] = useState<HistoryImportResponse | null>(null);
  const [doneResult, setDoneResult] = useState<HistoryImportResponse | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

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
    onSuccess: (data) => setExportPreview(data),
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
      hint="Two-way Shortcuts + VeSync"
      description="Sync daily nutrition and weight with Apple Health via iOS Shortcuts, or import historical weigh-ins from VeSync or Apple Health."
    >
      <div className="space-y-5">
        {errorMessage && <ErrorNote>{errorMessage}</ErrorNote>}

        {/* Two-way Apple Health sync via iOS Shortcuts */}
        <div className="space-y-3">
          <p className="text-ink text-xs font-semibold uppercase tracking-wide">
            Two-way Apple Health sync (iOS Shortcuts)
          </p>
          <p className="text-muted text-xs leading-relaxed">
            Use an iPhone Shortcut automation with a secret phrase from{' '}
            <span className="text-ink font-medium">Agent access</span> in the{' '}
            <code className="bg-surface-2 rounded px-1 py-0.5 text-[11px]">X-API-Key</code>{' '}
            header. Existing Bluetooth scale weigh-ins always win on conflicts, and Body Tracker
            never re-imports its own exports.
          </p>

          <div className="bg-surface-2 space-y-2 rounded-xl p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink font-medium">1. Push to Apple Health (GET)</span>
              <button
                type="button"
                onClick={() => void copyText('export', exportUrl)}
                className="text-accent text-xs font-medium underline underline-offset-2"
              >
                {copied === 'export' ? 'Copied' : 'Copy URL'}
              </button>
            </div>
            <p className="text-muted break-all font-mono text-[11px]">{exportUrl}</p>
            <p className="text-faint text-[11px]">
              Returns today&apos;s eaten nutrition (calories, fat, carbs, net carbs, protein,
              fiber, micronutrients) and Body Tracker weight. Optional{' '}
              <code>?date=YYYY-MM-DD</code> or <code>?from=&amp;to=</code>.
            </p>
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              disabled={previewExportMut.isPending}
              onClick={() => previewExportMut.mutate()}
            >
              {previewExportMut.isPending ? 'Loading…' : "Preview today's export JSON"}
            </Button>
            {exportPreview && (
              <pre className="bg-surface border-line text-ink max-h-48 overflow-auto rounded-lg border p-2 font-mono text-[10px] leading-relaxed">
                {JSON.stringify(exportPreview, null, 2)}
              </pre>
            )}
          </div>

          <div className="bg-surface-2 space-y-2 rounded-xl p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink font-medium">2. Pull from Apple Health (POST)</span>
              <button
                type="button"
                onClick={() => void copyText('import', importUrl)}
                className="text-accent text-xs font-medium underline underline-offset-2"
              >
                {copied === 'import' ? 'Copied' : 'Copy URL'}
              </button>
            </div>
            <p className="text-muted break-all font-mono text-[11px]">{importUrl}</p>
            <p className="text-faint text-[11px]">
              Send JSON with <code className="font-mono">metrics</code> (
              <code>steps</code>, <code>active_kcal</code>, <code>sleep_min</code>,{' '}
              <code>resting_hr</code>, <code>workout</code>) and/or external{' '}
              <code className="font-mono">weights</code>. Synced activity appears on Trends.
            </p>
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
