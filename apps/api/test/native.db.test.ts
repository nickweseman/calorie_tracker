import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { addDays, toDateKey, type NativeEventResult } from '@eats/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { createDb, type Database } from '../src/db/client.ts';
import {
  foods,
  healthkitLedger,
  healthkitOps,
  logEntries,
  nativeAccounts,
  nativeDevices,
  scaleQuarantine,
  users,
  weights,
  weightTombstones,
} from '../src/db/schema.ts';
import type { Env } from '../src/env.ts';
import { createSession, SESSION_COOKIE } from '../src/lib/auth.ts';
import { createPairing, redeemPairing } from '../src/lib/native/auth.ts';
import { pendingHealthOps } from '../src/lib/native/health.ts';
import {
  claimQuarantined,
  ingestScaleReading,
  listQuarantine,
  purgeExpiredQuarantine,
} from '../src/lib/native/scale.ts';
import { ensureDefaultMealSlots, saveDefaultMeal } from '../src/lib/planning.ts';
import { createToken } from '../src/lib/tokens.ts';
import { getTestDatabaseUrl } from './test-db.ts';

const DATABASE_URL = getTestDatabaseUrl();

const testEnv = (native: boolean): Env => ({
  DATABASE_URL: DATABASE_URL ?? 'postgres://localhost/test',
  SESSION_SECRET: 'test-session-secret-0123456789abcdef',
  OFF_USER_AGENT: 'BodyTrackerTest/1.0',
  INVITE_BOOTSTRAP_CODE: 'test-invite',
  GEMINI_MODEL: 'gemini-3.5-flash',
  ANTHROPIC_MODEL: 'claude-haiku-4-5',
  PUBLIC_URL: 'http://127.0.0.1:3000',
  PORT: 3000,
  HOST: '127.0.0.1',
  NODE_ENV: 'test',
  NATIVE_ENABLED: native,
});

const DAY = 86_400_000;

