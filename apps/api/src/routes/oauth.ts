import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { AppDeps } from '../app.ts';
import {
  clientSecretValid,
  DCR_MAX_REDIRECT_URIS,
  dcrHasRoom,
  exchangeCode,
  findClient,
  issueCode,
  OFFLINE_SCOPE,
  parseRequestedScope,
  redirectAllowed,
  redirectUriProblem,
  refresh,
  registerClient,
  RESOURCE_SCOPES,
  SCOPE_READ,
  SCOPE_WRITE,
  staticClientFromEnv,
  type OAuthClient,
} from '../lib/oauth.ts';

const esc = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );

/** The consent form is a state-changing POST, so it needs its own token. */
const csrfFor = (secret: string, sessionToken: string, clientId: string): string =>
  createHmac('sha256', secret).update(`${sessionToken}:${clientId}`).digest('hex');

const csrfValid = (expected: string, given: string): boolean => {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
};

function page(title: string, body: string): string {
  // Self-contained rather than the SPA: this screen has to render for someone
  // arriving from claude.ai with nothing loaded, and it must not depend on
  // JavaScript to say what is being granted.
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Body Tracker</title>
<style>
  :root{color-scheme:light dark;--bg:#f7f8f8;--card:#fff;--ink:#1d2125;--muted:#5d6570;
        --line:#e4e7e9;--accent:#1f9d61;--accent-soft:#e6f5ed;--danger:#c0392b}
  @media(prefers-color-scheme:dark){:root{--bg:#16191c;--card:#22262a;--ink:#f2f4f5;
        --muted:#a3abb5;--line:#343a40;--accent:#45c98a;--accent-soft:#1d3a2c}}
  *{box-sizing:border-box}
  body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px;
       background:var(--bg);color:var(--ink);
       font:16px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
  main{width:100%;max-width:26rem;background:var(--card);border:1px solid var(--line);
       border-radius:16px;padding:24px}
  h1{margin:0 0 4px;font-size:19px;letter-spacing:-.011em}
  p{margin:0 0 16px;color:var(--muted);font-size:14px}
  ul{margin:0 0 20px;padding:0;list-style:none;font-size:14px}
  li{padding:8px 0;border-top:1px solid var(--line);display:flex;gap:8px}
  li::before{content:"✓";color:var(--accent);font-weight:600}
  .who{font-weight:600;color:var(--ink)}
  .row{display:flex;gap:8px;margin-top:4px}
  button{flex:1;min-height:44px;border:0;border-radius:12px;font:inherit;font-size:15px;
         font-weight:500;cursor:pointer}
  .approve{background:var(--accent);color:#fff}
  .deny{background:transparent;color:var(--muted);border:1px solid var(--line)}
  .note{font-size:12px;color:var(--muted);margin:16px 0 0}
  .err{color:var(--danger)}
</style></head><body><main>${body}</main></body></html>`;
}

const errorPage = (
  reply: FastifyReply,
  status: number,
  title: string,
  detail: string,
) =>
  reply
    .status(status)
    .type('text/html; charset=utf-8')
    .send(page(title, `<h1>${esc(title)}</h1><p class="err">${esc(detail)}</p>`));

/** Push an OAuth error back to the client, which is where it can be handled. */
function redirectError(
  reply: FastifyReply,
  redirectUri: string,
  code: string,
  state: string | undefined,
  description?: string,
) {
  const url = new URL(redirectUri);
  url.searchParams.set('error', code);
  if (description) url.searchParams.set('error_description', description);
  if (state) url.searchParams.set('state', state);
  return reply.redirect(url.toString(), 302);
}

interface AuthorizeParams {
  client: OAuthClient;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
  /** health:read / health:write, as requested (consent may drop write). */
  resourceScopes: string[];
  offline: boolean;
  resource: string;
}

/** Form fields the consent page adds; never echoed back as hidden inputs. */
const CONSENT_FIELDS = new Set(['csrf', 'decision', 'grant_write']);

/** client_id / client_secret from HTTP Basic (RFC 6749 section 2.3.1). */
function basicCredentials(
  header: string | undefined,
): { id: string; secret: string } | null {
  if (!header?.startsWith('Basic ')) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
  } catch {
    return null;
  }
  const i = decoded.indexOf(':');
  if (i < 0) return null;
  try {
    return {
      id: decodeURIComponent(decoded.slice(0, i).replace(/\+/g, ' ')),
      secret: decodeURIComponent(decoded.slice(i + 1).replace(/\+/g, ' ')),
    };
  } catch {
    return null;
  }
}

export const oauthRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db, env } = deps;
  const issuer = env.PUBLIC_URL;
  const mcpUrl = `${issuer}/mcp`;
  const staticClient = staticClientFromEnv(env);

  /* ------------------------------------------------------------ metadata --- */

  // RFC 9728. Claude probes the path-suffixed form first, then the bare one,
  // and either way the `resource` must equal the URL the user typed.
  const protectedResource = {
    resource: mcpUrl,
    authorization_servers: [issuer],
    scopes_supported: [...RESOURCE_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Body Tracker',
    resource_documentation: `${issuer}/settings`,
  };

  for (const path of [
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
  ]) {
    app.get(path, async (_req, reply) =>
      reply.header('cache-control', 'public, max-age=3600').send(protectedResource),
    );
  }

  // RFC 8414. token_endpoint_auth_methods_supported lists "none" first:
  // Claude and Gemini register as public clients and authenticate with PKCE.
  // The secret methods are for a client that registers as confidential, and
  // for the optional static client when it has a secret.
  const authServerMetadata = {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    scopes_supported: [...RESOURCE_SCOPES, OFFLINE_SCOPE],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: [
      'none',
      'client_secret_post',
      'client_secret_basic',
    ],
    service_documentation: `${issuer}/settings`,
  };

  for (const path of [
    '/.well-known/oauth-authorization-server',
    '/.well-known/oauth-authorization-server/mcp',
  ]) {
    app.get(path, async (_req, reply) =>
      reply.header('cache-control', 'public, max-age=3600').send(authServerMetadata),
    );
  }

  /* -------------------------------------------------- client registration --- */

  app.post(
    '/oauth/register',
    // Registration is necessarily open -- that is what makes "paste the URL"
    // work -- so the rate limit and the client cap are what stop the table
    // filling with junk. Nothing is granted by registering: a client still
    // needs Nick's signed-in consent in a browser before any code exists.
    { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } },
    async (req, reply) => {
      reply.header('cache-control', 'no-store');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
      const redirectUris = uris.filter((u): u is string => typeof u === 'string');

      if (redirectUris.length === 0) {
        return reply.status(400).send({
          error: 'invalid_redirect_uri',
          error_description: 'redirect_uris is required.',
        });
      }
      if (redirectUris.length > DCR_MAX_REDIRECT_URIS) {
        return reply.status(400).send({
          error: 'invalid_redirect_uri',
          error_description: `At most ${DCR_MAX_REDIRECT_URIS} redirect_uris.`,
        });
      }
      for (const uri of redirectUris) {
        const problem = redirectUriProblem(uri);
        if (problem) {
          return reply
            .status(400)
            .send({ error: 'invalid_redirect_uri', error_description: problem });
        }
      }

      const method =
        typeof body.token_endpoint_auth_method === 'string'
          ? body.token_endpoint_auth_method
          : 'none';
      if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) {
        return reply.status(400).send({
          error: 'invalid_client_metadata',
          error_description: 'Unsupported token_endpoint_auth_method.',
        });
      }

      if (!(await dcrHasRoom(db, staticClient))) {
        req.log.warn('oauth registration refused: client cap reached');
        return reply.status(429).send({
          error: 'invalid_client_metadata',
          error_description: 'Too many registered clients. Try again later.',
        });
      }

      const name =
        typeof body.client_name === 'string' && body.client_name.trim()
          ? body.client_name.trim().slice(0, 120)
          : 'Unnamed client';

      const client = await registerClient(db, name, redirectUris, {
        confidential: method !== 'none',
      });
      req.log.info({ client: client.id, name, method }, 'oauth client registered');

      return reply.status(201).send({
        client_id: client.id,
        client_name: client.clientName,
        redirect_uris: client.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: method,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        ...(client.secret
          ? { client_secret: client.secret, client_secret_expires_at: 0 }
          : {}),
      });
    },
  );

  /* --------------------------------------------------------- authorize --- */

  /**
   * Validate far enough to know whether the redirect_uri can be trusted.
   * Until it is, an error must be shown on our own page: bouncing to an
   * unverified URI is how open redirects happen.
   */
  async function readParams(
    req: FastifyRequest,
    reply: FastifyReply,
    raw: Record<string, unknown>,
  ): Promise<AuthorizeParams | null> {
    const str = (k: string): string | undefined =>
      typeof raw[k] === 'string' ? (raw[k] as string) : undefined;

    const clientId = str('client_id');
    const redirectUri = str('redirect_uri');
    const state = str('state');

    if (!clientId) {
      await errorPage(reply, 400, 'Missing client', 'No client_id was given.');
      return null;
    }
    const client = await findClient(db, clientId, staticClient);
    if (!client) {
      await errorPage(
        reply,
        400,
        'Unknown client',
        'This application is not registered with Body Tracker. It may have been removed.',
      );
      return null;
    }
    if (!redirectUri || !redirectAllowed(client, redirectUri)) {
      await errorPage(
        reply,
        400,
        'Bad redirect',
        'The redirect address does not match the one this application registered.',
      );
      return null;
    }

    // From here the redirect target is trusted, so failures go back to it.
    if (str('response_type') !== 'code') {
      await redirectError(reply, redirectUri, 'unsupported_response_type', state);
      return null;
    }
    const codeChallenge = str('code_challenge');
    if (!codeChallenge || str('code_challenge_method') !== 'S256') {
      await redirectError(
        reply,
        redirectUri,
        'invalid_request',
        state,
        'PKCE with S256 is required.',
      );
      return null;
    }

    // RFC 8707. Absent is tolerated for older clients; wrong is not, because
    // a token minted for another audience must never work here.
    const resource = str('resource') ?? mcpUrl;
    if (resource.replace(/\/+$/, '') !== mcpUrl) {
      await redirectError(
        reply,
        redirectUri,
        'invalid_target',
        state,
        `This server only issues tokens for ${mcpUrl}.`,
      );
      return null;
    }

    const scope = parseRequestedScope(str('scope'));
    if (!scope.ok) {
      await redirectError(
        reply,
        redirectUri,
        'invalid_scope',
        state,
        `Unknown scope: ${scope.unknown.join(' ')}`,
      );
      return null;
    }

    return {
      client,
      redirectUri,
      state,
      codeChallenge,
      resourceScopes: scope.resource,
      offline: scope.offline,
      resource: mcpUrl,
    };
  }

  /*
   * Who can complete /oauth/authorize (threat model, 2026-12-21):
   * - Both GET and POST require req.user, i.e. a valid Body Tracker session
   *   cookie. That cookie is only issued by /api/auth/login, and /login plus
   *   /api/* sit behind the Nick-only Cloudflare Access PIN, so a session
   *   already proves both the PIN and the app password.
   * - Without a session, GET redirects to /login (which Cloudflare then
   *   PIN-gates) and POST answers 401. No code is ever issued.
   * - POST also needs the CSRF token (HMAC of the session and the client id)
   *   and an explicit "Allow"; the session cookie is SameSite=Lax, so a
   *   cross-site form cannot carry it anyway.
   * - Errors before redirect_uri is verified render here and never redirect.
   */
  app.get('/oauth/authorize', async (req, reply) => {
    const raw = (req.query ?? {}) as Record<string, unknown>;
    const params = await readParams(req, reply, raw);
    if (!params) return reply;

    if (!req.user) {
      // Sign in first, then come straight back. The SPA only follows `next`
      // when it is a path on this origin, so this cannot be turned outward.
      const next = `/oauth/authorize?${new URLSearchParams(
        Object.entries(raw).filter(
          (e): e is [string, string] => typeof e[1] === 'string',
        ),
      ).toString()}`;
      return reply.redirect(`/login?next=${encodeURIComponent(next)}`, 302);
    }

    const hidden = Object.entries(raw)
      .filter((e): e is [string, string] => typeof e[1] === 'string')
      .filter(([k]) => !CONSENT_FIELDS.has(k))
      .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
      .join('');

    const csrf = csrfFor(
      env.SESSION_SECRET,
      req.cookies.eats_session ?? '',
      params.client.id,
    );
    const wantsRead = params.resourceScopes.includes(SCOPE_READ);
    const wantsWrite = params.resourceScopes.includes(SCOPE_WRITE);
    const redirectHost = new URL(params.redirectUri).host;

    const readItems = `
           <li>Search foods you and Body Tracker already know about</li>
           <li>Read your log (today and yesterday; earlier days only if you turn
               that on in Settings), goals, meal slots and saved meals</li>
           <li>Read your weight trend and latest scale reading</li>`;
    const writeItems = `
           <li>Log food, whole meals and your body weight</li>
           <li>Move or remove entries, set day notes, goals and portions</li>`;

    return reply.type('text/html; charset=utf-8').send(
      page(
        'Connect',
        `<h1>Connect ${esc(params.client.clientName)}?</h1>
         <p>Signed in as ${esc(req.user.email)}. After you approve, it returns to
            <span class="who">${esc(redirectHost)}</span>.</p>
         <form method="post" action="/oauth/authorize">
           ${hidden}
           <input type="hidden" name="csrf" value="${esc(csrf)}">
           ${
             wantsRead
               ? `<p><span class="who">Read</span> (health:read)</p><ul>${readItems}</ul>`
               : ''
           }
           ${
             wantsWrite
               ? `<p><label><input type="checkbox" name="grant_write" value="1" checked>
                  <span class="who">Change</span> (health:write)</label></p>
                  <ul>${writeItems}</ul>`
               : ''
           }
           <p>Unless you turn on earlier days in Settings, it cannot change
              food entries before yesterday. It cannot change your account.</p>
           <div class="row">
             <button class="deny" name="decision" value="deny" type="submit">Cancel</button>
             <button class="approve" name="decision" value="allow" type="submit">Allow</button>
           </div>
         </form>
         <p class="note">${
           params.offline
             ? 'Access stays valid until you disconnect it in Settings.'
             : 'Access expires in an hour.'
         }</p>`,
      ),
    );
  });

  app.post(
    '/oauth/authorize',
    { config: { rateLimit: { max: 30, timeWindow: '15 minutes' } } },
    async (req, reply) => {
      const raw = (req.body ?? {}) as Record<string, unknown>;
      const params = await readParams(req, reply, raw);
      if (!params) return reply;

      if (!req.user) {
        return errorPage(reply, 401, 'Signed out', 'Sign in to Body Tracker and try again.');
      }

      const expected = csrfFor(
        env.SESSION_SECRET,
        req.cookies.eats_session ?? '',
        params.client.id,
      );
      const given = typeof raw.csrf === 'string' ? raw.csrf : '';
      if (!csrfValid(expected, given)) {
        return errorPage(
          reply,
          400,
          'Expired form',
          'This page was left open too long, or came from somewhere else. Start again from the app you are connecting.',
        );
      }

      if (raw.decision !== 'allow') {
        return redirectError(reply, params.redirectUri, 'access_denied', params.state);
      }

      // Only what was both requested and left ticked is granted: unticking
      // "Change" turns a read + write request into a read-only grant.
      const granted = params.resourceScopes.filter(
        (s) => s !== SCOPE_WRITE || raw.grant_write === '1',
      );
      if (granted.length === 0) {
        return redirectError(
          reply,
          params.redirectUri,
          'access_denied',
          params.state,
          'No access was approved.',
        );
      }
      const scope = [...granted, ...(params.offline ? [OFFLINE_SCOPE] : [])].join(' ');

      const code = await issueCode(db, {
        clientId: params.client.id,
        userId: req.user.id,
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        scope,
        resource: params.resource,
      });

      req.log.info(
        { client: params.client.id, user: req.user.id, scope },
        'oauth consent granted',
      );

      const url = new URL(params.redirectUri);
      url.searchParams.set('code', code);
      if (params.state) url.searchParams.set('state', params.state);
      return reply.redirect(url.toString(), 302);
    },
  );

  /* ------------------------------------------------------------- token --- */

  app.post(
    '/oauth/token',
    { config: { rateLimit: { max: 60, timeWindow: '15 minutes' } } },
    async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const str = (k: string): string | undefined =>
        typeof body[k] === 'string' ? (body[k] as string) : undefined;

      reply.header('cache-control', 'no-store');

      const fail = (error: string, description?: string) =>
        reply.status(400).send({ error, error_description: description });
      const badClient = (description: string) =>
        reply
          .status(401)
          .header('www-authenticate', 'Basic realm="Body Tracker"')
          .send({ error: 'invalid_client', error_description: description });

      // Public clients send client_id in the body; confidential ones may use
      // HTTP Basic (client_secret_basic) or the body (client_secret_post).
      const basic = basicCredentials(req.headers.authorization);
      const clientId = basic?.id ?? str('client_id');
      if (!clientId) return fail('invalid_client', 'client_id is required.');
      const client = await findClient(db, clientId, staticClient);
      if (!client) return badClient('Unknown client.');
      if (!clientSecretValid(client, basic?.secret ?? str('client_secret'))) {
        return badClient('Client authentication failed.');
      }

      const grant = str('grant_type');

      const send = (result: Awaited<ReturnType<typeof refresh>>) => {
        if (typeof result === 'string') return fail(result);
        return reply.send({
          access_token: result.accessToken,
          token_type: 'Bearer',
          expires_in: result.expiresIn,
          scope: result.scope,
          ...(result.refreshToken ? { refresh_token: result.refreshToken } : {}),
        });
      };

      if (grant === 'authorization_code') {
        const code = str('code');
        const redirectUri = str('redirect_uri');
        const verifier = str('code_verifier');
        if (!code || !redirectUri || !verifier) {
          return fail(
            'invalid_request',
            'code, redirect_uri and code_verifier are required.',
          );
        }
        return send(
          await exchangeCode(db, {
            code,
            clientId: client.id,
            redirectUri,
            codeVerifier: verifier,
          }),
        );
      }

      if (grant === 'refresh_token') {
        const token = str('refresh_token');
        if (!token) return fail('invalid_request', 'refresh_token is required.');
        return send(await refresh(db, { refreshToken: token, clientId: client.id }));
      }

      return fail('unsupported_grant_type');
    },
  );
};
