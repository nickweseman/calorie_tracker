import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import formbody from '@fastify/formbody';
import fastifyStatic from '@fastify/static';
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyRequest,
} from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import type { Database } from './db/client.ts';
import type { Env } from './env.ts';
import { resolveSession, SESSION_COOKIE, type SessionUser } from './lib/auth.ts';
import type { FatSecretClient } from './lib/fatsecret.ts';
import type { LabelReader } from './lib/label.ts';
import type { MealPhotoReader } from './lib/meal-photo.ts';
import type { OffClient } from './lib/off.ts';
import type { UsdaClient } from './lib/usda.ts';
import type { VoiceClient } from './lib/voice.ts';
import { authRoutes } from './routes/auth.ts';
import { biometricsRoutes } from './routes/biometrics.ts';
import { exportRoutes } from './routes/export.ts';
import { foodRoutes } from './routes/foods.ts';
import { healthSyncRoutes } from './routes/health-sync.ts';
import { logRoutes } from './routes/log.ts';
import { mcpRoutes } from './routes/mcp.ts';
import {
  authenticateUi,
  isNativeUiRequest,
  nativeRoutes,
  rewriteNativeUrl,
} from './routes/native.ts';
import { oauthRoutes } from './routes/oauth.ts';
import { meRoutes } from './routes/me.ts';
import { planningRoutes } from './routes/planning.ts';
import { restRoutes } from './routes/rest.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** Populated by the session hook; null when unauthenticated. */
    user: SessionUser | null;
  }
}

export interface AppDeps {
  db: Database;
  env: Env;
  off: OffClient;
  /** USDA FoodData Central; null or absent when USDA_API_KEY is not set. */
  usda?: UsdaClient | null;
  /** FatSecret Platform; null or absent when its keys are not set. */
  fatsecret?: FatSecretClient | null;
  /** Vision API label reader; null or absent when neither Gemini nor Anthropic key is set. */
  labelReader?: LabelReader | null;
  /** Vision API whole-meal photo scanner; null or absent when neither Gemini nor Anthropic key is set. */
  mealPhotoReader?: MealPhotoReader | null;
  /** Voice transcription & tool-calling food parser; null when no AI key is configured. */
  voiceClient?: VoiceClient | null;
}

function computeServerVersion(): { version: string; commit: string } {
  const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const repoRoot = resolve(apiRoot, '../..');
  let version = 'unknown';
  let commit = 'unknown';
  for (const pkgPath of [join(apiRoot, 'package.json'), join(repoRoot, 'package.json')]) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (pkg.version) {
        version = pkg.version;
        break;
      }
    } catch {
      // try next candidate
    }
  }
  try {
    const head = readFileSync(join(repoRoot, '.git', 'HEAD'), 'utf8').trim();
    if (head.startsWith('ref:')) {
      const refName = head.slice(4).trim();
      const refPath = join(repoRoot, '.git', refName);
      if (existsSync(refPath)) {
        commit = readFileSync(refPath, 'utf8').trim().slice(0, 7);
      } else {
        const packedPath = join(repoRoot, '.git', 'packed-refs');
        if (existsSync(packedPath)) {
          const line = readFileSync(packedPath, 'utf8')
            .split(/\r?\n/)
            .find((l) => !l.startsWith('#') && l.endsWith(` ${refName}`));
          if (line) {
            const sha = line.split(' ')[0];
            if (sha && sha.length >= 7) commit = sha.slice(0, 7);
          }
        }
      }
    } else if (head.length >= 7) {
      commit = head.slice(0, 7);
    }
  } catch {
    // ignore
  }
  return { version, commit };
}

/** Captured eagerly at process startup so a surviving old process can never report a newer git HEAD. */
const BOOT_VERSION = computeServerVersion();

export function getServerVersion(): { version: string; commit: string } {
  return BOOT_VERSION;
}

