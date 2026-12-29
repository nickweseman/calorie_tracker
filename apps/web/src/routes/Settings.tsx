import {
  ACTIVITY_LEVEL_KEYS,
  ALLERGEN_KEYS,
  ALLERGEN_LABELS,
  addDays,
  cmToFtIn,
  defaultGoalKind,
  ftInToCm,
  kgToLb,
  lbToKg,
  MACRO_KEYS,
  NUTRIENTS,
  round,
  SEXES,
  toDateKey,
  WEIGHT_GOALS,
  type AllergenKey,
  type WeightGoal,
  type ActivityLevel,
  type GoalKind,
  type GoalTargets,
  type NutrientKey,
  type Sex,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { AppleHealthCard } from '../components/AppleHealthCard.tsx';
import {
  setFatSecretLiveAttribution,
  SourceCredit,
  useFatSecretLiveAttribution,
} from '../components/SourceCredit.tsx';
import {
  Button,
  Card,
  Disclosure,
  ErrorNote,
  Field,
  StepperField,
  Toggle,
} from '../components/ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { useFoodScale } from '../lib/foodScale.ts';
import { native } from '../lib/native.ts';
import { NativeCard, PairPhoneCard } from '../components/NativeCards.tsx';
import { formatTime12h } from '../lib/labels.ts';
import { buildDate, commit, version } from '../lib/version.ts';
import { keys, useGoals, useMe, useMealSlots, useProfile } from '../lib/queries.ts';

const ACTIVITY_LABELS: Record<ActivityLevel, string> = {
  sedentary: 'Sedentary',
  light: 'Lightly active',
  moderate: 'Moderately active',
  active: 'Active',
  very_active: 'Very active',
};

export function Settings() {
  const qc = useQueryClient();
  const me = useMe();

  return (
    <>
      <h1 className="text-ink mb-4 text-lg font-medium">Settings</h1>
      <div className="space-y-6">
        <NativeCard />
        {/* The phone's token cannot change goals or account access, so in the
            iPhone app those cards are left out rather than shown failing. */}
        {!native && <GoalsCard />}
        <MealSlotsCard />
        {!native && <ProfileCard />}

        <PairPhoneCard />
        {!native && <AgentAccessCard />}

        <FoodScaleCard />

        {!native && (
          <>
            <AppleHealthCard />

            <VoiceShortcutCard />

            <FoodSourcesCard />

            <ExportCard />

            <OpsStatusCard />
          </>
        )}

        <VersionCard />

        {!native && <Card>
          <p className="text-muted mb-3 text-[13px]">
            Signed in as <span className="text-ink">{me.data?.email}</span>
          </p>
          <Button
            variant="ghost"
            className="w-full"
            onClick={async () => {
              await api.logout();
              qc.setQueryData(keys.me, null);
              qc.clear();
            }}
          >
            Sign out
          </Button>
        </Card>}
      </div>
    </>
  );
}

/**
 * Which build this device is actually running. Worth showing because a phone
 * can sit on a stale service worker for days, and "is the fix live for me yet"
 * is otherwise unanswerable from the app itself.
 */
/**
 * Two ways for an AI assistant to reach the log. Pasting the address into a
 * connector is the ordinary one -- it signs in through a browser, so there is
 * nothing to copy. A secret phrase covers clients that cannot do that.
 */
function AgentAccessCard() {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const tokens = useQuery({ queryKey: ['tokens'], queryFn: api.tokens });

  // A phrase to start from, so the blank field is never the hard part.
  const suggest = useMutation({
    mutationFn: api.tokenSuggestion,
    onSuccess: ({ secret: s }) => setSecret(s),
  });

  const create = useMutation({
    mutationFn: () => api.createToken(name.trim() || 'Agent', secret.trim()),
    onSuccess: ({ secret: s }) => {
      setSaved(s);
      setName('');
      setSecret('');
      void qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });

  const revoke = useMutation({
    mutationFn: api.revokeToken,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['tokens'] }),
  });

  const connections = useQuery({
    queryKey: ['connections'],
    queryFn: api.connections,
  });

  const [armedDisconnect, setArmedDisconnect] = useState<string | null>(null);
  const [armedRevoke, setArmedRevoke] = useState<string | null>(null);

  const disconnect = useMutation({
    mutationFn: api.disconnect,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['connections'] }),
  });

  const profile = useProfile();
  const saveHistory = useMutation({
    mutationFn: (agentHistory: boolean) => {
      if (!profile.data) throw new Error('Profile not loaded yet.');
      return api.saveProfile({ ...profile.data, agentHistory });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.profile }),
  });

  const mcpUrl = `${window.location.origin}/mcp`;

  return (
    <Disclosure
      title="Agent access"
      hint={
        connections.data?.length ? `${connections.data.length} connected` : undefined
      }
      description="Let AI assistants (Claude, Gemini, Meta Muse, ChatGPT, or any MCP client) search foods, log meals, and fix entries. By default they can only change food entries for today and yesterday, and they can't touch your account settings."
    >
      <div className="bg-surface border-line mb-4 rounded-xl border p-3">
        <p className="text-muted mb-1 text-[11px] font-medium">Address</p>
        <p className="text-ink nums text-[13px] break-all">{mcpUrl}</p>
        <p className="text-faint mt-1.5 text-[11px]">
          Paste this into any MCP-compatible assistant that supports OAuth connectors and
          approve it in the browser. No phrase needed.
        </p>
      </div>

      <div className="mb-4">
        <Toggle
          label="Read & edit earlier days"
          hint="Lets connected assistants read and fix entries on older days, not just today and yesterday."
          checked={profile.data?.agentHistory ?? false}
          disabled={!profile.data || saveHistory.isPending}
          onChange={(next) => saveHistory.mutate(next)}
        />
        {saveHistory.error instanceof ApiError && (
          <ErrorNote>{saveHistory.error.message}</ErrorNote>
        )}
      </div>

      {(connections.data?.length ?? 0) > 0 && (
        <div className="mb-4">
          <p className="text-muted mb-1 text-[11px] font-medium">Connected</p>
          <ul className="divide-line divide-y">
            {connections.data?.map((c) => (
              <li
                key={c.clientId}
                className="flex items-center justify-between gap-3 py-2"
              >
                <div className="min-w-0">
                  <p className="text-ink truncate text-[13px]">{c.clientName}</p>
                  <p className="text-faint nums text-[11px]">
                    {c.lastUsedAt
                      ? `last used ${new Date(c.lastUsedAt).toLocaleDateString()}`
                      : 'never used'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (armedDisconnect !== c.clientId) {
                      setArmedDisconnect(c.clientId);
                      window.setTimeout(
                        () =>
                          setArmedDisconnect((cur) => (cur === c.clientId ? null : cur)),
                        4000,
                      );
                      return;
                    }
                    setArmedDisconnect(null);
                    disconnect.mutate(c.clientId);
                  }}
                  className={`text-danger min-h-11 shrink-0 px-1 text-[13px] underline underline-offset-4 ${
                    armedDisconnect === c.clientId ? 'font-semibold' : ''
                  }`}
                >
                  {armedDisconnect === c.clientId ? 'Tap again' : 'Disconnect'}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="border-line border-t pt-4">
        <p className="text-ink mb-1 text-[13px] font-medium">Secret phrases</p>
        <p className="text-faint mb-3 text-xs">
          For clients that can't sign in through a browser (such as Claude Code or
          scripts). You can add as many phrases as you want—e.g. one for Claude Code and
          another for Gemini—and revoke any of them individually.
        </p>

        {saved && (
          <div className="border-accent/40 bg-accent-soft mb-4 rounded-xl border p-3">
            <p className="text-ink mb-2 text-[13px] font-medium">
              Phrase added. Copy or write it down now — it isn't shown again.
            </p>
            <p className="text-ink mb-3 text-[15px] font-semibold break-all">{saved}</p>
            <div className="flex gap-2">
              <Button
                type="button"
                className="flex-1"
                onClick={() => {
                  void navigator.clipboard.writeText(saved);
                  setCopied(true);
                }}
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setSaved(null);
                  setCopied(false);
                }}
              >
                Done
              </Button>
            </div>
          </div>
        )}

        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Field
            label="New secret phrase"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="orchard-totem-rust"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            hint="A few words you'll remember; one word on its own is too easy to guess."
          />
          <button
            type="button"
            onClick={() => suggest.mutate()}
            className="text-accent min-h-11 px-1 text-[13px] underline underline-offset-4"
          >
            {suggest.isPending ? 'Thinking…' : 'Suggest one for me'}
          </button>

          <div>
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Field
                  label="Label (optional)"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Claude Code, Gemini, Meta Muse…"
                />
              </div>
              <Button type="submit" disabled={create.isPending || !secret.trim()}>
                {create.isPending ? 'Adding…' : 'Add phrase'}
              </Button>
            </div>
            <p className="text-faint mt-1.5 text-xs">
              Names this phrase in the list below and tags entries logged with it.
            </p>
          </div>
        </form>

        {create.error instanceof ApiError && (
          <p className="mt-2">
            <ErrorNote>{create.error.message}</ErrorNote>
          </p>
        )}

        {(tokens.data?.length ?? 0) > 0 && (
          <div className="mt-4">
            <p className="text-muted mb-1 text-[11px] font-medium">Active phrases</p>
            <ul className="divide-line divide-y">
              {tokens.data?.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="text-ink truncate text-[13px]">
                      {t.name}
                      <span className="text-faint"> · {t.hint}</span>
                    </p>
                    <p className="text-faint nums text-[11px]">
                      {t.lastUsedAt
                        ? `last used ${new Date(t.lastUsedAt).toLocaleDateString()}`
                        : 'never used'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (armedRevoke !== t.id) {
                        setArmedRevoke(t.id);
                        window.setTimeout(
                          () => setArmedRevoke((cur) => (cur === t.id ? null : cur)),
                          4000,
                        );
                        return;
                      }
                      setArmedRevoke(null);
                      revoke.mutate(t.id);
                    }}
                    className={`text-danger min-h-11 shrink-0 px-1 text-[13px] underline underline-offset-4 ${
                      armedRevoke === t.id ? 'font-semibold' : ''
                    }`}
                  >
                    {armedRevoke === t.id ? 'Tap again' : 'Revoke'}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Disclosure>
  );
}

/**
 * Where Eats looks for food besides what you added yourself, with search and
 * barcode scanning set separately: the scanner is worth having even when
 * search would rather not list every branded product in Europe.
 *
 * Open Food Facts is a live request to someone else's server, so switching it
 * off stops the request being made at all, rather than making it and hiding
 * the answer.
 *
 * None of this touches what you have already eaten: an entry keeps the
 * macros it was logged with, and recents are not filtered by source.
 */
type SourcePatch = {
  useOff?: boolean;
  useOffBarcode?: boolean;
  useUsda?: boolean;
  useFatsecret?: boolean;
  avoidAllergens?: AllergenKey[];
};

function FoodSourcesCard() {
  const qc = useQueryClient();
  const profile = useProfile();

  const save = useMutation({
    mutationFn: (patch: SourcePatch) => {
      const p = profile.data;
      if (!p) throw new Error('Profile not loaded yet.');
      return api.saveProfile({
        sex: p.sex,
        birthDate: p.birthDate,
        heightCm: p.heightCm,
        activityLevel: p.activityLevel,
        targetWeightKg: p.targetWeightKg,
        useOff: p.useOff,
        useOffBarcode: p.useOffBarcode,
        useUsda: p.useUsda ?? true,
        useFatsecret: p.useFatsecret ?? true,
        ...patch,
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.profile });
      // Anything that asked the server which foods exist is now stale.
      void qc.invalidateQueries({ queryKey: ['search'] });
    },
  });

  const useOff = profile.data?.useOff ?? true;
  const useOffBarcode = profile.data?.useOffBarcode ?? true;
  const useUsda = profile.data?.useUsda ?? true;
  const useFatsecret = profile.data?.useFatsecret ?? true;
  const avoidAllergens = profile.data?.avoidAllergens ?? [];
  const liveAttribution = useFatSecretLiveAttribution();
  const fsStatus = useQuery({
    queryKey: keys.fatsecretStatus,
    queryFn: api.fatsecretStatus,
    staleTime: 60_000,
  });
  const on = [useUsda, useFatsecret, useOff, useOffBarcode].filter(Boolean).length;
  const busy = !profile.data || save.isPending;

  const toggleAllergen = (key: AllergenKey) => {
    const next = avoidAllergens.includes(key)
      ? avoidAllergens.filter((k) => k !== key)
      : [...avoidAllergens, key];
    save.mutate({ avoidAllergens: next });
  };

  return (
    <Disclosure
      title="Food sources"
      hint={on === 4 ? undefined : `${on} of 4 on`}
      description="Where Body Tracker looks besides your own foods. Food you have already logged is unaffected."
    >
      <p className="text-muted mb-1 text-[13px] font-medium">In search</p>
      <div className="mb-4 space-y-1">
        <Toggle
          label="FatSecret"
          hint="Restaurant chains and brands (searched first). Off means search sends nothing to it; foods you have opened or logged still turn up."
          checked={useFatsecret}
          disabled={busy}
          onChange={(next) => save.mutate({ useFatsecret: next })}
        />
        <Toggle
          label="USDA FoodData Central"
          hint="Generic foods and US branded groceries. Also looks up barcodes. Off means nothing is sent to it."
          checked={useUsda}
          disabled={busy}
          onChange={(next) => save.mutate({ useUsda: next })}
        />
        <Toggle
          label="Open Food Facts"
          hint="Branded products. Off means search sends nothing to it; products you have scanned or logged still turn up."
          checked={useOff}
          disabled={busy}
          onChange={(next) => save.mutate({ useOff: next })}
        />
      </div>
      <p className="text-muted mb-1 text-[13px] font-medium">Scanning a barcode</p>
      <div className="space-y-1">
        <Toggle
          label="Open Food Facts"
          hint="Fallback after your foods, FatSecret, and USDA. Off means only products already stored here are found; anything else goes to manual entry."
          checked={useOffBarcode}
          disabled={busy}
          onChange={(next) => save.mutate({ useOffBarcode: next })}
        />
      </div>

      {fsStatus.data && (
        <div className="bg-surface border-line mt-4 space-y-1 rounded-xl border p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted font-medium">FatSecret API status</span>
            <span
              className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                fsStatus.data.edition === 'premier'
                  ? 'bg-lean/15 text-lean border-lean/30'
                  : fsStatus.data.edition === 'basic'
                    ? 'bg-warn/15 text-warn border-warn/30'
                    : 'bg-raised text-faint border-line'
              }`}
            >
              {fsStatus.data.edition === 'premier'
                ? 'Premier Free'
                : fsStatus.data.edition === 'basic'
                  ? 'Basic'
                  : 'Disabled'}
            </span>
          </div>
          {fsStatus.data.configured && (
            <p className="text-faint text-[11px]">
              Scopes: {fsStatus.data.scopes.join(', ') || 'none'} · Barcode{' '}
              {fsStatus.data.barcodeEnabled ? 'on' : 'off'} · Autocomplete{' '}
              {fsStatus.data.autocompleteEnabled ? 'on' : 'off'}
            </p>
          )}
          {fsStatus.data.lastError && (
            <p className="text-danger text-[11px]">{fsStatus.data.lastError}</p>
          )}
          <div className="border-line mt-2 border-t pt-2">
            <Toggle
              label="Live FatSecret attribution"
              hint="Off in dev mode (hides FatSecret attribution on search, Today, Foods, and Login until finished/live). Turn on before going live or demoing."
              checked={liveAttribution}
              onChange={(next) => setFatSecretLiveAttribution(next)}
            />
          </div>
        </div>
      )}

      <div className="border-line mt-4 border-t pt-3">
        <p className="text-muted mb-1 text-[13px] font-medium">Allergens to highlight</p>
        <p className="text-faint mb-2 text-[11px]">
          Selected allergens show a warning badge on matching foods and an unknown badge
          when a food hasn't verified them.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {ALLERGEN_KEYS.map((key) => {
            const active = avoidAllergens.includes(key);
            return (
              <button
                key={key}
                type="button"
                disabled={busy}
                aria-pressed={active}
                onClick={() => toggleAllergen(key)}
                className={`min-h-8 rounded-full border px-2.5 text-[12px] transition-colors ${
                  active
                    ? 'border-danger/50 bg-danger/15 text-danger font-medium'
                    : 'border-line bg-surface text-muted'
                }`}
              >
                {ALLERGEN_LABELS[key]}
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-2 text-[11px]">
        <SourceCredit source="fatsecret" force />
        <span className="text-faint">·</span>
        <a
          href="https://fdc.nal.usda.gov/"
          target="_blank"
          rel="noreferrer noopener"
          className="text-faint underline underline-offset-2"
        >
          USDA FoodData Central
        </a>
        <span className="text-faint">·</span>
        <a
          href="https://world.openfoodfacts.org/"
          target="_blank"
          rel="noreferrer noopener"
          className="text-faint underline underline-offset-2"
        >
          Open Food Facts
        </a>
      </div>
      {save.error instanceof ApiError && (
        <p className="mt-3">
          <ErrorNote>{save.error.message}</ErrorNote>
        </p>
      )}
    </Disclosure>
  );
}

/** Your log is the whole point of the app; you should be able to take it away. */
function ExportCard() {
  const [csvRange, setCsvRange] = useState<'all' | '30' | '90'>('all');
  const [activeKey, setActiveKey] = useState<string | null>(null);

  const triggerDownload = ({ blob, filename }: { blob: Blob; filename: string }) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    // Revoking immediately can cancel the download on some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const downloadJson = useMutation({
    mutationFn: () => {
      setActiveKey('json');
      return api.exportData();
    },
    onSuccess: triggerDownload,
    onSettled: () => setActiveKey(null),
  });

  const downloadCsv = useMutation({
    mutationFn: (dataset: 'entries' | 'daily' | 'weights' | 'foods') => {
      setActiveKey(dataset);
      const today = toDateKey();
      const opts =
        csvRange === 'all'
          ? undefined
          : { from: addDays(today, -(Number(csvRange) - 1)), to: today };
      return api.exportCsv(dataset, opts);
    },
    onSuccess: triggerDownload,
    onSettled: () => setActiveKey(null),
  });

  const busy = downloadJson.isPending || downloadCsv.isPending;
  const err = downloadJson.error ?? downloadCsv.error;

  return (
    <Disclosure
      title="Your data"
      hint="JSON & CSV"
      description="Download a full JSON backup or spreadsheet-ready CSV files of your food log, daily summaries, weights, and custom foods."
    >
      <div className="space-y-4">
        {err instanceof ApiError && <ErrorNote>{err.message}</ErrorNote>}

        <div>
          <p className="text-muted mb-2 text-[12px] font-medium">Full backup (JSON)</p>
          <Button
            variant="ghost"
            className="w-full"
            disabled={busy}
            onClick={() => downloadJson.mutate()}
          >
            {activeKey === 'json' ? 'Preparing…' : 'Download full backup (JSON)'}
          </Button>
        </div>

        <div className="border-line border-t pt-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-muted text-[12px] font-medium">Spreadsheets (CSV)</p>
            <div
              role="group"
              aria-label="CSV date range"
              className="bg-surface inline-flex rounded-full p-0.5 text-[11px]"
            >
              {(
                [
                  ['all', 'All time'],
                  ['30', '30d'],
                  ['90', '90d'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={csvRange === k}
                  onClick={() => setCsvRange(k)}
                  className={`min-h-7 rounded-full px-2.5 font-medium ${
                    csvRange === k ? 'bg-raised text-ink shadow-sm' : 'text-muted'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['entries', 'Food log'],
                ['daily', 'Daily summary'],
                ['weights', 'Body weights'],
                ['foods', 'Custom foods'],
              ] as const
            ).map(([dataset, label]) => (
              <Button
                key={dataset}
                variant="ghost"
                className="w-full"
                disabled={busy}
                onClick={() => downloadCsv.mutate(dataset)}
              >
                {activeKey === dataset ? 'Preparing…' : `${label} (.csv)`}
              </Button>
            ))}
          </div>
        </div>
      </div>
    </Disclosure>
  );
}

function OpsStatusCard() {
  const status = useQuery({
    queryKey: ['ops', 'status'] as const,
    queryFn: api.opsStatus,
    staleTime: 30_000,
  });

  const d = status.data;
  const hasWarn = Boolean(
    d &&
      (!d.dbOk ||
        d.fatsecret.ipBlocked ||
        !d.lastBackup ||
        d.lastBackup.ageHours > 36 ||
        !d.listenerHeartbeat ||
        d.listenerHeartbeat.ageMinutes > 15 ||
        d.listenerHeartbeat.status !== 'ok' ||
        (d.diskFreeGb !== null && d.diskFreeGb < 10)),
  );

  return (
    <Disclosure
      title="System status"
      hint={d ? (hasWarn ? 'Needs attention' : 'All healthy') : undefined}
      description="Live health of the database, food APIs, backups, scale listener, and host disk."
    >
      {status.isPending && <p className="text-faint text-xs">Checking…</p>}
      {status.isError && <ErrorNote>Couldn&apos;t load system status.</ErrorNote>}
      {d && (
        <div className="space-y-2 text-[12px]">
          {d.fatsecret.ipBlocked && (
            <ErrorNote>
              FatSecret refused this IP (Error 21 — home IP changed). Update the allowlist in the
              FatSecret Platform console.
            </ErrorNote>
          )}
          <dl className="divide-line divide-y">
            <div className="flex justify-between py-1.5">
              <dt className="text-muted">Database</dt>
              <dd className={d.dbOk ? 'text-accent font-medium' : 'text-danger font-semibold'}>
                {d.dbOk ? 'Connected' : 'Error'}
              </dd>
            </div>
            <div className="flex justify-between py-1.5">
              <dt className="text-muted">FatSecret / USDA</dt>
              <dd className="text-ink">
                {d.fatsecret.ipBlocked
                  ? 'IP allowlist blocked'
                  : `${d.fatsecret.edition}`}{' '}
                · USDA {d.usdaConfigured ? 'on' : 'off'}
              </dd>
            </div>
            <div className="flex justify-between py-1.5">
              <dt className="text-muted">Label &amp; meal vision</dt>
              <dd className="text-ink">
                {d.labelReader.enabled ? (d.labelReader.provider ?? 'enabled') : 'disabled'}
              </dd>
            </div>
            <div className="flex justify-between py-1.5">
              <dt className="text-muted">Last DB backup</dt>
              <dd
                className={`nums ${
                  !d.lastBackup || d.lastBackup.ageHours > 36
                    ? 'text-amber-600 dark:text-amber-300 font-medium'
                    : 'text-ink'
                }`}
              >
                {d.lastBackup
                  ? `${d.lastBackup.ageHours}h ago (${d.lastBackup.sizeKb} KB)`
                  : 'None found'}
              </dd>
            </div>
            <div className="flex justify-between py-1.5">
              <dt className="text-muted">Last scale reading</dt>
              <dd className="nums text-ink">
                {d.lastScaleReading ? `${d.lastScaleReading.ageHours}h ago` : 'None yet'}
              </dd>
            </div>
            <div className="flex justify-between py-1.5">
              <dt className="text-muted">Scale listener</dt>
              <dd
                className={`nums ${
                  d.listenerHeartbeat &&
                  d.listenerHeartbeat.ageMinutes <= 15 &&
                  d.listenerHeartbeat.status === 'ok'
                    ? 'text-accent'
                    : 'text-amber-600 dark:text-amber-300 font-medium'
                }`}
              >
                {d.listenerHeartbeat
                  ? `${d.listenerHeartbeat.status} (${d.listenerHeartbeat.ageMinutes}m ago)`
                  : 'No heartbeat'}
              </dd>
            </div>
            <div className="flex justify-between py-1.5">
              <dt className="text-muted">Server / Disk</dt>
              <dd className="nums text-ink">
                {d.serverVersion} · up {Math.round(d.uptimeSec / 60)}m
                {d.diskFreeGb !== null ? ` · ${d.diskFreeGb} GB free` : ''}
              </dd>
            </div>
          </dl>
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            onClick={() => void status.refetch()}
          >
            Refresh status
          </Button>
        </div>
      )}
    </Disclosure>
  );
}

function VersionCard() {
  // Nothing identifiable at all -- drop the card rather than show a shell.
  if (!version && !commit) return null;

  return (
    <Card>
      <h2 className="text-ink mb-1 text-[15px] font-semibold">Version</h2>
      <p className="text-ink figure text-xl font-medium">{version ?? 'unknown'}</p>
      <p className="text-faint text-xs">The date and time it was made.</p>
      <dl className="mt-3 space-y-1.5 text-[13px]">
        {buildDate && (
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Deployed</dt>
            <dd className="text-ink nums text-right">
              {relativeTime(buildDate)}
              <span className="text-faint block text-xs">
                {buildDate.toLocaleString(undefined, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                  hour12: true,
                })}
              </span>
            </dd>
          </div>
        )}
        {/* Coolify does not pass the commit to the build, so in production
            this row is usually absent; a row reading "unknown" would be
            worse than none, since the version already identifies it. */}
        {commit && (
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Commit</dt>
            <dd className="text-ink figure">{commit}</dd>
          </div>
        )}
      </dl>
    </Card>
  );
}

