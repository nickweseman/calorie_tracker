import { and, eq, lt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Database } from '../db/client.ts';
import { idempotencyKeys } from '../db/schema.ts';

const MAX_KEY_LEN = 128;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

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
 * Execute a mutating route handler with idempotency protection (Phase 13 WS2).
 * If `(userId, key)` was already completed, returns the cached response body
 * and status code immediately without re-executing `run`.
 */
export async function withIdempotency<T>(
  db: Database,
  userId: string,
  req: FastifyRequest,
  reply: FastifyReply,
  run: () => Promise<{ status?: number; body: T }>,
): Promise<T> {
  const key = getIdempotencyKey(req);
  if (!key) {
    const res = await run();
    if (res.status && res.status !== 200) reply.status(res.status);
    return res.body;
  }

  const [existing] = await db
    .select()
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key)))
    .limit(1);

  if (existing) {
    reply.header('X-Idempotent-Replay', '1');
    if (existing.statusCode !== 200) reply.status(existing.statusCode);
    return existing.response as T;
  }

  const res = await run();
  const statusCode = res.status ?? 200;

  // Store the completed result; ignore race conflicts if a duplicate beat us.
  await db
    .insert(idempotencyKeys)
    .values({
      userId,
      key,
      statusCode,
      response: res.body as Record<string, unknown>,
    })
    .onConflictDoNothing();

  // Opportunistic lightweight cleanup of expired keys (> 7 days old).
  if (Math.random() < 0.02) {
    void db
      .delete(idempotencyKeys)
      .where(lt(idempotencyKeys.createdAt, new Date(Date.now() - TTL_MS)))
      .catch(() => {});
  }

  if (statusCode !== 200) reply.status(statusCode);
  return res.body;
}
