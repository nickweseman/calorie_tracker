import type { IncomingMessage } from 'node:http';
import {
  dateKey,
  nativeEventsBody,
  nativeHealthAckBody,
  nativeHealthDeletedBody,
  nativeHealthUploadBody,
  nativePairBody,
  nativeSettingsBody,
  nativeWriterBody,
  toDateKey,
  addDays,
} from '@eats/shared';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { type AppDeps, requireUser } from '../app.ts';
import type { Database } from '../db/client.ts';
import type { SessionUser } from '../lib/auth.ts';
import { AttemptLimiter } from '../lib/attempts.ts';
import { clientIp } from '../lib/client-ip.ts';
import {
  createPairing,
  listDevices,
  type NativeOwner,
  redeemPairing,
  resolveDeviceToken,
  resolveUiToken,
  revokeDevice,
} from '../lib/native/auth.ts';
import { applyNativeEvents } from '../lib/native/events.ts';
import {
  ackHealthOps,
  expectedHealthDay,
  healthDeleted,
  healthLedger,
  healthStatus,
  pendingHealthOps,
  setWriterState,
  updateNativeSettings,
  uploadHealth,
  WriterNotAccepted,
} from '../lib/native/health.ts';
import { listQuarantine } from '../lib/native/scale.ts';
import { nativeSnapshot, snapshotDate } from '../lib/native/snapshot.ts';

/* -------------------------------------------- the bundled web screens --- */

/**
 * The phone app carries the web app inside it, and those screens need /api.
 * But the whole host sits behind an Access PIN except /v1/*, so they call
 * /v1/native/api/<path>, which is routed as /api/<path> with the UI token in
 * place of the session cookie.
 */
const UI_PREFIX = '/v1/native/api/';
const uiRequests = new WeakSet<IncomingMessage>();

export function rewriteNativeUrl(req: IncomingMessage): string {
  const url = req.url ?? '/';
  if (!url.startsWith(UI_PREFIX)) return url;
  uiRequests.add(req);
  return `/api/${url.slice(UI_PREFIX.length)}`;
}

export const isNativeUiRequest = (req: FastifyRequest): boolean => uiRequests.has(req.raw);

/**
 * What the UI token may do, by route as registered. Everything about food,
 * meals and weigh-ins; nothing about goals, the account, other clients'
 * access, or pairing.
 */
const UI_ROUTES: { method: 'GET' | 'WRITE'; route: RegExp }[] = [
  { method: 'GET', route: /^\/api\/(auth\/me|version|health|profile|goals|tdee|meal-slots|default-meals|saved-meals)$/ },
  { method: 'GET', route: /^\/api\/default-meals\/freeze-preview$/ },
  { method: 'GET', route: /^\/api\/(foods|log|weights|biometrics)(\/.*)?$/ },
  { method: 'GET', route: /^\/api\/health-sync\/(status|metrics|export)$/ },
  { method: 'GET', route: /^\/api\/export(\/csv)?$/ },
  { method: 'WRITE', route: /^\/api\/(foods|log|weights|biometrics|meal-slots|default-meals|saved-meals)(\/.*)?$/ },
];

export function uiMayCall(method: string, route: string | undefined): boolean {
  if (!route) return false;
  const kind = method === 'GET' || method === 'HEAD' ? 'GET' : 'WRITE';
  const path = route.length > 1 ? route.replace(/\/$/, '') : route;
  return UI_ROUTES.some((r) => r.method === kind && r.route.test(path));
}

const uiAttempts = new AttemptLimiter();

const bearerOf = (req: FastifyRequest): string => {
  const header = req.headers.authorization ?? '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
};

