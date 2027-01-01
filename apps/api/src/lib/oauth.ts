import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, count, eq, inArray, isNull, lt, max, min, ne, notExists, or } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { oauthClients, oauthCodes, oauthTokens, users } from '../db/schema.ts';

/* ---------------------------------------------------------------- scopes --- */

/** Read the log, foods, goals, weights. Nothing changes. */
export const SCOPE_READ = 'health:read';
/** Log food, meals and weight; edit and remove entries; set goals. */
export const SCOPE_WRITE = 'health:write';
/** The scopes a resource token can carry, in canonical order. */
export const RESOURCE_SCOPES = [SCOPE_READ, SCOPE_WRITE] as const;

/**
 * The single scope this server granted before 2026-12-21. Kept as an alias
 * for read + write so every token already issued under it (Claude, ChatGPT,
 * Gemini) keeps working unchanged, and a client that still asks for it gets
 * exactly what it had. New grants are stored as health:read / health:write.
 */
export const LEGACY_SCOPE = 'log';

/** Claude asks for this when the metadata advertises it; it means a refresh token. */
export const OFFLINE_SCOPE = 'offline_access';

/** A stored scope string as the resource scopes it actually grants. */
export function expandScopes(scope: string): Set<string> {
  const out = new Set<string>();
  for (const s of scope.split(/\s+/)) {
    if (s === LEGACY_SCOPE) {
      out.add(SCOPE_READ);
      out.add(SCOPE_WRITE);
    } else if (s === SCOPE_READ || s === SCOPE_WRITE) {
      out.add(s);
    }
  }
  return out;
}

export type ParsedScope =
  | { ok: true; resource: string[]; offline: boolean }
  | { ok: false; unknown: string[] };

/**
 * What a client asked for at /authorize. No scope at all means read + write,
 * which is what every client so far has needed and what the consent screen
 * shows; `log` means the same. Anything unrecognized is refused outright.
 */
export function parseRequestedScope(raw: string | undefined): ParsedScope {
  const requested = (raw ?? '').split(/\s+/).filter(Boolean);
  const known = new Set<string>([...RESOURCE_SCOPES, LEGACY_SCOPE, OFFLINE_SCOPE]);
  const unknown = requested.filter((s) => !known.has(s));
  if (unknown.length > 0) return { ok: false, unknown };

  const wanted = expandScopes(requested.join(' '));
  if (wanted.size === 0) {
    wanted.add(SCOPE_READ);
    wanted.add(SCOPE_WRITE);
  }
  return {
    ok: true,
    resource: RESOURCE_SCOPES.filter((s) => wanted.has(s)),
    offline: requested.includes(OFFLINE_SCOPE),
  };
}

/**
 * Tools that only read. Everything else -- including any tool added later
 * and not listed here -- needs health:write, so forgetting to classify a new
 * tool fails closed.
 */
export const READ_TOOLS: ReadonlySet<string> = new Set([
  'search_foods',
  'get_food',
  'lookup_barcode',
  'list_meal_slots',
  'list_saved_meals',
  'get_day',
  'get_days',
  'search_food_log',
  'get_goals',
  'find_duplicates',
  'get_weight_trend',
  'get_latest_scale_reading',
]);

export const scopeForTool = (name: string): string =>
  READ_TOOLS.has(name) ? SCOPE_READ : SCOPE_WRITE;

/**
 * `scopes` undefined means a secret phrase (static API key), which has always
 * had full access and still does. Only OAuth tokens carry a scope set.
 */
export const hasScope = (
  owner: { scopes?: ReadonlySet<string> },
  scope: string,
): boolean => !owner.scopes || owner.scopes.has(scope);

/* --------------------------------------------------------------- secrets --- */

const CODE_TTL_MS = 60_000;
const ACCESS_TTL_MS = 60 * 60_000;
const REFRESH_TTL_MS = 60 * 24 * 60 * 60_000;

/** Dynamic registration is open by design; this caps what it can fill. */
export const DCR_MAX_CLIENTS = 50;
/** A registration that never led to a consent is junk after this long. */
const UNUSED_CLIENT_TTL_MS = 24 * 60 * 60_000;
export const DCR_MAX_REDIRECT_URIS = 10;

/**
 * Opaque and random rather than a JWT. Nothing here needs to be verified
 * without a database round trip, and a revocable row beats a signature that
 * stays valid until it expires.
 */
const newSecret = () => randomBytes(32).toString('base64url');

