import {
  round,
  toDateKey,
  type EnqueueVoicePendingBody,
  type Origin,
  type VoicePendingGroup,
  type VoicePendingItem,
  type VoicePendingQueueResponse,
} from '@eats/shared';
import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { foods, logEntries, mealSlots, voicePendingApprovals } from '../db/schema.ts';
import { upsertOffFood } from './foods.ts';
import { snapshotFor } from './log.ts';
import { openExternal, type SourceClients } from './sources.ts';

/** Enqueue one or more new-food candidates from a single voice note under a shared groupId. */
export async function enqueuePendingVoiceItems(
  db: Database,
  userId: string,
  input: EnqueueVoicePendingBody,
  origin: Origin = 'api',
): Promise<{ groupId: string; count: number }> {
  const groupId = randomUUID();
  const rows = input.items.map((item) => ({
    userId,
    groupId,
    transcript: input.transcript,
    loggedOn: input.loggedOn,
    slotId: input.slotId,
    spokenQuery: item.spokenQuery,
    grams: item.grams,
    quantity: item.quantity,
    unit: item.unit,
    qualifier: item.qualifier ?? null,
    externalSource: item.externalSource,
    externalSourceId: item.externalSourceId,
    candidateName: item.candidateName,
    candidateBrand: item.candidateBrand ?? null,
    candidateKcal100g: item.candidateKcal100g ?? null,
    candidateSummary: item.candidateSummary ?? null,
    gramsUnknown: item.gramsUnknown ?? false,
    origin,
  }));
  await db.insert(voicePendingApprovals).values(rows);
  return { groupId, count: rows.length };
}

/** List all pending voice new-food approvals for a user, grouped by voice note (newest first). */
export async function listPendingVoiceApprovals(
  db: Database,
  userId: string,
): Promise<VoicePendingQueueResponse> {
  const rows = await db
    .select({
      pending: voicePendingApprovals,
      slotName: mealSlots.name,
    })
    .from(voicePendingApprovals)
    .innerJoin(mealSlots, eq(mealSlots.id, voicePendingApprovals.slotId))
    .where(eq(voicePendingApprovals.userId, userId))
    .orderBy(desc(voicePendingApprovals.createdAt));

  const groupMap = new Map<string, VoicePendingGroup>();
  for (const { pending: p, slotName } of rows) {
    const estimatedKcal =
      p.candidateKcal100g !== null
        ? Math.round(p.candidateKcal100g * (p.grams / 100))
        : null;
    const item: VoicePendingItem = {
      id: p.id,
      groupId: p.groupId,
      transcript: p.transcript,
      loggedOn: p.loggedOn,
      slotId: p.slotId,
      slotName,
      spokenQuery: p.spokenQuery,
      grams: round(p.grams, 1),
      quantity: round(p.quantity, 2),
      unit: p.unit,
      qualifier: p.qualifier,
      externalSource: p.externalSource as 'fatsecret' | 'usda' | 'off',
      externalSourceId: p.externalSourceId,
      candidateName: p.candidateName,
      candidateBrand: p.candidateBrand,
      candidateKcal100g: p.candidateKcal100g,
      candidateSummary: p.candidateSummary,
      estimatedKcal,
      gramsUnknown: p.gramsUnknown,
      origin: p.origin,
      createdAt: p.createdAt.toISOString(),
    };
    let group = groupMap.get(p.groupId);
    if (!group) {
      group = {
        groupId: p.groupId,
        transcript: p.transcript,
        loggedOn: p.loggedOn,
        slotId: p.slotId,
        slotName,
        origin: p.origin,
        createdAt: p.createdAt.toISOString(),
        items: [],
      };
      groupMap.set(p.groupId, group);
    }
    group.items.push(item);
  }

  return {
    totalCount: rows.length,
    groups: [...groupMap.values()],
  };
}

/** Approve a single pending voice item: import the external food, log it, and remove from queue. */
export async function approvePendingVoiceItem(
  db: Database,
  userId: string,
  pendingId: string,
  clients: SourceClients,
): Promise<{ ok: true; entryId: string; foodId: string; loggedOn: string } | { ok: false; error: string; status: 404 | 422 }> {
  const [pending] = await db
    .select()
    .from(voicePendingApprovals)
    .where(and(eq(voicePendingApprovals.id, pendingId), eq(voicePendingApprovals.userId, userId)))
    .limit(1);
  if (!pending) return { ok: false, error: 'Pending item not found.', status: 404 };

  let foodId: string | null = null;
  if (pending.externalSource === 'off') {
    const product = await clients.off.product(pending.externalSourceId);
    if (product.status === 'ok') {
      const saved = await upsertOffFood(db, product, 'web');
      foodId = saved.id;
    }
  } else {
    const opened = await openExternal(
      db,
      clients,
      pending.externalSource as 'fatsecret' | 'usda',
      pending.externalSourceId,
      'web',
    );
    if (opened) foodId = opened.id;
  }

  if (!foodId) {
    return {
      ok: false,
      error: `Couldn't fetch "${pending.candidateName}" from ${pending.externalSource}.`,
      status: 422,
    };
  }

  const [foodRow] = await db.select().from(foods).where(eq(foods.id, foodId)).limit(1);
  if (!foodRow) return { ok: false, error: 'Imported food not found.', status: 422 };

  const today = toDateKey();
  const status = pending.loggedOn > today ? ('planned' as const) : ('eaten' as const);
  const snap = snapshotFor(foodRow, pending.grams);

  const entryId = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(logEntries)
      .values({
        userId,
        foodId: foodRow.id,
        loggedOn: pending.loggedOn,
        slotId: pending.slotId,
        status,
        grams: pending.grams,
        gramsEstimated: true,
        eatenAt: pending.createdAt,
        ...snap,
        origin: pending.origin,
      })
      .returning({ id: logEntries.id });
    await tx
      .delete(voicePendingApprovals)
      .where(and(eq(voicePendingApprovals.id, pending.id), eq(voicePendingApprovals.userId, userId)));
    return inserted!.id;
  });

  return { ok: true, entryId, foodId: foodRow.id, loggedOn: pending.loggedOn };
}

/** Dismiss a single pending voice item without creating any food or log entry. */
export async function dismissPendingVoiceItem(
  db: Database,
  userId: string,
  pendingId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(voicePendingApprovals)
    .where(and(eq(voicePendingApprovals.id, pendingId), eq(voicePendingApprovals.userId, userId)))
    .returning({ id: voicePendingApprovals.id });
  return deleted.length > 0;
}

/** Approve all pending voice items for a user (sequentially so external lookups stay polite). */
export async function approveAllPendingVoiceItems(
  db: Database,
  userId: string,
  clients: SourceClients,
): Promise<{ approved: number; failed: number; dates: string[] }> {
  const rows = await db
    .select({ id: voicePendingApprovals.id })
    .from(voicePendingApprovals)
    .where(eq(voicePendingApprovals.userId, userId))
    .orderBy(voicePendingApprovals.createdAt);

  let approved = 0;
  let failed = 0;
  const dates = new Set<string>();
  for (const r of rows) {
    const res = await approvePendingVoiceItem(db, userId, r.id, clients);
    if (res.ok) {
      approved++;
      dates.add(res.loggedOn);
    } else {
      failed++;
    }
  }
  return { approved, failed, dates: [...dates] };
}
