import {
  kgToLb,
  nativeEvent,
  round,
  toDateKey,
  type NativeEvent,
  type NativeEventResult,
  type NativeEventStatus,
} from '@eats/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Database } from '../../db/client.ts';
import {
  foods,
  logEntries,
  nativeAppliedOps,
  savedMealItems,
  savedMeals,
  weights,
} from '../../db/schema.ts';
import { saveBiometric } from '../../routes/biometrics.ts';
import { snapshotFor } from '../log.ts';
import { logMeal, MealLogError } from '../meals.ts';
import { confirmSlotEntries, defaultTimeOnDate, resolveDay, resolveSlot } from '../planning.ts';
import type { SourceClients } from '../sources.ts';
import {
  parseAndMatchVoiceTranscript,
  VoiceEmptyError,
  VoiceParseError,
  VoiceUnavailableError,
  type VoiceClient,
} from '../voice.ts';
import { enqueuePendingVoiceItems } from '../voicePending.ts';
import { upsertWeight } from '../weights.ts';
import { claimQuarantined, discardQuarantined, ingestScaleReading } from './scale.ts';

/**
 * Applying the phone's outbox.
 *
 * Each event is its own transaction together with the row that records its
 * answer, so it happens once however often it is delivered: a retry after a
 * lost reply finds the recorded answer. One bad event never blocks the rest.
 */

export interface EventContext {
  db: Database;
  userId: string;
  deviceId: string | null;
  voiceClient?: VoiceClient | null | undefined;
  sourceClients: SourceClients;
  log: FastifyBaseLogger;
  now?: Date;
}

type Outcome = { status: Exclude<NativeEventStatus, 'retry'>; result: EventAnswer };
type EventAnswer = Omit<NativeEventResult, 'id' | 'status' | 'duplicate'> & { weightLb?: number };

const applied = (result: EventAnswer = {}): Outcome => ({ status: 'applied', result });
/** The world moved on; the phone shows it and does not retry. */
const conflict = (message: string): Outcome => ({ status: 'conflict', result: { message } });
/** It can never work; the phone moves it to its dead letters. */
const rejected = (message: string): Outcome => ({ status: 'rejected', result: { message } });

/** How long after the fact a native event can still be taken back. */
const UNDO_MS = 48 * 60 * 60 * 1000;

const VERSION_4 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The time to put on an entry logged for `date` at the moment `at`. */
export function entryTime(date: string, at: Date, slotTime: string | null): Date {
  return toDateKey(at) === date ? at : defaultTimeOnDate(date, slotTime);
}

async function logFoods(
  tx: Database,
  userId: string,
  opts: {
    date: string;
    slotId: string;
    at: Date;
    status?: 'eaten' | 'planned' | undefined;
    items: { foodId: string; grams: number; gramsEstimated: boolean }[];
  },
): Promise<EventAnswer> {
  const res = await logMeal(
    tx,
    userId,
    {
      slotId: opts.slotId,
      date: opts.date,
      ...(opts.status ? { status: opts.status } : {}),
      eatenAt: opts.at.toISOString(),
      items: opts.items,
    },
    'web',
  );
  const kcal = Math.round(res.mealTotals.kcal);
  return {
    entryIds: res.entries.map((e) => e.id),
    summary: `${res.entries.map((e) => e.food.name).join(', ')} · ${kcal} kcal · ${res.slotName}`,
  };
}

