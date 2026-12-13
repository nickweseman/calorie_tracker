import {
  ACTIVITY_LEVEL_KEYS,
  defaultGoalKind,
  kgToLb,
  lbToKg,
  MACRO_KEYS,
  NUTRIENTS,
  round,
  SEXES,
  WEIGHT_GOALS,
  type WeightGoal,
  type ActivityLevel,
  type GoalKind,
  type GoalTargets,
  type NutrientKey,
  type Sex,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import {
  Button,
  Card,
  Disclosure,
  ErrorNote,
  Field,
  Toggle,
} from '../components/ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { buildDate, commit, version } from '../lib/version.ts';
import { keys, useGoals, useMe, useProfile } from '../lib/queries.ts';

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
        <GoalsCard />
        <ProfileCard />

        <AgentAccessCard />

        <FoodSourcesCard />

        <ExportCard />

        <VersionCard />

        <Card>
          {/* Attribution for the shared food data. */}
          <h2 className="text-ink mb-1 text-[15px] font-semibold">Data sources</h2>
          <p className="text-muted text-[13px]">
            Branded products from{' '}
            <a
              href="https://world.openfoodfacts.org/"
              target="_blank"
              rel="noreferrer noopener"
              className="text-accent underline underline-offset-4"
            >
              Open Food Facts
            </a>
            .
          </p>
        </Card>

        <Card>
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
        </Card>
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
      description="Let an AI assistant search foods, log meals, and read back today and yesterday — including moving or removing entries it got wrong. It cannot change older days, see your weight, or change your account."
    >
      <div className="bg-surface border-line mb-4 rounded-xl border p-3">
        <p className="text-muted mb-1 text-[11px] font-medium">Address</p>
        <p className="text-ink nums text-[13px] break-all">{mcpUrl}</p>
        <p className="text-faint mt-1.5 text-[11px]">
          Paste this into Claude as a custom connector and approve it in the browser. No
          phrase needed.
        </p>
      </div>

      <div className="mb-4">
        <Toggle
          label="Read earlier days"
          hint="Lets every connected assistant read your whole food log, not just today and yesterday. Older days still can't be changed."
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
                  onClick={() => disconnect.mutate(c.clientId)}
                  className="text-danger min-h-11 shrink-0 px-1 text-[13px] underline underline-offset-4"
                >
                  Disconnect
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {saved && (
        <div className="border-accent/40 bg-accent-soft mb-4 rounded-xl border p-3">
          <p className="text-ink mb-2 text-[13px] font-medium">
            Saved. Write it down if you won't remember it — it isn't shown again.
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
          label="Secret phrase"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          placeholder="orchard-totem-rust"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          hint="For clients that can't sign in through a browser, such as Claude Code. A few words you'll remember; one word on its own is too easy to guess."
        />
        <button
          type="button"
          onClick={() => suggest.mutate()}
          className="text-accent min-h-11 px-1 text-[13px] underline underline-offset-4"
        >
          {suggest.isPending ? 'Thinking…' : 'Suggest one for me'}
        </button>

        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Field
              label="Which agent?"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Claude"
            />
          </div>
          <Button type="submit" disabled={create.isPending || !secret.trim()}>
            {create.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </form>

      {create.error instanceof ApiError && (
        <p className="mt-2">
          <ErrorNote>{create.error.message}</ErrorNote>
        </p>
      )}

      {(tokens.data?.length ?? 0) > 0 && (
        <ul className="divide-line mt-4 divide-y">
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
                onClick={() => revoke.mutate(t.id)}
                className="text-danger min-h-11 shrink-0 px-1 text-[13px] underline underline-offset-4"
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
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
  const on = [useUsda, useFatsecret, useOff, useOffBarcode].filter(Boolean).length;
  const busy = !profile.data || save.isPending;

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
          hint="Looks the barcode up there. Off means only products already stored here are found; anything else goes to manual entry."
          checked={useOffBarcode}
          disabled={busy}
          onChange={(next) => save.mutate({ useOffBarcode: next })}
        />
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
  const download = useMutation({
    mutationFn: api.exportData,
    onSuccess: ({ blob, filename }) => {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      // Revoking immediately can cancel the download on some browsers.
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
  });

  return (
    <Disclosure
      title="Your data"
      description="Everything you have logged, as a JSON file: your foods, entries, weights, goals and profile."
    >
      {download.error instanceof ApiError && (
        <p className="mb-3">
          <ErrorNote>{download.error.message}</ErrorNote>
        </p>
      )}
      <Button
        variant="ghost"
        className="w-full"
        disabled={download.isPending}
        onClick={() => download.mutate()}
      >
        {download.isPending ? 'Preparing…' : 'Download my data'}
      </Button>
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
                    <Field
                      label="Min"
                      suffix={n.unit}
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
                      onChange={(e) => set(n.key, { ...row, min: e.target.value })}
                    />
                    <Field
                      label="Max"
                      suffix={n.unit}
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
                      onChange={(e) => set(n.key, { ...row, amount: e.target.value })}
                    />
                  </div>
                ) : (
                  <Field
                    label={row.kind === 'target' ? 'At least' : 'At most'}
                    suffix={n.unit}
                    inputMode="decimal"
                    value={row.amount}
                    onChange={(e) => set(n.key, { ...row, amount: e.target.value })}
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
                      <Field
                        label="Min"
                        suffix={n.unit}
                        inputMode="decimal"
                        value={row.min}
                        onChange={(e) => set(n.key, { ...row, min: e.target.value })}
                      />
                      <Field
                        label="Max"
                        suffix={n.unit}
                        inputMode="decimal"
                        value={row.amount}
                        onChange={(e) => set(n.key, { ...row, amount: e.target.value })}
                      />
                    </div>
                  ) : (
                    <Field
                      label={row.kind === 'target' ? 'At least' : 'At most'}
                      suffix={n.unit}
                      inputMode="decimal"
                      value={row.amount}
                      onChange={(e) => set(n.key, { ...row, amount: e.target.value })}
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

        {save.error instanceof ApiError && <ErrorNote>{save.error.message}</ErrorNote>}

        <Button type="submit" className="w-full" disabled={!complete || save.isPending}>
          {save.isPending ? 'Saving…' : save.isSuccess ? 'Saved' : 'Save goal'}
        </Button>
      </form>
    </Disclosure>
  );
}

const PRIMARY_GOAL_KEYS = ['kcal', 'fatG', 'netCarbsG', 'proteinG'] as const;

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

function ProfileCard() {
  const qc = useQueryClient();
  const profile = useProfile();
  const [sex, setSex] = useState<Sex | ''>('');
  const [birthDate, setBirthDate] = useState('');
  const [heightCm, setHeightCm] = useState('');
  const [activityLevel, setActivityLevel] = useState<ActivityLevel | ''>('');
  const [targetWeight, setTargetWeight] = useState('');

  useEffect(() => {
    if (!profile.data) return;
    setSex(profile.data.sex ?? '');
    setBirthDate(profile.data.birthDate ?? '');
    setHeightCm(profile.data.heightCm === null ? '' : String(profile.data.heightCm));
    setActivityLevel(profile.data.activityLevel ?? '');
    setTargetWeight(
      profile.data.targetWeightKg === null
        ? ''
        : String(round(kgToLb(profile.data.targetWeightKg))),
    );
  }, [profile.data]);

  const save = useMutation({
    mutationFn: () =>
      api.saveProfile({
        sex: sex === '' ? null : sex,
        birthDate: birthDate === '' ? null : birthDate,
        heightCm: heightCm === '' ? null : Number(heightCm),
        activityLevel: activityLevel === '' ? null : activityLevel,
        // Empty clears the goal, which is how you turn the projection off.
        targetWeightKg:
          targetWeight.trim() === ''
            ? null
            : round(lbToKg(Number(targetWeight.replace(',', '.'))), 4),
        // Carried through untouched: they belong to Food sources, and a PUT of
        // the whole profile would otherwise reset them whenever this is saved.
        useOff: profile.data?.useOff ?? true,
        useOffBarcode: profile.data?.useOffBarcode ?? true,
        useUsda: profile.data?.useUsda ?? true,
        useFatsecret: profile.data?.useFatsecret ?? true,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.profile });
      void qc.invalidateQueries({ queryKey: ['tdee'] });
    },
  });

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
          save.mutate();
        }}
      >
        <Select
          label="Sex"
          value={sex}
          onChange={(v) => setSex(v as Sex | '')}
          options={SEXES.map((s) => [s, s === 'male' ? 'Male' : 'Female'])}
        />
        <Field
          label="Date of birth"
          type="date"
          value={birthDate}
          onChange={(e) => setBirthDate(e.target.value)}
        />
        <Field
          label="Height"
          suffix="cm"
          inputMode="decimal"
          value={heightCm}
          onChange={(e) => setHeightCm(e.target.value)}
        />
        <Select
          label="Activity level"
          value={activityLevel}
          onChange={(v) => setActivityLevel(v as ActivityLevel | '')}
          options={ACTIVITY_LEVEL_KEYS.map((k) => [k, ACTIVITY_LABELS[k]])}
        />
        <Field
          label="Goal weight"
          suffix="lb"
          inputMode="decimal"
          value={targetWeight}
          onChange={(e) => setTargetWeight(e.target.value)}
          placeholder="—"
          hint="Trends marks this on the weight chart and estimates when your trend reaches it. Leave empty for no goal."
        />

        {save.error instanceof ApiError && <ErrorNote>{save.error.message}</ErrorNote>}

        <Button type="submit" className="w-full" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : save.isSuccess ? 'Saved' : 'Save'}
        </Button>
      </form>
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
