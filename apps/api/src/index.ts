// Must stay the first import: it sets process.env.TZ before any other module runs.
import { TZ } from './tz.ts';
import { DAY_ZONE } from '@eats/shared';
import { sql } from 'drizzle-orm';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.ts';
import { createDb, type Database } from './db/client.ts';
import { invites, users } from './db/schema.ts';
import { runMigrations } from './db/migrate.ts';
import { loadEnv } from './env.ts';
import { createFatSecretClient } from './lib/fatsecret.ts';
import { createLabelReader } from './lib/label.ts';
import { createMealPhotoReader } from './lib/meal-photo.ts';
import { createVoiceClient } from './lib/voice.ts';
import { parseModelList } from './lib/vision.ts';
import { createOffClient } from './lib/off.ts';
import { createUsdaClient } from './lib/usda.ts';
import { purgeExpiredSessions } from './lib/auth.ts';
import { pruneNativePairings } from './lib/native/auth.ts';
import { purgeExpiredQuarantine } from './lib/native/scale.ts';
import { ensureStaticClient, pruneOauth, staticClientFromEnv } from './lib/oauth.ts';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Registration needs an invite, which leaves a fresh deployment with no way in.
 * This seeds one code, but only while there are no users -- once anyone has
 * registered, the bootstrap code is inert and further invites are issued by
 * existing users.
 */
async function seedBootstrapInvite(db: Database, code: string): Promise<void> {
  const [{ count } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(users);
  if (count > 0) return;
  await db.insert(invites).values({ code }).onConflictDoNothing();
}

const env = loadEnv();

if (env.NODE_ENV === 'production') {
  await runMigrations(env.DATABASE_URL);
}

const { db, close } = createDb(env.DATABASE_URL);

if (env.INVITE_BOOTSTRAP_CODE) {
  await seedBootstrapInvite(db, env.INVITE_BOOTSTRAP_CODE);
}
await purgeExpiredSessions(db);
// Authorization codes live a minute and access tokens an hour, so these rows
// pile up faster than sessions do. Cleared on boot, then daily below.
await pruneOauth(db);
// The static OAuth client (if configured in .env) gets a row so codes and
// tokens can reference it like any registered client.
const staticOauthClient = staticClientFromEnv(env);
if (staticOauthClient) await ensureStaticClient(db, staticOauthClient);

// In the production image the SPA is built next to the API; in dev Vite serves
// it, and leaving WEB_DIST unset keeps this process API-only.
const defaultWebDist = join(here, '..', '..', 'web', 'dist');
const webDist =
  env.WEB_DIST ??
  (env.NODE_ENV === 'production' && existsSync(defaultWebDist)
    ? defaultWebDist
    : undefined);

const off = createOffClient({ userAgent: env.OFF_USER_AGENT });

// The US food sources are optional: a missing key leaves that source out.
const usda = env.USDA_API_KEY ? createUsdaClient({ apiKey: env.USDA_API_KEY }) : null;
const fatsecret =
  env.FATSECRET_CLIENT_ID && env.FATSECRET_CLIENT_SECRET
    ? createFatSecretClient({
        clientId: env.FATSECRET_CLIENT_ID,
        clientSecret: env.FATSECRET_CLIENT_SECRET,
        premier: env.FATSECRET_PREMIER ?? true,
      })
    : null;

const geminiModels = parseModelList(env.GEMINI_MODELS);
const labelReader = createLabelReader({
  geminiApiKey: env.GEMINI_API_KEY,
  geminiModel: env.GEMINI_MODEL,
  geminiModels,
  anthropicApiKey: env.ANTHROPIC_API_KEY,
  anthropicModel: env.ANTHROPIC_MODEL,
});
const mealPhotoReader = createMealPhotoReader({
  geminiApiKey: env.GEMINI_API_KEY,
  geminiModel: env.GEMINI_MODEL,
  geminiModels,
  anthropicApiKey: env.ANTHROPIC_API_KEY,
  anthropicModel: env.ANTHROPIC_MODEL,
});
const voiceClient = createVoiceClient({
  geminiApiKey: env.GEMINI_API_KEY,
  geminiModel: env.GEMINI_MODEL,
  geminiModels,
  anthropicApiKey: env.ANTHROPIC_API_KEY,
  anthropicModel: env.ANTHROPIC_MODEL,
  openaiApiKey: env.OPENAI_API_KEY,
  parseProviderOrder: env.VOICE_PROVIDER_ORDER,
  transcribeProviderOrder: env.VOICE_TRANSCRIBE_ORDER,
});

const app = await buildApp({
  db,
  off,
  usda,
  fatsecret,
  labelReader,
  mealPhotoReader,
  voiceClient,
  env: { ...env, WEB_DIST: webDist },
});

app.log.info(
  `OAuth: dynamic client registration on; static client ${staticOauthClient ? 'configured' : 'off'}`,
);
if (!usda) app.log.info('USDA_API_KEY not set: USDA FoodData Central is left out of search');
if (!fatsecret) {
  app.log.info('FATSECRET_CLIENT_ID/SECRET not set: FatSecret is left out of search');
} else {
  void fatsecret.probe().then((st) => {
    app.log.info(
      {
        edition: st.edition,
        scopes: st.scopes,
        barcode: st.barcodeEnabled,
        autocomplete: st.autocompleteEnabled,
        error: st.lastError,
      },
      `FatSecret ready (${st.edition}; scopes: ${st.scopes.join(', ')})`,
    );
  });
}
if (labelReader) {
  const chain = labelReader.targets.map((t) => `${t.provider}:${t.model}`).join(' -> ');
  app.log.info(`Nutrition label reader enabled (${chain})`);
} else {
  app.log.info('GEMINI_API_KEY / ANTHROPIC_API_KEY not set: nutrition label scanning disabled');
}
if (voiceClient) {
  const tx = voiceClient.transcribeTargets.map((t) => `${t.provider}:${t.model}`).join(' -> ');
  const px = voiceClient.parseTargets.map((t) => `${t.provider}:${t.model}`).join(' -> ');
  app.log.info(`Voice logging enabled (transcribe: ${tx || 'none'}; parse: ${px || 'none'})`);
}

const oauthSweep = setInterval(
  () =>
    void pruneOauth(db).catch((err) => app.log.error({ err }, 'oauth prune failed')),
  24 * 60 * 60_000,
);
// Do not hold the process open for a timer that only does housekeeping.
oauthSweep.unref();

// Held scale readings nobody claimed are deleted after a week, whether or not
// the phone ever asks about them again.
if (env.NATIVE_ENABLED) {
  const sweep = () =>
    void Promise.all([purgeExpiredQuarantine(db), pruneNativePairings(db)]).catch((err) =>
      app.log.error({ err }, 'native prune failed'),
    );
  sweep();
  setInterval(sweep, 60 * 60_000).unref();
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info(`${signal} received, shutting down`);
    void app
      .close()
      .then(close)
      .then(() => process.exit(0));
  });
}

await app.listen({ port: env.PORT, host: env.HOST });
app.log.info(`days are ${DAY_ZONE}; process time zone ${TZ}`);