async function apply(tx: Database, ctx: EventContext, ev: NativeEvent): Promise<Outcome> {
  const { userId } = ctx;
  const now = ctx.now ?? new Date();
  const captured = new Date(ev.capturedAt);

  const slotFor = async (slotId: string | undefined) =>
    slotId ? resolveSlot(tx, userId, { slotId }) : null;

  switch (ev.kind) {
    case 'food.log': {
      const slot = await slotFor(ev.slotId ?? (await slotAt(tx, userId, captured)));
      if (!slot) return rejected('That meal slot no longer exists.');
      return applied(
        await logFoods(tx, userId, {
          date: ev.date,
          slotId: slot.id,
          at: ev.eatenAt ? new Date(ev.eatenAt) : entryTime(ev.date, captured, slot.defaultTime),
          status: ev.status,
          items: [{ foodId: ev.foodId, grams: ev.grams, gramsEstimated: ev.gramsEstimated ?? false }],
        }),
      );
    }

    case 'saved_meal.log': {
      const [meal] = await tx
        .select()
        .from(savedMeals)
        .where(and(eq(savedMeals.id, ev.savedMealId), eq(savedMeals.userId, userId)))
        .limit(1);
      if (!meal) return conflict('That saved meal was deleted.');
      const items = await tx
        .select()
        .from(savedMealItems)
        .where(eq(savedMealItems.savedMealId, meal.id))
        .orderBy(asc(savedMealItems.sortOrder));
      if (items.length === 0) return conflict('That saved meal is empty.');
      const slot = await slotFor(
        ev.slotId ?? meal.defaultSlotId ?? (await slotAt(tx, userId, captured)),
      );
      if (!slot) return rejected('That meal slot no longer exists.');
      return applied({
        ...(await logFoods(tx, userId, {
          date: ev.date,
          slotId: slot.id,
          at: entryTime(ev.date, captured, slot.defaultTime),
          items: items.map((i) => ({
            foodId: i.foodId,
            grams: i.grams,
            gramsEstimated: i.gramsEstimated,
          })),
        })),
        summary: `${meal.name} · ${slot.name}`,
      });
    }

    case 'meal.repeat': {
      const slot = await slotFor(ev.slotId);
      if (!slot) return rejected('That meal slot no longer exists.');
      const [from, to] = await Promise.all([
        resolveDay(tx, userId, ev.fromDate),
        resolveDay(tx, userId, ev.date),
      ]);
      const source = from.slots.find((s) => s.id === ev.fromSlotId)?.entries ?? [];
      // A default meal that already counts on the target day is not repeated.
      const target = to.slots.find((s) => s.id === ev.slotId);
      const already = new Set(
        (target?.entries ?? []).filter((e) => e.fromDefault).map((e) => e.food.id),
      );
      const items = source.filter(
        (e) => e.status === 'eaten' && !(e.fromDefault && already.has(e.food.id)),
      );
      if (items.length === 0) return conflict('There was nothing left to repeat.');
      return applied(
        await logFoods(tx, userId, {
          date: ev.date,
          slotId: slot.id,
          at: entryTime(ev.date, captured, slot.defaultTime),
          items: items.map((e) => ({
            foodId: e.food.id,
            grams: e.grams,
            gramsEstimated: e.gramsEstimated,
          })),
        }),
      );
    }

    case 'slot.confirm': {
      const slot = await slotFor(ev.slotId);
      if (!slot) return rejected('That meal slot no longer exists.');
      const before = (await resolveDay(tx, userId, ev.date)).slots.find((s) => s.id === slot.id);
      const planned = (before?.entries ?? []).filter((e) => e.status === 'planned');
      if (planned.length === 0) return applied({ entryIds: [], summary: `${slot.name} already eaten` });
      await confirmSlotEntries(tx, userId, slot.id, ev.date);
      const kcal = Math.round(planned.reduce((a, e) => a + e.kcal, 0));
      return applied({
        entryIds: planned.filter((e) => !e.fromDefault).map((e) => e.id),
        summary: `${slot.name} eaten · ${kcal} kcal`,
      });
    }

    case 'weight.manual': {
      const at = new Date(ev.measuredAt);
      if (at.getTime() > now.getTime() + 5 * 60_000) return rejected('That weigh-in is in the future.');
      const entry = await upsertWeight(
        tx,
        userId,
        { weightLb: ev.weightLb, measuredAt: at, captureSource: ev.source },
        'web',
      );
      return applied({ weightId: entry.id, summary: `${entry.weightLb} lb` });
    }

    case 'scale.reading': {
      const at = new Date(ev.measuredAt);
      if (at.getTime() > now.getTime() + 5 * 60_000) return rejected('That weigh-in is in the future.');
      const res = await ingestScaleReading(
        tx,
        userId,
        {
          weightKg: ev.weightGrams / 1000,
          measuredAt: ev.measuredAt,
          stable: true,
          impedanceOhm: ev.impedanceOhm ?? null,
          scaleModel: ev.scaleModel,
          source: 'phone',
        },
        now,
      );
      return applied({
        weightId: res.entry?.id ?? null,
        quarantineId: res.quarantineId ?? null,
        summary: res.entry
          ? `${res.entry.weightLb} lb${res.deduplicated ? ' (already logged)' : ''}`
          : (res.reason ?? 'Not logged'),
      });
    }

    case 'biometric.log': {
      if (ev.waistCm === undefined && ev.caliperMethod === undefined) {
        return rejected('Nothing was measured.');
      }
      const { id: _id, capturedAt: _at, kind: _kind, date, ...fields } = ev;
      await saveBiometric(tx, userId, { measuredOn: date, ...fields });
      return applied({ summary: 'Measurement saved' });
    }

    case 'quarantine.claim': {
      const entry = await claimQuarantined(tx, userId, ev.readingId, now);
      if (!entry) return conflict('That reading is no longer held.');
      return applied({
        weightId: entry.id,
        weightLb: kgToLb(entry.weightKg),
        summary: `${entry.weightLb} lb logged`,
      });
    }

    case 'quarantine.discard': {
      const gone = await discardQuarantined(tx, userId, ev.readingId);
      return gone ? applied({ summary: 'Discarded' }) : conflict('That reading is no longer held.');
    }

    case 'undo':
      return undo(tx, ctx, ev.eventId, now);

    case 'voice.text':
      // Handled before the transaction opens; see applyVoice.
      return rejected('Voice logging is not available.');
  }
}

