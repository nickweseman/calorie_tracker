import {
  round,
  type MealPhotoCandidate,
  type MealPhotoDetectedItem,
  type MealPhotoEstimate,
  type MealPhotoScanResponse,
} from '@eats/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { Database } from '../db/client.ts';
import { num } from './external.ts';
import { foodSources, searchLocal } from './foods.ts';
import { extractJsonObject, type LabelProvider } from './label.ts';
import { openExternal, searchExternal, type SourceClients } from './sources.ts';

/**
 * Vision-API whole-meal photo scanner: sends a meal photo (plus optional user
 * hint) to Gemini or Claude, identifies each food and estimated portion in
 * grams, and matches items against Body Tracker's food database (own foods ->
 * FatSecret -> USDA -> Open Food Facts).
 *
 * Database matches provide real nutrition numbers; unmatched items fall back
 * to clearly labeled AI estimates in the editable review sheet.
 */

export class MealPhotoUnavailableError extends Error {}
export class MealPhotoReadError extends Error {}

export interface RawMealPhotoItem {
  name: string;
  searchQuery: string;
  grams: number;
  portionDescription: string | null;
  confidence: 'high' | 'medium' | 'low';
  estimated: MealPhotoEstimate;
}

export interface ParsedMealPhoto {
  summary: string | null;
  items: RawMealPhotoItem[];
  warnings: string[];
}

function buildMealPrompt(hint?: string): string {
  const hintLine = hint?.trim()
    ? `\nUser context/hint about this meal: "${hint.trim()}" (prioritize this info when identifying foods, cooking oils, or portions).\n`
    : '';
  return `Analyze this meal photo and return ONLY a JSON object with these exact keys (no markdown fences, no commentary):
{
  "summary": string or null (short 1-line description of the meal, e.g. "Grilled chicken breast with steamed broccoli and white rice"),
  "items": [
    {
      "name": string (clear human-readable food name, e.g. "Grilled chicken breast"),
      "searchQuery": string (concise 2-4 word query for a US nutrition database, e.g. "chicken breast grilled"),
      "grams": number (estimated weight in grams for the visible portion, 1 to 5000),
      "portionDescription": string or null (e.g. "1 medium breast (~6 oz)", "about 1 cup"),
      "confidence": "high" | "medium" | "low",
      "estimated": {
        "kcal": number (estimated calories for the WHOLE portion, not per 100g),
        "fatG": number (grams of fat for the whole portion),
        "carbsG": number (total carbs in grams for the whole portion),
        "proteinG": number (grams of protein for the whole portion),
        "fiberG": number or null (grams of fiber for the whole portion),
        "sugarsG": number or null (grams of total sugars for the whole portion),
        "sodiumMg": number or null (mg of sodium for the whole portion)
      }
    }
  ],
  "warnings": string[] (optional brief caveats, e.g. "Hidden cooking oil or sauce may add calories")
}
${hintLine}
Rules:
- Break composite plates into distinct loggable food components (protein, carbs/sides, vegetables, visible sauces/dressings/oils).
- Maximum 12 items. Merge tiny garnishes unless calorie-dense (cheese, avocado, nuts, dressing, oil).
- Always list macro numbers in the whole-portion estimate accurately; fatG + carbsG + proteinG must not exceed grams.
- If the photo does not show food or is unreadable, return {"summary": null, "items": [], "warnings": []}.`;
}

const cleanText = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim().replace(/\s+/g, ' ');
  return t ? t.slice(0, max) : null;
};

/**
 * Validate and normalize the vision model's raw JSON into structured meal items
 * ready for database matching and user review.
 */
