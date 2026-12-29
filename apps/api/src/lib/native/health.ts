import { createHash } from 'node:crypto';
import {
  addDays,
  round,
  toDateKey,
  type HealthMetricType,
  type nativeHealthAckBody,
  type nativeHealthDeletedBody,
  type nativeHealthUploadBody,
  type nativeSettingsBody,
  type nativeWriterBody,
} from '@eats/shared';
import { and, asc, count, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Database } from '../../db/client.ts';
import {
  biometrics,
  defaultMeals,
  healthkitDerived,
  healthkitLedger,
  healthkitOps,
  logEntries,
  mealSlots,
  nativeAccounts,
  weights,
  weightTombstones,
} from '../../db/schema.ts';
import { importHealthData, isOwnHealthSource } from '../apple-health.ts';
import { defaultTimeOnDate, resolveDay } from '../planning.ts';
import { nativeAccount, type NativeAccount } from './auth.ts';

/**
 * The server's half of HealthKit sync.
 *
 * Most edits never touch the phone (the web app, MCP, voice, a delete on the
 * PC), so the database queues every change and the phone works the queue off
 * whenever it runs. The ledger remembers what Health was last told, which is
 * what lets a sample deleted in the Health app stay deleted.
 */

export type HealthEntityKind = 'entry' | 'weight' | 'default' | 'waist';

/** Values for one entry. A missing key is unknown, not zero. */
export interface HealthValues {
  kcal?: number;
  proteinG?: number;
  fatG?: number;
  /** Total carbohydrate, never net: fiber is written beside it. */
  carbsG?: number;
  fiberG?: number;
  sugarG?: number;
  sodiumMg?: number;
  weightKg?: number;
  waistCm?: number;
}

export interface HealthOp {
  entityKind: HealthEntityKind;
  entityId: string;
  revision: number;
  op: 'write' | 'delete';
  at?: string;
  measuredOn?: string;
  values?: HealthValues;
  /** Nutrients the entry does not know. */
  partial?: string[];
}

/** Writes run only while the one-writer check stands accepted. */
export const healthWritesOn = (a: NativeAccount | null): boolean =>
  Boolean(a?.healthFrom && a.writerAcceptedAt);

/**
 * When a sample happened: the time on the entry, if that is a time on the
 * entry's own day that somebody recorded; otherwise the slot's usual time on
 * that day. Marking breakfast eaten at 9 PM still lands at breakfast.
 */
export function sampleTime(entry: {
  loggedOn: string;
  eatenAt: Date;
  eatenAtInferred: boolean;
  slotTime: string | null;
}): Date {
  if (!entry.eatenAtInferred && toDateKey(entry.eatenAt) === entry.loggedOn) return entry.eatenAt;
  return defaultTimeOnDate(entry.loggedOn, entry.slotTime);
}

type NutrientRow = {
  kcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
  fiberG: number | null;
  sugarsG: number | null;
  sodiumMg: number | null;
};

function nutritionValues(
  n: NutrientRow,
  optional: readonly string[],
): { values: HealthValues; partial: string[] } {
  const values: HealthValues = {};
  const partial: string[] = [];
  const put = (key: keyof HealthValues, v: number | null | undefined) => {
    if (v === null || v === undefined) partial.push(key);
    else values[key] = round(Math.max(0, v), 3);
  };
  put('kcal', n.kcal);
  put('proteinG', n.proteinG);
  put('fatG', n.fatG);
  put('carbsG', n.carbsG);
  put('fiberG', n.fiberG);
  if (optional.includes('sugar')) put('sugarG', n.sugarsG);
  if (optional.includes('sodium')) put('sodiumMg', n.sodiumMg);
  return { values, partial };
}

