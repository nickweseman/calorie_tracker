import {
  atwaterAgrees,
  round,
  STORED_NUTRIENTS,
  type DetailPer100gKey,
  type LabelScanResponse,
  type MacroPer100gKey,
  type StoredKey,
} from '@eats/shared';

type StoredPer100gKey = MacroPer100gKey | DetailPer100gKey;
import { num, servingLabel } from './external.ts';

/**
 * Vision-API nutrition label reader: sends a photo of a Nutrition Facts panel
 * to Gemini or Claude (whichever key is set in .env) and converts the printed
 * per-serving numbers into per-100 g values for the New Food form.
 *
 * The model only transcribes what is printed on the label; all scaling math
 * and sanity checks happen deterministically here.
 */

export type LabelProvider = 'gemini' | 'anthropic';

export class LabelUnavailableError extends Error {}
export class LabelReadError extends Error {}

const LABEL_PROMPT = `Read this nutrition label photo and return ONLY a JSON object with these exact keys (no markdown fences, no commentary):
{
  "name": string or null (product name if clearly visible on the package, else null),
  "brand": string or null (brand name if clearly visible, else null),
  "basis": "per_serving" or "per_100g" ("per_serving" for standard US Nutrition Facts labels; "per_100g" if the numbers read are from a per-100g / per-100ml column),
  "servingLabel": string or null (household serving size, e.g. "1 cup", "2 tbsp", "1 bar", "1 can", without the gram weight in parentheses),
  "servingGrams": number or null (metric serving weight in grams or mL from the serving size line, e.g. 240 from "1 cup (240mL)" or 28 from "1 oz (28g)"),
  "perServing": {
    "kcal": number or null,
    "fatG": number or null,
    "carbsG": number or null,
    "proteinG": number or null,
    "satFatG": number or null,
    "transFatG": number or null,
    "cholesterolMg": number or null,
    "sodiumMg": number or null,
    "fiberG": number or null,
    "sugarsG": number or null,
    "addedSugarsG": number or null,
    "sugarAlcoholsG": number or null,
    "alluloseG": number or null,
    "vitaminDMcg": number or null,
    "calciumMg": number or null,
    "ironMg": number or null,
    "potassiumMg": number or null
  }
}

Rules:
- Use null for any nutrient NOT printed on the label. Never guess or invent values.
- Only use 0 if the label explicitly prints 0 (or "<1g" / "0g" -> 0 for trans fat; for "<1g" on other nutrients use 0.5 or the printed value).
- If the label has dual columns (Per Serving and Per Container), read ONLY the Per Serving column.
- Read vitamin D in mcg, and cholesterol, sodium, calcium, iron, potassium in mg. If a mineral/vitamin only shows %DV without mg/mcg, return null.
- If the image does not show a readable nutrition label, return all nutrient values as null.`;

/** Strip ```json ... ``` fences or leading/trailing prose around a JSON object. */
export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new LabelReadError(
      "Couldn't read nutrition facts from that photo — try a clearer shot of the label.",
    );
  }
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as unknown;
  } catch {
    throw new LabelReadError(
      "Couldn't parse the nutrition label response — try taking another photo.",
    );
  }
}

const cleanText = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim().replace(/\s+/g, ' ');
  return t ? t.slice(0, max) : null;
};

/**
 * Validate raw JSON from the vision model and convert per-serving values to
 * per-100 g. Keeps unknown nutrients null (never 0) and flags implausible
 * numbers or missing serving weights as warnings.
 */
