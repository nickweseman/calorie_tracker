import {
  dateKey,
  daysBetween,
  healthImportBody,
  originFromClientName,
  scaleReadingBody,
  toDateKey,
} from '@eats/shared';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AppDeps } from '../app.ts';
import { users } from '../db/schema.ts';
import { buildHealthExport, importHealthData } from '../lib/apple-health.ts';
import { AttemptLimiter } from '../lib/attempts.ts';
import { clientIp } from '../lib/client-ip.ts';
import { resolveAccessToken } from '../lib/oauth.ts';
import { resolveToken, type TokenOwner } from '../lib/tokens.ts';
import { recordScaleReading } from '../lib/weights.ts';
import { callTool, TOOLS } from './mcp.ts';

/**
 * Plain REST twin of the MCP tools, for clients that can't speak MCP (Meta
 * Muse custom connectors, scripts, the scale listener). Authenticated with an
 * API key header: a secret phrase from Settings → Agent access, sent as
 * `X-API-Key: <phrase>` or `Authorization: Bearer <phrase>`.
 *
 *   GET  /v1/openapi.json        the OpenAPI 3.1 spec (no auth)
 *   POST /v1/tools/{tool}        run any tool; body = the tool's arguments
 *
 * Every tool in the MCP list is available, with identical behavior and
 * guardrails, and the same text results (calories, fat, carbs, protein order).
 */