/** The same default item on the same day is the same HealthKit entry. */
export function derivedId(key: string): string {
  const h = createHash('sha256').update(key).digest('hex');
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

type Snapshot = Record<string, number | string | null>;

/** How far back a default meal can still change its mind. */
const DERIVED_DAYS = 7;

/**
 * Queue changes to the things no trigger sees. Default meals count as eaten
 * without having rows, so what they say today is compared with what they
 * said last time; a slot that has since been confirmed, skipped or edited
 * drops out here, and its real rows arrive through the trigger.
 */
export async function reconcileDerived(
  db: Database,
  userId: string,
  account: NativeAccount,
  now = new Date(),
): Promise<void> {
  if (!account.healthFrom) return;
  const today = toDateKey(now);
  const earliest = addDays(today, -DERIVED_DAYS);
  const from = account.healthFrom > earliest ? account.healthFrom : earliest;
  const wantWaist = account.optionalWrites.includes('waist');

  const [known, [anyDefault], waists] = await Promise.all([
    db.select().from(healthkitDerived).where(eq(healthkitDerived.userId, userId)),
    db
      .select({ id: defaultMeals.id })
      .from(defaultMeals)
      .where(eq(defaultMeals.userId, userId))
      .limit(1),
    wantWaist
      ? db
          .select()
          .from(biometrics)
          .where(and(eq(biometrics.userId, userId), gte(biometrics.measuredOn, account.healthFrom)))
      : Promise.resolve([]),
  ]);

  const wanted = new Map<string, { kind: HealthEntityKind; id: string; date: string; snapshot: Snapshot }>();
  if (anyDefault) {
    for (let date = from; date <= today; date = addDays(date, 1)) {
      const day = await resolveDay(db, userId, date, today);
      for (const e of day.slots.flatMap((s) => s.entries)) {
        if (!e.fromDefault || e.status !== 'eaten' || !e.defaultItemId) continue;
        const id = derivedId(`${e.defaultItemId}:${date}`);
        wanted.set(`default:${id}`, {
          kind: 'default',
          id,
          date,
          snapshot: {
            at: e.eatenAt,
            name: e.food.name,
            kcal: e.kcal,
            proteinG: e.proteinG,
            fatG: e.fatG,
            carbsG: e.carbsG,
            fiberG: e.fiberG,
            sugarsG: e.sugarsG,
            sodiumMg: e.sodiumMg,
          },
        });
      }
    }
  }
  for (const w of waists) {
    if (w.waistCm === null) continue;
    wanted.set(`waist:${w.id}`, {
      kind: 'waist',
      id: w.id,
      date: w.measuredOn,
      snapshot: { at: w.measuredAt.toISOString(), waistCm: w.waistCm },
    });
  }

  // jsonb gives its keys back in its own order.
  const print = (s: Snapshot | null) =>
    s === null ? null : JSON.stringify(Object.entries(s).sort(([a], [b]) => (a < b ? -1 : 1)));
  const knownByKey = new Map(known.map((k) => [`${k.entityKind}:${k.entityId}`, k]));

  const changes: { kind: HealthEntityKind; id: string; date: string; revision: number; snapshot: Snapshot | null }[] = [];
  for (const [key, w] of wanted) {
    const k = knownByKey.get(key);
    if (k && print(k.snapshot ?? null) === print(w.snapshot)) continue;
    changes.push({ ...w, revision: (k?.revision ?? 0) + 1 });
  }
  for (const k of known) {
    const key = `${k.entityKind}:${k.entityId}`;
    if (wanted.has(key) || k.snapshot === null) continue;
    // Too old to have been looked at above: leave it as it is.
    if (k.entityKind === 'default' && k.date < from) continue;
    changes.push({
      kind: k.entityKind as HealthEntityKind,
      id: k.entityId,
      date: k.date,
      revision: k.revision + 1,
      snapshot: null,
    });
  }
  if (changes.length === 0) return;

  await db.transaction(async (tx) => {
    for (const c of changes) {
      await tx
        .insert(healthkitDerived)
        .values({
          userId,
          entityKind: c.kind,
          entityId: c.id,
          date: c.date,
          revision: c.revision,
          snapshot: c.snapshot,
        })
        .onConflictDoUpdate({
          target: [healthkitDerived.userId, healthkitDerived.entityKind, healthkitDerived.entityId],
          set: { revision: c.revision, snapshot: c.snapshot, date: c.date, updatedAt: new Date() },
        });
      await tx.execute(
        sql`select native_queue_health(${userId}::uuid, ${c.kind}::text, ${c.id}::uuid, ${c.revision}::int, ${c.snapshot !== null}::boolean)`,
      );
    }
  });
}

const FETCH_LIMIT = 1000;

export async function pendingHealthOps(
  db: Database,
  userId: string,
  opts: { limit?: number; now?: Date } = {},
): Promise<{ enabled: boolean; ops: HealthOp[]; pending: number; held: number; oldestAt: string | null }> {
  const now = opts.now ?? new Date();
  const account = await nativeAccount(db, userId);
  if (account?.healthFrom) await reconcileDerived(db, userId, account, now);

  const queue = await db
    .select()
    .from(healthkitOps)
    .where(eq(healthkitOps.userId, userId))
    .orderBy(asc(healthkitOps.queuedAt))
    .limit(FETCH_LIMIT);
  const oldestAt = queue[0]?.queuedAt.toISOString() ?? null;
  if (!account || !healthWritesOn(account)) {
    return { enabled: false, ops: [], pending: queue.length, held: 0, oldestAt };
  }

  const ids = (kind: HealthEntityKind) =>
    queue.filter((q) => q.entityKind === kind && q.op === 'write').map((q) => q.entityId);
  const [entryRows, weightRows, derivedRows] = await Promise.all([
    ids('entry').length
      ? db
          .select({ entry: logEntries, slotTime: mealSlots.defaultTime })
          .from(logEntries)
          .innerJoin(mealSlots, eq(mealSlots.id, logEntries.slotId))
          .where(and(eq(logEntries.userId, userId), inArray(logEntries.id, ids('entry'))))
      : [],
    ids('weight').length
      ? db
          .select()
          .from(weights)
          .where(and(eq(weights.userId, userId), inArray(weights.id, ids('weight'))))
      : [],
    db
      .select()
      .from(healthkitDerived)
      .where(eq(healthkitDerived.userId, userId)),
  ]);
  const entryById = new Map(entryRows.map((r) => [r.entry.id, r]));
  const weightById = new Map(weightRows.map((r) => [r.id, r]));
  const derivedByKey = new Map(derivedRows.map((r) => [`${r.entityKind}:${r.entityId}`, r]));

  const ops: HealthOp[] = [];
  let held = 0;
  for (const q of queue) {
    const ref = {
      entityKind: q.entityKind as HealthEntityKind,
      entityId: q.entityId,
      revision: q.revision,
    };
    if (q.op === 'delete') {
      ops.push({ ...ref, op: 'delete' });
      continue;
    }
    let at: Date;
    let measuredOn: string;
    let values: HealthValues;
    let partial: string[] = [];
    if (q.entityKind === 'entry') {
      const row = entryById.get(q.entityId);
      if (!row) continue; // Deleted since; its delete is what comes next.
      at = sampleTime({ ...row.entry, slotTime: row.slotTime });
      measuredOn = row.entry.loggedOn;
      ({ values, partial } = nutritionValues(row.entry, account.optionalWrites));
    } else if (q.entityKind === 'weight') {
      const row = weightById.get(q.entityId);
      if (!row) continue;
      at = row.measuredAt;
      measuredOn = row.measuredOn;
      values = { weightKg: round(row.weightKg, 3) };
    } else {
      const row = derivedByKey.get(`${q.entityKind}:${q.entityId}`);
      const snap = row?.snapshot;
      if (!row || !snap) continue;
      at = new Date(String(snap.at));
      measuredOn = row.date;
      if (q.entityKind === 'waist') values = { waistCm: Number(snap.waistCm) };
      else {
        ({ values, partial } = nutritionValues(
          snap as unknown as NutrientRow,
          account.optionalWrites,
        ));
      }
    }
    // Dinner counted from breakfast time is not a sample yet.
    if (at > now) {
      held++;
      continue;
    }
    ops.push({
      ...ref,
      op: 'write',
      at: at.toISOString(),
      measuredOn,
      values,
      ...(partial.length ? { partial } : {}),
    });
  }
  return {
    enabled: true,
    ops: ops.slice(0, opts.limit ?? 200),
    pending: queue.length,
    held,
    oldestAt,
  };
}

export async function ackHealthOps(
  db: Database,
  userId: string,
  body: z.infer<typeof nativeHealthAckBody>,
): Promise<{ cleared: number; failed: number }> {
  let cleared = 0;
  let failed = 0;
  await db.transaction(async (tx) => {
    for (const r of body.results) {
      // Only this exact revision: a newer change stays queued.
      const thisOp = and(
        eq(healthkitOps.userId, userId),
        eq(healthkitOps.entityKind, r.entityKind),
        eq(healthkitOps.entityId, r.entityId),
        eq(healthkitOps.revision, r.revision),
        eq(healthkitOps.op, r.op),
      );
      if (!r.ok) {
        failed++;
        await tx
          .update(healthkitOps)
          .set({ attempts: sql`${healthkitOps.attempts} + 1`, lastError: r.error ?? 'failed' })
          .where(thisOp);
        continue;
      }
      const gone = await tx.delete(healthkitOps).where(thisOp).returning({ id: healthkitOps.entityId });
      cleared += gone.length;
      const state = r.op === 'write' ? 'written' : 'deleted';
      await tx
        .insert(healthkitLedger)
        .values({
          userId,
          entityKind: r.entityKind,
          entityId: r.entityId,
          revision: r.revision,
          state,
          types: r.types,
          partial: r.partial,
          measuredOn: r.measuredOn ?? null,
        })
        .onConflictDoUpdate({
          target: [healthkitLedger.userId, healthkitLedger.entityKind, healthkitLedger.entityId],
          set: {
            revision: r.revision,
            state,
            types: r.types,
            partial: r.partial,
            ...(r.measuredOn ? { measuredOn: r.measuredOn } : {}),
            updatedAt: new Date(),
          },
          // A late answer about an old revision must not undo a newer one.
          setWhere: lte(healthkitLedger.revision, r.revision),
        });
    }
  });
  return { cleared, failed };
}

/**
 * Something was deleted in the Health app. Ours: remember it, and do not
 * write it again until the entry itself is edited. An imported weight: take
 * the row out of the log too, and never import it back.
 */
export async function healthDeleted(
  db: Database,
  userId: string,
  body: z.infer<typeof nativeHealthDeletedBody>,
): Promise<{ marked: number; removedWeights: number }> {
  let marked = 0;
  let removedWeights = 0;
  await db.transaction(async (tx) => {
    for (const ref of body.own) {
      const [row] = await tx
        .update(healthkitLedger)
        .set({ state: 'deleted_externally', updatedAt: new Date() })
        .where(
          and(
            eq(healthkitLedger.userId, userId),
            eq(healthkitLedger.entityKind, ref.entityKind),
            eq(healthkitLedger.entityId, ref.entityId),
            eq(healthkitLedger.state, 'written'),
          ),
        )
        .returning({ revision: healthkitLedger.revision });
      if (!row) continue;
      marked++;
      await tx
        .delete(healthkitOps)
        .where(
          and(
            eq(healthkitOps.userId, userId),
            eq(healthkitOps.entityKind, ref.entityKind),
            eq(healthkitOps.entityId, ref.entityId),
            lte(healthkitOps.revision, row.revision),
          ),
        );
    }
    if (body.weights.length > 0) {
      const gone = await tx
        .delete(weights)
        .where(
          and(
            eq(weights.userId, userId),
            inArray(weights.externalId, body.weights),
            inArray(weights.origin, ['apple_health', 'vesync']),
          ),
        )
        .returning({ id: weights.id });
      removedWeights = gone.length;
      await tx
        .insert(weightTombstones)
        .values(body.weights.map((externalId) => ({ userId, externalId })))
        .onConflictDoNothing();
    }
  });
  return { marked, removedWeights };
}

export async function uploadHealth(
  db: Database,
  userId: string,
  body: z.infer<typeof nativeHealthUploadBody>,
): Promise<{
  weights: { imported: number; skipped: number; tombstoned: number };
  metrics: { imported: number; updated: number; vetoed: number };
}> {
  const account = await nativeAccount(db, userId);
  const veto = new Set<string>(account?.uploadVeto ?? []);
  const out = {
    weights: { imported: 0, skipped: 0, tombstoned: 0 },
    metrics: { imported: 0, updated: 0, vetoed: 0 },
  };

  if (body.weights.length > 0) {
    const tombstones = new Set(
      (
        await db
          .select({ externalId: weightTombstones.externalId })
          .from(weightTombstones)
          .where(
            and(
              eq(weightTombstones.userId, userId),
              inArray(
                weightTombstones.externalId,
                body.weights.map((w) => w.externalId),
              ),
            ),
          )
      ).map((t) => t.externalId),
    );
    const alive = body.weights.filter((w) => !tombstones.has(w.externalId));
    out.weights.tombstoned = body.weights.length - alive.length;
    const isVesync = (w: (typeof alive)[number]) => /vesync/i.test(`${w.sourceName} ${w.bundleId}`);
    for (const origin of ['vesync', 'apple_health'] as const) {
      const batch = alive.filter((w) => isVesync(w) === (origin === 'vesync'));
      if (batch.length === 0) continue;
      const res = await importHealthData(
        db,
        userId,
        {
          weights: batch.map((w) => ({
            externalId: w.externalId,
            weightKg: w.weightKg,
            measuredAt: w.measuredAt,
            sourceName: w.sourceName,
          })),
        },
        origin,
      );
      out.weights.imported += res.weights.imported;
      out.weights.skipped +=
        res.weights.skippedConflicts + res.weights.skippedDuplicates + res.weights.skippedOwnOrigin;
    }
  }

  const metrics = body.metrics.filter((m) => !veto.has(m.type));
  out.metrics.vetoed = body.metrics.length - metrics.length;
  if (metrics.length > 0) {
    const res = await importHealthData(
      db,
      userId,
      {
        metrics: metrics.map((m) => ({
          type: m.type,
          date: m.date,
          value: m.value,
          measuredAt: m.measuredAt,
          sourceName: m.sourceName && isOwnHealthSource(m.sourceName) ? undefined : m.sourceName,
          // One row per day for totals, one per workout for workouts.
          externalId: m.type === 'workout' ? m.externalId : `${m.type}:${m.date}`,
          metadata: m.metadata,
        })),
      },
      'apple_health',
    );
    out.metrics.imported = res.metrics.imported;
    out.metrics.updated = res.metrics.updated;
  }
  return out;
}

export class WriterNotAccepted extends Error {}

export async function setWriterState(
  db: Database,
  userId: string,
  body: z.infer<typeof nativeWriterBody>,
): Promise<void> {
  // "None found" with a list, or the reverse, would be a lie to act on.
  const state = body.writers.length > 0 ? 'writers_found' : body.state;
  await db
    .update(nativeAccounts)
    .set({
      writerState: state === 'writers_found' && body.writers.length === 0 ? 'cannot_see' : state,
      writers: body.writers,
      updatedAt: new Date(),
    })
    .where(eq(nativeAccounts.userId, userId));
}

export async function updateNativeSettings(
  db: Database,
  userId: string,
  body: z.infer<typeof nativeSettingsBody>,
  now = new Date(),
): Promise<void> {
  const account = await nativeAccount(db, userId);
  if (!account) throw new WriterNotAccepted('No phone is paired.');
  const set: Partial<typeof nativeAccounts.$inferInsert> = { updatedAt: now };
  if (body.optionalWrites) set.optionalWrites = body.optionalWrites;
  if (body.uploadVeto) set.uploadVeto = body.uploadVeto;
  if (body.bandLb !== undefined) set.bandLb = body.bandLb;
  if (body.checklist) set.checklist = { ...account.checklist, ...body.checklist };

  const turningOn = body.healthWrites === true && !healthWritesOn(account);
  if (turningOn) {
    if (account.writerState === 'unknown') {
      throw new WriterNotAccepted('Check for other apps writing to Health first.');
    }
    // Accepting names the state that was on screen, so a check that has since
    // come out differently has to be looked at again.
    if (body.acceptedState !== account.writerState) {
      throw new WriterNotAccepted('The check for other writers has changed. Look at it again.');
    }
    set.writerAcceptedAt = now;
    // Cutover-forward only: today onwards, no backfill.
    set.healthFrom = account.healthFrom ?? toDateKey(now);
  } else if (body.healthWrites === false) {
    // Changes keep queueing, so turning writes back on catches up.
    set.writerAcceptedAt = null;
  }

  await db.transaction(async (tx) => {
    await tx.update(nativeAccounts).set(set).where(eq(nativeAccounts.userId, userId));
    if (turningOn && !account.healthFrom) {
      const from = set.healthFrom!;
      // Whatever was already logged today belongs to the first day's total.
      await tx.execute(sql`
        select native_queue_health(user_id, 'entry', id, revision, true) from log_entries
        where user_id = ${userId}::uuid and status = 'eaten' and logged_on >= ${from}::date`);
      await tx.execute(sql`
        select native_queue_health(user_id, 'weight', id, revision, true) from weights
        where user_id = ${userId}::uuid and measured_on >= ${from}::date
          and origin not in ('apple_health', 'vesync')`);
    }
    const sugarChanged =
      body.optionalWrites &&
      ['sugar', 'sodium'].some(
        (k) =>
          account.optionalWrites.includes(k) !==
          (body.optionalWrites as readonly string[]).includes(k),
      );
    if (sugarChanged && account.healthFrom) {
      // A new version of each entry is what makes HealthKit take the change.
      await tx.execute(sql`
        update log_entries set revision = revision + 1
        where user_id = ${userId}::uuid and status = 'eaten' and logged_on >= ${account.healthFrom}::date`);
    }
  });
}

/** What Health should show for a day, to hold against what it does show. */
export async function expectedHealthDay(db: Database, userId: string, date: string) {
  const day = await resolveDay(db, userId, date);
  const eaten = day.slots.flatMap((s) => s.entries).filter((e) => e.status === 'eaten');
  const partial = eaten.filter((e) => e.fiberG === null).map((e) => e.food.name);
  return {
    date,
    entries: eaten.length,
    kcal: round(day.eaten.kcal, 1),
    proteinG: round(day.eaten.proteinG, 1),
    fatG: round(day.eaten.fatG, 1),
    carbsG: round(day.eaten.carbsG, 1),
    fiberG: day.eaten.fiberG === null ? null : round(day.eaten.fiberG, 1),
    /** Entries with no known fiber, so Health's fiber total is short of them. */
    partial,
  };
}

export async function healthStatus(db: Database, userId: string) {
  const account = await nativeAccount(db, userId);
  const [queue, ledger] = await Promise.all([
    db
      .select({
        n: count(),
        oldest: sql<string | null>`min(${healthkitOps.queuedAt})`,
        failing: sql<number>`count(*) filter (where ${healthkitOps.attempts} >= 5)::int`,
        lastError: sql<string | null>`max(${healthkitOps.lastError})`,
      })
      .from(healthkitOps)
      .where(eq(healthkitOps.userId, userId)),
    db
      .select({ state: healthkitLedger.state, n: count() })
      .from(healthkitLedger)
      .where(eq(healthkitLedger.userId, userId))
      .groupBy(healthkitLedger.state),
  ]);
  const q = queue[0]!;
  return {
    writesOn: healthWritesOn(account),
    healthFrom: account?.healthFrom ?? null,
    writerState: account?.writerState ?? 'unknown',
    writers: account?.writers ?? [],
    checklist: account?.checklist ?? {},
    optionalWrites: account?.optionalWrites ?? [],
    uploadVeto: (account?.uploadVeto ?? []) as HealthMetricType[],
    bandLb: account?.bandLb ?? 7,
    outOfBandCount: account?.outOfBandCount ?? 0,
    pending: q.n,
    oldestPendingAt: q.oldest ? new Date(q.oldest).toISOString() : null,
    failing: q.failing,
    lastError: q.lastError,
    ledger: Object.fromEntries(ledger.map((l) => [l.state, l.n])),
  };
}

/** Should-be, for reconciling after the phone lost its own state. */
export async function healthLedger(db: Database, userId: string, since: string) {
  const rows = await db
    .select()
    .from(healthkitLedger)
    .where(and(eq(healthkitLedger.userId, userId), gte(healthkitLedger.measuredOn, since)))
    .orderBy(asc(healthkitLedger.measuredOn));
  return rows.map((r) => ({
    entityKind: r.entityKind,
    entityId: r.entityId,
    revision: r.revision,
    state: r.state,
    types: r.types,
    measuredOn: r.measuredOn,
  }));
}