function relativeTime(then: Date): string {
  const seconds = Math.round((Date.now() - then.getTime()) / 1000);
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['second', 60],
    ['minute', 60],
    ['hour', 24],
    ['day', 7],
    ['week', 4.35],
    ['month', 12],
    ['year', Number.POSITIVE_INFINITY],
  ];

  let value = seconds;
  for (const [unit, size] of units) {
    if (Math.abs(value) < size) {
      return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(
        -Math.round(value),
        unit,
      );
    }
    value /= size;
  }
  return then.toLocaleDateString();
}

function GoalsCard() {
  const qc = useQueryClient();
  const goals = useGoals();
  const [form, setForm] = useState<GoalForm>(() => formOf(null));
  const [adding, setAdding] = useState<NutrientKey | ''>('');

  useEffect(() => {
    if (!goals.data) return;
    setForm(formOf(goals.data.targets));
  }, [goals.data]);

  const [weightGoal, setWeightGoal] = useState<WeightGoal>('lose');
  const [lbPerWeek, setLbPerWeek] = useState(1);
  const kgPerWeek = round(lbToKg(lbPerWeek), 4);

  // Advisory only: it prefills the form, it doesn't set the goal.
  const tdee = useQuery({
    queryKey: keys.tdee(weightGoal, kgPerWeek),
    queryFn: () => api.tdee(weightGoal, kgPerWeek),
    retry: false,
  });

  const save = useMutation({
    mutationFn: () => api.saveGoals({ targets: targetsOf(form) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.goals });
      void qc.invalidateQueries({ queryKey: ['day'] });
    },
  });

  const set = (key: NutrientKey, row: GoalRow | null) => {
    const next = { ...form };
    if (row) next[key] = row;
    else delete next[key];
    setForm(next);
  };
  // Every filled goal must have valid positive numbers (and min < max for ranges).
  const valid = Object.values(form).every((r) => {
    if (r.kind === 'range') {
      if (r.min.trim() === '' && r.amount.trim() === '') return true;
      const lo = Number(r.min);
      const hi = Number(r.amount);
      return Number.isFinite(lo) && Number.isFinite(hi) && lo > 0 && hi > lo;
    }
    return r.amount.trim() === '' || Number(r.amount) > 0;
  });
  const complete = valid && Object.keys(targetsOf(form)).length > 0;
  const primaryNutrients = PRIMARY_GOAL_KEYS.map(
    (k) => NUTRIENTS.find((n) => n.key === k)!,
  );
  const extras = NUTRIENTS.filter(
    (n) => !PRIMARY_GOAL_KEYS.includes(n.key as never) && form[n.key],
  );
  const addable = NUTRIENTS.filter(
    (n) => !PRIMARY_GOAL_KEYS.includes(n.key as never) && !form[n.key],
  );
  const kcalTarget = goals.data?.targets.kcal;
  const kcalHint = kcalTarget
    ? kcalTarget.kind === 'range' && kcalTarget.min !== undefined
      ? `${Math.round(kcalTarget.min)}–${Math.round(kcalTarget.amount)} kcal`
      : `${Math.round(kcalTarget.amount)} kcal`
    : undefined;

  return (
    <Disclosure
      title="Daily goal"
      hint={kcalHint}
      description="Set any nutrient as a limit (≤), floor target (≥, e.g. 180+ g protein), or range (min–max). Applies from today onward."
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="space-y-3">
          {primaryNutrients.map((n) => {
            const row = form[n.key] ?? {
              min: '',
              amount: '',
              kind: defaultGoalKind(n.key),
            };
            return (
              <div
                key={n.key}
                className="bg-surface border-line space-y-2 rounded-xl border p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink text-[13px] font-medium">
                    {n.label} <span className="text-faint font-normal">({n.unit})</span>
                  </span>
                  <KindToggle
                    label={n.label}
                    kind={row.kind}
                    onChange={(kind) => set(n.key, { ...row, kind })}
                    className="w-48"
                  />
                </div>
                {row.kind === 'range' ? (
                  <div className="grid grid-cols-2 gap-2">
                    <StepperField
                      compact
                      label="Min"
                      suffix={n.unit}
                      step={n.key === 'kcal' ? 50 : 5}
                      min={0}
                      dp={0}
                      inputMode="decimal"
                      value={row.min}
                      invalid={
                        row.min.trim() !== '' &&
                        !(
                          Number(row.min) > 0 &&
                          (row.amount.trim() === '' ||
                            Number(row.min) < Number(row.amount))
                        )
                      }
                      onChange={(next) => set(n.key, { ...row, min: next })}
                    />
                    <StepperField
                      compact
                      label="Max"
                      suffix={n.unit}
                      step={n.key === 'kcal' ? 50 : 5}
                      min={0}
                      dp={0}
                      inputMode="decimal"
                      value={row.amount}
                      invalid={
                        row.amount.trim() !== '' &&
                        !(
                          Number(row.amount) > 0 &&
                          (row.min.trim() === '' ||
                            Number(row.min) < Number(row.amount))
                        )
                      }
                      onChange={(next) => set(n.key, { ...row, amount: next })}
                    />
                  </div>
                ) : (
                  <StepperField
                    compact
                    label={row.kind === 'target' ? 'At least' : 'At most'}
                    suffix={n.unit}
                    step={n.key === 'kcal' ? 50 : 5}
                    min={0}
                    dp={0}
                    inputMode="decimal"
                    value={row.amount}
                    onChange={(next) => set(n.key, { ...row, amount: next })}
                  />
                )}
              </div>
            );
          })}
        </div>

        {extras.length > 0 && (
          <div className="space-y-3">
            {extras.map((n) => {
              const row = form[n.key]!;
              return (
                <div
                  key={n.key}
                  className="bg-surface border-line space-y-2 rounded-xl border p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink text-[13px] font-medium">
                      {n.label} <span className="text-faint font-normal">({n.unit})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => set(n.key, null)}
                      aria-label={`Remove the ${n.label.toLowerCase()} goal`}
                      className="text-muted press min-h-9 rounded-lg px-2 text-xs underline underline-offset-4"
                    >
                      Remove
                    </button>
                  </div>
                  <KindToggle
                    label={n.label}
                    kind={row.kind}
                    onChange={(kind) => set(n.key, { ...row, kind })}
                    className="w-full"
                  />
                  {row.kind === 'range' ? (
                    <div className="grid grid-cols-2 gap-2">
                      <StepperField
                        compact
                        label="Min"
                        suffix={n.unit}
                        step={n.unit === 'mg' ? 100 : 5}
                        min={0}
                        dp={0}
                        inputMode="decimal"
                        value={row.min}
                        onChange={(next) => set(n.key, { ...row, min: next })}
                      />
                      <StepperField
                        compact
                        label="Max"
                        suffix={n.unit}
                        step={n.unit === 'mg' ? 100 : 5}
                        min={0}
                        dp={0}
                        inputMode="decimal"
                        value={row.amount}
                        onChange={(next) => set(n.key, { ...row, amount: next })}
                      />
                    </div>
                  ) : (
                    <StepperField
                      compact
                      label={row.kind === 'target' ? 'At least' : 'At most'}
                      suffix={n.unit}
                      step={n.unit === 'mg' ? 100 : 5}
                      min={0}
                      dp={0}
                      inputMode="decimal"
                      value={row.amount}
                      onChange={(next) => set(n.key, { ...row, amount: next })}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}

        {addable.length > 0 && (
          <div className="flex items-center gap-2">
            <select
              aria-label="Nutrient to add a goal for"
              value={adding}
              onChange={(e) => setAdding(e.target.value as NutrientKey | '')}
              className="bg-raised border-line text-ink min-h-11 flex-1 rounded-2xl border px-3 text-[14px]"
            >
              <option value="">Add a goal…</option>
              {addable.map((n) => (
                <option key={n.key} value={n.key}>
                  {n.label} ({n.unit})
                </option>
              ))}
            </select>
            <Button
              type="button"
              variant="ghost"
              disabled={!adding}
              onClick={() => {
                if (!adding) return;
                set(adding, { min: '', amount: '', kind: defaultGoalKind(adding) });
                setAdding('');
              }}
            >
              Add
            </Button>
          </div>
        )}

        {tdee.data && (
          <div className="border-line space-y-3 rounded-xl border p-3">
            <div>
              <span className="text-muted mb-1.5 block text-[13px] font-medium">
                I want to
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {WEIGHT_GOALS.map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setWeightGoal(g)}
                    aria-pressed={weightGoal === g}
                    className={`min-h-11 rounded-lg border text-xs ${
                      weightGoal === g
                        ? 'border-accent bg-accent-soft text-accent font-medium'
                        : 'border-line text-muted'
                    }`}
                  >
                    {g === 'lose' ? 'Lose' : g === 'gain' ? 'Gain' : 'Maintain'}
                  </button>
                ))}
              </div>
            </div>

            {weightGoal !== 'maintain' && (
              <div>
                <span className="text-muted mb-1.5 block text-[13px] font-medium">
                  Rate
                </span>
                <div className="grid grid-cols-4 gap-1.5">
                  {[0.5, 1, 1.5, 2].map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => setLbPerWeek(rate)}
                      aria-pressed={lbPerWeek === rate}
                      className={`nums min-h-11 rounded-lg border text-xs ${
                        lbPerWeek === rate
                          ? 'border-accent bg-accent-soft text-accent font-medium'
                          : 'border-line text-muted'
                      }`}
                    >
                      {rate} lb
                    </button>
                  ))}
                </div>
                <p className="text-faint mt-1 text-xs">per week</p>
              </div>
            )}

            <dl className="nums space-y-1 text-[13px]">
              <div className="flex justify-between">
                <dt className="text-muted">Maintenance</dt>
                <dd className="text-ink">{tdee.data.tdee} kcal</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted">
                  {weightGoal === 'maintain'
                    ? 'Target'
                    : `${weightGoal === 'lose' ? 'Deficit' : 'Surplus'} of ${Math.abs(tdee.data.dailyDelta)} kcal`}
                </dt>
                <dd className="text-ink font-medium">{tdee.data.calories} kcal</dd>
              </div>
            </dl>

            {tdee.data.limited && (
              <p className="text-muted text-xs">
                Capped at your resting burn of {tdee.data.bmr} kcal. Eating below that
                is not a faster route to the same place.
              </p>
            )}

            <Button
              type="button"
              variant="ghost"
              className="w-full"
              // The four macros from the estimate; any other goals stay.
              onClick={() => setForm({ ...form, ...formOf(tdee.data.suggested) })}
            >
              Use these numbers
            </Button>
          </div>
        )}
        {tdee.error instanceof ApiError && tdee.error.status === 409 && (
          <p className="text-faint text-[13px]">{tdee.error.message}</p>
        )}

        {(() => {
          const nextTargets = targetsOf(form);
          const prevTargets = goals.data?.targets ?? {};
          const removedLabels = (Object.keys(prevTargets) as NutrientKey[])
            .filter((k) => prevTargets[k] && !nextTargets[k])
            .map((k) => NUTRIENTS.find((n) => n.key === k)?.label ?? k);

          // Live implied-kcal overlap check: fat*9 + carbs*4 + protein*4 vs kcal goal.
          const kcalGoal = nextTargets.kcal;
          const fG = nextTargets.fatG;
          const cG = nextTargets.netCarbsG ?? nextTargets.carbsG;
          const pG = nextTargets.proteinG;
          let overlapWarning: string | null = null;
          if (kcalGoal && (fG || cG || pG)) {
            const minOf = (t: GoalTargets[NutrientKey]) =>
              !t ? 0 : t.kind === 'target' ? t.amount : t.kind === 'range' ? (t.min ?? 0) : 0;
            const maxOf = (t: GoalTargets[NutrientKey]) =>
              !t ? Infinity : t.kind === 'target' ? Infinity : t.amount;
            const impliedMin = Math.round(minOf(fG) * 9 + minOf(cG) * 4 + minOf(pG) * 4);
            const impliedMax =
              Number.isFinite(maxOf(fG)) && Number.isFinite(maxOf(cG)) && Number.isFinite(maxOf(pG))
                ? Math.round(maxOf(fG) * 9 + maxOf(cG) * 4 + maxOf(pG) * 4)
                : Infinity;
            const kcalMin = minOf(kcalGoal);
            const kcalMax = maxOf(kcalGoal);
            if (impliedMin > kcalMax + 25) {
              overlapWarning = `Macro minimums imply at least ~${impliedMin} kcal, which exceeds your ${Math.round(kcalMax)} kcal ceiling.`;
            } else if (Number.isFinite(impliedMax) && impliedMax < kcalMin - 25) {
              overlapWarning = `Macro limits cap out at ~${impliedMax} kcal, below your ${Math.round(kcalMin)} kcal floor.`;
            }
          }

          return (
            <>
              {overlapWarning && (
                <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-200">
                  {overlapWarning}
                </p>
              )}
              {removedLabels.length > 0 && (
                <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12px] text-ink">
                  Saving will remove goal for: <strong>{removedLabels.join(', ')}</strong>.
                </p>
              )}
            </>
          );
        })()}

        {save.error instanceof ApiError && <ErrorNote>{save.error.message}</ErrorNote>}

        <Button type="submit" className="w-full" disabled={!complete || save.isPending}>
          {save.isPending ? 'Saving…' : save.isSuccess ? 'Saved' : 'Save goal'}
        </Button>
      </form>
    </Disclosure>
  );
}