/** The slot whose usual time is nearest, when an event names none. */
async function slotAt(tx: Database, userId: string, at: Date): Promise<string | undefined> {
  const day = await resolveDay(tx, userId, toDateKey(at));
  const minutes = at.getHours() * 60 + at.getMinutes();
  let best: { id: string; gap: number } | undefined;
  for (const s of day.slots) {
    if (s.archived) continue;
    const [h, m] = (s.defaultTime ?? '12:00').split(':').map(Number) as [number, number];
    const gap = Math.abs(h * 60 + m - minutes);
    // On a tie the later slot wins: 1 PM belongs to 1-4, not 12-1.
    if (!best || gap <= best.gap) best = { id: s.id, gap };
  }
  return best?.id;
}

/** Take back what one native event did, and only that. */
async function undo(tx: Database, ctx: EventContext, eventId: string, now: Date): Promise<Outcome> {
  const { userId } = ctx;
  const [target] = await tx
    .select()
    .from(nativeAppliedOps)
    .where(and(eq(nativeAppliedOps.userId, userId), eq(nativeAppliedOps.eventId, eventId)))
    .for('update')
    .limit(1);
  if (!target) {
    // The undo overtook the event itself. Leave word, so it never applies.
    await tx.insert(nativeAppliedOps).values({
      userId,
      eventId,
      deviceId: ctx.deviceId,
      kind: 'cancelled',
      status: 'cancelled',
      result: { message: 'Undone before it was sent.' },
      capturedAt: now,
    });
    return applied({ summary: 'Undone' });
  }
  if (target.status !== 'applied') return applied({ summary: 'Nothing to undo' });
  if (now.getTime() - target.appliedAt.getTime() > UNDO_MS) {
    return rejected('Too old to undo here. Delete it in the app.');
  }
  const res = target.result as EventAnswer;
  const entryIds = (res.entryIds ?? []).filter((id) => VERSION_4.test(id));

  switch (target.kind) {
    case 'food.log':
    case 'saved_meal.log':
    case 'meal.repeat':
    case 'voice.text':
      if (entryIds.length > 0) {
        await tx
          .delete(logEntries)
          .where(and(eq(logEntries.userId, userId), inArray(logEntries.id, entryIds)));
      }
      break;
    case 'slot.confirm':
      if (entryIds.length > 0) {
        await tx
          .update(logEntries)
          .set({ status: 'planned' })
          .where(and(eq(logEntries.userId, userId), inArray(logEntries.id, entryIds)));
      }
      break;
    case 'weight.manual':
      if (res.weightId) {
        await tx
          .delete(weights)
          .where(and(eq(weights.userId, userId), eq(weights.id, res.weightId)));
      }
      break;
    default:
      return rejected('That cannot be undone here.');
  }
  await tx
    .update(nativeAppliedOps)
    .set({ status: 'cancelled' })
    .where(and(eq(nativeAppliedOps.userId, userId), eq(nativeAppliedOps.eventId, eventId)));
  return applied({ summary: 'Undone' });
}

