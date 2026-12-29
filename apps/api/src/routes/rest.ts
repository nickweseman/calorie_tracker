import {
  dateKey,
  daysBetween,
  healthImportBody,
  originFromClientName,
  round,
  scaleReadingBody,
  toDateKey,
  voiceShortcutLogBody,
  voiceUndoBody,
} from '@eats/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { AppDeps } from '../app.ts';
import { foods, logEntries, users } from '../db/schema.ts';
import { buildHealthExport, importHealthData } from '../lib/apple-health.ts';
import { AttemptLimiter } from '../lib/attempts.ts';
import { clientIp } from '../lib/client-ip.ts';
import { snapshotFor } from '../lib/log.ts';
import {
  hasScope,
  resolveAccessToken,
  SCOPE_READ,
  SCOPE_WRITE,
  scopeForTool,
} from '../lib/oauth.ts';
import { resolveSlot } from '../lib/planning.ts';
import { resolveToken, type TokenOwner } from '../lib/tokens.ts';
import {
  parseAndMatchVoiceTranscript,
  VoiceEmptyError,
  VoiceParseError,
  VoiceUnavailableError,
} from '../lib/voice.ts';
import { enqueuePendingVoiceItems } from '../lib/voicePending.ts';
import { ingestScaleReading } from '../lib/native/scale.ts';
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
        scopes: oauth.scopes,
      };
    }
    return resolveToken(db, presented);
  }

  /**
   * An OAuth token used here is held to the same scopes as on /mcp (these
   * routes are the same protected resource, and the token's audience is still
   * checked against it). A secret phrase has no scopes and is never refused.
   */
  const insufficientScope = (reply: FastifyReply, scope: string) =>
    reply
      .status(403)
      .header('www-authenticate', `Bearer error="insufficient_scope", scope="${scope}"`)
      .send({ error: 'insufficient_scope', scope });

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
      if (!hasScope(owner, scopeForTool(tool))) {
        return insufficientScope(reply, scopeForTool(tool));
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
      if (!hasScope(owner, SCOPE_WRITE)) return insufficientScope(reply, SCOPE_WRITE);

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

      const result = env.NATIVE_ENABLED
        ? await ingestScaleReading(db, owner.id, parsed.data)
        : await recordScaleReading(db, owner.id, parsed.data);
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
      if (!hasScope(owner, SCOPE_READ)) return insufficientScope(reply, SCOPE_READ);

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
      if (!hasScope(owner, SCOPE_WRITE)) return insufficientScope(reply, SCOPE_WRITE);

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

  /**
   * iOS Shortcut / Action Button voice logging endpoint.
   * Accepts base64 audio (or pre-transcribed text), runs the shared transcribe +
   * MCP-backed parse + local-first match pipeline, commits all matched entries
   * atomically, and returns a concise notification summary + undo IDs + appUrl.
   * On any error or 0 matches, logs nothing.
   */
  app.post(
    '/v1/voice/log',
    {
      bodyLimit: 8 * 1024 * 1024,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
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
        req.log.warn({ ip }, 'voice shortcut auth failed');
        return reply.status(401).send({ error: 'Missing or invalid API key.' });
      }
      if (!hasScope(owner, SCOPE_WRITE)) return insufficientScope(reply, SCOPE_WRITE);

      if (!deps.voiceClient) {
        return reply
          .status(503)
          .send({ error: 'Voice logging is not configured on this server.' });
      }

      const parsedBody = voiceShortcutLogBody.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        return reply
          .status(400)
          .send({ error: parsedBody.error.issues[0]?.message ?? 'Invalid voice payload.' });
      }

      try {
        let transcript = parsedBody.data.transcript?.trim() ?? '';
        if (!transcript && parsedBody.data.audioBase64) {
          const tx = await deps.voiceClient.transcribe({
            audioBase64: parsedBody.data.audioBase64,
            mimeType: parsedBody.data.mimeType ?? 'audio/mp4',
            log: req.log,
          });
          transcript = tx.transcript;
        }
        if (!transcript) {
          return reply.status(422).send({ error: "Couldn't hear any speech in that recording." });
        }

        const explicitSlotHint = parsedBody.data.slot ?? parsedBody.data.meal;
        const explicitSlot = explicitSlotHint
          ? await resolveSlot(db, owner.id, { meal: explicitSlotHint })
          : null;

        const matchRes = await parseAndMatchVoiceTranscript({
          db,
          userId: owner.id,
          transcript,
          defaultDate: parsedBody.data.date,
          defaultSlotId: explicitSlot?.id,
          voiceClient: deps.voiceClient,
          sourceClients: { off: deps.off, usda: deps.usda, fatsecret: deps.fatsecret },
          log: req.log,
        });

        // On the Shortcut path there is no confirmation sheet: NEVER create/open
        // new external foods without approval. Commit only existing DB matches,
        // enqueue any external new-food candidates into the pending approval queue,
        // and report them in the notification summary.
        const resolvedToLog: {
          foodId: string;
          name: string;
          grams: number;
          isNewFood: boolean;
        }[] = [];
        const pendingCandidates: {
          spokenQuery: string;
          grams: number;
          quantity: number;
          unit: string;
          qualifier: string | null;
          externalSource: 'fatsecret' | 'usda' | 'off';
          externalSourceId: string;
          candidateName: string;
          candidateBrand: string | null;
          candidateKcal100g: number | null;
          candidateSummary: string | null;
          gramsUnknown: boolean;
        }[] = [];
        const skippedNewFoods: string[] = [];
        const unmatched: string[] = [];

        for (const item of matchRes.items) {
          if (item.matched && item.food) {
            resolvedToLog.push({
              foodId: item.food.id,
              name: item.food.name,
              grams: item.grams,
              isNewFood: false,
            });
          } else if (item.isNewFoodCandidate && item.externalCandidate) {
            skippedNewFoods.push(item.externalCandidate.name);
            pendingCandidates.push({
              spokenQuery: item.spokenQuery,
              grams: item.grams,
              quantity: item.quantity,
              unit: item.unit,
              qualifier: item.qualifier,
              externalSource: item.externalCandidate.source,
              externalSourceId: item.externalCandidate.sourceId,
              candidateName: item.externalCandidate.name,
              candidateBrand: item.externalCandidate.brand,
              candidateKcal100g: item.externalCandidate.kcal100g ?? null,
              candidateSummary: item.externalCandidate.summary ?? null,
              gramsUnknown: item.externalCandidate.gramsUnknown ?? false,
            });
          } else {
            unmatched.push(item.spokenQuery);
          }
        }

        const origin = owner.origin ?? 'api';
        if (pendingCandidates.length > 0) {
          await enqueuePendingVoiceItems(
            db,
            owner.id,
            {
              transcript,
              loggedOn: matchRes.date,
              slotId: matchRes.slotId,
              items: pendingCandidates,
            },
            origin,
          );
        }

        if (resolvedToLog.length === 0) {
          if (pendingCandidates.length > 0) {
            return {
              ok: true,
              transcript,
              date: matchRes.date,
              slotId: matchRes.slotId,
              slotName: matchRes.slotName,
              totalKcal: 0,
              entryIds: [],
              logged: [],
              unmatched,
              skippedNewFoods,
              summary: `Queued ${pendingCandidates.length} new ${
                pendingCandidates.length === 1 ? 'food' : 'foods'
              } for approval in Body Tracker: ${skippedNewFoods.join(', ')}${
                unmatched.length > 0 ? ` · Unmatched: ${unmatched.join(', ')}` : ''
              }`,
              appUrl: `${env.PUBLIC_URL}/day/${matchRes.date}`,
            };
          }
          return reply.status(422).send({
            error: `Couldn't match any foods from "${transcript}". Nothing was logged.`,
          });
        }

        const foodIds = [...new Set(resolvedToLog.map((r) => r.foodId))];
        const foodRows = await db.select().from(foods).where(inArray(foods.id, foodIds));
        const foodById = new Map(foodRows.map((f) => [f.id, f]));

        const today = toDateKey();
        const status = matchRes.date > today ? ('planned' as const) : ('eaten' as const);
        const eatenAt = new Date();

        const logged: {
          entryId: string;
          foodId: string;
          name: string;
          grams: number;
          kcal: number;
          isNewFood: boolean;
        }[] = [];

        await db.transaction(async (tx) => {
          for (const item of resolvedToLog) {
            const foodRow = foodById.get(item.foodId);
            if (!foodRow) continue;
            const snap = snapshotFor(foodRow, item.grams);
            const [inserted] = await tx
              .insert(logEntries)
              .values({
                userId: owner.id,
                foodId: foodRow.id,
                loggedOn: matchRes.date,
                slotId: matchRes.slotId,
                status,
                grams: item.grams,
                gramsEstimated: true,
                eatenAt,
                ...snap,
                origin,
              })
              .returning({ id: logEntries.id, kcal: logEntries.kcal });
            if (inserted) {
              logged.push({
                entryId: inserted.id,
                foodId: foodRow.id,
                name: item.name,
                grams: round(item.grams, 1),
                kcal: Math.round(inserted.kcal),
                isNewFood: item.isNewFood,
              });
            }
          }
        });

        const totalKcal = logged.reduce((acc, r) => acc + r.kcal, 0);
        const itemSummary = logged
          .map((l) => `${l.name} (${l.grams}g, ${l.kcal} kcal)`)
          .join(', ');
        const skippedNewSuffix =
          skippedNewFoods.length > 0
            ? ` · Skipped new foods (add in-app): ${skippedNewFoods.join(', ')}`
            : '';
        const unmatchedSuffix =
          unmatched.length > 0 ? ` · Unmatched: ${unmatched.join(', ')}` : '';
        const dateSuffix = matchRes.date === today ? '' : ` on ${matchRes.date}`;
        const summary = `Logged to ${matchRes.slotName}${dateSuffix} (${totalKcal} kcal): ${itemSummary}${skippedNewSuffix}${unmatchedSuffix}`;

        req.log.info(
          {
            tokenId: owner.tokenId,
            date: matchRes.date,
            slot: matchRes.slotName,
            count: logged.length,
            skippedNewCount: skippedNewFoods.length,
            unmatchedCount: unmatched.length,
            totalKcal,
          },
          'voice shortcut logged',
        );

        return {
          ok: true,
          transcript,
          date: matchRes.date,
          slotId: matchRes.slotId,
          slotName: matchRes.slotName,
          totalKcal,
          entryIds: logged.map((l) => l.entryId),
          logged,
          unmatched,
          skippedNewFoods,
          summary,
          appUrl: `${env.PUBLIC_URL}/day/${matchRes.date}`,
        };
      } catch (err) {
        if (err instanceof VoiceEmptyError || err instanceof VoiceParseError) {
          return reply.status(422).send({ error: err.message });
        }
        if (err instanceof VoiceUnavailableError) {
          return reply.status(503).send({ error: err.message });
        }
        throw err;
      }
    },
  );

  /** Undo entries logged by the iOS Voice Shortcut. */
  app.post(
    '/v1/voice/undo',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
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
        return reply.status(401).send({ error: 'Missing or invalid API key.' });
      }
      if (!hasScope(owner, SCOPE_WRITE)) return insufficientScope(reply, SCOPE_WRITE);
      const parsed = voiceUndoBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Provide entryIds to undo.' });
      }
      const deleted = await db
        .delete(logEntries)
        .where(
          and(
            eq(logEntries.userId, owner.id),
            inArray(logEntries.id, parsed.data.entryIds),
          ),
        )
        .returning({ id: logEntries.id });
      return { ok: true, deleted: deleted.length };
    },
  );
};