export function parseMealPhotoResult(raw: unknown): ParsedMealPhoto {
  if (!raw || typeof raw !== 'object') {
    throw new MealPhotoReadError("Couldn't identify foods in that photo.");
  }
  const o = raw as Record<string, unknown>;
  const rawItems = Array.isArray(o.items) ? o.items : [];
  const warnings: string[] = Array.isArray(o.warnings)
    ? o.warnings
        .map((w) => cleanText(w, 200))
        .filter((w): w is string => Boolean(w))
        .slice(0, 5)
    : [];

  const items: RawMealPhotoItem[] = [];
  for (const entry of rawItems.slice(0, 12)) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const name = cleanText(rec.name, 120);
    if (!name) continue;
    const searchQuery = cleanText(rec.searchQuery, 80) ?? name;
    const rawGrams = num(rec.grams);
    const grams =
      rawGrams !== undefined && rawGrams >= 1 && rawGrams <= 5000
        ? round(rawGrams, 0)
        : 100;
    const portionDescription = cleanText(rec.portionDescription, 80);
    const conf =
      rec.confidence === 'high' || rec.confidence === 'medium' || rec.confidence === 'low'
        ? rec.confidence
        : 'medium';

    const est =
      rec.estimated && typeof rec.estimated === 'object'
        ? (rec.estimated as Record<string, unknown>)
        : {};
    let fatG = round(Math.max(0, num(est.fatG) ?? 0), 1);
    let carbsG = round(Math.max(0, num(est.carbsG) ?? 0), 1);
    let proteinG = round(Math.max(0, num(est.proteinG) ?? 0), 1);
    let kcal = round(Math.max(0, num(est.kcal) ?? fatG * 9 + carbsG * 4 + proteinG * 4), 0);

    // Ensure physical plausibility so downstream log_meal validation never rejects an AI estimate.
    const macroSum = fatG + carbsG + proteinG;
    if (macroSum > grams) {
      const scale = grams / macroSum;
      fatG = round(fatG * scale, 1);
      carbsG = round(carbsG * scale, 1);
      proteinG = round(proteinG * scale, 1);
      warnings.push(`Adjusted "${name}" estimated macros to fit ${grams} g.`);
    }
    if (kcal > grams * 9) {
      kcal = round(Math.min(grams * 9, fatG * 9 + carbsG * 4 + proteinG * 4), 0);
    }

    const rawFiber = num(est.fiberG);
    const rawSugars = num(est.sugarsG);
    const rawSodium = num(est.sodiumMg);

    items.push({
      name,
      searchQuery,
      grams,
      portionDescription,
      confidence: conf,
      estimated: {
        kcal,
        fatG,
        carbsG,
        proteinG,
        fiberG: rawFiber !== undefined && rawFiber >= 0 ? round(Math.min(rawFiber, carbsG), 1) : null,
        sugarsG: rawSugars !== undefined && rawSugars >= 0 ? round(Math.min(rawSugars, carbsG), 1) : null,
        sodiumMg: rawSodium !== undefined && rawSodium >= 0 ? round(rawSodium, 0) : null,
      },
    });
  }

  if (items.length === 0) {
    throw new MealPhotoReadError(
      "Couldn't spot any foods in that photo. Try a clearer overhead shot or add a short hint.",
    );
  }

  return {
    summary: cleanText(o.summary, 200),
    items,
    warnings,
  };
}