/**
 * Free text from a watch, Siri or a Shortcut, through the same pipeline as
 * voice notes. Only foods already in the database are logged; a new one waits
 * for approval on the phone.
 */
async function applyVoice(
  ctx: EventContext,
  ev: Extract<NativeEvent, { kind: 'voice.text' }>,
): Promise<(tx: Database) => Promise<Outcome>> {
  const { db, userId } = ctx;
  if (!ctx.voiceClient) return async () => rejected('Voice logging is not set up on the server.');
  let match;
  try {
    match = await parseAndMatchVoiceTranscript({
      db,
      userId,
      transcript: ev.transcript,
      defaultDate: ev.date,
      defaultSlotId: ev.slotId,
      voiceClient: ctx.voiceClient,
      sourceClients: ctx.sourceClients,
      log: ctx.log,
    });
  } catch (err) {
    if (err instanceof VoiceEmptyError || err instanceof VoiceParseError) {
      return async () => rejected(err.message);
    }
    throw err;
  }
  return async (tx) => {
    const known = match.items.filter((i) => i.matched && i.food);
    const fresh = match.items.filter((i) => !(i.matched && i.food) && i.externalCandidate);
    const missed = match.items
      .filter((i) => !(i.matched && i.food) && !i.externalCandidate)
      .map((i) => i.spokenQuery);
    if (known.length === 0 && fresh.length === 0) {
      return rejected(`No food matched "${ev.transcript}".`);
    }
    if (fresh.length > 0) {
      await enqueuePendingVoiceItems(
        tx,
        userId,
        {
          transcript: ev.transcript,
          loggedOn: match.date,
          slotId: match.slotId,
          items: fresh.map((i) => ({
            spokenQuery: i.spokenQuery,
            grams: i.grams,
            quantity: i.quantity,
            unit: i.unit,
            qualifier: i.qualifier,
            externalSource: i.externalCandidate!.source,
            externalSourceId: i.externalCandidate!.sourceId,
            candidateName: i.externalCandidate!.name,
            candidateBrand: i.externalCandidate!.brand,
            candidateKcal100g: i.externalCandidate!.kcal100g ?? null,
            candidateSummary: i.externalCandidate!.summary ?? null,
            gramsUnknown: i.externalCandidate!.gramsUnknown ?? false,
          })),
        },
        'web',
      );
    }
    const entryIds: string[] = [];
    let kcal = 0;
    if (known.length > 0) {
      const rows = await tx
        .select()
        .from(foods)
        .where(inArray(foods.id, [...new Set(known.map((i) => i.food!.id))]));
      const byId = new Map(rows.map((f) => [f.id, f]));
      const slot = await resolveSlot(tx, userId, { slotId: match.slotId });
      const at = entryTime(match.date, new Date(ev.capturedAt), slot?.defaultTime ?? null);
      for (const item of known) {
        const food = byId.get(item.food!.id);
        if (!food) continue;
        const [row] = await tx
          .insert(logEntries)
          .values({
            userId,
            foodId: food.id,
            loggedOn: match.date,
            slotId: match.slotId,
            status: match.date > toDateKey(ctx.now) ? 'planned' : 'eaten',
            grams: item.grams,
            gramsEstimated: true,
            eatenAt: at,
            ...snapshotFor(food, item.grams),
            origin: 'web',
          })
          .returning({ id: logEntries.id, kcal: logEntries.kcal });
        if (row) {
          entryIds.push(row.id);
          kcal += row.kcal;
        }
      }
    }
    const parts = [
      known.length > 0
        ? `${known.map((i) => `${i.food!.name} ${round(i.grams, 0)} g`).join(', ')} · ${Math.round(kcal)} kcal`
        : null,
      fresh.length > 0 ? `${fresh.length} new to approve on the phone` : null,
      missed.length > 0 ? `not found: ${missed.join(', ')}` : null,
    ].filter(Boolean);
    return applied({ entryIds, pendingApprovals: fresh.length, summary: parts.join(' · ') });
  };
}