/** The session hook's counterpart for a rewritten request. Null has replied. */
export async function authenticateUi(
  db: Database,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<SessionUser | null> {
  const token = bearerOf(req);
  const owner = token ? await resolveUiToken(db, token) : null;
  if (!owner) {
    const ip = clientIp(req);
    if (uiAttempts.blocked(ip)) {
      reply.status(429).header('retry-after', String(uiAttempts.retryAfter(ip)));
      reply.send({ error: 'Too many failed attempts. Try again later.' });
      return null;
    }
    uiAttempts.fail(ip);
    reply.status(401).send({ error: 'This phone is not paired any more.' });
    return null;
  }
  if (!uiMayCall(req.method, req.routeOptions.url)) {
    reply.status(403).send({ error: 'Not available in the phone app. Use the web app for this.' });
    return null;
  }
  return { id: owner.id, email: owner.email, displayName: owner.displayName };
}

/* ----------------------------------------------------- the device API --- */

export const nativeRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db, env } = deps;
  const attempts = new AttemptLimiter();

  const tooMany = (reply: FastifyReply, ip: string) =>
    reply
      .status(429)
      .header('retry-after', String(attempts.retryAfter(ip)))
      .send({ error: 'Too many failed attempts. Try again later.' });

  async function device(req: FastifyRequest, reply: FastifyReply): Promise<NativeOwner | null> {
    const token = bearerOf(req);
    const owner = token ? await resolveDeviceToken(db, token) : null;
    if (owner) return owner;
    const ip = clientIp(req);
    if (attempts.blocked(ip)) {
      tooMany(reply, ip);
      return null;
    }
    attempts.fail(ip);
    req.log.warn({ ip }, 'native auth failed');
    // The phone pauses its outbox on this and keeps everything in it.
    reply.status(401).send({ error: 'This phone is not paired any more.' });
    return null;
  }

  function body<T extends z.ZodType>(schema: T, req: FastifyRequest, reply: FastifyReply): z.infer<T> | null {
    const parsed = schema.safeParse(req.body ?? {});
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0];
    reply.status(400).send({ error: `${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'invalid'}` });
    return null;
  }

  const limit = (max: number, bodyLimit?: number) => ({
    config: { rateLimit: { max, timeWindow: '1 minute' } },
    ...(bodyLimit ? { bodyLimit } : {}),
  });

  /* Pairing: the code comes from Settings in the signed-in web app. */

  app.get('/api/native/status', async (req) => {
    const user = await requireUser(req);
    return { devices: await listDevices(db, user.id) };
  });

  app.post('/api/native/pairings', limit(10), async (req) => {
    const user = await requireUser(req);
    const { code, expiresAt } = await createPairing(db, user.id);
    // One string to paste: the address and the code together.
    return { code, expiresAt, link: `${env.PUBLIC_URL}/#pair=${code}` };
  });

  app.delete('/api/native/devices/:id', async (req, reply) => {
    const user = await requireUser(req);
    const id = z.uuid().safeParse((req.params as { id: string }).id);
    if (!id.success || !(await revokeDevice(db, user.id, id.data))) {
      return reply.status(404).send({ error: 'No such phone.' });
    }
    return { ok: true };
  });

  app.post('/v1/native/pair', limit(20), async (req, reply) => {
    const ip = clientIp(req);
    // Guessing has to stay hopeless, so here the limit comes first.
    if (attempts.blocked(ip)) return tooMany(reply, ip);
    const input = body(nativePairBody, req, reply);
    if (!input) return reply;
    const paired = await redeemPairing(db, input);
    if (!paired) {
      attempts.fail(ip);
      return reply.status(401).send({ error: 'That code is wrong or has expired. Make a new one.' });
    }
    return paired;
  });

  /* Outbox and snapshot. */

  app.post('/v1/native/events', limit(240, 2 * 1024 * 1024), async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    const input = body(nativeEventsBody, req, reply);
    if (!input) return reply;
    const results = await applyNativeEvents(
      {
        db,
        userId: owner.id,
        deviceId: owner.deviceId,
        voiceClient: deps.voiceClient,
        sourceClients: { off: deps.off, usda: deps.usda, fatsecret: deps.fatsecret },
        log: req.log,
      },
      input.events,
    );
    req.log.info(
      { deviceId: owner.deviceId, results: results.map((r) => r.status) },
      'native events',
    );
    return {
      results,
      ...(input.snapshotDate
        ? { snapshot: await nativeSnapshot(db, owner.id, snapshotDate(input.snapshotDate)) }
        : {}),
    };
  });

  app.get('/v1/native/snapshot', limit(240), async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    const asked = dateKey.safeParse((req.query as { date?: string }).date);
    return nativeSnapshot(db, owner.id, snapshotDate(asked.success ? asked.data : undefined));
  });

  /** This phone, forgotten by its own request: signing out. */
  app.post('/v1/native/unpair', async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    await revokeDevice(db, owner.id, owner.deviceId);
    return { ok: true };
  });

  /* Quarantine. Claiming and discarding are outbox events. */

  app.get('/v1/native/quarantine', limit(120), async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    return listQuarantine(db, owner.id);
  });

  /* HealthKit. */

  app.get('/v1/native/health/pending', limit(240), async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    return pendingHealthOps(db, owner.id);
  });

  app.post('/v1/native/health/ack', limit(240, 1024 * 1024), async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    const input = body(nativeHealthAckBody, req, reply);
    return input ? ackHealthOps(db, owner.id, input) : reply;
  });

  app.post('/v1/native/health/deleted', limit(120, 1024 * 1024), async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    const input = body(nativeHealthDeletedBody, req, reply);
    return input ? healthDeleted(db, owner.id, input) : reply;
  });

  app.post('/v1/native/health/upload', limit(120, 4 * 1024 * 1024), async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    const input = body(nativeHealthUploadBody, req, reply);
    return input ? uploadHealth(db, owner.id, input) : reply;
  });

  app.get('/v1/native/health/status', limit(240), async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    return healthStatus(db, owner.id);
  });

  app.get('/v1/native/health/day', limit(120), async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    const date = dateKey.safeParse((req.query as { date?: string }).date);
    return expectedHealthDay(db, owner.id, date.success ? date.data : toDateKey());
  });

  app.get('/v1/native/health/ledger', limit(60), async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    const since = dateKey.safeParse((req.query as { since?: string }).since);
    return {
      entries: await healthLedger(db, owner.id, since.success ? since.data : addDays(toDateKey(), -30)),
    };
  });

  app.put('/v1/native/health/writer', limit(60), async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    const input = body(nativeWriterBody, req, reply);
    if (!input) return reply;
    await setWriterState(db, owner.id, input);
    return healthStatus(db, owner.id);
  });

  app.put('/v1/native/settings', limit(60), async (req, reply) => {
    const owner = await device(req, reply);
    if (!owner) return reply;
    const input = body(nativeSettingsBody, req, reply);
    if (!input) return reply;
    try {
      await updateNativeSettings(db, owner.id, input);
    } catch (err) {
      if (err instanceof WriterNotAccepted) return reply.status(409).send({ error: err.message });
      throw err;
    }
    return healthStatus(db, owner.id);
  });
};