/**
 * SHA-256 with no salt or stretching, which is right for a 256-bit random
 * string and wrong for anything a person chose: there is no guessable input
 * to slow an attacker down over, and lookup has to be by exact hash.
 */
export const hash = (value: string): string =>
  createHash('sha256').update(value).digest('hex');

const equal = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** PKCE S256 per RFC 7636. The plain method is deliberately not accepted. */
export const s256 = (verifier: string): string =>
  createHash('sha256').update(verifier).digest('base64url');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* --------------------------------------------------------------- clients --- */

export interface OAuthClient {
  /** Row id; what codes and tokens reference. */
  id: string;
  clientName: string;
  redirectUris: string[];
  /** Null for a public client, which proves itself with PKCE alone. */
  secretHash?: string | null;
  /** The pre-configured fallback client rather than one that registered. */
  isStatic?: boolean;
}

/**
 * A client configured by hand, for an app whose UI asks for a client_id
 * instead of registering itself. Set in .env; absent means none exists.
 */
export interface StaticClientConfig {
  /** What the app is told to send as client_id. */
  clientId: string;
  clientName: string;
  secretHash: string | null;
  /** Empty means Gemini's callback host (see redirectAllowed). */
  redirectUris: string[];
}

export function staticClientFromEnv(env: {
  OAUTH_STATIC_CLIENT_ID?: string;
  OAUTH_STATIC_CLIENT_SECRET?: string;
  OAUTH_STATIC_CLIENT_NAME?: string;
  OAUTH_STATIC_REDIRECT_URIS?: string;
}): StaticClientConfig | null {
  const clientId = env.OAUTH_STATIC_CLIENT_ID?.trim();
  if (!clientId) return null;
  const secret = env.OAUTH_STATIC_CLIENT_SECRET?.trim();
  const redirectUris = (env.OAUTH_STATIC_REDIRECT_URIS ?? '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);
  for (const uri of redirectUris) {
    if (!redirectUriProblem(uri)) continue;
    throw new Error(`OAUTH_STATIC_REDIRECT_URIS: not an https or loopback URL: ${uri}`);
  }
  return {
    clientId,
    clientName: env.OAUTH_STATIC_CLIENT_NAME?.trim() || 'Gemini',
    secretHash: secret ? hash(secret) : null,
    redirectUris,
  };
}

/** The row id a static client lives under: stable, and never a DCR id. */
export function staticClientRowId(clientId: string): string {
  const h = hash(`static-oauth-client:${clientId}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Keep the static client's row in step with .env, at boot. */
export async function ensureStaticClient(
  db: Database,
  cfg: StaticClientConfig,
): Promise<void> {
  const id = staticClientRowId(cfg.clientId);
  await db
    .insert(oauthClients)
    .values({
      id,
      clientName: cfg.clientName,
      redirectUris: cfg.redirectUris,
      clientSecretHash: cfg.secretHash,
    })
    .onConflictDoUpdate({
      target: oauthClients.id,
      set: {
        clientName: cfg.clientName,
        redirectUris: cfg.redirectUris,
        clientSecretHash: cfg.secretHash,
      },
    });
}

/** Null when the URI is acceptable for registration; else why not. */
export function redirectUriProblem(uri: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return `Not a URL: ${uri}`;
  }
  if (uri.length > 2000) return 'Redirect URI is too long.';
  if (parsed.hash) return 'Redirect URIs must not have a fragment.';
  // OAuth 2.1: https everywhere except loopback, which native clients such
  // as Claude Code need.
  const loopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(loopback && parsed.protocol === 'http:')) {
    return 'Redirect URIs must use https, or be loopback.';
  }
  return null;
}

export async function registerClient(
  db: Database,
  clientName: string,
  redirectUris: string[],
  options: { confidential?: boolean } = {},
): Promise<OAuthClient & { secret: string | null }> {
  const secret = options.confidential ? newSecret() : null;
  const [row] = await db
    .insert(oauthClients)
    .values({
      clientName,
      redirectUris,
      clientSecretHash: secret ? hash(secret) : null,
    })
    .returning();
  if (!row) throw new Error('client insert returned no row');
  return {
    id: row.id,
    clientName: row.clientName,
    redirectUris: row.redirectUris,
    secretHash: row.clientSecretHash,
    secret,
  };
}

/**
 * Room for one more dynamic registration? Registrations that never reached a
 * consent are pruned first, so a client that retries a lot cannot lock out
 * one that is actually being connected.
 */
export async function dcrHasRoom(
  db: Database,
  staticCfg: StaticClientConfig | null = null,
  maxClients = DCR_MAX_CLIENTS,
): Promise<boolean> {
  const countDynamic = async () => {
    const q = db.select({ n: count() }).from(oauthClients);
    const [row] = staticCfg
      ? await q.where(ne(oauthClients.id, staticClientRowId(staticCfg.clientId)))
      : await q;
    return Number(row?.n ?? 0);
  };
  if ((await countDynamic()) < maxClients) return true;
  await pruneUnusedClients(db, staticCfg);
  return (await countDynamic()) < maxClients;
}

/** Delete registrations older than a day that never got a code or a token. */
export async function pruneUnusedClients(
  db: Database,
  staticCfg: StaticClientConfig | null = null,
): Promise<number> {
  const cutoff = new Date(Date.now() - UNUSED_CLIENT_TTL_MS);
  const conditions = [
    lt(oauthClients.createdAt, cutoff),
    notExists(
      db.select().from(oauthTokens).where(eq(oauthTokens.clientId, oauthClients.id)),
    ),
    notExists(
      db.select().from(oauthCodes).where(eq(oauthCodes.clientId, oauthClients.id)),
    ),
  ];
  if (staticCfg) {
    conditions.push(ne(oauthClients.id, staticClientRowId(staticCfg.clientId)));
  }
  const rows = await db
    .delete(oauthClients)
    .where(and(...conditions))
    .returning({ id: oauthClients.id });
  return rows.length;
}

/**
 * Look a client up by the client_id it presents. The static client is found
 * by its configured id; anything else must be a registered row's uuid (a
 * non-uuid used to reach Postgres and come back as a 500).
 */
export async function findClient(
  db: Database,
  clientId: string,
  staticCfg: StaticClientConfig | null = null,
): Promise<OAuthClient | null> {
  let rowId = clientId;
  let isStatic = false;
  if (staticCfg && equal(clientId, staticCfg.clientId)) {
    rowId = staticClientRowId(staticCfg.clientId);
    isStatic = true;
  } else if (!UUID_RE.test(clientId)) {
    return null;
  } else if (staticCfg && clientId === staticClientRowId(staticCfg.clientId)) {
    // The static client is only reachable through its configured id.
    return null;
  }

  const [row] = await db
    .select()
    .from(oauthClients)
    .where(eq(oauthClients.id, rowId))
    .limit(1);
  return row
    ? {
        id: row.id,
        clientName: row.clientName,
        redirectUris: row.redirectUris,
        secretHash: row.clientSecretHash,
        isStatic,
      }
    : null;
}

/** Public clients pass with nothing; confidential ones need their secret. */
export function clientSecretValid(
  client: OAuthClient,
  presented: string | undefined,
): boolean {
  if (!client.secretHash) return true;
  return !!presented && equal(hash(presented), client.secretHash);
}

/** Gemini's OAuth callback host, as its own registrations here show. */
const GEMINI_CALLBACK_HOST = 'oauth-redirect.googleusercontent.com';

/**
 * Exact string match, as OAuth 2.1 requires. Claude Code is the one exception
 * the spec carves out: it listens on an ephemeral loopback port, so RFC 8252
 * section 7.3 says the port must be ignored for loopback redirects. A static
 * client configured with no redirect URIs accepts Gemini's callback paths.
 */
export function redirectAllowed(client: OAuthClient, candidate: string): boolean {
  if (client.redirectUris.includes(candidate)) return true;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return false;
  }

  if (client.isStatic && client.redirectUris.length === 0) {
    return (
      url.protocol === 'https:' &&
      url.hostname === GEMINI_CALLBACK_HOST &&
      url.port === '' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      /^\/(r|a)\/[A-Za-z0-9_-]+$/.test(url.pathname)
    );
  }

  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') return false;

  return client.redirectUris.some((registered) => {
    try {
      const r = new URL(registered);
      return (
        (r.hostname === 'localhost' || r.hostname === '127.0.0.1') &&
        r.protocol === url.protocol &&
        r.pathname === url.pathname
      );
    } catch {
      return false;
    }
  });
}

/* ----------------------------------------------------------------- codes --- */

export async function issueCode(
  db: Database,
  input: {
    clientId: string;
    userId: string;
    redirectUri: string;
    codeChallenge: string;
    scope: string;
    resource: string;
  },
): Promise<string> {
  const code = newSecret();
  await db.insert(oauthCodes).values({
    codeHash: hash(code),
    clientId: input.clientId,
    userId: input.userId,
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    scope: input.scope,
    resource: input.resource,
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
  });
  return code;
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  scope: string;
}

async function mint(
  db: Database,
  input: {
    clientId: string;
    userId: string;
    scope: string;
    resource: string;
    familyId: string;
    withRefresh: boolean;
  },
): Promise<TokenSet> {
  const accessToken = newSecret();
  const refreshToken = input.withRefresh ? newSecret() : null;
  const now = Date.now();

  await db.insert(oauthTokens).values({
    clientId: input.clientId,
    userId: input.userId,
    accessTokenHash: hash(accessToken),
    refreshTokenHash: refreshToken ? hash(refreshToken) : null,
    scope: input.scope,
    resource: input.resource,
    familyId: input.familyId,
    accessExpiresAt: new Date(now + ACCESS_TTL_MS),
    refreshExpiresAt: refreshToken ? new Date(now + REFRESH_TTL_MS) : null,
  });

  return {
    accessToken,
    refreshToken,
    expiresIn: Math.floor(ACCESS_TTL_MS / 1000),
    scope: input.scope,
  };
}

export type ExchangeError = 'invalid_grant' | 'invalid_client' | 'invalid_request';

/**
 * Redeem an authorization code. Single use: a replay revokes what it bought.
 * `clientId` is the authenticated client's row id.
 */
export async function exchangeCode(
  db: Database,
  input: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
  },
): Promise<TokenSet | ExchangeError> {
  const codeHash = hash(input.code);
  const [row] = await db
    .select()
    .from(oauthCodes)
    .where(eq(oauthCodes.codeHash, codeHash))
    .limit(1);

  if (!row) return 'invalid_grant';

  // Claim the code atomically, so two concurrent redemptions cannot both win.
  const claimed = await db
    .update(oauthCodes)
    .set({ usedAt: new Date() })
    .where(and(eq(oauthCodes.codeHash, codeHash), isNull(oauthCodes.usedAt)))
    .returning({ codeHash: oauthCodes.codeHash });

  if (claimed.length === 0) {
    // A code presented twice means it leaked. OAuth 2.1 requires revoking
    // everything already issued from it rather than just refusing the replay.
    await db
      .update(oauthTokens)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(oauthTokens.userId, row.userId), eq(oauthTokens.clientId, row.clientId)),
      );
    return 'invalid_grant';
  }

  if (row.expiresAt.getTime() < Date.now()) return 'invalid_grant';
  if (row.clientId !== input.clientId) return 'invalid_grant';
  if (row.redirectUri !== input.redirectUri) return 'invalid_grant';
  if (!equal(row.codeChallenge, s256(input.codeVerifier))) return 'invalid_grant';

  return mint(db, {
    clientId: row.clientId,
    userId: row.userId,
    scope: row.scope,
    resource: row.resource,
    familyId: randomUUID(),
    withRefresh: row.scope.split(' ').includes(OFFLINE_SCOPE),
  });
}

/** Revoke every token descended from one consent. */
export async function revokeFamily(db: Database, familyId: string): Promise<number> {
  const rows = await db
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(oauthTokens.familyId, familyId), isNull(oauthTokens.revokedAt)))
    .returning({ id: oauthTokens.id });
  return rows.length;
}

/**
 * Refresh, rotating the refresh token. A refresh token is good exactly once:
 * presenting one that was already rotated (or revoked) means two parties hold
 * it, and since we cannot tell which is the thief, the whole family goes.
 * The stored scope is carried over unchanged, so a `log` grant stays `log`.
 */
export async function refresh(
  db: Database,
  input: { refreshToken: string; clientId: string },
): Promise<TokenSet | ExchangeError> {
  const [row] = await db
    .select()
    .from(oauthTokens)
    .where(eq(oauthTokens.refreshTokenHash, hash(input.refreshToken)))
    .limit(1);

  if (!row) return 'invalid_grant';
  if (row.clientId !== input.clientId || row.revokedAt) {
    await revokeFamily(db, row.familyId);
    return 'invalid_grant';
  }
  if (!row.refreshExpiresAt || row.refreshExpiresAt.getTime() < Date.now()) {
    return 'invalid_grant';
  }

  // Claim the row atomically: of two concurrent uses, exactly one rotates
  // and the other is treated as reuse.
  const claimed = await db
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(oauthTokens.id, row.id), isNull(oauthTokens.revokedAt)))
    .returning({ id: oauthTokens.id });
  if (claimed.length === 0) {
    await revokeFamily(db, row.familyId);
    return 'invalid_grant';
  }

  return mint(db, {
    clientId: row.clientId,
    userId: row.userId,
    scope: row.scope,
    resource: row.resource,
    familyId: row.familyId,
    withRefresh: true,
  });
}

/* ---------------------------------------------------------------- bearer --- */

export interface TokenBearer {
  id: string;
  email: string;
  displayName: string;
  tokenId: string;
  scope: string;
  /** health:read / health:write this token grants (log expanded). */
  scopes: Set<string>;
  /** The client's registered client_name, which says who is writing. */
  clientName: string;
}

/**
 * Resolve an access token, checking that it was issued for this server.
 * Audience validation is the whole point of RFC 8707: a token minted for
 * somewhere else must never be accepted here. The audience is the `resource`
 * bound at /authorize and copied onto the token; it is compared on every
 * request, as are expiry and revocation (no cache).
 */
export async function resolveAccessToken(
  db: Database,
  presented: string,
  audience: string,
): Promise<TokenBearer | null> {
  const [row] = await db
    .select({
      tokenId: oauthTokens.id,
      scope: oauthTokens.scope,
      resource: oauthTokens.resource,
      expiresAt: oauthTokens.accessExpiresAt,
      revokedAt: oauthTokens.revokedAt,
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      clientName: oauthClients.clientName,
    })
    .from(oauthTokens)
    .innerJoin(users, eq(users.id, oauthTokens.userId))
    .innerJoin(oauthClients, eq(oauthClients.id, oauthTokens.clientId))
    .where(eq(oauthTokens.accessTokenHash, hash(presented)))
    .limit(1);

  if (!row || row.revokedAt) return null;
  if (row.expiresAt.getTime() < Date.now()) return null;
  if (row.resource !== audience) return null;
  const scopes = expandScopes(row.scope);
  if (scopes.size === 0) return null;

  void db
    .update(oauthTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(oauthTokens.id, row.tokenId))
    .catch(() => {});

  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    tokenId: row.tokenId,
    scope: row.scope,
    scopes,
    clientName: row.clientName,
  };
}

/* ---------------------------------------------------------------- grants --- */

/**
 * The apps you have connected, one row per client rather than per token --
 * a refresh rotation makes a new row every hour and you do not want to see
 * that in Settings.
 */
export async function listGrants(db: Database, userId: string) {
  return db
    .select({
      clientId: oauthTokens.clientId,
      clientName: oauthClients.clientName,
      connectedAt: min(oauthTokens.createdAt),
      lastUsedAt: max(oauthTokens.lastUsedAt),
    })
    .from(oauthTokens)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthTokens.clientId))
    .where(and(eq(oauthTokens.userId, userId), isNull(oauthTokens.revokedAt)))
    .groupBy(oauthTokens.clientId, oauthClients.clientName);
}

/** Cut an app off. Takes effect on its next request -- there is no cache. */
export async function revokeGrant(
  db: Database,
  userId: string,
  clientId: string,
): Promise<number> {
  const rows = await db
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(oauthTokens.userId, userId),
        eq(oauthTokens.clientId, clientId),
        isNull(oauthTokens.revokedAt),
      ),
    )
    .returning({ id: oauthTokens.id });
  return rows.length;
}

/**
 * Cut off every OAuth app at once (or the named clients), and drop unused
 * codes. Secret phrases live in api_tokens and are not touched.
 */
export async function revokeAllOauth(
  db: Database,
  clientIds?: string[],
): Promise<number> {
  const live = isNull(oauthTokens.revokedAt);
  const rows = await db
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(clientIds?.length ? and(live, inArray(oauthTokens.clientId, clientIds)) : live)
    .returning({ id: oauthTokens.id });
  await db
    .delete(oauthCodes)
    .where(clientIds?.length ? inArray(oauthCodes.clientId, clientIds) : undefined);
  return rows.length;
}

/** Housekeeping for rows that can no longer authorize anything. */
export async function pruneOauth(db: Database): Promise<void> {
  const now = new Date();
  await db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, now));
  await db
    .delete(oauthTokens)
    .where(
      and(
        lt(oauthTokens.accessExpiresAt, now),
        or(isNull(oauthTokens.refreshExpiresAt), lt(oauthTokens.refreshExpiresAt, now)),
      ),
    );
}
