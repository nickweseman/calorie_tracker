/**
 * Dual auth end to end (2026-12-21): secret phrase (static API key) OR
 * OAuth 2.1 (DCR + PKCE S256, scoped, audience-bound, rotating refresh with
 * family reuse revocation), against the real routes and a real database.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { count, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { createDb, type Database } from '../src/db/client.ts';
import { oauthClients, oauthTokens, users } from '../src/db/schema.ts';
import type { Env } from '../src/env.ts';
import { createSession } from '../src/lib/auth.ts';
import {
  dcrHasRoom,
  ensureStaticClient,
  hash,
  issueCode,
  revokeAllOauth,
  revokeGrant,
  s256,
  staticClientFromEnv,
  staticClientRowId,
} from '../src/lib/oauth.ts';
import { createToken } from '../src/lib/tokens.ts';
import { TOOLS } from '../src/routes/mcp.ts';
import { getTestDatabaseUrl } from './test-db.ts';

const DATABASE_URL = getTestDatabaseUrl();
const PUBLIC_URL = 'https://body.example.test';
const MCP_URL = `${PUBLIC_URL}/mcp`;
const REDIRECT = 'https://client.example.test/cb';
const GEMINI_REDIRECT =
  'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-test123';

const baseEnv: Env = {
  DATABASE_URL: DATABASE_URL ?? 'postgres://localhost/test',
  SESSION_SECRET: 'test-session-secret-0123456789abcdef',
  OFF_USER_AGENT: 'BodyTrackerTest/1.0',
  INVITE_BOOTSTRAP_CODE: 'test-invite',
  GEMINI_MODEL: 'gemini-3.5-flash',
  ANTHROPIC_MODEL: 'claude-haiku-4-5',
  PUBLIC_URL,
  PORT: 3000,
  HOST: '127.0.0.1',
  NODE_ENV: 'test',
};

const offStub = {
  search: async () => [],
  product: async (barcode: string) => ({ status: 'not_found' as const, barcode }),
};

const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

describe('OAuth 2.1 + secret phrase dual auth', { skip: !DATABASE_URL }, () => {
  let db: Database;
  let close: () => Promise<void>;
  let app: FastifyInstance;
  let staticApp: FastifyInstance;
  let userId: string;
  let cookie: string;
  const tag = `${Date.now()}`;
  const phrase = `dual-auth-${tag}-phrase`;
  const clientIds: string[] = [];
  const staticCfg = staticClientFromEnv({
    OAUTH_STATIC_CLIENT_ID: `static-gemini-${tag}`,
    OAUTH_STATIC_CLIENT_SECRET: 'static-secret-value',
  })!;

  const rpc = (token: string | null, method: string, params?: unknown, on = app) =>
    on.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      payload: { jsonrpc: '2.0', id: 1, method, params },
    });

  async function register(on = app, extra: Record<string, unknown> = {}) {
    const res = await on.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: { client_name: `Test ${tag}`, redirect_uris: [REDIRECT], ...extra },
    });
    assert.equal(res.statusCode, 201, res.body);
    const body = res.json();
    clientIds.push(body.client_id);
    return body as { client_id: string; client_secret?: string };
  }

  /** Walk /authorize as the signed-in user; returns the code. */
  async function authorize(opts: {
    clientId: string;
    redirectUri?: string;
    scope?: string;
    grantWrite?: boolean;
    verifier: string;
    on?: FastifyInstance;
  }) {
    const on = opts.on ?? app;
    const params: Record<string, string> = {
      response_type: 'code',
      client_id: opts.clientId,
      redirect_uri: opts.redirectUri ?? REDIRECT,
      code_challenge: s256(opts.verifier),
      code_challenge_method: 'S256',
      resource: MCP_URL,
      state: 'st-1',
      ...(opts.scope !== undefined ? { scope: opts.scope } : {}),
    };
    const page = await on.inject({
      method: 'GET',
      url: `/oauth/authorize?${form(params)}`,
      headers: { cookie },
    });
    assert.equal(page.statusCode, 200, page.body);
    const csrf = /name="csrf" value="([^"]+)"/.exec(page.body)?.[1];
    assert.ok(csrf);
    const res = await on.inject({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { ...FORM, cookie },
      payload: form({
        ...params,
        csrf,
        decision: 'allow',
        ...(opts.grantWrite === false ? {} : { grant_write: '1' }),
      }),
    });
    assert.equal(res.statusCode, 302, res.body);
    const loc = new URL(res.headers.location as string);
    assert.equal(loc.searchParams.get('state'), 'st-1');
    const code = loc.searchParams.get('code');
    assert.ok(code, `no code in ${loc}`);
    return code;
  }

  async function token(
    fields: Record<string, string>,
    on = app,
    headers: Record<string, string> = {},
  ) {
    return on.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { ...FORM, ...headers },
      payload: form(fields),
    });
  }

  async function connect(scope?: string, grantWrite = true) {
    const { client_id } = await register();
    const verifier = randomBytes(32).toString('base64url');
    const code = await authorize({ clientId: client_id, scope, grantWrite, verifier });
    const res = await token({
      grant_type: 'authorization_code',
      client_id,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    assert.equal(res.statusCode, 200, res.body);
    const t = res.json();
    return {
      clientId: client_id,
      access: t.access_token as string,
      refresh: t.refresh_token as string | undefined,
      scope: t.scope as string,
    };
  }

  before(async () => {
    ({ db, close } = createDb(DATABASE_URL!));
    const [u] = await db
      .insert(users)
      .values({
        email: `dual-auth-${tag}@example.invalid`,
        passwordHash: 'x',
        displayName: 'Dual auth test',
      })
      .returning({ id: users.id });
    userId = u!.id;
    await createToken(db, userId, 'Claude Code', phrase);
    cookie = `eats_session=${(await createSession(db, userId)).token}`;
    app = await buildApp({ db, env: baseEnv, off: offStub });
    await ensureStaticClient(db, staticCfg);
    staticApp = await buildApp({
      db,
      env: {
        ...baseEnv,
        OAUTH_STATIC_CLIENT_ID: staticCfg.clientId,
        OAUTH_STATIC_CLIENT_SECRET: 'static-secret-value',
      },
      off: offStub,
    });
  });

  after(async () => {
    await app?.close();
    await staticApp?.close();
    await db.delete(users).where(eq(users.id, userId));
    const ids = [...clientIds, staticClientRowId(staticCfg.clientId)];
    await db.delete(oauthClients).where(inArray(oauthClients.id, ids));
    await close();
  });

  it('(a) leaves the secret phrase path unchanged: full tools, MCP and REST', async () => {
    const list = await rpc(phrase, 'tools/list');
    assert.equal(list.statusCode, 200);
    assert.equal(list.json().result.tools.length, TOOLS.length);

    const read = await rpc(phrase, 'tools/call', { name: 'get_goals', arguments: {} });
    assert.equal(read.statusCode, 200);
    const write = await rpc(phrase, 'tools/call', {
      name: 'set_day_note',
      arguments: { note: 'dual auth test' },
    });
    assert.equal(write.statusCode, 200);
    assert.equal(write.json().result.isError, false, write.body);

    for (const headers of [{ 'x-api-key': phrase }, { authorization: `Bearer ${phrase}` }]) {
      const rest = await app.inject({
        method: 'POST',
        url: '/v1/tools/get_goals',
        headers,
        payload: {},
      });
      assert.equal(rest.statusCode, 200);
    }
  });

  it('(b) answers an unauthenticated /mcp with 401 and RFC 9728 metadata', async () => {
    const res = await rpc(null, 'tools/list');
    assert.equal(res.statusCode, 401);
    const www = res.headers['www-authenticate'] as string;
    assert.match(
      www,
      new RegExp(`resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource"`),
    );
    assert.match(www, /scope="health:read health:write"/);

    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
    ]) {
      const pr = (await app.inject({ method: 'GET', url: path })).json();
      assert.equal(pr.resource, MCP_URL);
      assert.deepEqual(pr.authorization_servers, [PUBLIC_URL]);
      assert.deepEqual(pr.scopes_supported, ['health:read', 'health:write']);
    }
    const as = (
      await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server' })
    ).json();
    assert.equal(as.issuer, PUBLIC_URL);
    assert.equal(as.authorization_endpoint, `${PUBLIC_URL}/oauth/authorize`);
    assert.equal(as.token_endpoint, `${PUBLIC_URL}/oauth/token`);
    assert.equal(as.registration_endpoint, `${PUBLIC_URL}/oauth/register`);
    assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
    assert.ok(as.token_endpoint_auth_methods_supported.includes('none'));
  });

  it('(c) completes DCR -> authorize -> token -> /mcp, storing only hashes', async () => {
    const c = await connect('health:read health:write offline_access');
    assert.equal(c.scope, 'health:read health:write offline_access');
    assert.ok(c.refresh);

    const list = await rpc(c.access, 'tools/list');
    assert.equal(list.statusCode, 200);
    assert.equal(list.json().result.tools.length, TOOLS.length);
    const call = await rpc(c.access, 'tools/call', { name: 'get_goals', arguments: {} });
    assert.equal(call.statusCode, 200);

    const rows = await db
      .select()
      .from(oauthTokens)
      .where(eq(oauthTokens.clientId, c.clientId));
    assert.equal(rows.length, 1);
    const dump = JSON.stringify(rows);
    assert.ok(!dump.includes(c.access));
    assert.ok(!dump.includes(c.refresh!));
    assert.equal(rows[0]!.accessTokenHash, hash(c.access));
    assert.equal(rows[0]!.resource, MCP_URL);
  });

  it('(c) registration alone grants nothing, and PKCE must match', async () => {
    const { client_id } = await register();
    const verifier = randomBytes(32).toString('base64url');
    const code = await authorize({ clientId: client_id, verifier });
    const wrong = await token({
      grant_type: 'authorization_code',
      client_id,
      code,
      redirect_uri: REDIRECT,
      code_verifier: 'not-the-verifier-not-the-verifier-not-the',
    });
    assert.equal(wrong.statusCode, 400);
    assert.equal(wrong.json().error, 'invalid_grant');
    const rows = await db
      .select()
      .from(oauthTokens)
      .where(eq(oauthTokens.clientId, client_id));
    assert.equal(rows.length, 0);
  });

  it('(d) rejects expired, revoked and wrong-audience tokens', async () => {
    const expired = await connect();
    await db
      .update(oauthTokens)
      .set({ accessExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(oauthTokens.accessTokenHash, hash(expired.access)));
    assert.equal((await rpc(expired.access, 'tools/list')).statusCode, 401);

    const wrongAud = await connect();
    await db
      .update(oauthTokens)
      .set({ resource: 'https://elsewhere.example.test/mcp' })
      .where(eq(oauthTokens.accessTokenHash, hash(wrongAud.access)));
    assert.equal((await rpc(wrongAud.access, 'tools/list')).statusCode, 401);
    const restWrongAud = await app.inject({
      method: 'POST',
      url: '/v1/tools/get_goals',
      headers: { authorization: `Bearer ${wrongAud.access}` },
      payload: {},
    });
    assert.equal(restWrongAud.statusCode, 401);

    const revoked = await connect();
    assert.equal((await rpc(revoked.access, 'tools/list')).statusCode, 200);
    await revokeGrant(db, userId, revoked.clientId);
    assert.equal((await rpc(revoked.access, 'tools/list')).statusCode, 401);
    // Revoking OAuth never touches the secret phrase.
    assert.equal((await rpc(phrase, 'tools/list')).statusCode, 200);

    // Asking for another audience at /authorize is refused outright.
    const { client_id } = await register();
    const res = await app.inject({
      method: 'GET',
      url: `/oauth/authorize?${form({
        response_type: 'code',
        client_id,
        redirect_uri: REDIRECT,
        code_challenge: s256('v'.repeat(43)),
        code_challenge_method: 'S256',
        resource: 'https://elsewhere.example.test/mcp',
      })}`,
      headers: { cookie },
    });
    assert.equal(res.statusCode, 302);
    assert.match(res.headers.location as string, /error=invalid_target/);
  });

  it('(e) enforces scopes server-side on /mcp and /v1', async () => {
    // Consent with "Change" unticked: a read + write request becomes read-only.
    const ro = await connect(undefined, false);
    assert.equal(ro.scope, 'health:read');

    const list = (await rpc(ro.access, 'tools/list')).json().result.tools as {
      name: string;
    }[];
    assert.ok(list.some((t) => t.name === 'get_day'));
    assert.ok(!list.some((t) => t.name === 'log_food'));

    const read = await rpc(ro.access, 'tools/call', { name: 'get_goals', arguments: {} });
    assert.equal(read.statusCode, 200);

    const write = await rpc(ro.access, 'tools/call', {
      name: 'log_weight',
      arguments: { weightLb: 180 },
    });
    assert.equal(write.statusCode, 403);
    assert.match(
      write.headers['www-authenticate'] as string,
      /error="insufficient_scope", scope="health:write"/,
    );

    for (const url of ['/v1/tools/log_weight', '/v1/scale/reading', '/v1/voice/undo']) {
      const res = await app.inject({
        method: 'POST',
        url,
        headers: { authorization: `Bearer ${ro.access}` },
        payload: {},
      });
      assert.equal(res.statusCode, 403, url);
      assert.equal(res.json().error, 'insufficient_scope');
    }
    const restRead = await app.inject({
      method: 'POST',
      url: '/v1/tools/get_goals',
      headers: { authorization: `Bearer ${ro.access}` },
      payload: {},
    });
    assert.equal(restRead.statusCode, 200);

    // Write-only grant cannot read.
    const wo = await connect('health:write');
    assert.equal(wo.scope, 'health:write');
    const woRead = await rpc(wo.access, 'tools/call', { name: 'get_day', arguments: {} });
    assert.equal(woRead.statusCode, 403);
  });

  it('(e) keeps legacy `log` grants working with full access', async () => {
    const { client_id } = await register();
    const verifier = randomBytes(32).toString('base64url');
    const code = await issueCode(db, {
      clientId: client_id,
      userId,
      redirectUri: REDIRECT,
      codeChallenge: s256(verifier),
      scope: 'log offline_access',
      resource: MCP_URL,
    });
    const res = await token({
      grant_type: 'authorization_code',
      client_id,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    assert.equal(res.statusCode, 200);
    const t = res.json();
    assert.equal(t.scope, 'log offline_access');
    const list = (await rpc(t.access_token, 'tools/list')).json().result.tools;
    assert.equal(list.length, TOOLS.length);

    // Refresh keeps the stored scope byte-for-byte.
    const r = await token({
      grant_type: 'refresh_token',
      client_id,
      refresh_token: t.refresh_token,
    });
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().scope, 'log offline_access');

    // A client asking for `log` at /authorize gets read + write.
    const asked = await connect('log offline_access');
    assert.equal(asked.scope, 'health:read health:write offline_access');
  });

  it('(f) gates /authorize on a signed-in session, CSRF and explicit consent', async () => {
    const { client_id } = await register();
    const params = {
      response_type: 'code',
      client_id,
      redirect_uri: REDIRECT,
      code_challenge: s256('w'.repeat(43)),
      code_challenge_method: 'S256',
      state: 's',
    };

    // No session: GET sends to the (Cloudflare PIN-gated) login page.
    const anon = await app.inject({
      method: 'GET',
      url: `/oauth/authorize?${form(params)}`,
    });
    assert.equal(anon.statusCode, 302);
    assert.match(anon.headers.location as string, /^\/login\?next=%2Foauth%2Fauthorize/);

    // No session: POST is refused, even with a well-formed form.
    const anonPost = await app.inject({
      method: 'POST',
      url: '/oauth/authorize',
      headers: FORM,
      payload: form({ ...params, csrf: 'x', decision: 'allow', grant_write: '1' }),
    });
    assert.equal(anonPost.statusCode, 401);

    // Signed in but a forged CSRF token.
    const forged = await app.inject({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { ...FORM, cookie },
      payload: form({ ...params, csrf: 'f'.repeat(64), decision: 'allow' }),
    });
    assert.equal(forged.statusCode, 400);
    assert.match(forged.body, /Expired form/);

    // Cancel goes back with access_denied and no code.
    const page = await app.inject({
      method: 'GET',
      url: `/oauth/authorize?${form(params)}`,
      headers: { cookie },
    });
    const csrf = /name="csrf" value="([^"]+)"/.exec(page.body)![1]!;
    assert.match(page.body, /client\.example\.test/); // where it will return to
    const deny = await app.inject({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { ...FORM, cookie },
      payload: form({ ...params, csrf, decision: 'deny' }),
    });
    assert.equal(deny.statusCode, 302);
    assert.match(deny.headers.location as string, /error=access_denied/);
    assert.doesNotMatch(deny.headers.location as string, /code=/);

    // Garbage client ids are a clean 400, not a database error.
    for (const bad of ['x', 'not-a-uuid', staticClientRowId(staticCfg.clientId)]) {
      const res = await app.inject({
        method: 'GET',
        url: `/oauth/authorize?client_id=${bad}`,
      });
      assert.equal(res.statusCode, 400, bad);
    }
    // Unregistered redirect never bounces.
    const badRedirect = await app.inject({
      method: 'GET',
      url: `/oauth/authorize?${form({ ...params, redirect_uri: 'https://evil.example.test/cb' })}`,
      headers: { cookie },
    });
    assert.equal(badRedirect.statusCode, 400);
  });

  it('(g) rotates refresh tokens and revokes the family on reuse', async () => {
    const c = await connect('health:read health:write offline_access');
    const r1 = await token({
      grant_type: 'refresh_token',
      client_id: c.clientId,
      refresh_token: c.refresh!,
    });
    assert.equal(r1.statusCode, 200);
    const next = r1.json();
    assert.notEqual(next.refresh_token, c.refresh);
    assert.equal((await rpc(next.access_token, 'tools/list')).statusCode, 200);
    // The rotated-out access token stops working at once.
    assert.equal((await rpc(c.access, 'tools/list')).statusCode, 401);

    // Replaying the old refresh token: refused, and the whole family goes.
    const replay = await token({
      grant_type: 'refresh_token',
      client_id: c.clientId,
      refresh_token: c.refresh!,
    });
    assert.equal(replay.statusCode, 400);
    assert.equal(replay.json().error, 'invalid_grant');
    assert.equal((await rpc(next.access_token, 'tools/list')).statusCode, 401);
    const after = await token({
      grant_type: 'refresh_token',
      client_id: c.clientId,
      refresh_token: next.refresh_token,
    });
    assert.equal(after.statusCode, 400);

    // A refresh token is bound to its client.
    const other = await connect('offline_access');
    const { client_id: thief } = await register();
    const stolen = await token({
      grant_type: 'refresh_token',
      client_id: thief,
      refresh_token: other.refresh!,
    });
    assert.equal(stolen.statusCode, 400);
    assert.equal((await rpc(other.access, 'tools/list')).statusCode, 401);
  });

  it('(g) refuses a replayed authorization code', async () => {
    const { client_id } = await register();
    const verifier = randomBytes(32).toString('base64url');
    const code = await authorize({ clientId: client_id, verifier });
    const fields = {
      grant_type: 'authorization_code',
      client_id,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    };
    const first = await token(fields);
    assert.equal(first.statusCode, 200);
    const second = await token(fields);
    assert.equal(second.statusCode, 400);
    assert.equal((await rpc(first.json().access_token, 'tools/list')).statusCode, 401);
  });

  it('caps and validates dynamic registration', async () => {
    const many = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: {
        redirect_uris: Array.from({ length: 11 }, (_, i) => `https://x.example.test/${i}`),
      },
    });
    assert.equal(many.statusCode, 400);
    const plainHttp = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: { redirect_uris: ['http://evil.example.test/cb'] },
    });
    assert.equal(plainHttp.statusCode, 400);

    const [row] = await db.select({ n: count() }).from(oauthClients);
    const n = Number(row!.n);
    assert.equal(await dcrHasRoom(db, staticCfg, n + 5), true);
    // At the cap, with only fresh (unprunable) registrations, there is no room.
    assert.equal(await dcrHasRoom(db, null, 1), false);
  });

  it('supports a confidential client (client_secret_basic / _post)', async () => {
    const reg = await register(app, { token_endpoint_auth_method: 'client_secret_basic' });
    assert.ok(reg.client_secret);
    const verifier = randomBytes(32).toString('base64url');
    const code = await authorize({ clientId: reg.client_id, verifier });
    const fields = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    };
    const noSecret = await token({ ...fields, client_id: reg.client_id });
    assert.equal(noSecret.statusCode, 401);
    assert.equal(noSecret.json().error, 'invalid_client');
    const basic = Buffer.from(
      `${encodeURIComponent(reg.client_id)}:${encodeURIComponent(reg.client_secret!)}`,
    ).toString('base64');
    const ok = await token(fields, app, { authorization: `Basic ${basic}` });
    assert.equal(ok.statusCode, 200, ok.body);
    // The secret is stored hashed only.
    const [row] = await db
      .select()
      .from(oauthClients)
      .where(eq(oauthClients.id, reg.client_id));
    assert.equal(row!.clientSecretHash, hash(reg.client_secret!));
  });

  it('supports the static client fallback for Gemini', async () => {
    const verifier = randomBytes(32).toString('base64url');
    const page = await staticApp.inject({
      method: 'GET',
      url: `/oauth/authorize?${form({
        response_type: 'code',
        client_id: staticCfg.clientId,
        redirect_uri: GEMINI_REDIRECT,
        code_challenge: s256(verifier),
        code_challenge_method: 'S256',
      })}`,
      headers: { cookie },
    });
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /Connect Gemini\?/);

    const code = await authorize({
      clientId: staticCfg.clientId,
      redirectUri: GEMINI_REDIRECT,
      verifier,
      on: staticApp,
    });
    const fields = {
      grant_type: 'authorization_code',
      client_id: staticCfg.clientId,
      code,
      redirect_uri: GEMINI_REDIRECT,
      code_verifier: verifier,
    };
    const wrong = await token({ ...fields, client_secret: 'nope' }, staticApp);
    assert.equal(wrong.statusCode, 401);
    const ok = await token({ ...fields, client_secret: 'static-secret-value' }, staticApp);
    assert.equal(ok.statusCode, 200, ok.body);
    const res = await rpc(ok.json().access_token, 'tools/list', undefined, staticApp);
    assert.equal(res.statusCode, 200);

    // The default app has no static client configured: the id means nothing.
    const off = await app.inject({
      method: 'GET',
      url: `/oauth/authorize?client_id=${staticCfg.clientId}`,
    });
    assert.equal(off.statusCode, 400);
  });

  it('revokes every OAuth grant at once without touching secret phrases', async () => {
    const a = await connect();
    const b = await connect();
    await revokeAllOauth(db, [a.clientId, b.clientId]);
    assert.equal((await rpc(a.access, 'tools/list')).statusCode, 401);
    assert.equal((await rpc(b.access, 'tools/list')).statusCode, 401);
    assert.equal((await rpc(phrase, 'tools/list')).statusCode, 200);
  });
});
