import { and, eq, lt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Database } from '../db/client.ts';
import { idempotencyKeys } from '../db/schema.ts';

const MAX_KEY_LEN = 128;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * In-flight single-flight map keyed by `${userId}:${key}` so concurrent
 * duplicate requests with the same Idempotency-Key never both execute `run()`.
 */
const inFlight = new Map<
  string,
  Promise<{ statusCode: number; body: unknown; replayed: boolean }>
>();

/**
 * Extract an optional `Idempotency-Key` header from a request.
 * Returns null if absent or invalid.
 */
export function getIdempotencyKey(req: FastifyRequest): string | null {
  const raw = req.headers['idempotency-key'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val) return null;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > MAX_KEY_LEN) return null;
  return trimmed;
}

/**
 * Race-free idempotency core usable by both HTTP routes and MCP tools.
 * Serializes concurrent in-flight requests sharing `(userId, key)` and persists
 * completed results in `idempotency_keys`.
 */
export async function runIdempotentKey<T>(
  db: Database,
  userId: string,
  key: string | null | undefined,
  run: () => Promise<{ status?: number; body: T }>,
): Promise<{ statusCode: number; body: T; replayed: boolean }> {
  const cleanKey = key?.trim();
  if (!cleanKey || cleanKey.length > MAX_KEY_LEN) {
    const res = await run();
    return { statusCode: res.status ?? 200, body: res.body, replayed: false };
  }

  const flightKey = `${userId}:${cleanKey}`;
  const active = inFlight.get(flightKey);
  if (active) {
    const res = await active;
    return { statusCode: res.statusCode, body: res.body as T, replayed: true };
  }

  const promise = (async () => {
    const [existing] = await db
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, cleanKey)))
      .limit(1);

    if (existing) {
      return {
        statusCode: existing.statusCode,
        body: existing.response as unknown,
        replayed: true,
      };
    }

    const res = await run();
    const statusCode = res.status ?? 200;
    await db
      .insert(idempotencyKeys)
      .values({
        userId,
        key: cleanKey,
        statusCode,
        response: res.body as Record<string, unknown>,
      })
      .onConflictDoNothing();

    if (Math.random() < 0.02) {
      void db
        .delete(idempotencyKeys)
        .where(lt(idempotencyKeys.createdAt, new Date(Date.now() - TTL_MS)))
        .catch(() => {});
    }
    return { statusCode, body: res.body as unknown, replayed: false };
  })();

  inFlight.set(flightKey, promise);
  try {
    const res = await promise;
    return { statusCode: res.statusCode, body: res.body as T, replayed: res.replayed };
  } finally {
    inFlight.delete(flightKey);
  }
}

/**
 * Execute a mutating Fastify route handler with race-free idempotency protection.
 */
export async function withIdempotency<T>(
  db: Database,
  userId: string,
  req: FastifyRequest,
  reply: FastifyReply,
  run: () => Promise<{ status?: number; body: T }>,
): Promise<T> {
  const key = getIdempotencyKey(req);
  const res = await runIdempotentKey(db, userId, key, run);
  if (res.replayed) reply.header('X-Idempotent-Replay', '1');
  if (res.statusCode !== 200) reply.status(res.statusCode);
  return res.body;
}
