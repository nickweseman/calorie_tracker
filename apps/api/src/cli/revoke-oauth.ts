/**
 * Instant OAuth kill switch (2026-12-21):
 *   node --env-file=.env apps/api/src/cli/revoke-oauth.ts            # every OAuth app
 *   node --env-file=.env apps/api/src/cli/revoke-oauth.ts --list     # show connected apps
 *   node --env-file=.env apps/api/src/cli/revoke-oauth.ts <client-id> [...]
 *
 * Revokes OAuth access and refresh tokens (Gemini, Claude connector, ChatGPT)
 * and deletes unused authorization codes. Takes effect on the very next
 * request: tokens are checked against the database every time, no cache and
 * no restart. Secret phrases (static API keys, api_tokens) are not touched.
 */
import { and, count, eq, isNull, max } from 'drizzle-orm';
import { createDb } from '../db/client.ts';
import { oauthClients, oauthTokens } from '../db/schema.ts';
import { revokeAllOauth } from '../lib/oauth.ts';

async function main() {
  const args = process.argv.slice(2);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is not set. Pass --env-file=.env.');
    process.exit(1);
  }
  const { db, close } = createDb(databaseUrl);
  try {
    if (args[0] === '--list') {
      const rows = await db
        .select({
          clientId: oauthClients.id,
          name: oauthClients.clientName,
          liveTokens: count(oauthTokens.id),
          lastUsedAt: max(oauthTokens.lastUsedAt),
        })
        .from(oauthClients)
        .innerJoin(
          oauthTokens,
          and(eq(oauthTokens.clientId, oauthClients.id), isNull(oauthTokens.revokedAt)),
        )
        .groupBy(oauthClients.id, oauthClients.clientName);
      if (rows.length === 0) console.log('No OAuth app holds a live token.');
      for (const r of rows) {
        console.log(
          `${r.clientId}  ${r.name}  live tokens: ${r.liveTokens}  last used: ${
            r.lastUsedAt?.toISOString() ?? 'never'
          }`,
        );
      }
      return;
    }
    const revoked = await revokeAllOauth(db, args.length ? args : undefined);
    console.log(
      `Revoked ${revoked} OAuth token(s)${args.length ? ` for ${args.join(', ')}` : ' for every app'}. ` +
        'Secret phrases are unchanged.',
    );
  } finally {
    await close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