const PRIMARY_GOAL_KEYS = ['kcal', 'fatG', 'netCarbsG', 'proteinG', 'fiberG'] as const;

type GoalRow = { min: string; amount: string; kind: GoalKind };
type GoalForm = Partial<Record<NutrientKey, GoalRow>>;

/** A goal as form rows; calories, fat, net carbs and protein are always shown. */
function formOf(targets: GoalTargets | null): GoalForm {
  const out: GoalForm = {};
  const promoteCarbsToNet = Boolean(targets?.carbsG && !targets.netCarbsG);
  for (const n of NUTRIENTS) {
    if (promoteCarbsToNet && n.key === 'carbsG') continue;
    const t =
      promoteCarbsToNet && n.key === 'netCarbsG' ? targets?.carbsG : targets?.[n.key];
    if (t) {
      out[n.key] = {
        min: t.min !== undefined ? String(round(t.min)) : '',
        amount: String(round(t.amount)),
        kind: t.kind,
      };
    } else if (targets === null && PRIMARY_GOAL_KEYS.includes(n.key as never)) {
      out[n.key] = { min: '', amount: '', kind: defaultGoalKind(n.key) };
    }
  }
  return out;
}

/** The rows with an amount, as the goal to save; calories are whole. */
function targetsOf(form: GoalForm): GoalTargets {
  const out: GoalTargets = {};
  for (const n of NUTRIENTS) {
    const r = form[n.key];
    if (!r || r.amount.trim() === '') continue;
    const amount = Number(r.amount);
    if (!(amount > 0)) continue;
    const cleanAmount = n.key === 'kcal' ? Math.round(amount) : amount;
    if (r.kind === 'range') {
      const min = Number(r.min);
      if (!(min > 0 && min < amount)) continue;
      out[n.key] = {
        min: n.key === 'kcal' ? Math.round(min) : min,
        amount: cleanAmount,
        kind: 'range',
      };
    } else {
      out[n.key] = { amount: cleanAmount, kind: r.kind };
    }
  }
  return out;
}