export function parseLabelResult(
  raw: unknown,
): Omit<LabelScanResponse, 'provider'> {
  if (!raw || typeof raw !== 'object') {
    throw new LabelReadError("Couldn't read nutrition facts from that photo.");
  }
  const o = raw as Record<string, unknown>;
  const basis = o.basis === 'per_100g' ? 'per_100g' : 'per_serving';
  const rawServingG = num(o.servingGrams);
  const servingGrams =
    rawServingG !== undefined && rawServingG > 0 && rawServingG <= 5000
      ? round(rawServingG, 1)
      : null;
  const rawLabel = cleanText(o.servingLabel, 60);
  const label = rawLabel ? servingLabel(rawLabel) : null;

  const src =
    o.perServing && typeof o.perServing === 'object'
      ? (o.perServing as Record<string, unknown>)
      : o;

  const perServing = {} as Record<StoredKey, number | null>;
  let knownCount = 0;
  for (const n of STORED_NUTRIENTS) {
    const v = num(src[n.key]);
    if (v !== undefined && v >= 0) {
      perServing[n.key] = n.key === 'kcal' ? round(v, 0) : round(v, 2);
      knownCount++;
    } else {
      perServing[n.key] = null;
    }
  }

  if (knownCount === 0) {
    throw new LabelReadError(
      "Couldn't find nutrition numbers in that photo. Try a closer, straight-on shot of the Nutrition Facts panel.",
    );
  }

  const warnings: string[] = [];
  let per100g: Record<StoredPer100gKey, number | null> | null = null;

  if (basis === 'per_100g' || servingGrams !== null) {
    const factor = basis === 'per_100g' ? 1 : 100 / servingGrams!;
    per100g = {} as Record<StoredPer100gKey, number | null>;
    for (const n of STORED_NUTRIENTS) {
      const v = perServing[n.key];
      if (v === null) {
        per100g[n.per100g] = null;
        continue;
      }
      const scaled = n.key === 'kcal' ? round(v * factor, 0) : round(v * factor, 2);
      if (scaled > n.max100g) {
        warnings.push(
          `${n.label} scaled to ${scaled} ${n.unit}/100 g looks too high — check the serving weight.`,
        );
        per100g[n.per100g] = null;
      } else {
        per100g[n.per100g] = scaled;
      }
    }

    if (
      per100g.kcal100g !== null &&
      per100g.fat100g !== null &&
      per100g.carbs100g !== null &&
      per100g.protein100g !== null &&
      per100g.kcal100g > 0 &&
      !atwaterAgrees({
        kcal: per100g.kcal100g,
        fatG: per100g.fat100g,
        carbsG: per100g.carbs100g,
        proteinG: per100g.protein100g,
      })
    ) {
      warnings.push(
        "The macros don't add up to the calories — double-check the numbers against the label.",
      );
    }
  } else {
    warnings.push(
      "Couldn't find the serving weight in grams on the label. Enter the serving weight below to convert to per 100 g.",
    );
  }

  return {
    name: cleanText(o.name, 200),
    brand: cleanText(o.brand, 120),
    basis,
    servingLabel: label,
    servingGrams,
    perServing,
    per100g,
    warnings,
  };
}

export interface LabelReaderOptions {
  geminiApiKey?: string | undefined;
  geminiModel?: string | undefined;
  anthropicApiKey?: string | undefined;
  anthropicModel?: string | undefined;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface LabelReader {
  readonly provider: LabelProvider;
  readLabel(imageBase64: string, mimeType: string): Promise<LabelScanResponse>;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

/** Strip an optional "data:image/jpeg;base64," prefix so callers can send either. */
const bareBase64 = (s: string): string => {
  const idx = s.indexOf(',');
  return s.startsWith('data:') && idx !== -1 ? s.slice(idx + 1) : s;
};

/**
 * Create a vision label reader from whichever API key is set in `.env`.
 * Prefers Gemini when both are present (free tier); returns null when neither
 * key is set.
 */
export function createLabelReader(opts: LabelReaderOptions): LabelReader | null {
  const { timeoutMs = 25_000, fetchImpl = fetch } = opts;

  if (opts.geminiApiKey) {
    const apiKey = opts.geminiApiKey;
    const model = opts.geminiModel ?? 'gemini-3.5-flash';
    return {
      provider: 'gemini',
      async readLabel(imageBase64, mimeType) {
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
                    { text: LABEL_PROMPT },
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
                temperature: 0,
              },
            }),
          });
        } catch (cause) {
          throw new LabelUnavailableError('Gemini is not responding.', { cause });
        }

        if (!res.ok) {
          throw new LabelUnavailableError(`Gemini returned ${res.status}.`);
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
          throw new LabelReadError("Gemini didn't return any text for that photo.");
        }
        return { provider: 'gemini', ...parseLabelResult(extractJsonObject(text)) };
      },
    };
  }

  if (opts.anthropicApiKey) {
    const apiKey = opts.anthropicApiKey;
    const model = opts.anthropicModel ?? 'claude-sonnet-4-5';
    return {
      provider: 'anthropic',
      async readLabel(imageBase64, mimeType) {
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
              max_tokens: 1024,
              temperature: 0,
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
                    { type: 'text', text: LABEL_PROMPT },
                  ],
                },
              ],
            }),
          });
        } catch (cause) {
          throw new LabelUnavailableError('Claude is not responding.', { cause });
        }

        if (!res.ok) {
          throw new LabelUnavailableError(`Claude returned ${res.status}.`);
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
          throw new LabelReadError("Claude didn't return any text for that photo.");
        }
        return { provider: 'anthropic', ...parseLabelResult(extractJsonObject(text)) };
      },
    };
  }

  return null;
}