export const restRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db, env } = deps;
  const attempts = new AttemptLimiter();
  const mcpUrl = `${env.PUBLIC_URL}/mcp`;

  async function authenticate(req: FastifyRequest): Promise<TokenOwner | null> {
    const header = req.headers.authorization ?? '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const keyHeader = req.headers['x-api-key'];
    const presented = bearer || (typeof keyHeader === 'string' ? keyHeader.trim() : '');
    if (!presented) return null;
    const oauth = await resolveAccessToken(db, presented, mcpUrl);
    if (oauth) {
      return {
        id: oauth.id,
        email: oauth.email,
        displayName: oauth.displayName,
        tokenId: oauth.tokenId,
        origin: originFromClientName(oauth.clientName),
      };
    }
    return resolveToken(db, presented);
  }

  const spec = {
    openapi: '3.1.0',
    info: {
      title: 'Body Tracker API',
      version: '1.0.0',
      description:
        'Food, meal and body-weight logging. Macros are always listed calories, fat, carbs, protein. ' +
        'Amounts are grams; body weight is pounds. Each operation mirrors one MCP tool.',
    },
    servers: [{ url: env.PUBLIC_URL }],
    security: [{ ApiKey: [] }],
    components: {
      securitySchemes: {
        ApiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
      },
      schemas: {
        ToolResult: {
          type: 'object',
          properties: {
            isError: { type: 'boolean' },
            text: { type: 'string', description: 'Human-readable result' },
          },
          required: ['isError', 'text'],
        },
      },
    },
    paths: {
      ...Object.fromEntries(
        TOOLS.map((t) => [
          `/v1/tools/${t.name}`,
          {
            post: {
              operationId: t.name,
              summary: t.title,
              description: t.description,
              requestBody: {
                required: false,
                content: { 'application/json': { schema: t.inputSchema } },
              },
              responses: {
                '200': {
                  description: 'Tool result',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/ToolResult' },
                    },
                  },
                },
                '401': { description: 'Missing or invalid API key' },
              },
            },
          },
        ]),
      ),
      '/v1/scale/reading': {
        post: {
          operationId: 'record_scale_reading',
          summary: 'Record a final stable weigh-in from the Bluetooth body scale',
          description:
            'Ingest a settled reading from the Etekcity BLE scale listener. Always stores origin="scale", ' +
            'accepts weightKg or weightLb plus optional impedanceOhm, bodyFatPct, and bodyComposition, ' +
            'and deduplicates repeat deliveries within 5 minutes.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    weightKg: { type: 'number', minimum: 20, maximum: 400 },
                    weightLb: { type: 'number', minimum: 44, maximum: 880 },
                    measuredAt: { type: 'string', format: 'date-time' },
                    measuredOn: { type: 'string', format: 'date' },
                    stable: { type: 'boolean', default: true },
                    impedanceOhm: { type: 'number', minimum: 50, maximum: 2500 },
                    bodyFatPct: { type: 'number', minimum: 1, maximum: 80 },
                    bodyComposition: {
                      type: 'object',
                      additionalProperties: { type: 'number' },
                    },
                    scaleModel: { type: 'string' },
                    hwVersion: { type: 'string' },
                    swVersion: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Scale reading stored or deduplicated' },
            '400': { description: 'Invalid or unstable reading' },
            '401': { description: 'Missing or invalid API key' },
          },
        },
      },
      '/v1/health/export': {
        get: {
          operationId: 'apple_health_export',
          summary: 'Export daily nutrition and Body Tracker weights for Apple Health',
          description:
            'Returns eaten daily nutrition totals (calories, fat, carbs, net carbs, protein, fiber, etc.) ' +
            'and Body Tracker/scale weight readings for iOS Shortcuts to write into Apple Health.',
          parameters: [
            { name: 'date', in: 'query', schema: { type: 'string', format: 'date' } },
            { name: 'from', in: 'query', schema: { type: 'string', format: 'date' } },
            { name: 'to', in: 'query', schema: { type: 'string', format: 'date' } },
          ],
          responses: {
            '200': { description: 'Daily nutrition and weight export payload' },
            '400': { description: 'Invalid date range' },
            '401': { description: 'Missing or invalid API key' },
          },
        },
      },
      '/v1/health/import': {
        post: {
          operationId: 'apple_health_import',
          summary: 'Import Apple Health activity, sleep, heart rate, and external weight samples',
          description:
            'Ingests inbound Apple Health samples from an iOS Shortcut. Deduplicates by externalId/date, ' +
            'ignores samples originating from Body Tracker, and never overwrites existing Bluetooth scale weigh-ins.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    weights: { type: 'array', items: { type: 'object' } },
                    metrics: { type: 'array', items: { type: 'object' } },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Import counts and conflict summary' },
            '400': { description: 'Invalid payload' },
            '401': { description: 'Missing or invalid API key' },
          },
        },
      },
    },
  };

  app.get('/v1/openapi.json', async (_req, reply) =>
    reply.header('cache-control', 'public, max-age=300').send(spec),
  );

  app.post(
    '/v1/tools/:tool',
    { config: { rateLimit: { max: 240, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const ip = clientIp(req);
      const owner = await authenticate(req);
      if (!owner) {
        if (attempts.blocked(ip)) {
          return reply
            .status(429)
            .header('retry-after', String(attempts.retryAfter(ip)))
            .send({ error: 'Too many failed attempts. Try again later.' });
        }
        attempts.fail(ip);
        req.log.warn({ ip }, 'rest auth failed');
        return reply.status(401).send({ error: 'Missing or invalid API key.' });
      }
      const { tool } = req.params as { tool: string };
      if (!TOOLS.some((t) => t.name === tool)) {
        return reply.status(404).send({ error: `Unknown tool: ${tool}` });
      }
      const result = await callTool(db, owner, tool, req.body ?? {}, {
        off: deps.off,
        usda: deps.usda,
        fatsecret: deps.fatsecret,
      });
      req.log.info({ tool, tokenId: owner.tokenId, isError: result.isError }, 'rest tool call');
      return { isError: result.isError, text: result.content.map((c) => c.text).join('\n') };
    },
  );

  app.post(
    '/v1/scale/reading',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const ip = clientIp(req);
      const owner = await authenticate(req);
      if (!owner) {
        if (attempts.blocked(ip)) {
          return reply
            .status(429)
            .header('retry-after', String(attempts.retryAfter(ip)))
            .send({ error: 'Too many failed attempts. Try again later.' });
        }
        attempts.fail(ip);
        req.log.warn({ ip }, 'scale ingest auth failed');
        return reply.status(401).send({ error: 'Missing or invalid API key.' });
      }

      const parsed = scaleReadingBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid scale reading.' });
      }
      if (parsed.data.stable === false) {
        return reply
          .status(400)
          .send({ error: 'Only final, stable scale readings can be recorded.' });
      }

      const result = await recordScaleReading(db, owner.id, parsed.data);
      req.log.info(
        {
          tokenId: owner.tokenId,
          measuredOn: result.entry?.measuredOn ?? null,
          weightLb: result.entry?.weightLb ?? null,
          impedanceOhm: result.entry?.impedanceOhm ?? null,
          deduplicated: result.deduplicated,
          ignored: result.ignored,
          reason: result.reason,
          scaleModel: parsed.data.scaleModel,
        },
        result.ignored ? 'scale reading ignored' : 'scale reading ingested',
      );
      return {
        ok: true,
        deduplicated: result.deduplicated,
        ignored: result.ignored,
        ...(result.reason ? { reason: result.reason } : {}),
        entry: result.entry,
      };
    },
  );

  app.get(
    '/v1/health/export',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const ip = clientIp(req);
      const owner = await authenticate(req);
      if (!owner) {
        if (attempts.blocked(ip)) {
          return reply
            .status(429)
            .header('retry-after', String(attempts.retryAfter(ip)))
            .send({ error: 'Too many failed attempts. Try again later.' });
        }
        attempts.fail(ip);
        req.log.warn({ ip }, 'health export auth failed');
        return reply.status(401).send({ error: 'Missing or invalid API key.' });
      }

      const q = (req.query ?? {}) as Record<string, unknown>;
      const today = toDateKey();
      const rawDate = typeof q.date === 'string' && q.date ? q.date : undefined;
      const rawFrom = typeof q.from === 'string' && q.from ? q.from : undefined;
      const rawTo = typeof q.to === 'string' && q.to ? q.to : undefined;
      const from = rawDate ?? rawFrom ?? today;
      const to = rawDate ?? rawTo ?? from;

      if (!dateKey.safeParse(from).success || !dateKey.safeParse(to).success) {
        return reply.status(400).send({ error: 'Invalid date format (expected YYYY-MM-DD).' });
      }
      if (from > to) {
        return reply.status(400).send({ error: '`from` must not be after `to`.' });
      }
      if (daysBetween(from, to) > 90) {
        return reply.status(400).send({ error: 'Export range cannot exceed 90 days.' });
      }

      const payload = await buildHealthExport(db, owner.id, from, to);
      // Record last shortcut export (distinct from in-app /api/health-sync/export preview).
      await db
        .update(users)
        .set({ lastHealthExportAt: new Date() })
        .where(eq(users.id, owner.id));
      return payload;
    },
  );

  app.post(
    '/v1/health/import',
    {
      bodyLimit: 4 * 1024 * 1024,
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const ip = clientIp(req);
      const owner = await authenticate(req);
      if (!owner) {
        if (attempts.blocked(ip)) {
          return reply
            .status(429)
            .header('retry-after', String(attempts.retryAfter(ip)))
            .send({ error: 'Too many failed attempts. Try again later.' });
        }
        attempts.fail(ip);
        req.log.warn({ ip }, 'health import auth failed');
        return reply.status(401).send({ error: 'Missing or invalid API key.' });
      }

      const parsed = healthImportBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: parsed.error.issues[0]?.message ?? 'Invalid Apple Health payload.' });
      }

      const result = await importHealthData(db, owner.id, parsed.data, 'apple_health');
      req.log.info(
        { tokenId: owner.tokenId, weights: result.weights, metrics: result.metrics },
        'apple health import',
      );
      return result;
    },
  );
};
