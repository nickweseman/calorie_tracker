import { z } from 'zod';

/** An API key that may be left out; an empty `KEY=` line counts as left out. */
const optionalKey = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.string().min(1).optional(),
);

/**
 * Validated once at boot. A missing secret should stop the process here, not
 * surface as a confusing auth failure an hour into production.
 */
const envSchema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  OFF_USER_AGENT: z.string().min(1).default('BodyTracker/1.0'),
  INVITE_BOOTSTRAP_CODE: z.string().min(1).optional(),
  /** USDA FoodData Central. Unset leaves USDA out of search and barcode lookups. */
  USDA_API_KEY: optionalKey,
  /** FatSecret Platform. Either unset leaves FatSecret out of search. */
  FATSECRET_CLIENT_ID: optionalKey,
  FATSECRET_CLIENT_SECRET: optionalKey,
  /**
   * Enable FatSecret Premier Free endpoints (barcode lookup, autocomplete,
   * v6 search/get with enriched fields). Set to "false" to force Basic mode.
   */
  FATSECRET_PREMIER: z
    .preprocess(
      (v) => (v === '' || v === undefined ? undefined : v === 'true' || v === '1'),
      z.boolean().optional(),
    ),
  /** Vision API for reading nutrition labels and meal photos (either key enables it). */
  GEMINI_API_KEY: optionalKey,
  GEMINI_MODEL: z.string().min(1).default('gemini-3.7-flash'),
  /** Comma-separated 1st, 2nd, 3rd choice Gemini models (overrides default fallback chain). */
  GEMINI_MODELS: optionalKey,
  ANTHROPIC_API_KEY: optionalKey,
  ANTHROPIC_MODEL: z.string().min(1).default('claude-sonnet-4-5'),
  /** Optional OpenAI key for Whisper audio transcription fallback. */
  OPENAI_API_KEY: optionalKey,
  /** Comma-separated LLM provider order for voice parsing (default: "gemini,anthropic"). */
  VOICE_PROVIDER_ORDER: optionalKey,
  /** Comma-separated transcription provider order (default: "gemini,openai"). */
  VOICE_TRANSCRIBE_ORDER: optionalKey,
  /**
   * Optional pre-configured OAuth client, for an app whose UI asks for a
   * client_id instead of registering itself (dynamic registration stays the
   * primary path). Unset means no static client exists.
   */
  OAUTH_STATIC_CLIENT_ID: optionalKey,
  /** Optional; when set the static client must authenticate at /oauth/token. */
  OAUTH_STATIC_CLIENT_SECRET: optionalKey,
  /** Shown on the consent screen and used as the write origin (default "Gemini"). */
  OAUTH_STATIC_CLIENT_NAME: optionalKey,
  /** Comma-separated exact redirect URIs; empty means Gemini's callback host. */
  OAUTH_STATIC_REDIRECT_URIS: optionalKey,
  /**
   * Native iPhone/Watch companion (/v1/native/*). Off unless "true" or "1":
   * its routes then do not exist, and nothing it adds to the database runs.
   */
  NATIVE_ENABLED: z
    .preprocess((v) => v === true || v === 'true' || v === '1', z.boolean())
    .optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('127.0.0.1'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Directory holding the built SPA; unset means API-only (dev). */
  WEB_DIST: z.string().optional(),
  /** Optional runtime directory overrides (default to repo-relative logs/, captures/, backups/). */
  LOGS_DIR: optionalKey,
  CAPTURES_DIR: optionalKey,
  BACKUPS_DIR: optionalKey,
  /**
   * Origin this server is reached at, e.g. https://eats.example.com. OAuth
   * metadata has to state absolute URLs and an issuer, and a request's Host
   * header is attacker-controlled, so it cannot be derived per request.
   */
  PUBLIC_URL: z
    .url()
    .transform((u) => u.replace(/\/+$/, ''))
    .default('http://localhost:3000'),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment:\n${issues}`);
  }

  // Left at its default in production, OAuth metadata would advertise
  // localhost as the issuer and every connector would fail with an error
  // that says nothing about the cause. Better to refuse to start.
  const env = parsed.data;
  if (env.NODE_ENV === 'production' && env.PUBLIC_URL.includes('localhost')) {
    throw new Error(
      'Invalid environment:\n  PUBLIC_URL must be the real origin in production, ' +
        'e.g. https://eats.example.com -- it is what OAuth clients are told to use.',
    );
  }
  return env;
}

export const isProduction = (env: Env): boolean => env.NODE_ENV === 'production';
