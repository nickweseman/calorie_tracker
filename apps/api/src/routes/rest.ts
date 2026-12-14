import { originFromClientName } from '@eats/shared';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AppDeps } from '../app.ts';
import { AttemptLimiter } from '../lib/attempts.ts';
import { clientIp } from '../lib/client-ip.ts';
import { resolveAccessToken } from '../lib/oauth.ts';
import { resolveToken, type TokenOwner } from '../lib/tokens.ts';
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
    paths: Object.fromEntries(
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
};