/** Limit (≤), target floor (≥), or range (min–max). */
function KindToggle({
  label,
  kind,
  onChange,
  className = 'mt-1.5',
}: {
  label: string;
  kind: GoalKind;
  onChange: (kind: GoalKind) => void;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={`${label}: limit, target, or range`}
      className={`grid grid-cols-3 gap-1 ${className}`}
    >
      {(
        [
          ['limit', 'Limit ≤'],
          ['target', 'Target ≥'],
          ['range', 'Range'],
        ] as const
      ).map(([k, text]) => (
        <button
          key={k}
          type="button"
          onClick={() => onChange(k)}
          aria-pressed={kind === k}
          className={`min-h-8 rounded-lg border px-1.5 text-[11px] ${
            kind === k
              ? 'border-accent bg-accent-soft text-accent font-medium'
              : 'border-line text-muted'
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function MealSlotsCard() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const profile = useProfile();
  const slots = useMealSlots(true);
  const [newName, setNewName] = useState('');
  const [newTime, setNewTime] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editTime, setEditTime] = useState('');
  const [armedRemoveId, setArmedRemoveId] = useState<string | null>(null);

  const settle = () => {
    void qc.invalidateQueries({ queryKey: ['meal-slots'] });
    void qc.invalidateQueries({ queryKey: ['day'] });
    void qc.invalidateQueries({ queryKey: ['default-meals'] });
    void qc.invalidateQueries({ queryKey: ['summary'] });
  };

  const toggleAuto = useMutation({
    mutationFn: (defaultsAutoEaten: boolean) => {
      const p = profile.data;
      if (!p) throw new Error('Profile not loaded yet.');
      return api.saveProfile({ ...p, defaultsAutoEaten });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.profile });
      void qc.invalidateQueries({ queryKey: ['day'] });
      void qc.invalidateQueries({ queryKey: ['summary'] });
    },
  });

  const createSlot = useMutation({
    mutationFn: () =>
      api.createMealSlot({
        name: newName.trim(),
        defaultTime: newTime.trim() ? newTime.trim() : null,
      }),
    onSuccess: () => {
      setNewName('');
      setNewTime('');
      settle();
    },
  });

  const updateSlot = useMutation({
    mutationFn: (vars: { id: string; name: string; defaultTime: string | null }) =>
      api.updateMealSlot(vars.id, {
        name: vars.name.trim(),
        defaultTime: vars.defaultTime,
      }),
    onSuccess: () => {
      setEditingId(null);
      settle();
    },
  });

  const deleteSlot = useMutation({
    mutationFn: api.deleteMealSlot,
    onSuccess: settle,
  });

  const restoreSlot = useMutation({
    mutationFn: (id: string) => api.updateMealSlot(id, { archived: false }),
    onSuccess: settle,
  });

  const reorder = useMutation({
    mutationFn: api.reorderMealSlots,
    onSuccess: settle,
  });

  const allSlotRows = slots.data ?? [];
  const list = allSlotRows.filter((s) => !s.archivedAt);
  const archivedList = allSlotRows.filter((s) => Boolean(s.archivedAt));
  const move = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= list.length) return;
    const ids = list.map((s) => s.id);
    const tmp = ids[idx]!;
    ids[idx] = ids[nextIdx]!;
    ids[nextIdx] = tmp;
    reorder.mutate(ids);
  };

  const error = [
    toggleAuto.error,
    createSlot.error,
    updateSlot.error,
    deleteSlot.error,
    reorder.error,
  ].find((e) => e instanceof ApiError);

  return (
    <Disclosure
      title="Meal slots & defaults"
      hint={list.length ? `${list.length} ${list.length === 1 ? 'slot' : 'slots'}` : undefined}
      description="Customize your meal slots (e.g. a single 4 PM Meal) and configure default meals that fill every day automatically."
    >
      <div className="space-y-4">
        <Toggle
          label="Defaults count as eaten automatically"
          hint="On today and past days, default meals count as eaten without confirming. Future days always stay planned until the day arrives."
          checked={profile.data?.defaultsAutoEaten ?? true}
          disabled={!profile.data || toggleAuto.isPending}
          onChange={async (next) => {
            if (!next) {
              try {
                const preview = await api.defaultFreezePreview();
                if (preview.days > 0) {
                  const ok = window.confirm(
                    `Turning this off will freeze auto-eaten defaults on ${preview.days} past ${
                      preview.days === 1 ? 'day' : 'days'
                    } (${preview.entries} ${
                      preview.entries === 1 ? 'entry' : 'entries'
                    }) into real logged entries. Continue?`,
                  );
                  if (!ok) return;
                }
              } catch {
                // fall through and let saveProfile handle errors
              }
            }
            toggleAuto.mutate(next);
          }}
        />

        <Button
          type="button"
          variant="ghost"
          className="w-full"
          onClick={() => navigate('/defaults')}
        >
          Edit default meals →
        </Button>

        <div>
          <p className="text-muted mb-2 text-[13px] font-medium">Your meal slots</p>
          <ul className="divide-line divide-y">
            {list.map((slot, idx) => (
              <li key={slot.id} className="py-2">
                {editingId === slot.id ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-[1fr_auto] gap-2">
                      <Field
                        label="Name"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                      />
                      <Field
                        label="Time"
                        type="time"
                        value={editTime}
                        onChange={(e) => setEditTime(e.target.value)}
                        className="w-28"
                      />
                    </div>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        disabled={!editName.trim() || updateSlot.isPending}
                        onClick={() =>
                          updateSlot.mutate({
                            id: slot.id,
                            name: editName,
                            defaultTime: editTime.trim() ? editTime.trim() : null,
                          })
                        }
                      >
                        Save
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-ink truncate text-[14px] font-medium">
                        {slot.name}
                      </p>
                      <p className="text-faint text-[11px]">
                        {slot.defaultTime
                          ? `Usually around ${formatTime12h(slot.defaultTime, false)}`
                          : 'Any time'}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        aria-label={`Move ${slot.name} up`}
                        disabled={idx === 0 || reorder.isPending}
                        onClick={() => move(idx, -1)}
                        className="border-line text-muted grid size-8 place-items-center rounded-lg border text-xs disabled:opacity-30"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${slot.name} down`}
                        disabled={idx === list.length - 1 || reorder.isPending}
                        onClick={() => move(idx, 1)}
                        className="border-line text-muted grid size-8 place-items-center rounded-lg border text-xs disabled:opacity-30"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(slot.id);
                          setEditName(slot.name);
                          setEditTime(slot.defaultTime ?? '');
                        }}
                        className="text-accent px-2 text-[12px] underline underline-offset-4"
                      >
                        Edit
                      </button>
                      {list.length > 1 && (
                        <button
                          type="button"
                          aria-label={`Remove ${slot.name}`}
                          disabled={deleteSlot.isPending}
                          onClick={() => {
                            if (armedRemoveId !== slot.id) {
                              setArmedRemoveId(slot.id);
                              window.setTimeout(
                                () =>
                                  setArmedRemoveId((cur) =>
                                    cur === slot.id ? null : cur,
                                  ),
                                4000,
                              );
                              return;
                            }
                            setArmedRemoveId(null);
                            deleteSlot.mutate(slot.id);
                          }}
                          className={`text-danger px-1 text-[12px] underline underline-offset-4 ${
                            armedRemoveId === slot.id ? 'font-semibold' : ''
                          }`}
                        >
                          {armedRemoveId === slot.id ? 'Tap again' : 'Remove'}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>

        <form
          className="space-y-2 border-line border-t pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (newName.trim()) createSlot.mutate();
          }}
        >
          <p className="text-muted text-[13px] font-medium">Add a meal slot</p>
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <Field
              label="Name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="4 PM Meal"
            />
            <Field
              label="Time (opt.)"
              type="time"
              value={newTime}
              onChange={(e) => setNewTime(e.target.value)}
              className="w-28"
            />
          </div>
          <Button
            type="submit"
            variant="ghost"
            className="w-full"
            disabled={!newName.trim() || createSlot.isPending}
          >
            {createSlot.isPending ? 'Adding…' : 'Add meal slot'}
          </Button>
        </form>

        {archivedList.length > 0 && (
          <div className="border-line space-y-1.5 border-t pt-3">
            <p className="text-faint text-[12px] font-medium">Archived meal slots</p>
            <ul className="divide-line divide-y">
              {archivedList.map((s) => (
                <li
                  key={s.id}
                  className="flex items-center justify-between gap-2 py-1.5 text-[13px]"
                >
                  <span className="text-muted truncate">{s.name}</span>
                  <button
                    type="button"
                    disabled={restoreSlot.isPending}
                    onClick={() => restoreSlot.mutate(s.id)}
                    className="text-accent shrink-0 text-[12px] font-medium underline underline-offset-4"
                  >
                    Restore
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {error instanceof ApiError && <ErrorNote>{error.message}</ErrorNote>}
      </div>
    </Disclosure>
  );
}

function ProfileCard() {
  const qc = useQueryClient();
  const profile = useProfile();
  const [sex, setSex] = useState<Sex | ''>('');
  const [birthDate, setBirthDate] = useState('');
  const [heightFt, setHeightFt] = useState('');
  const [heightIn, setHeightIn] = useState('');
  const [activityLevel, setActivityLevel] = useState<ActivityLevel | ''>('');
  const [targetWeight, setTargetWeight] = useState('');
  const [scaleMinLb, setScaleMinLb] = useState('');
  const [scaleMaxLb, setScaleMaxLb] = useState('');
  const [scaleWindowDirty, setScaleWindowDirty] = useState(false);
  const [formDirty, setFormDirty] = useState(false);
  const hydratedRef = useRef(false);

  useEffect(() => {
    if (!profile.data) return;
    // Do not clobber in-progress edits on background refetches.
    if (hydratedRef.current && (formDirty || scaleWindowDirty)) return;
    hydratedRef.current = true;
    setSex(profile.data.sex ?? '');
    setBirthDate(profile.data.birthDate ?? '');
    if (profile.data.heightCm === null) {
      setHeightFt('');
      setHeightIn('');
    } else {
      const { feet, inches } = cmToFtIn(profile.data.heightCm);
      setHeightFt(String(feet));
      setHeightIn(String(inches));
    }
    setActivityLevel(profile.data.activityLevel ?? '');
    setTargetWeight(
      profile.data.targetWeightKg === null
        ? ''
        : String(round(kgToLb(profile.data.targetWeightKg))),
    );
    setScaleMinLb(
      profile.data.scaleMinLb === null || profile.data.scaleMinLb === undefined
        ? ''
        : String(round(profile.data.scaleMinLb, 1)),
    );
    setScaleMaxLb(
      profile.data.scaleMaxLb === null || profile.data.scaleMaxLb === undefined
        ? ''
        : String(round(profile.data.scaleMaxLb, 1)),
    );
    setScaleWindowDirty(false);
    setFormDirty(false);
  }, [profile.data, formDirty, scaleWindowDirty]);

  const parsedScaleMin =
    scaleMinLb.trim() === '' ? null : round(Number(scaleMinLb.replace(',', '.')), 1);
  const parsedScaleMax =
    scaleMaxLb.trim() === '' ? null : round(Number(scaleMaxLb.replace(',', '.')), 1);
  const scaleWindowInvalid =
    (parsedScaleMin !== null &&
      (!Number.isFinite(parsedScaleMin) || parsedScaleMin < 50 || parsedScaleMin > 500)) ||
    (parsedScaleMax !== null &&
      (!Number.isFinite(parsedScaleMax) || parsedScaleMax < 50 || parsedScaleMax > 500)) ||
    (parsedScaleMin !== null && parsedScaleMax === null) ||
    (parsedScaleMin === null && parsedScaleMax !== null) ||
    (parsedScaleMin !== null &&
      parsedScaleMax !== null &&
      parsedScaleMin >= parsedScaleMax);

  const heightEmpty = heightFt.trim() === '' && heightIn.trim() === '';
  const parsedFt = heightFt.trim() === '' ? 0 : Number(heightFt.replace(',', '.'));
  const parsedIn = heightIn.trim() === '' ? 0 : Number(heightIn.replace(',', '.'));
  const computedHeightCm = heightEmpty ? null : ftInToCm(parsedFt, parsedIn);
  const heightInvalid =
    !heightEmpty &&
    (!Number.isFinite(parsedFt) ||
      !Number.isFinite(parsedIn) ||
      parsedFt < 0 ||
      parsedIn < 0 ||
      parsedIn >= 12 ||
      computedHeightCm === null ||
      computedHeightCm < 50 ||
      computedHeightCm > 260);

  const save = useMutation({
    mutationFn: () =>
      api.saveProfile({
        sex: sex === '' ? null : sex,
        birthDate: birthDate === '' ? null : birthDate,
        heightCm: computedHeightCm,
        activityLevel: activityLevel === '' ? null : activityLevel,
        // Empty clears the goal, which is how you turn the projection off.
        targetWeightKg:
          targetWeight.trim() === ''
            ? null
            : round(lbToKg(Number(targetWeight.replace(',', '.'))), 4),
        ...(scaleWindowDirty
          ? { scaleMinLb: parsedScaleMin, scaleMaxLb: parsedScaleMax }
          : {}),
        // Carried through untouched: they belong to Food sources, and a PUT of
        // the whole profile would otherwise reset them whenever this is saved.
        useOff: profile.data?.useOff ?? true,
        useOffBarcode: profile.data?.useOffBarcode ?? true,
        useUsda: profile.data?.useUsda ?? true,
        useFatsecret: profile.data?.useFatsecret ?? true,
      }),
    onSuccess: () => {
      hydratedRef.current = false;
      setFormDirty(false);
      setScaleWindowDirty(false);
      void qc.invalidateQueries({ queryKey: keys.profile });
      void qc.invalidateQueries({ queryKey: ['tdee'] });
    },
  });

  const blockScaleSave = scaleWindowDirty && scaleWindowInvalid;

  return (
    <Disclosure
      title="About you"
      hint={
        profile.data?.targetWeightKg
          ? `${round(kgToLb(profile.data.targetWeightKg))} lb goal`
          : undefined
      }
      description="Used to estimate your daily energy use, and to work out when your weight goal is in reach."
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!heightInvalid && !blockScaleSave) save.mutate();
        }}
      >
        <Select
          label="Sex"
          value={sex}
          onChange={(v) => {
            setSex(v as Sex | '');
            setFormDirty(true);
          }}
          options={SEXES.map((s) => [s, s === 'male' ? 'Male' : 'Female'])}
        />
        <Field
          label="Date of birth"
          type="date"
          value={birthDate}
          onChange={(e) => {
            setBirthDate(e.target.value);
            setFormDirty(true);
          }}
        />
        <div>
          <span className="text-muted mb-1.5 block text-[13px] font-medium">Height</span>
          <div className="grid grid-cols-2 gap-2">
            <StepperField
              compact
              label="Feet"
              suffix="ft"
              step={1}
              min={1}
              max={8}
              dp={0}
              inputMode="numeric"
              value={heightFt}
              placeholder="5"
              invalid={heightInvalid}
              onChange={(v) => {
                setHeightFt(v);
                setFormDirty(true);
              }}
            />
            <StepperField
              compact
              label="Inches"
              suffix="in"
              step={0.5}
              min={0}
              max={11.5}
              dp={1}
              inputMode="decimal"
              value={heightIn}
              placeholder="10"
              invalid={heightInvalid}
              onChange={(v) => {
                setHeightIn(v);
                setFormDirty(true);
              }}
            />
          </div>
          {heightInvalid && (
            <p className="text-danger mt-1 text-xs">
              Enter a valid height (inches must be under 12).
            </p>
          )}
        </div>
        <Select
          label="Activity level"
          value={activityLevel}
          onChange={(v) => {
            setActivityLevel(v as ActivityLevel | '');
            setFormDirty(true);
          }}
          options={ACTIVITY_LEVEL_KEYS.map((k) => [k, ACTIVITY_LABELS[k]])}
        />
        <StepperField
          label="Goal weight"
          suffix="lb"
          step={1}
          min={50}
          max={700}
          dp={1}
          inputMode="decimal"
          value={targetWeight}
          onChange={(v) => {
            setTargetWeight(v);
            setFormDirty(true);
          }}
          placeholder="—"
          hint="Trends marks this on the weight chart and estimates when your trend reaches it. Leave empty for no goal."
        />

        <div>
          <span className="text-muted mb-1.5 block text-[13px] font-medium">
            Body scale acceptance window (optional)
          </span>
          <div className="grid grid-cols-2 gap-2">
            <StepperField
              compact
              label="Min"
              suffix="lb"
              step={5}
              min={50}
              max={500}
              dp={1}
              inputMode="decimal"
              value={scaleMinLb}
              placeholder="Auto"
              invalid={scaleWindowInvalid}
              onChange={(v) => {
                setScaleWindowDirty(true);
                setScaleMinLb(v);
              }}
            />
            <StepperField
              compact
              label="Max"
              suffix="lb"
              step={5}
              min={50}
              max={500}
              dp={1}
              inputMode="decimal"
              value={scaleMaxLb}
              placeholder="Auto"
              invalid={scaleWindowInvalid}
              onChange={(v) => {
                setScaleWindowDirty(true);
                setScaleMaxLb(v);
              }}
            />
          </div>
          {scaleWindowInvalid && (
            <p className="text-danger mt-1 text-xs">
              Enter both min and max between 50–500 lb (min &lt; max), or leave both blank for Auto.
            </p>
          )}
          <p className="text-faint mt-1 text-[11px]">
            Leave blank for automatic ±25 lb around your recent median weight (ignores other
            household members).
          </p>
        </div>

        {save.error instanceof ApiError && <ErrorNote>{save.error.message}</ErrorNote>}

        <Button
          type="submit"
          className="w-full"
          disabled={save.isPending || heightInvalid || blockScaleSave}
        >
          {save.isPending ? 'Saving…' : save.isSuccess ? 'Saved' : 'Save'}
        </Button>
      </form>
    </Disclosure>
  );
}

function VoiceShortcutCard() {
  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://body.nickweseman.com';
  const voiceUrl = `${origin}/v1/voice/log`;
  const undoUrl = `${origin}/v1/voice/undo`;

  return (
    <Card>
      <Disclosure
        title="Voice Shortcut (Action Button)"
        hint="Log hands-free from iOS"
      >
        <div className="text-muted space-y-2.5 pt-2 text-[12px] leading-relaxed">
          <p>
            Record a voice note from your iPhone Action Button or Shortcuts without
            opening the app. Uses a revocable <strong className="text-ink">Secret phrase</strong>{' '}
            from <span className="text-ink">Agent access</span> above.
          </p>
          <div className="bg-surface border-line space-y-1 rounded-xl border p-2.5 font-mono text-[11px]">
            <p className="text-ink break-all">POST {voiceUrl}</p>
            <p className="text-faint">Header: X-API-Key: &lt;your secret phrase&gt;</p>
            <p className="text-faint">
              Body JSON: {'{"audioBase64": "<Base64>", "mimeType": "audio/m4a"}'}
            </p>
            <p className="text-faint">Undo endpoint: POST {undoUrl} ({'{"entryIds": [...]}'})</p>
          </div>
          <ol className="list-decimal space-y-1 pl-4 text-[12px]">
            <li>
              In Apple Shortcuts: <strong className="text-ink">Record Audio</strong> (Finish: On Tap).
            </li>
            <li>
              <strong className="text-ink">Base64 Encode</strong> the recorded audio (Line Breaks: None).
            </li>
            <li>
              <strong className="text-ink">Get Contents of URL</strong> → POST JSON to{' '}
              <code className="text-ink">{voiceUrl}</code> with header{' '}
              <code className="text-ink">X-API-Key</code>.
            </li>
            <li>
              <strong className="text-ink">Show Notification</strong> using{' '}
              <code className="text-ink">summary</code> from the JSON response (or{' '}
              <code className="text-ink">error</code> if something failed).
            </li>
            <li>
              Optional: <strong className="text-ink">Choose from Menu</strong> (“Done” / “Open app” →{' '}
              <code className="text-ink">appUrl</code> / “Undo” → POST{' '}
              <code className="text-ink">entryIds</code> to <code className="text-ink">/v1/voice/undo</code>).
            </li>
          </ol>
        </div>
      </Disclosure>
    </Card>
  );
}

function FoodScaleCard() {
  const scale = useFoodScale();
  const hint = !scale.supported
    ? 'Bluefy'
    : scale.status === 'connected'
      ? scale.reading && scale.reading.grams !== null
        ? `${round(scale.reading.grams, 1)} g`
        : 'Connected'
      : scale.status === 'connecting'
        ? 'Connecting…'
        : 'Not connected';

  return (
    <Disclosure
      title="Food scale"
      hint={hint}
      description="Stream live grams from an Etekcity Nutrition Scale directly into the logging screen."
    >
      {!scale.supported ? (
        <p className="text-muted text-[13px]">
          This browser doesn't support Web Bluetooth (iOS Safari and Edge don't). To weigh
          food live on iPhone, open <span className="text-ink">body.nickweseman.com</span>{' '}
          in <span className="text-ink font-medium">Bluefy</span>, turn on the scale, and
          close VeSync. Manual gram entry works in every browser.
        </p>
      ) : (
        <div className="space-y-3">
          {scale.status === 'connected' ? (
            <div className="bg-surface flex items-center justify-between gap-3 rounded-xl px-3.5 py-3">
              <div>
                <p className="text-ink text-sm font-medium">
                  {scale.deviceName ?? 'Etekcity Nutrition Scale'}
                </p>
                <p className="text-muted mt-0.5 text-[13px]">
                  {scale.reading === null
                    ? 'Waiting for a reading…'
                    : scale.reading.grams !== null
                      ? `${round(scale.reading.grams, 1)} g · ${scale.reading.settled ? 'Stable' : 'Settling'}`
                      : `${round(scale.reading.value, 1)} ${scale.reading.unit} (switch scale to g)`}
                </p>
              </div>
              <Button variant="ghost" onClick={() => scale.disconnect()}>
                Disconnect
              </Button>
            </div>
          ) : (
            <Button
              className="w-full"
              disabled={scale.status === 'connecting'}
              onClick={() => void scale.connect({ preferReconnect: scale.canReconnect })}
            >
              {scale.status === 'connecting'
                ? 'Connecting…'
                : scale.canReconnect
                  ? 'Reconnect food scale'
                  : 'Connect food scale'}
            </Button>
          )}
          {scale.error && <ErrorNote>{scale.error}</ErrorNote>}
          <p className="text-faint text-xs">
            Turn the scale on first and close VeSync on your phone (the scale accepts one
            Bluetooth connection at a time).
          </p>
        </div>
      )}
    </Disclosure>
  );
}

function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
}) {
  const id = useId();
  return (
    <div className="block">
      <label htmlFor={id} className="text-muted mb-1.5 block text-[13px] font-medium">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="bg-surface border-line text-ink min-h-11 w-full rounded-xl border px-3 focus:border-accent focus:outline-none"
      >
        <option value="">Not set</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}