const answer = (
  id: string,
  row: { status: string; result: Record<string, unknown> },
  duplicate: boolean,
): NativeEventResult => {
  const { weightLb: _lb, ...result } = row.result as EventAnswer;
  return { id, status: row.status as NativeEventStatus, duplicate, ...result };
};

async function applyOne(ctx: EventContext, raw: unknown): Promise<NativeEventResult> {
  const rawId = (raw as { id?: unknown } | null)?.id;
  const id = typeof rawId === 'string' ? rawId : '';
  const parsed = nativeEvent.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      id,
      status: 'rejected',
      duplicate: false,
      message: `${issue?.path.join('.') || 'event'}: ${issue?.message ?? 'invalid'}`,
    };
  }
  const ev = parsed.data;
  const { db, userId } = ctx;
  const mine = and(eq(nativeAppliedOps.userId, userId), eq(nativeAppliedOps.eventId, ev.id));

  const [seen] = await db.select().from(nativeAppliedOps).where(mine).limit(1);
  if (seen) return answer(ev.id, seen, true);

  try {
    // Asking a language model takes seconds; it happens outside the transaction.
    const run =
      ev.kind === 'voice.text'
        ? await applyVoice(ctx, ev)
        : (tx: Database) => apply(tx, ctx, ev);

    return await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as Database;
      // Claims the event id. A delivery racing this one waits here, then
      // finds the row.
      const [claimed] = await tx
        .insert(nativeAppliedOps)
        .values({
          userId,
          eventId: ev.id,
          deviceId: ctx.deviceId,
          kind: ev.kind,
          status: 'applied',
          capturedAt: new Date(ev.capturedAt),
          appliedAt: ctx.now ?? new Date(),
          payload: ev.kind === 'scale.reading' ? { ...ev } : null,
        })
        .onConflictDoNothing()
        .returning({ eventId: nativeAppliedOps.eventId });
      if (!claimed) {
        const [row] = await tx.select().from(nativeAppliedOps).where(mine).limit(1);
        return answer(ev.id, row!, true);
      }
      let outcome: Outcome;
      try {
        // Its own savepoint: a refusal halfway leaves nothing behind but the refusal.
        outcome = await tx.transaction((inner) => run(inner as unknown as Database));
      } catch (err) {
        if (!(err instanceof MealLogError)) throw err;
        outcome = err.statusCode === 404 ? conflict(err.message) : rejected(err.message);
      }
      await tx
        .update(nativeAppliedOps)
        .set({ status: outcome.status, result: { ...outcome.result } })
        .where(mine);
      return answer(ev.id, { status: outcome.status, result: { ...outcome.result } }, false);
    });
  } catch (err) {
    ctx.log.error({ err, kind: ev.kind }, 'native event failed');
    return {
      id: ev.id,
      status: 'retry',
      duplicate: false,
      message:
        err instanceof VoiceUnavailableError ? err.message : 'The server could not do that just now.',
    };
  }
}

export async function applyNativeEvents(
  ctx: EventContext,
  events: readonly unknown[],
): Promise<NativeEventResult[]> {
  const out: NativeEventResult[] = [];
  // In order: an undo or a confirm may be about the event before it.
  for (const ev of events) out.push(await applyOne(ctx, ev));
  return out;
}