/** 401 unless a valid session cookie resolved to a user. */
export async function requireUser(req: FastifyRequest): Promise<SessionUser> {
  if (!req.user) {
    const err = new Error('Not signed in') as Error & { statusCode?: number };
    err.statusCode = 401;
    throw err;
  }
  return req.user;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { env } = deps;
  const app = Fastify({
    logger: {
      level: env.NODE_ENV === 'test' ? 'silent' : 'info',
      // Never let passwords, cookies, tokens, API keys, or CF Access JWTs reach logs.
      redact: [
        'req.headers.cookie',
        'req.headers.authorization',
        "req.headers['x-api-key']",
        "req.headers['cf-access-jwt-assertion']",
      ],
    },
    trustProxy: 'loopback',
    bodyLimit: 1024 * 1024,
    // Off, /v1/native/* is not rewritten and answers 404 like any unknown path.
    ...(env.NATIVE_ENABLED ? { rewriteUrl: rewriteNativeUrl } : {}),
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cookie, { secret: env.SESSION_SECRET });
  // OAuth token requests are form-encoded per RFC 6749; without this the
  // endpoint answers 415 and Claude reports a failed sign-in.
  await app.register(formbody);
  await app.register(rateLimit, {
    global: false,
    max: 100,
    timeWindow: '1 minute',
  });

  app.decorateRequest('user', null);

  // Resolve the session once per request so routes can just read req.user.
  // Skip static asset paths so JS/CSS/font/SVG icon requests never hit PostgreSQL.
  app.addHook('onRequest', async (req, reply) => {
    if (isNativeUiRequest(req)) {
      req.user = await authenticateUi(deps.db, req, reply);
      return reply.sent ? reply : undefined;
    }
    const url = req.url;
    if (
      url.startsWith('/assets/') ||
      url.startsWith('/icons/') ||
      url.startsWith('/icon-') ||
      url.startsWith('/workbox-') ||
      url === '/favicon.png' ||
      url === '/apple-touch-icon.png' ||
      url === '/manifest.webmanifest' ||
      url === '/sw.js'
    ) {
      return;
    }
    const token = req.cookies[SESSION_COOKIE];
    req.user = token ? await resolveSession(deps.db, token) : null;
  });

  app.setErrorHandler((error: FastifyError, req, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500) req.log.error({ err: error }, 'request failed');
    // Validation failures carry useful detail; 500s must not leak internals.
    const message =
      status >= 500 ? 'Something went wrong.' : error.message || 'Request failed.';
    reply.status(status).send({ error: message });
  });

  app.get('/api/health', async (_req, reply) => {
    try {
      await Promise.race([
        deps.db.execute(sql`select 1`),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('DB health check timeout')), 2000),
        ),
      ]);
      return { ok: true, db: 'ok' };
    } catch {
      return reply.status(503).send({ ok: false, db: 'error' });
    }
  });

  app.get('/api/version', async () => getServerVersion());

  await app.register(authRoutes, { prefix: '/api/auth', ...deps });
  await app.register(foodRoutes, { prefix: '/api/foods', ...deps });
  await app.register(logRoutes, { prefix: '/api/log', ...deps });
  await app.register(planningRoutes, { prefix: '/api', ...deps });
  await app.register(meRoutes, { prefix: '/api', ...deps });
  await app.register(exportRoutes, { prefix: '/api', ...deps });
  await app.register(healthSyncRoutes, { prefix: '/api/health-sync', ...deps });
  await app.register(biometricsRoutes, { prefix: '/api/biometrics', ...deps });
  // Not under /api: an MCP endpoint is its own protocol surface, and the URL
  // is what gets pasted into a connector.
  await app.register(mcpRoutes, { ...deps });
  // Eats is its own authorization server, so an MCP client can connect with
  // nothing but the URL. Also not under /api, for the same reason.
  await app.register(oauthRoutes, { ...deps });
  // API-key REST twin of the MCP tools (OpenAPI at /v1/openapi.json).
  await app.register(restRoutes, { ...deps });
  // The iPhone/Watch companion. Not registered at all unless switched on.
  if (env.NATIVE_ENABLED) await app.register(nativeRoutes, { ...deps });

  // In production the same process serves the built SPA. Unknown non-API paths
  // fall through to index.html so client-side routes survive a hard refresh.
  if (env.WEB_DIST) {
    await app.register(fastifyStatic, {
      root: env.WEB_DIST,
      wildcard: false,
      setHeaders(res, filePath) {
        const normalized = filePath.replace(/\\/g, '/');
        if (normalized.includes('/assets/')) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (normalized.includes('/icons/')) {
          res.header('Cache-Control', 'public, max-age=604800');
        } else if (normalized.endsWith('/index.html') || normalized.endsWith('/sw.js')) {
          res.header('Cache-Control', 'no-cache');
        }
      },
    });
    app.setNotFoundHandler((req, reply) => {
      // Serving index.html for everything made OAuth discovery fail in the
      // most confusing way available: a client probing /.well-known/... got
      // 200 text/html instead of 404, so instead of concluding the server
      // has no OAuth, it tried to parse a web page as metadata.
      const isData =
        req.url.startsWith('/api/') ||
        req.url.startsWith('/assets/') ||
        req.url.startsWith('/.well-known/') ||
        req.url.startsWith('/oauth/') ||
        req.url.startsWith('/mcp') ||
        req.url.startsWith('/v1/') ||
        // Not a page, and the path an OAuth client guesses at when it cannot
        // find metadata. Answering it with the SPA is what turned a missing
        // endpoint into "couldn't register with Eats's sign-in service".
        req.url.startsWith('/register') ||
        /\.(?:js|css|wasm|map|png|ico|webmanifest|woff2)(?:\?|$)/i.test(req.url);
      if (isData) return reply.status(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
  }

  return app;
}

export const webDistPath = (apiDir: string): string =>
  join(apiDir, '..', '..', 'web', 'dist');