describe('native companion API', { skip: !DATABASE_URL }, () => {
  let db: Database;
  let close: () => Promise<void>;
  let app: FastifyInstance;
  let off: FastifyInstance;
  const made: string[] = [];

  // One user per test: the queue, the ledger and the band are per user.
  let userId: string;
  let cookie: string;
  let key: string;
  let device: { deviceId: string; deviceToken: string; uiToken: string };
  let slots: { id: string; name: string; defaultTime: string | null }[];
  let food: { id: string };
  const today = toDateKey();

  before(async () => {
    ({ db, close } = createDb(DATABASE_URL!));
    const deps = { db, off: {} as never };
    app = await buildApp({ ...deps, env: testEnv(true) });
    off = await buildApp({ ...deps, env: testEnv(false) });
  });

  after(async () => {
    // Deleting an account cascades through the queueing triggers.
    for (const id of made) await db.delete(users).where(eq(users.id, id));
    await app.close();
    await off.close();
    await close();
  });

  beforeEach(async () => {
    const tag = randomUUID();
    const [u] = await db
      .insert(users)
      .values({ email: `native-${tag}@example.invalid`, passwordHash: 'x', displayName: 'Native' })
      .returning({ id: users.id });
    userId = u!.id;
    made.push(userId);
    cookie = (await createSession(db, userId)).token;
    key = `native-${tag}`;
    await createToken(db, userId, 'Claude', key);
    const { code } = await createPairing(db, userId);
    device = (await redeemPairing(db, { code, deviceName: 'Test phone' }))!;
    slots = await ensureDefaultMealSlots(db, userId);
    const [f] = await db
      .insert(foods)
      .values({
        source: 'custom', name: 'Test oats', createdBy: userId,
        kcal100g: 380, fat100g: 7, carbs100g: 60, protein100g: 13, fiber100g: 10,
      } as typeof foods.$inferInsert)
      .returning({ id: foods.id });
    food = f!;
  });

  const call = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
    token = device.deviceToken,
    target = app,
  ) =>
    target.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload ? { payload } : {}),
    });
  const ui = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, payload?: object) =>
    call(method, `/v1/native/api/${path}`, payload, device.uiToken);
  const event = (kind: string, fields: object, id: string = randomUUID()) => ({
    id, kind, capturedAt: new Date().toISOString(), ...fields,
  });
  const send = async (...events: object[]): Promise<NativeEventResult[]> => {
    const res = await call('POST', '/v1/native/events', { events });
    assert.equal(res.statusCode, 200, res.body);
    return res.json().results;
  };
  const tool = (name: string, args: object) =>
    app.inject({ method: 'POST', url: `/v1/tools/${name}`, headers: { 'x-api-key': key }, payload: args });
  const pending = async (now?: Date) => pendingHealthOps(db, userId, now ? { now } : {});
  const lateToday = new Date(new Date(`${today}T23:59:00`).getTime());
  const enableWrites = async () => {
    await call('PUT', '/v1/native/health/writer', { state: 'none_found', writers: [] });
    const res = await call('PUT', '/v1/native/settings', { healthWrites: true, acceptedState: 'none_found' });
    assert.equal(res.statusCode, 200, res.body);
  };
  const ackAll = async (ops: Awaited<ReturnType<typeof pending>>['ops']) => {
    const res = await call('POST', '/v1/native/health/ack', {
      results: ops.map((o) => ({
        entityKind: o.entityKind, entityId: o.entityId, revision: o.revision, op: o.op, ok: true,
        types: Object.keys(o.values ?? {}), partial: o.partial ?? [],
        ...(o.measuredOn ? { measuredOn: o.measuredOn } : {}),
      })),
    });
    assert.equal(res.statusCode, 200, res.body);
  };
  const entries = () => db.select().from(logEntries).where(eq(logEntries.userId, userId));
  const seedWeights = async (lb = 172) => {
    for (let i = 1; i <= 8; i++) {
      const on = addDays(today, -i);
      await db.insert(weights).values({
        userId, measuredOn: on, weightKg: (lb + (i % 2) * 0.4) / 2.2046226218,
        origin: 'scale', measuredAt: new Date(`${on}T06:30:00`),
      });
    }
  };

  describe('switched off', () => {
    it('has no native routes at all', async () => {
      for (const [m, u] of [
        ['POST', '/v1/native/pair'], ['POST', '/v1/native/events'], ['GET', '/v1/native/snapshot'],
        ['GET', '/v1/native/api/auth/me'], ['GET', '/v1/native/health/pending'],
      ] as const) assert.equal((await call(m, u, m === 'POST' ? {} : undefined, device.uiToken, off)).statusCode, 404, u);
      const me = await off.inject({ method: 'GET', url: '/api/native/status', cookies: { [SESSION_COOKIE]: cookie } });
      assert.equal(me.statusCode, 404);
    });

    it('takes scale readings exactly as before, even one it would now hold', async () => {
      await seedWeights();
      const res = await off.inject({
        method: 'POST', url: '/v1/scale/reading', headers: { 'x-api-key': key },
        payload: { weightLb: 188, stable: true },
      });
      assert.equal(res.json().ignored, false);
      assert.equal(res.json().entry.weightLb, 188);
    });
  });

  describe('pairing and tokens', () => {
    it('a code works once, and not after ten minutes', async () => {
      const made = await app.inject({
        method: 'POST', url: '/api/native/pairings', cookies: { [SESSION_COOKIE]: cookie },
      });
      assert.equal(made.statusCode, 200);
      assert.match(made.json().link, /#pair=[2-9A-Z-]{14}$/);
      const input = { code: made.json().code.toLowerCase(), deviceName: 'Phone' };
      const first = await app.inject({ method: 'POST', url: '/v1/native/pair', payload: input });
      assert.equal(first.statusCode, 200, first.body);
      assert.match(first.json().deviceToken, /^btd_/);
      assert.match(first.json().uiToken, /^btu_/);
      const second = await app.inject({ method: 'POST', url: '/v1/native/pair', payload: input });
      assert.equal(second.statusCode, 401);

      const late = await createPairing(db, userId, new Date(Date.now() - 11 * 60_000));
      assert.equal(await redeemPairing(db, { code: late.code, deviceName: 'x' }), null);
    });

    it('stores only hashes', async () => {
      const [row] = await db.select().from(nativeDevices).where(eq(nativeDevices.id, device.deviceId));
      assert.ok(!JSON.stringify(row).includes(device.deviceToken));
      assert.ok(!JSON.stringify(row).includes(device.uiToken));
    });

    it('the device token reaches neither the screens, the tools nor MCP', async () => {
      assert.equal((await call('GET', '/v1/native/api/auth/me')).statusCode, 401);
      assert.equal((await call('POST', '/v1/tools/get_day', {})).statusCode, 401);
      assert.equal((await call('GET', '/v1/health/export')).statusCode, 401);
      assert.equal((await call('GET', '/api/auth/me')).statusCode, 401);
      assert.equal((await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).statusCode, 401);
    });

    it('the screens work with the UI token, but goals, tokens and pairing do not', async () => {
      assert.equal((await ui('GET', 'auth/me')).statusCode, 200);
      assert.equal((await ui('GET', `log?date=${today}`)).statusCode, 200);
      assert.equal((await ui('GET', 'goals')).statusCode, 200);
      for (const [m, p, body] of [
        ['PUT', 'goals', { targets: { kcal: { kind: 'limit', amount: 1 } } }], ['GET', 'tokens', undefined],
        ['POST', 'tokens', { name: 'x' }], ['PUT', 'profile', {}], ['POST', 'native/pairings', {}],
        ['GET', 'connections', undefined],
      ] as const) assert.equal((await ui(m, p, body)).statusCode, 403, `${m} ${p}`);
      // The two tokens are not interchangeable, and the prefix route is the only way in.
      assert.equal((await call('GET', '/v1/native/snapshot', undefined, device.uiToken)).statusCode, 401);
      assert.equal((await call('GET', '/api/auth/me', undefined, device.uiToken)).statusCode, 401);
      assert.equal((await ui('GET', '%74okens')).statusCode, 403);
      assert.ok((await ui('GET', '../../../v1/tools/get_day')).statusCode >= 400);
    });

    it('revoking a phone ends both tokens; its events are kept by the phone, not lost', async () => {
      const res = await app.inject({
        method: 'DELETE', url: `/api/native/devices/${device.deviceId}`, cookies: { [SESSION_COOKIE]: cookie },
      });
      assert.equal(res.statusCode, 200);
      assert.equal((await call('GET', '/v1/native/snapshot')).statusCode, 401);
      assert.equal((await ui('GET', 'auth/me')).statusCode, 401);
    });
  });

  describe('outbox', () => {
    const log = (id?: string) => event('food.log', { foodId: food.id, grams: 50, date: today, slotId: slots[1]!.id }, id);

    it('applies an event once however often it arrives', async () => {
      const ev = log();
      const [a] = await send(ev);
      const [b] = await send(ev);
      assert.equal(a!.status, 'applied');
      assert.equal(a!.duplicate, false);
      assert.equal(b!.duplicate, true);
      assert.deepEqual(b!.entryIds, a!.entryIds);
      assert.equal((await entries()).length, 1);
    });

    it('applies it once when two deliveries race', async () => {
      const ev = log();
      const all = await Promise.all([send(ev), send(ev), send(ev), send(ev)]);
      assert.equal(all.flat().filter((r) => !r.duplicate).length, 1);
      assert.equal((await entries()).length, 1);
    });

    it('a bad event is refused by itself', async () => {
      const res = await send({ id: 'nonsense', kind: 'food.log' }, log(), event('entry.delete', {}), event('goals.set', {}));
      assert.deepEqual(res.map((r) => r.status), ['rejected', 'applied', 'rejected', 'rejected']);
    });

    it('a food that is gone is a conflict, and answers the same next time', async () => {
      const ev = event('food.log', { foodId: randomUUID(), grams: 50, date: today, slotId: slots[0]!.id });
      const [a] = await send(ev);
      assert.equal(a!.status, 'conflict');
      assert.equal((await send(ev))[0]!.status, 'conflict');
      assert.equal((await entries()).length, 0);
    });

    it('undo takes back exactly what that event logged', async () => {
      const keep = log();
      const drop = log();
      await send(keep, drop);
      const [u] = await send(event('undo', { eventId: drop.id }));
      assert.equal(u!.status, 'applied');
      assert.equal((await entries()).length, 1);
      // An entry logged elsewhere is not an event, so there is nothing to name.
      const web = await ui('POST', 'log', { foodId: food.id, grams: 10, slotId: slots[0]!.id, loggedOn: today });
      assert.equal(web.statusCode, 200, web.body);
      await send(event('undo', { eventId: web.json().id }));
      assert.equal((await entries()).length, 2);
    });

    it('an undo that arrives first keeps the event from ever applying', async () => {
      const ev = log();
      await send(event('undo', { eventId: ev.id }));
      const [r] = await send(ev);
      assert.equal(r!.status, 'cancelled');
      assert.equal((await entries()).length, 0);
    });

    it('confirms a planned slot, and undo plans it again', async () => {
      await ui('POST', 'log', { foodId: food.id, grams: 80, slotId: slots[2]!.id, loggedOn: today, status: 'planned' });
      const ev = event('slot.confirm', { slotId: slots[2]!.id, date: today });
      const [r] = await send(ev);
      assert.equal(r!.entryIds!.length, 1);
      assert.equal((await entries())[0]!.status, 'eaten');
      await send(event('undo', { eventId: ev.id }));
      assert.equal((await entries())[0]!.status, 'planned');
    });

    it('repeats a meal from its own day and slot', async () => {
      const y = addDays(today, -1);
      await send(event('food.log', { foodId: food.id, grams: 90, date: y, slotId: slots[3]!.id }));
      const [r] = await send(event('meal.repeat', { fromDate: y, fromSlotId: slots[3]!.id, date: today, slotId: slots[3]!.id }));
      assert.equal(r!.status, 'applied', r!.message ?? '');
      const mine = (await entries()).filter((e) => e.loggedOn === today);
      assert.deepEqual(mine.map((e) => e.grams), [90]);
      const [none] = await send(event('meal.repeat', { fromDate: y, fromSlotId: slots[0]!.id, date: today, slotId: slots[0]!.id }));
      assert.equal(none!.status, 'conflict');
    });

    it('logs a manual weight with its source, and undoes it', async () => {
      const ev = event('weight.manual', { weightLb: 172.4, measuredAt: new Date().toISOString(), source: 'watch' });
      const [r] = await send(ev);
      const [w] = await db.select().from(weights).where(eq(weights.id, r!.weightId!));
      assert.equal(w!.captureSource, 'watch');
      await send(event('undo', { eventId: ev.id }));
      assert.equal((await db.select().from(weights).where(eq(weights.userId, userId))).length, 0);
      const [future] = await send(event('weight.manual', { weightLb: 172, measuredAt: new Date(Date.now() + DAY).toISOString() }));
      assert.equal(future!.status, 'rejected');
    });

    it('saves a waist measurement', async () => {
      const [r] = await send(event('biometric.log', { date: today, waistCm: 84.5 }));
      assert.equal(r!.status, 'applied', r!.message ?? '');
      const res = await ui('GET', `biometrics?from=${today}&to=${today}`);
      assert.equal(res.json()[0].waistCm, 84.5);
    });

    it('voice without a voice service is refused, not retried forever', async () => {
      const [r] = await send(event('voice.text', { transcript: 'two eggs', date: today }));
      assert.equal(r!.status, 'rejected');
    });
  });

  describe('scale readings and quarantine', () => {
    const reading = (lb: number, at = new Date(), extra: object = {}) =>
      event('scale.reading', { weightGrams: Math.round(lb * 453.59237), measuredAt: at.toISOString(), ...extra });

    it('phone and PC hearing the same step make one row, with the first source', async () => {
      await seedWeights();
      const at = new Date();
      const pc = () => app.inject({
        method: 'POST', url: '/v1/scale/reading', headers: { 'x-api-key': key },
        payload: { weightLb: 172.6, stable: true, impedanceOhm: 512, measuredAt: new Date(at.getTime() + 900).toISOString() },
      });
      const [phone] = await send(reading(172.6, at));
      assert.equal((await pc()).json().deduplicated, true);
      const mine = await db.select().from(weights).where(and(eq(weights.userId, userId), eq(weights.measuredOn, today)));
      assert.deepEqual(mine.map((w) => [w.id, w.captureSource]), [[phone!.weightId, 'phone']]);
      const racing = new Date(at.getTime() - 60_000);
      await Promise.all([send(reading(173.4, racing)), send(reading(173.4, racing)), pc()]);
      assert.equal((await db.select().from(weights).where(and(eq(weights.userId, userId), eq(weights.measuredOn, today)))).length, 2);
    });

    it('holds a reading outside the band, out of everything', async () => {
      await enableWrites();
      await seedWeights();
      const before = (await pending()).pending;
      const [r] = await send(reading(186));
      assert.ok(r!.quarantineId);
      assert.equal(r!.weightId, null);
      assert.equal((await pending()).pending, before);
      const trend = await ui('GET', `weights?from=${addDays(today, -1)}&to=${today}`);
      assert.ok(!trend.body.includes('186'));
      const snap = (await call('GET', '/v1/native/snapshot')).json();
      assert.equal(snap.quarantine.count, 1);
      assert.ok(snap.lastWeighIn.weightLb < 174);
    });

    it('claiming logs it as the weigh-in it was and sends it to Health', async () => {
      await enableWrites();
      await seedWeights();
      await db.delete(healthkitOps).where(eq(healthkitOps.userId, userId));
      const at = new Date(Date.now() - 60_000);
      const [held] = await send(reading(181, at));
      const [claim] = await send(event('quarantine.claim', { readingId: held!.quarantineId }));
      assert.equal(claim!.status, 'applied', claim!.message ?? '');
      const [w] = await db.select().from(weights).where(eq(weights.id, claim!.weightId!));
      assert.equal(w!.measuredAt.getTime(), at.getTime());
      const ops = (await pending()).ops;
      assert.deepEqual(ops.map((o) => [o.entityKind, o.entityId]), [['weight', w!.id]]);
      // And the next one near it is not held again.
      const [next] = await send(reading(183));
      assert.ok(next!.weightId);
      assert.equal((await send(event('quarantine.claim', { readingId: held!.quarantineId })))[0]!.status, 'conflict');
    });

    it('discarding removes it', async () => {
      await seedWeights();
      const [held] = await send(reading(186));
      assert.equal((await send(event('quarantine.discard', { readingId: held!.quarantineId })))[0]!.status, 'applied');
      assert.equal((await call('GET', '/v1/native/quarantine')).json().items.length, 0);
    });

    it('unclaimed readings are deleted after seven days; low ones wait', async () => {
      await seedWeights();
      const now = new Date();
      const out = await ingestScaleReading(db, userId, { weightLb: 186, stable: true, source: 'phone' }, now);
      const low = await ingestScaleReading(db, userId, { weightLb: 168, stable: true, source: 'phone' }, now);
      assert.ok(out.quarantineId && low.quarantineId);
      assert.equal((await listQuarantine(db, userId, new Date(now.getTime() + 6.9 * DAY))).items.length, 2);
      const later = new Date(now.getTime() + 7.01 * DAY);
      assert.equal(await claimQuarantined(db, userId, out.quarantineId!, later), null);
      await purgeExpiredQuarantine(db, later);
      const left = await db.select().from(scaleQuarantine).where(eq(scaleQuarantine.userId, userId));
      assert.deepEqual(left.map((r) => r.reason), ['low_guard']);
      assert.ok(await claimQuarantined(db, userId, low.quarantineId!, later));
    });

    it('three close readings bring up the wider-band prompt, and widening lets them in', async () => {
      await seedWeights();
      const now = Date.now();
      for (const [i, lb] of [182, 182.4, 182.8].entries()) await send(reading(lb, new Date(now - (i + 1) * 10 * 60_000)));
      const q = (await call('GET', '/v1/native/quarantine')).json();
      assert.equal(q.cluster.count, 3);
      await call('PUT', '/v1/native/settings', { bandLb: q.cluster.suggestedBandLb });
      const [r] = await send(reading(182.5));
      assert.ok(r!.weightId, r!.summary ?? '');
    });

    it('counts readings outside the household band without storing them', async () => {
      await seedWeights();
      const [r] = await send(reading(60));
      assert.equal(r!.weightId, null);
      assert.equal(r!.quarantineId, null);
      assert.equal((await call('GET', '/v1/native/health/status')).json().outOfBandCount, 1);
    });
  });

  describe('HealthKit queue', () => {
    it('stays empty and closed until the one-writer check is accepted', async () => {
      await tool('log_food', { foodId: food.id, grams: 40, meal: slots[0]!.name });
      assert.deepEqual(await pending(), { enabled: false, ops: [], pending: 0, held: 0, oldestAt: null });
      const early = await call('PUT', '/v1/native/settings', { healthWrites: true, acceptedState: 'unknown' });
      assert.equal(early.statusCode, 409);
      await call('PUT', '/v1/native/health/writer', { state: 'cannot_see' });
      // Agreeing to "none found" is not agreeing to "cannot see".
      assert.equal((await call('PUT', '/v1/native/settings', { healthWrites: true, acceptedState: 'none_found' })).statusCode, 409);
      assert.equal((await call('GET', '/v1/native/health/status')).json().writesOn, false);
      assert.equal((await call('PUT', '/v1/native/settings', { healthWrites: true, acceptedState: 'cannot_see' })).statusCode, 200);
      assert.equal((await call('GET', '/v1/native/health/status')).json().writesOn, true);
      // A list of writers can never be reported as "none".
      const w = await call('PUT', '/v1/native/health/writer', {
        state: 'none_found', writers: [{ name: 'Other app', bundleId: 'com.example.other', types: ['dietaryProtein'] }],
      });
      assert.equal(w.json().writerState, 'writers_found');
    });

    it('is cutover-forward: today in, yesterday out', async () => {
      await send(event('food.log', { foodId: food.id, grams: 50, date: addDays(today, -1), slotId: slots[0]!.id }));
      await send(event('food.log', { foodId: food.id, grams: 60, date: today, slotId: slots[0]!.id }));
      await enableWrites();
      await send(event('food.log', { foodId: food.id, grams: 70, date: addDays(today, -1), slotId: slots[0]!.id }));
      assert.equal((await pending(lateToday)).pending, 1);
    });

    it('an edit and a delete over MCP converge, whatever the phone last saw', async () => {
      await enableWrites();
      const logged = await tool('log_food', { foodId: food.id, grams: 100, meal: slots[0]!.name });
      assert.equal(logged.json().isError, false, logged.body);
      const [entry] = await entries();
      let ops = (await pending(lateToday)).ops;
      assert.equal(ops.length, 1);
      assert.equal(ops[0]!.revision, 1);
      // Total carbohydrate with fiber beside it, never net.
      assert.deepEqual(ops[0]!.values, { kcal: 380, proteinG: 13, fatG: 7, carbsG: 60, fiberG: 10 });
      const stale = ops;

      // Edited after the phone fetched but before it answered.
      const edit = await ui('PATCH', `log/${entry!.id}`, { grams: 200 });
      assert.equal(edit.statusCode, 200, edit.body);
      await ackAll(stale);
      ops = (await pending(lateToday)).ops;
      assert.deepEqual(ops.map((o) => [o.op, o.revision, o.values!.kcal]), [['write', 2, 760]]);
      await ackAll(ops);
      assert.equal((await pending(lateToday)).pending, 0);

      const gone = await tool('delete_entry', { entryId: entry!.id });
      assert.equal(gone.json().isError, false, gone.body);
      ops = (await pending(lateToday)).ops;
      assert.deepEqual(ops.map((o) => [o.op, o.entityId]), [['delete', entry!.id]]);
      await ackAll(ops);
      const [ledger] = await db.select().from(healthkitLedger).where(eq(healthkitLedger.userId, userId));
      assert.equal(ledger!.state, 'deleted');
    });

    it('a plan writes nothing until eaten, then at the slot time and not the tap time', async () => {
      await enableWrites();
      const res = await ui('POST', 'log', { foodId: food.id, grams: 50, slotId: slots[0]!.id, loggedOn: today, status: 'planned' });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal((await pending(lateToday)).pending, 0);
      await send(event('slot.confirm', { slotId: slots[0]!.id, date: today }));
      const [op] = (await pending(lateToday)).ops;
      assert.equal(op!.at, new Date(`${today}T${slots[0]!.defaultTime}:00`).toISOString());
      // Planned again before it was ever sent: a delete, which is harmless.
      await ui('PATCH', `log/${res.json().id}`, { status: 'planned' });
      assert.deepEqual((await pending(lateToday)).ops.map((o) => o.op), ['delete']);
    });

    it('holds a sample whose time has not come', async () => {
      await enableWrites();
      await send(event('food.log', { foodId: food.id, grams: 50, date: today, slotId: slots[0]!.id, eatenAt: lateToday.toISOString() }));
      const p = await pending(new Date(`${today}T00:01:00`));
      assert.deepEqual([p.ops.length, p.held], [0, 1]);
      assert.equal((await pending(new Date(lateToday.getTime() + 1000))).ops.length, 1);
    });

    it('does not bring back what was deleted in Health, until the entry changes', async () => {
      await enableWrites();
      await send(event('food.log', { foodId: food.id, grams: 50, date: today, slotId: slots[0]!.id }));
      const [entry] = await entries();
      await ackAll((await pending(lateToday)).ops);
      const res = await call('POST', '/v1/native/health/deleted', { own: [{ entityKind: 'entry', entityId: entry!.id }] });
      assert.equal(res.json().marked, 1);
      assert.equal((await pending(lateToday)).pending, 0);
      assert.equal((await entries()).length, 1);
      await ui('PATCH', `log/${entry!.id}`, { note: 'only a note' });
      assert.equal((await pending(lateToday)).pending, 0);
      await ui('PATCH', `log/${entry!.id}`, { grams: 60 });
      assert.deepEqual((await pending(lateToday)).ops.map((o) => [o.op, o.revision]), [['write', 2]]);
    });

    it('a failed write stays queued and is counted', async () => {
      await enableWrites();
      await send(event('food.log', { foodId: food.id, grams: 50, date: today, slotId: slots[0]!.id }));
      const [op] = (await pending(lateToday)).ops;
      await call('POST', '/v1/native/health/ack', {
        results: [{ entityKind: op!.entityKind, entityId: op!.entityId, revision: op!.revision, op: 'write', ok: false, error: 'Health is locked' }],
      });
      const s = (await call('GET', '/v1/native/health/status')).json();
      assert.equal(s.pending, 1);
      assert.equal(s.lastError, 'Health is locked');
    });

    it('a day of default meals adds up to the day total, and an override replaces it', async () => {
      await enableWrites();
      await saveDefaultMeal(db, userId, slots[0]!.id, today, [{ foodId: food.id, grams: 100 }]);
      await send(event('food.log', { foodId: food.id, grams: 50, date: today, slotId: slots[1]!.id }));
      let ops = (await pending(lateToday)).ops;
      const kcal = (list: typeof ops) => list.filter((o) => o.op === 'write').reduce((a, o) => a + o.values!.kcal!, 0);
      const day = (await call('GET', `/v1/native/health/day?date=${today}`)).json();
      assert.equal(kcal(ops), 570);
      assert.equal(day.kcal, 570);
      await ackAll(ops);
      assert.equal((await pending(lateToday)).pending, 0);

      const view = (await ui('GET', `log?date=${today}`)).json();
      const virtual = view.slots.flatMap((s: { entries: { fromDefault: boolean; defaultItemId: string }[] }) => s.entries).find((e: { fromDefault: boolean }) => e.fromDefault);
      const changed = await ui('POST', 'log/defaults/materialize', {
        slotId: slots[0]!.id, date: today, defaultItemId: virtual.defaultItemId, action: 'update', grams: 200,
      });
      assert.equal(changed.statusCode, 200, changed.body);
      ops = (await pending(lateToday)).ops;
      assert.deepEqual(ops.map((o) => [o.entityKind, o.op]).sort(), [['default', 'delete'], ['entry', 'write']]);
      assert.equal(kcal(ops), 760);
    });

    it('waist, sugar and sodium stay out unless opted in', async () => {
      await enableWrites();
      await send(event('biometric.log', { date: today, waistCm: 84 }));
      assert.equal((await pending(lateToday)).pending, 0);
      await call('PUT', '/v1/native/settings', { optionalWrites: ['waist'] });
      const ops = (await pending(new Date(Date.now() + 1000))).ops;
      assert.deepEqual(ops.map((o) => [o.entityKind, o.values]), [['waist', { waistCm: 84 }]]);
    });

    it('never offers body fat or impedance, whatever the scale sent', async () => {
      await enableWrites();
      await app.inject({
        method: 'POST', url: '/v1/scale/reading', headers: { 'x-api-key': key },
        payload: { weightLb: 172, stable: true, impedanceOhm: 500, bodyFatPct: 18, bodyComposition: { bmi: 24 } },
      });
      const p = await call('GET', '/v1/native/health/pending');
      assert.equal(p.json().ops.length, 1);
      assert.deepEqual(Object.keys(p.json().ops[0].values), ['weightKg']);
      for (const body of [p.body, (await call('GET', '/v1/native/snapshot')).body]) {
        assert.doesNotMatch(body, /body_?fat|impedance|bmi|composition|lean/i);
      }
    });
  });

  describe('Health uploads', () => {
    const sample = (id: string, kg: number, at: string, sourceName = 'VeSync') => ({
      externalId: id, weightKg: kg, measuredAt: at, sourceName, bundleId: 'com.example.vesync',
    });

    it('fills a missed weigh-in once, marked as VeSync, and never sends it back', async () => {
      await enableWrites();
      const w = sample('hk-1', 78.1, new Date(`${today}T06:10:00`).toISOString());
      const first = await call('POST', '/v1/native/health/upload', { weights: [w] });
      assert.equal(first.json().weights.imported, 1, first.body);
      assert.equal((await call('POST', '/v1/native/health/upload', { weights: [w] })).json().weights.imported, 0);
      const mine = await db.select().from(weights).where(eq(weights.userId, userId));
      assert.deepEqual(mine.map((r) => r.origin), ['vesync']);
      assert.equal((await pending(lateToday)).pending, 0);
    });

    it('a weight deleted in Health, or here, does not come back', async () => {
      const w = sample('hk-2', 78.1, new Date(`${today}T06:10:00`).toISOString());
      await call('POST', '/v1/native/health/upload', { weights: [w] });
      const gone = await call('POST', '/v1/native/health/deleted', { weights: ['hk-2'] });
      assert.equal(gone.json().removedWeights, 1);
      assert.equal((await call('POST', '/v1/native/health/upload', { weights: [w] })).json().weights.tombstoned, 1);

      const other = sample('hk-3', 78.3, new Date(`${today}T06:20:00`).toISOString());
      await call('POST', '/v1/native/health/upload', { weights: [other] });
      const [row] = await db.select().from(weights).where(eq(weights.userId, userId));
      assert.equal((await ui('DELETE', `weights/id/${row!.id}`)).statusCode, 200);
      assert.equal((await call('POST', '/v1/native/health/upload', { weights: [other] })).json().weights.tombstoned, 1);
      assert.equal((await db.select().from(weightTombstones).where(eq(weightTombstones.userId, userId))).length, 2);
    });

    it('recomputed daily totals replace each other, and a veto keeps a type out', async () => {
      const steps = (value: number) => ({ type: 'steps', date: today, value, measuredAt: new Date().toISOString() });
      await call('POST', '/v1/native/health/upload', { metrics: [steps(4000)] });
      const again = await call('POST', '/v1/native/health/upload', { metrics: [steps(9000)] });
      assert.equal(again.json().metrics.updated, 1);
      const list = (await ui('GET', `health-sync/metrics?from=${today}&to=${today}`)).json();
      const values = (Array.isArray(list) ? list : list.metrics).filter((m: { type: string }) => m.type === 'steps').map((m: { value: number }) => m.value);
      assert.deepEqual(values, [9000]);
      await call('PUT', '/v1/native/settings', { uploadVeto: ['resting_hr'] });
      const veto = await call('POST', '/v1/native/health/upload', {
        metrics: [{ type: 'resting_hr', date: today, value: 53, measuredAt: new Date().toISOString() }],
      });
      assert.equal(veto.json().metrics.vetoed, 1);
    });

    it('steps and burned calories never move the targets', async () => {
      const before = (await call('GET', '/v1/native/snapshot')).json();
      await call('POST', '/v1/native/health/upload', {
        metrics: [{ type: 'active_kcal', date: today, value: 1500, measuredAt: new Date().toISOString() }],
      });
      const after = (await call('GET', '/v1/native/snapshot')).json();
      assert.deepEqual(after.targets, before.targets);
      assert.deepEqual(after.glance, before.glance);
    });
  });

  describe('snapshot', () => {
    it('says what the app says, planned included, with a rising cursor', async () => {
      await send(event('food.log', { foodId: food.id, grams: 100, date: today, slotId: slots[0]!.id }));
      await ui('POST', 'log', { foodId: food.id, grams: 200, slotId: slots[3]!.id, loggedOn: today, status: 'planned' });
      const a = (await call('GET', `/v1/native/snapshot?date=${today}`)).json();
      const b = (await call('GET', '/v1/native/snapshot')).json();
      assert.ok(b.cursor > a.cursor);
      const day = (await ui('GET', `log?date=${today}`)).json();
      const mine = a.days.find((d: { date: string }) => d.date === today);
      assert.equal(mine.eaten.kcal, day.eaten.kcal);
      assert.equal(mine.eaten.kcal + mine.planned.kcal, day.planned.kcal);
      assert.equal(a.days.length, 14);
      assert.deepEqual(a.planned.map((p: { kcal: number }) => p.kcal), [760]);
      assert.equal(a.lastMeal.slotId, slots[0]!.id);
      assert.equal(a.usuals.foods[0].grams, 200);
      assert.equal(a.slots.length, slots.length);
      // Far-off dates are a wrong clock, not a request.
      assert.equal((await call('GET', '/v1/native/snapshot?date=2001-01-01')).json().date, today);
    });

    it('comes back with the events when asked for', async () => {
      const res = await call('POST', '/v1/native/events', {
        events: [event('food.log', { foodId: food.id, grams: 100, date: today, slotId: slots[0]!.id })],
        snapshotDate: today,
      });
      assert.equal(res.json().snapshot.days.find((d: { date: string }) => d.date === today).eaten.kcal, 380);
    });
  });

  it('an unpaired account queues nothing', async () => {
    await db.delete(nativeAccounts).where(eq(nativeAccounts.userId, userId));
    await tool('log_food', { foodId: food.id, grams: 40, meal: slots[0]!.name });
    assert.equal((await db.select().from(healthkitOps).where(eq(healthkitOps.userId, userId))).length, 0);
  });
});