export interface MealPhotoReaderOptions {
  geminiApiKey?: string | undefined;
  geminiModel?: string | undefined;
  anthropicApiKey?: string | undefined;
  anthropicModel?: string | undefined;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface MealPhotoReader {
  readonly provider: LabelProvider;
  analyzeMeal(imageBase64: string, mimeType: string, hint?: string): Promise<ParsedMealPhoto>;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

const bareBase64 = (s: string): string => {
  const idx = s.indexOf(',');
  return s.startsWith('data:') && idx !== -1 ? s.slice(idx + 1) : s;
};

/**
 * Create a whole-meal vision scanner from whichever API key is set in `.env`.
 * Prefers Gemini when both are present (free tier); returns null when neither
 * key is set.
 */
export function createMealPhotoReader(opts: MealPhotoReaderOptions): MealPhotoReader | null {
  const { timeoutMs = 30_000, fetchImpl = fetch } = opts;

  if (opts.geminiApiKey) {
    const apiKey = opts.geminiApiKey;
    const model = opts.geminiModel ?? 'gemini-3.5-flash';
    return {
      provider: 'gemini',
      async analyzeMeal(imageBase64, mimeType, hint) {
        let res: Response;
        try {
          res = await fetchImpl(`${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`, {
            method: 'POST',
            signal: AbortSignal.timeout(timeoutMs),
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey,
            },
            body: JSON.stringify({
              contents: [
                {
                  role: 'user',
                  parts: [
                    { text: buildMealPrompt(hint) },
                    {
                      inline_data: {
                        mime_type: mimeType,
                        data: bareBase64(imageBase64),
                      },
                    },
                  ],
                },
              ],
              generationConfig: {
                responseMimeType: 'application/json',
                temperature: 0.1,
              },
            }),
          });
        } catch (cause) {
          throw new MealPhotoUnavailableError('Gemini is not responding.', { cause });
        }

        if (!res.ok) {
          throw new MealPhotoUnavailableError(`Gemini returned ${res.status}.`);
        }

        const body = (await res.json().catch(() => null)) as {
          candidates?: { content?: { parts?: { text?: string }[] } }[];
        } | null;
        const text =
          body?.candidates?.[0]?.content?.parts
            ?.map((p) => p.text ?? '')
            .join('\n')
            .trim() ?? '';
        if (!text) {
          throw new MealPhotoReadError("Gemini didn't return any text for that photo.");
        }
        return parseMealPhotoResult(extractJsonObject(text));
      },
    };
  }

  if (opts.anthropicApiKey) {
    const apiKey = opts.anthropicApiKey;
    const model = opts.anthropicModel ?? 'claude-sonnet-4-5';
    return {
      provider: 'anthropic',
      async analyzeMeal(imageBase64, mimeType, hint) {
        let res: Response;
        try {
          res = await fetchImpl(ANTHROPIC_URL, {
            method: 'POST',
            signal: AbortSignal.timeout(timeoutMs),
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': apiKey,
              'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify({
              model,
              max_tokens: 2048,
              temperature: 0.1,
              messages: [
                {
                  role: 'user',
                  content: [
                    {
                      type: 'image',
                      source: {
                        type: 'base64',
                        media_type: mimeType,
                        data: bareBase64(imageBase64),
                      },
                    },
                    { type: 'text', text: buildMealPrompt(hint) },
                  ],
                },
              ],
            }),
          });
        } catch (cause) {
          throw new MealPhotoUnavailableError('Claude is not responding.', { cause });
        }

        if (!res.ok) {
          throw new MealPhotoUnavailableError(`Claude returned ${res.status}.`);
        }

        const body = (await res.json().catch(() => null)) as {
          content?: { type?: string; text?: string }[];
        } | null;
        const text =
          body?.content
            ?.filter((b) => b.type === 'text')
            .map((b) => b.text ?? '')
            .join('\n')
            .trim() ?? '';
        if (!text) {
          throw new MealPhotoReadError("Claude didn't return any text for that photo.");
        }
        return parseMealPhotoResult(extractJsonObject(text));
      },
    };
  }

  return null;
}

/**
 * Match vision-detected meal items against the user's food database in the
 * canonical source order (own foods -> FatSecret -> USDA -> Open Food Facts).
 *
 * When a top match is external and no local match exists, we hydrate it once
 * via `openExternal` so the editable review screen has exact database per-100g
 * macros immediately instead of falling back to AI-invented macros.
 */
