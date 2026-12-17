import type { FastifyBaseLogger } from 'fastify';

export type VisionProvider = 'gemini' | 'anthropic';

/**
 * Default 1st -> 2nd -> 3rd choice Gemini Flash fallback chain.
 * Override via GEMINI_MODELS (comma-separated) in .env.
 */
export const DEFAULT_GEMINI_MODELS = [
  'gemini-3.7-flash',
  'gemini-3.5-flash-lite',
  'gemini-3-flash-preview',
] as const;

export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-4-5';

/** Per-attempt timeout so a hung primary model fails over promptly. */
export const DEFAULT_VISION_TIMEOUT_MS = 10_000;

export class VisionUnavailableError extends Error {}
export class VisionEmptyError extends Error {}

export interface VisionTarget {
  readonly provider: VisionProvider;
  readonly model: string;
}

export interface VisionClientOptions {
  geminiApiKey?: string | undefined;
  geminiModel?: string | undefined;
  geminiModels?: readonly string[] | undefined;
  anthropicApiKey?: string | undefined;
  anthropicModel?: string | undefined;
  /** Per-attempt timeout in milliseconds (default 10 s). */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface VisionCompleteRequest {
  prompt: string;
  imageBase64: string;
  mimeType: string;
  temperature: number;
  maxTokens?: number;
  log?: FastifyBaseLogger;
}

export interface VisionCompleteResult {
  provider: VisionProvider;
  model: string;
  text: string;
}

export interface VisionClient {
  readonly provider: VisionProvider;
  readonly targets: readonly VisionTarget[];
  completeImage(req: VisionCompleteRequest): Promise<VisionCompleteResult>;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

/** Parse a comma-separated model list from an env var (e.g. GEMINI_MODELS). */
export function parseModelList(raw?: string): string[] | undefined {
  if (!raw) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Resolve the ordered Gemini model fallback list:
 * - Explicit `geminiModels` is used as-is (deduped).
 * - Otherwise `geminiModel` (if set) is tried first, followed by any remaining
 *   models from `DEFAULT_GEMINI_MODELS`.
 */
export function resolveGeminiModels(opts: {
  geminiModels?: readonly string[] | undefined;
  geminiModel?: string | undefined;
}): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (m: string | undefined) => {
    const trimmed = m?.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  };

  if (opts.geminiModels && opts.geminiModels.length > 0) {
    for (const m of opts.geminiModels) add(m);
    if (out.length > 0) return out;
  }

  add(opts.geminiModel);
  for (const m of DEFAULT_GEMINI_MODELS) add(m);
  return out;
}

/** Strip an optional "data:image/jpeg;base64," prefix so callers can send either. */
const bareBase64 = (s: string): string => {
  const idx = s.indexOf(',');
  return s.startsWith('data:') && idx !== -1 ? s.slice(idx + 1) : s;
};

const providerLabel = (p: VisionProvider): string => (p === 'gemini' ? 'Gemini' : 'Claude');

/**
 * Create a vision client that tries each configured model in order (1st -> 2nd -> 3rd)
 * with a per-attempt timeout (default 10 s), failing over automatically on timeouts,
 * network errors, 429s, 404s, and 5xx responses.
 */
export function createVisionClient(opts: VisionClientOptions): VisionClient | null {
  const { timeoutMs = DEFAULT_VISION_TIMEOUT_MS, fetchImpl = fetch } = opts;

  const targets: VisionTarget[] = [];
  if (opts.geminiApiKey) {
    for (const model of resolveGeminiModels(opts)) {
      targets.push({ provider: 'gemini', model });
    }
  }
  if (opts.anthropicApiKey) {
    targets.push({
      provider: 'anthropic',
      model: opts.anthropicModel?.trim() || DEFAULT_ANTHROPIC_MODEL,
    });
  }

  if (targets.length === 0) return null;

  const primaryProvider = targets[0]!.provider;

  return {
    provider: primaryProvider,
    targets,
    async completeImage({ prompt, imageBase64, mimeType, temperature, maxTokens = 1024, log }) {
      const bare = bareBase64(imageBase64);
      const skippedProviders = new Set<VisionProvider>();
      let lastError: VisionUnavailableError | null = null;

      for (let i = 0; i < targets.length; i++) {
        const target = targets[i]!;
        if (skippedProviders.has(target.provider)) continue;

        const startedAt = Date.now();
        let res: Response;
        try {
          if (target.provider === 'gemini') {
            res = await fetchImpl(
              `${GEMINI_BASE}/${encodeURIComponent(target.model)}:generateContent`,
              {
                method: 'POST',
                signal: AbortSignal.timeout(timeoutMs),
                headers: {
                  'Content-Type': 'application/json',
                  'x-goog-api-key': opts.geminiApiKey!,
                },
                body: JSON.stringify({
                  contents: [
                    {
                      role: 'user',
                      parts: [
                        { text: prompt },
                        {
                          inline_data: {
                            mime_type: mimeType,
                            data: bare,
                          },
                        },
                      ],
                    },
                  ],
                  generationConfig: {
                    responseMimeType: 'application/json',
                    temperature,
                  },
                }),
              },
            );
          } else {
            res = await fetchImpl(ANTHROPIC_URL, {
              method: 'POST',
              signal: AbortSignal.timeout(timeoutMs),
              headers: {
                'Content-Type': 'application/json',
                'x-api-key': opts.anthropicApiKey!,
                'anthropic-version': '2023-06-01',
              },
              body: JSON.stringify({
                model: target.model,
                max_tokens: maxTokens,
                temperature,
                messages: [
                  {
                    role: 'user',
                    content: [
                      {
                        type: 'image',
                        source: {
                          type: 'base64',
                          media_type: mimeType,
                          data: bare,
                        },
                      },
                      { type: 'text', text: prompt },
                    ],
                  },
                ],
              }),
            });
          }
        } catch (cause) {
          const ms = Date.now() - startedAt;
          const errName = cause instanceof Error ? cause.name : 'Error';
          log?.warn(
            { provider: target.provider, model: target.model, attempt: i + 1, ms, errName },
            `Vision model ${target.model} failed (${errName} after ${ms}ms)`,
          );
          lastError = new VisionUnavailableError(`${providerLabel(target.provider)} is not responding.`, {
            cause,
          });
          continue;
        }

        const ms = Date.now() - startedAt;
        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).slice(0, 200);
          log?.warn(
            { provider: target.provider, model: target.model, attempt: i + 1, status: res.status, ms, detail },
            `Vision model ${target.model} returned ${res.status} (${ms}ms)`,
          );
          lastError = new VisionUnavailableError(
            `${providerLabel(target.provider)} returned ${res.status}.`,
          );
          // Auth failures apply to the whole provider key; skip remaining models for that provider.
          if (res.status === 401 || res.status === 403) {
            skippedProviders.add(target.provider);
          }
          continue;
        }

        let text = '';
        if (target.provider === 'gemini') {
          const body = (await res.json().catch(() => null)) as {
            candidates?: { content?: { parts?: { text?: string }[] } }[];
          } | null;
          text =
            body?.candidates?.[0]?.content?.parts
              ?.map((p) => p.text ?? '')
              .join('\n')
              .trim() ?? '';
        } else {
          const body = (await res.json().catch(() => null)) as {
            content?: { type?: string; text?: string }[];
          } | null;
          text =
            body?.content
              ?.filter((b) => b.type === 'text')
              .map((b) => b.text ?? '')
              .join('\n')
              .trim() ?? '';
        }

        if (!text) {
          throw new VisionEmptyError(
            `${providerLabel(target.provider)} didn't return any text for that photo.`,
          );
        }

        if (i > 0) {
          log?.info(
            { provider: target.provider, model: target.model, attempt: i + 1, ms },
            `Vision fallback model ${target.model} succeeded (${ms}ms)`,
          );
        }

        return { provider: target.provider, model: target.model, text };
      }

      throw lastError ?? new VisionUnavailableError('Vision service is not responding.');
    },
  };
}