export async function matchMealPhotoItems(
  db: Database,
  userId: string,
  parsed: ParsedMealPhoto,
  clients: SourceClients,
  log?: FastifyBaseLogger,
): Promise<Omit<MealPhotoScanResponse, 'provider'>> {
  const sources = await foodSources(db, userId);

  // Bounded concurrency (3 workers) + per-item degradation so one flaky upstream
  // source never discards the entire vision scan result (Phase 14 WS8).
  const matchOne = async (
    item: ParsedMealPhoto['items'][number],
  ): Promise<MealPhotoDetectedItem> => {
    try {
      const localRows = await searchLocal(db, userId, item.searchQuery, 4, sources);
      const qLower = item.searchQuery.trim().toLowerCase();
      const strongLocal =
        localRows.length > 0 &&
        localRows[0]!.name.toLowerCase().includes(qLower);
      const external = strongLocal
        ? {
            usda: [],
            fatsecret: [],
            off: [],
            usdaUnavailable: false,
            fatsecretUnavailable: false,
            offUnavailable: false,
          }
        : await searchExternal(
            db,
            userId,
            item.searchQuery,
            4,
            clients,
            sources,
            localRows,
            log ?? { warn: () => {} },
          );

      const candidates: MealPhotoCandidate[] = [];

      for (const row of localRows.slice(0, 3)) {
        candidates.push({
          foodRef: row.id,
          name: row.name,
          brand: row.brand,
          source: row.source,
          kcal100g: row.kcal100g,
          fat100g: row.fat100g,
          carbs100g: row.carbs100g,
          protein100g: row.protein100g,
          fiber100g: row.fiber100g,
          allulose100g: row.allulose100g,
          sugarAlcohols100g: row.sugarAlcohols100g,
          sugarAlcoholFactor: row.sugarAlcoholFactor,
          gramsUnknown: row.gramsUnknown,
        });
      }

      // Canonical external ranking: FatSecret -> USDA -> Open Food Facts
      const externalHits: {
        source: 'fatsecret' | 'usda' | 'off';
        sourceId: string;
        name: string;
        brand: string | null;
      }[] = [
        ...external.fatsecret.slice(0, 2).map((h) => ({
          source: 'fatsecret' as const,
          sourceId: h.sourceId,
          name: h.name,
          brand: h.brand,
        })),
        ...external.usda.slice(0, 2).map((h) => ({
          source: 'usda' as const,
          sourceId: h.sourceId,
          name: h.name,
          brand: h.brand,
        })),
        ...external.off.slice(0, 1).map((h) => ({
          source: 'off' as const,
          sourceId: h.barcode,
          name: h.name,
          brand: h.brand,
        })),
      ];

      for (const hit of externalHits) {
        if (candidates.length >= 6) break;
        const sourceRef = `${hit.source}:${hit.sourceId}`;
        candidates.push({
          foodRef: sourceRef,
          name: hit.name,
          brand: hit.brand,
          source: hit.source,
          kcal100g: null,
          fat100g: null,
          carbs100g: null,
          protein100g: null,
          fiber100g: null,
          allulose100g: null,
          sugarAlcohols100g: null,
        });
      }

      let recommendedIndex: number | null = null;
      const top = externalHits[0];
      if (localRows.length > 0) {
        recommendedIndex = 0;
      } else if (top && (top.source === 'fatsecret' || top.source === 'usda')) {
        // Hydrate the #1 external candidate so the review UI has exact DB macros immediately.
        const topId = top.sourceId;
        try {
          const opened = await openExternal(db, clients, top.source, topId);
          if (opened) {
            candidates[0] = {
              foodRef: opened.id,
              name: opened.name,
              brand: opened.brand,
              source: opened.source,
              kcal100g: opened.kcal100g,
              fat100g: opened.fat100g,
              carbs100g: opened.carbs100g,
              protein100g: opened.protein100g,
              fiber100g: opened.fiber100g,
              allulose100g: opened.allulose100g,
              sugarAlcohols100g: opened.sugarAlcohols100g,
              sugarAlcoholFactor: opened.sugarAlcoholFactor,
              gramsUnknown: opened.gramsUnknown,
            };
            recommendedIndex = 0;
          }
        } catch (err) {
          log?.warn({ err, source: top.source, topId }, 'meal photo top match hydration failed');
        }
      }

      return {
        ...item,
        candidates,
        recommendedIndex,
      };
    } catch (err) {
      log?.warn({ err, query: item.searchQuery }, 'meal photo item match failed; keeping AI estimate');
      return {
        ...item,
        candidates: [],
        recommendedIndex: null,
      };
    }
  };

  // Run with bounded concurrency of 3 workers.
  const results: MealPhotoDetectedItem[] = new Array(parsed.items.length);
  let cursor = 0;
  const concurrency = Math.min(3, Math.max(1, parsed.items.length));
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < parsed.items.length) {
        const idx = cursor++;
        results[idx] = await matchOne(parsed.items[idx]!);
      }
    }),
  );

  return {
    summary: parsed.summary,
    items: results,
    warnings: parsed.warnings,
  };
}
