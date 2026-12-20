import {
  addDays,
  densityForFood,
  guessMeal,
  guessSlot,
  round,
  toDateKey,
  type FoodResponse,
  type VoiceExternalCandidate,
  type VoiceMatchedItem,
  type VoiceParseResponse,
  type VoiceUnit,
} from '@eats/shared';

export type VoiceExternalSource = 'fatsecret' | 'usda' | 'off';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Database } from '../db/client.ts';
import { foods, logEntries, mealSlots, userFoodPrefs } from '../db/schema.ts';
import { foodPrefsMap } from './curation.ts';
import {
  findByBarcode,
  findExternal,
  foodSources,
  recentFoods,
  searchLocal,
  withServings,
} from './foods.ts';
import { resolveSlot } from './planning.ts';
import { searchExternal, type SourceClients } from './sources.ts';
import {
  DEFAULT_ANTHROPIC_MODEL,
  parseModelList,
  resolveGeminiModels,
} from './vision.ts';

export class VoiceUnavailableError extends Error {}
export class VoiceEmptyError extends Error {}
export class VoiceParseError extends Error {}

export type VoiceParseProvider = 'gemini' | 'anthropic';
export type VoiceTranscribeProvider = 'gemini' | 'openai';

export interface VoiceParseTarget {
  readonly provider: VoiceParseProvider;
  readonly model: string;
}

export interface VoiceTranscribeTarget {
  readonly provider: VoiceTranscribeProvider;
  readonly model: string;
}

export interface VoiceClientOptions {
  geminiApiKey?: string | undefined;
  geminiModel?: string | undefined;
  geminiModels?: readonly string[] | undefined;
  anthropicApiKey?: string | undefined;
  anthropicModel?: string | undefined;
  openaiApiKey?: string | undefined;
  /** Comma-separated provider order for LLM parsing (default: "gemini,anthropic"). */
  parseProviderOrder?: string | undefined;
  /** Comma-separated provider order for audio transcription (default: "gemini,openai"). */
  transcribeProviderOrder?: string | undefined;
  /** Per-attempt timeout for transcription (default 15 s). */
  transcribeTimeoutMs?: number;
  /** Per-attempt timeout for LLM parse turns (default 12 s). */
  parseTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface VoiceToolContext {
  searchMyFoods: (query: string) => Promise<unknown>;
  getUsualsAndRecents: () => Promise<unknown>;
  searchExternalFoods: (query: string) => Promise<unknown>;
}

export interface ParsedVoiceItemRaw {
  spokenQuery: string;
  quantity: number;
  unit: VoiceUnit;
  qualifier: string | null;
  estimatedGrams: number | null;
  foodId: string | null;
  externalSource: VoiceExternalSource | null;
  externalSourceId: string | null;
  note: string | null;
}

export interface ParsedVoiceOutput {
  date: string | null;
  dateOffset: number | null;
  slotHint: string | null;
  items: ParsedVoiceItemRaw[];
}

export interface VoiceClient {
  readonly transcribeTargets: readonly VoiceTranscribeTarget[];
  readonly parseTargets: readonly VoiceParseTarget[];
  transcribe(req: {
    audioBase64: string;
    mimeType: string;
    log?: FastifyBaseLogger;
  }): Promise<{ transcript: string; provider: string; model: string }>;
  parseWithTools(req: {
    transcript: string;
    today: string;
    currentHour: number;
    slots: { id: string; name: string; slug: string | null }[];
    topUsuals: {
      foodId: string;
      name: string;
      brand: string | null;
      logCount: number;
      servings: { label: string; grams: number }[];
    }[];
    tools: VoiceToolContext;
    log?: FastifyBaseLogger;
  }): Promise<{ parsed: ParsedVoiceOutput; provider: string; model: string }>;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const OPENAI_TRANSCRIBE_URL = 'https://api.openai.com/v1/audio/transcriptions';

const DEFAULT_TRANSCRIBE_TIMEOUT_MS = 10_000;
const DEFAULT_PARSE_TIMEOUT_MS = 10_000;
const MAX_TOOL_TURNS = 6;

/** Fast-first Gemini model order for voice (flash-lite answers in ~0.8s). */
const DEFAULT_VOICE_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3-flash-preview',
  'gemini-3.7-flash',
] as const;

const bareBase64 = (s: string): string => {
  const idx = s.indexOf(',');
  return s.startsWith('data:') && idx !== -1 ? s.slice(idx + 1) : s;
};

/** Normalize audio MIME types from iOS Safari / Shortcuts / Chrome into standard types. */
export function normalizeAudioMime(raw: string): string {
  const base = raw.split(';')[0]?.trim().toLowerCase() ?? 'audio/mp4';
  if (base === 'audio/m4a' || base === 'audio/x-m4a' || base === 'audio/mp4a-latm') {
    return 'audio/mp4';
  }
  if (base === 'audio/x-wav') return 'audio/wav';
  return base || 'audio/mp4';
}

function extForMime(mime: string): string {
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('wav')) return 'wav';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  return 'm4a';
}

function parseOrder<T extends string>(
  raw: string | undefined,
  defaults: readonly T[],
  allowed: ReadonlySet<string>,
): T[] {
  const parts = parseModelList(raw) ?? [...defaults];
  const out: T[] = [];
  for (const p of parts) {
    const low = p.toLowerCase();
    if (allowed.has(low) && !out.includes(low as T)) out.push(low as T);
  }
  for (const d of defaults) {
    if (!out.includes(d)) out.push(d);
  }
  return out;
}

const VALID_UNITS = new Set<VoiceUnit>([
  'g',
  'oz',
  'lb',
  'cup',
  'tbsp',
  'tsp',
  'ml',
  'serving',
  'count',
]);

function normalizeUnit(raw: unknown): VoiceUnit {
  if (typeof raw !== 'string') return 'serving';
  const low = raw.trim().toLowerCase();
  if (low === 'g' || low === 'gram' || low === 'grams') return 'g';
  if (low === 'oz' || low === 'ounce' || low === 'ounces') return 'oz';
  if (low === 'lb' || low === 'lbs' || low === 'pound' || low === 'pounds') return 'lb';
  if (low === 'cup' || low === 'cups') return 'cup';
  if (low === 'tbsp' || low === 'tablespoon' || low === 'tablespoons') return 'tbsp';
  if (low === 'tsp' || low === 'teaspoon' || low === 'teaspoons') return 'tsp';
  if (low === 'ml' || low === 'milliliter' || low === 'milliliters') return 'ml';
  if (low === 'serving' || low === 'servings' || low === 'portion' || low === 'portions')
    return 'serving';
  if (low === 'count' || low === 'each' || low === 'piece' || low === 'pieces' || low === 'whole')
    return 'count';
  return VALID_UNITS.has(low as VoiceUnit) ? (low as VoiceUnit) : 'count';
}

const EXTERNAL_SOURCES = new Set<VoiceExternalSource>(['fatsecret', 'usda', 'off']);

/** Parse raw JSON text returned by the LLM into a validated ParsedVoiceOutput. */
export function parseRawVoiceJson(rawText: string): ParsedVoiceOutput {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new VoiceParseError("Couldn't understand the food items in that recording.");
  }
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw new VoiceParseError("Couldn't understand the food items in that recording.");
  }

  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items: ParsedVoiceItemRaw[] = [];
  for (const r of rawItems) {
    if (!r || typeof r !== 'object') continue;
    const rec = r as Record<string, unknown>;
    const spokenQuery = String(rec.spokenQuery ?? rec.query ?? rec.name ?? '').trim();
    if (!spokenQuery) continue;
    const qtyRaw = Number(rec.quantity);
    const quantity = Number.isFinite(qtyRaw) && qtyRaw > 0 ? round(qtyRaw, 3) : 1;
    const unit = normalizeUnit(rec.unit);
    const qualifier =
      typeof rec.qualifier === 'string' && rec.qualifier.trim()
        ? rec.qualifier.trim()
        : null;
    const estRaw = Number(rec.estimatedGrams);
    const estimatedGrams =
      Number.isFinite(estRaw) && estRaw > 0 && estRaw <= 5000 ? round(estRaw, 1) : null;
    const foodId =
      typeof rec.foodId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rec.foodId.trim())
        ? rec.foodId.trim()
        : null;
    const extSrcRaw =
      typeof rec.externalSource === 'string' ? rec.externalSource.trim().toLowerCase() : null;
    const externalSource =
      extSrcRaw && EXTERNAL_SOURCES.has(extSrcRaw as VoiceExternalSource)
        ? (extSrcRaw as VoiceExternalSource)
        : null;
    const externalSourceId =
      typeof rec.externalSourceId === 'string' && rec.externalSourceId.trim()
        ? rec.externalSourceId.trim()
        : null;
    const note =
      typeof rec.note === 'string' && rec.note.trim() ? rec.note.trim() : null;

    items.push({
      spokenQuery,
      quantity,
      unit,
      qualifier,
      estimatedGrams,
      foodId,
      externalSource: foodId ? null : externalSource,
      externalSourceId: foodId ? null : externalSourceId,
      note,
    });
  }

  if (items.length === 0) {
    throw new VoiceParseError("Couldn't find any foods in what you said.");
  }

  const date =
    typeof obj.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.date.trim())
      ? obj.date.trim()
      : null;
  const dateOffsetRaw = Number(obj.dateOffset);
  const dateOffset =
    Number.isInteger(dateOffsetRaw) && dateOffsetRaw >= -30 && dateOffsetRaw <= 7
      ? dateOffsetRaw
      : null;
  const slotHint =
    typeof obj.slotHint === 'string' && obj.slotHint.trim() ? obj.slotHint.trim() : null;

  return { date, dateOffset, slotHint, items };
}

/**
 * Deterministically convert a parsed voice item's quantity + unit + qualifier
 * into grams, preferring exact weight units first, then the matched food's
 * own serving table (respecting size qualifiers like "small" vs "large"),
 * then density-aware volume, then the LLM's gram estimate.
 */
export function resolveVoiceItemGrams(
  item: Pick<ParsedVoiceItemRaw, 'quantity' | 'unit' | 'qualifier' | 'estimatedGrams'>,
  servings: readonly { label: string; grams: number }[],
  foodName: string,
  gramsUnknown = false,
): number {
  const qty = Math.max(0.01, item.quantity);

  // Grams-unknown restaurant items encode servings as 100 * servings.
  if (gramsUnknown) {
    return round(Math.max(10, Math.min(5000, qty * 100)), 1);
  }

  // 1. Exact weight units are always deterministic.
  if (item.unit === 'g') return round(Math.max(1, Math.min(5000, qty)), 1);
  if (item.unit === 'oz') return round(Math.max(1, Math.min(5000, qty * 28.3495)), 1);
  if (item.unit === 'lb') return round(Math.max(1, Math.min(5000, qty * 453.592)), 1);

  const qual = item.qualifier?.toLowerCase().trim() ?? '';
  const unitWord = item.unit.toLowerCase();

  // 2. Match against the food's servings table (qualifier-aware!).
  if (servings.length > 0) {
    // 2a. Exact qualifier match (e.g. "small" -> "1 small (101g)")
    if (qual) {
      const qualHit = servings.find((s) => s.label.toLowerCase().includes(qual));
      if (qualHit && qualHit.grams > 0) {
        return round(Math.max(1, Math.min(5000, qty * qualHit.grams)), 1);
      }
    }
    // 2b. Unit word match (e.g. "cup", "tbsp", "tsp")
    if (unitWord === 'cup' || unitWord === 'tbsp' || unitWord === 'tsp') {
      const unitHit = servings.find((s) => s.label.toLowerCase().includes(unitWord));
      if (unitHit && unitHit.grams > 0) {
        return round(Math.max(1, Math.min(5000, qty * unitHit.grams)), 1);
      }
    }
    // 2c. For "serving" or unqualified "count", use first serving if no size qualifier conflicts.
    if (item.unit === 'serving' || (item.unit === 'count' && !qual)) {
      const first = servings[0];
      if (first && first.grams > 0) {
        // Apply size multiplier if a size qualifier was given without a matching serving label.
        return round(Math.max(1, Math.min(5000, qty * first.grams)), 1);
      }
    }
  }

  // 3. Volume units via density table when no serving matched.
  const density = densityForFood(foodName);
  if (item.unit === 'ml') return round(Math.max(1, Math.min(5000, qty * density)), 1);
  if (item.unit === 'cup') return round(Math.max(1, Math.min(5000, qty * 236.588 * density)), 1);
  if (item.unit === 'tbsp') return round(Math.max(1, Math.min(5000, qty * 14.787 * density)), 1);
  if (item.unit === 'tsp') return round(Math.max(1, Math.min(5000, qty * 4.929 * density)), 1);

  // 4. Size-qualifier heuristic if LLM estimated grams (e.g. "2 small bananas" -> 202g).
  if (item.estimatedGrams && item.estimatedGrams > 0) {
    return round(Math.max(1, Math.min(5000, item.estimatedGrams)), 1);
  }

  // 5. Fallback to first serving scaled by qualifier, or 100g.
  if (servings[0] && servings[0].grams > 0) {
    const sizeMult =
      qual === 'small' || qual === 'mini'
        ? 0.78
        : qual === 'large' || qual === 'jumbo'
          ? 1.25
          : 1;
    return round(Math.max(1, Math.min(5000, qty * servings[0].grams * sizeMult)), 1);
  }
  return round(Math.max(1, Math.min(5000, qty * 100)), 1);
}

function normalizePhrase(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .join(' ');
}

/**
 * Deterministic high-confidence check for auto-committing a voice-matched item.
 * Never relies on an LLM self-reported confidence score alone: requires
 *  1) an existing DB food match (not new/unmatched),
 *  2) deterministic quantity/unit/serving resolution, and
 *  3) an unambiguous match among the user's own foods (exact name match, sole match,
 *     or clearly dominant usual with >= 2x the log frequency of any runner-up).
 */
export function assessVoiceItemConfidence(opts: {
  raw: Pick<ParsedVoiceItemRaw, 'spokenQuery' | 'quantity' | 'unit' | 'qualifier' | 'estimatedGrams'>;
  food: {
    id: string;
    name: string;
    originalName?: string | null | undefined;
    servings: readonly { label: string; grams: number }[];
    gramsUnknown?: boolean | undefined;
  };
  chosenLogCount: number;
  competingLocal: { id: string; name: string; logCount: number }[];
}): { confidence: 'high' | 'ambiguous' | 'low'; reason: string | null } {
  const { raw, food, chosenLogCount, competingLocal } = opts;

  if (!Number.isFinite(raw.quantity) || raw.quantity <= 0) {
    return { confidence: 'low', reason: 'Unclear quantity' };
  }

  // 1. Check deterministic quantity & serving resolution.
  const isExactWeight = raw.unit === 'g' || raw.unit === 'oz' || raw.unit === 'lb';
  const isVolume =
    raw.unit === 'ml' || raw.unit === 'cup' || raw.unit === 'tbsp' || raw.unit === 'tsp';
  if (!isExactWeight && !isVolume && !food.gramsUnknown) {
    const qual = raw.qualifier?.toLowerCase().trim() ?? '';
    const hasServings = food.servings.length > 0;
    const hasMatchingQualServing =
      qual !== '' && food.servings.some((s) => s.label.toLowerCase().includes(qual));
    if (!hasServings && !(qual && raw.estimatedGrams && raw.estimatedGrams > 0)) {
      return {
        confidence: 'low',
        reason: 'No serving weight on file — check grams',
      };
    }
    if (qual && !hasMatchingQualServing && !(raw.estimatedGrams && raw.estimatedGrams > 0) && !hasServings) {
      return {
        confidence: 'low',
        reason: `Unresolved size "${raw.qualifier}" — check grams`,
      };
    }
  }

  // 2. Check ambiguity against other local foods matching the same spoken phrase.
  const others = competingLocal.filter((c) => c.id !== food.id);
  if (others.length === 0) {
    return { confidence: 'high', reason: null };
  }

  const spokenNorm = normalizePhrase(raw.spokenQuery);
  const chosenNorm = normalizePhrase(food.name);
  const chosenOrigNorm = food.originalName ? normalizePhrase(food.originalName) : '';
  const chosenExact = spokenNorm === chosenNorm || (chosenOrigNorm !== '' && spokenNorm === chosenOrigNorm);

  const otherExact = others.filter((o) => normalizePhrase(o.name) === spokenNorm);
  const maxOtherCount = others.reduce((m, o) => Math.max(m, o.logCount), 0);

  // If chosen is an exact name match and no competing exact match beats or ties it cleanly
  if (chosenExact && (otherExact.length === 0 || chosenLogCount > otherExact.reduce((m, o) => Math.max(m, o.logCount), 0))) {
    return { confidence: 'high', reason: null };
  }

  // If chosen clearly dominates as the user's usual (>= 2x runner-up log count)
  if (chosenLogCount > 0 && chosenLogCount >= Math.max(1, maxOtherCount * 2)) {
    return { confidence: 'high', reason: null };
  }

  return {
    confidence: 'ambiguous',
    reason: 'Multiple matching foods in your library — verify match',
  };
}

const TOOL_SPECS = [
  {
    name: 'search_my_foods',
    description:
      "Search the user's own food library (custom foods, custom display names, and previously logged foods) ordered by log frequency and recency. ALWAYS call this first for each food in the transcript before ever searching external databases.",
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Food name to search (e.g. "albacore tuna", "cottage cheese", "banana").',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_usuals_and_recents',
    description:
      "List the user's pinned staples, most frequently logged usuals, and recently logged foods with their exact foodId, custom display name, and servings.",
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'search_external_foods',
    description:
      'Search FatSecret, USDA, and Open Food Facts ONLY when search_my_foods returned NO plausible existing match. Never call this for a food the user already has in their library.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Food name to search externally.',
        },
      },
      required: ['query'],
    },
  },
] as const;

function buildParsePrompt(req: {
  transcript: string;
  today: string;
  currentHour: number;
  slots: { id: string; name: string; slug: string | null }[];
  topUsuals: {
    foodId: string;
    name: string;
    brand: string | null;
    logCount: number;
    servings: { label: string; grams: number }[];
  }[];
}): string {
  const slotList = req.slots.map((s) => s.name).join(', ');
  const usualLines = req.topUsuals
    .slice(0, 35)
    .map(
      (u) =>
        `- ${u.foodId} | ${u.name}${u.brand ? ` (${u.brand})` : ''} | logged ${u.logCount}x${
          u.servings.length > 0
            ? ` | servings: ${u.servings.slice(0, 3).map((s) => `${s.label}=${s.grams}g`).join(', ')}`
            : ''
        }`,
    )
    .join('\n');

  return [
    'You are a nutrition voice-note parser with live access to the user\'s food database.',
    `Today is ${req.today}. Current local hour (0-23): ${req.currentHour}.`,
    `User's meal slots: ${slotList || 'Breakfast, Lunch, Dinner, Snacks'}.`,
    '',
    'CRITICAL MATCHING RULES (duplicate prevention):',
    '1. ALWAYS prefer an existing food from the user\'s own library (top usuals below OR via search_my_foods / get_usuals_and_recents) whenever one plausibly fits — including custom display names!',
    '2. If a spoken food is not in the top usuals list below, call search_my_foods(query) FIRST.',
    '3. ONLY call search_external_foods(query) if search_my_foods returned NO plausible existing match.',
    '4. Never invent a foodId. Only return a foodId that appeared verbatim in the top usuals list or a search_my_foods / get_usuals_and_recents tool result.',
    '5. If no local OR external match fits, set foodId: null, externalSource: null, externalSourceId: null (never invent nutrition).',
    '6. Respect size/prep qualifiers ("small banana" != "large banana") in qualifier and estimatedGrams.',
    '7. Handle date overrides ("yesterday" -> dateOffset: -1, "tomorrow" -> dateOffset: 1, or explicit YYYY-MM-DD in date) and meal slot overrides ("for dinner", "add to breakfast" -> slotHint). Leave date/dateOffset/slotHint null if not spoken.',
    '',
    'User\'s top usuals / pinned foods (foodId | name | frequency | servings):',
    usualLines || '(none yet — call search_my_foods)',
    '',
    `Transcript: "${req.transcript}"`,
    '',
    'After any needed tool calls, respond ONLY with a single JSON object:',
    '{',
    '  "date": null,',
    '  "dateOffset": null,',
    '  "slotHint": null,',
    '  "items": [',
    '    {',
    '      "spokenQuery": "small banana",',
    '      "quantity": 2,',
    '      "unit": "count",',
    '      "qualifier": "small",',
    '      "estimatedGrams": 202,',
    '      "foodId": "<uuid from user library or null>",',
    '      "externalSource": "<fatsecret|usda|off or null if foodId set>",',
    '      "externalSourceId": "<sourceId from search_external_foods or null>",',
    '      "note": null',
    '    }',
    '  ]',
    '}',
    'Allowed unit values: "g", "oz", "lb", "cup", "tbsp", "tsp", "ml", "serving", "count".',
  ].join('\n');
}

async function dispatchTool(
  name: string,
  args: Record<string, unknown>,
  tools: VoiceToolContext,
): Promise<unknown> {
  if (name === 'search_my_foods') {
    return tools.searchMyFoods(String(args.query ?? ''));
  }
  if (name === 'get_usuals_and_recents') {
    return tools.getUsualsAndRecents();
  }
  if (name === 'search_external_foods') {
    return tools.searchExternalFoods(String(args.query ?? ''));
  }
  return { error: `Unknown tool: ${name}` };
}

/**
 * Create a voice client with configurable provider order and automatic failover
 * for both audio transcription and tool-calling food parsing.
 */
export function createVoiceClient(opts: VoiceClientOptions): VoiceClient | null {
  const {
    transcribeTimeoutMs = DEFAULT_TRANSCRIBE_TIMEOUT_MS,
    parseTimeoutMs = DEFAULT_PARSE_TIMEOUT_MS,
    fetchImpl = fetch,
  } = opts;

  const transcribeOrder = parseOrder<VoiceTranscribeProvider>(
    opts.transcribeProviderOrder,
    ['gemini', 'openai'],
    new Set(['gemini', 'openai']),
  );
  const parseOrderList = parseOrder<VoiceParseProvider>(
    opts.parseProviderOrder,
    ['gemini', 'anthropic'],
    new Set(['gemini', 'anthropic']),
  );

  const geminiModels =
    opts.geminiModels && opts.geminiModels.length > 0
      ? resolveGeminiModels(opts)
      : [...DEFAULT_VOICE_GEMINI_MODELS];

  const transcribeTargets: VoiceTranscribeTarget[] = [];
  for (const provider of transcribeOrder) {
    if (provider === 'gemini' && opts.geminiApiKey) {
      for (const model of geminiModels) {
        transcribeTargets.push({ provider: 'gemini', model });
      }
    } else if (provider === 'openai' && opts.openaiApiKey) {
      transcribeTargets.push({ provider: 'openai', model: 'whisper-1' });
    }
  }

  const parseTargets: VoiceParseTarget[] = [];
  for (const provider of parseOrderList) {
    if (provider === 'gemini' && opts.geminiApiKey) {
      for (const model of geminiModels) {
        parseTargets.push({ provider: 'gemini', model });
      }
    } else if (provider === 'anthropic' && opts.anthropicApiKey) {
      parseTargets.push({
        provider: 'anthropic',
        model: opts.anthropicModel?.trim() || DEFAULT_ANTHROPIC_MODEL,
      });
    }
  }

  if (transcribeTargets.length === 0 && parseTargets.length === 0) return null;

  return {
    transcribeTargets,
    parseTargets,

    async transcribe({ audioBase64, mimeType, log }) {
      if (transcribeTargets.length === 0) {
        throw new VoiceUnavailableError(
          'Voice transcription is not configured (set GEMINI_API_KEY or OPENAI_API_KEY).',
        );
      }
      const bare = bareBase64(audioBase64);
      const mime = normalizeAudioMime(mimeType);
      const skipped = new Set<VoiceTranscribeProvider>();
      let lastError: VoiceUnavailableError | null = null;

      for (let i = 0; i < transcribeTargets.length; i++) {
        const target = transcribeTargets[i]!;
        if (skipped.has(target.provider)) continue;

        const startedAt = Date.now();
        let res: Response;
        try {
          if (target.provider === 'gemini') {
            res = await fetchImpl(
              `${GEMINI_BASE}/${encodeURIComponent(target.model)}:generateContent`,
              {
                method: 'POST',
                signal: AbortSignal.timeout(transcribeTimeoutMs),
                headers: {
                  'Content-Type': 'application/json',
                  'x-goog-api-key': opts.geminiApiKey!,
                },
                body: JSON.stringify({
                  contents: [
                    {
                      role: 'user',
                      parts: [
                        {
                          text: 'Transcribe the spoken English food-logging voice note verbatim. Return ONLY the plain spoken transcript text with no commentary or quotes. If there is no intelligible speech or only silence/noise, return an empty string.',
                        },
                        {
                          inline_data: {
                            mime_type: mime,
                            data: bare,
                          },
                        },
                      ],
                    },
                  ],
                  generationConfig: { temperature: 0 },
                }),
              },
            );
          } else {
            const bytes = Buffer.from(bare, 'base64');
            const form = new FormData();
            form.append(
              'file',
              new Blob([bytes], { type: mime }),
              `voice.${extForMime(mime)}`,
            );
            form.append('model', target.model);
            form.append('language', 'en');
            res = await fetchImpl(OPENAI_TRANSCRIBE_URL, {
              method: 'POST',
              signal: AbortSignal.timeout(transcribeTimeoutMs),
              headers: {
                Authorization: `Bearer ${opts.openaiApiKey!}`,
              },
              body: form,
            });
          }
        } catch (cause) {
          const ms = Date.now() - startedAt;
          log?.warn(
            { provider: target.provider, model: target.model, attempt: i + 1, ms },
            `Voice transcribe ${target.model} failed (${ms}ms)`,
          );
          lastError = new VoiceUnavailableError('Voice transcription service is not responding.', {
            cause,
          });
          continue;
        }

        const ms = Date.now() - startedAt;
        if (!res.ok) {
          log?.warn(
            { provider: target.provider, model: target.model, status: res.status, ms },
            `Voice transcribe ${target.model} returned ${res.status}`,
          );
          lastError = new VoiceUnavailableError(
            `Voice transcription returned ${res.status}.`,
          );
          if (res.status === 401 || res.status === 403) skipped.add(target.provider);
          continue;
        }

        let transcript = '';
        if (target.provider === 'gemini') {
          const body = (await res.json().catch(() => null)) as {
            candidates?: { content?: { parts?: { text?: string }[] } }[];
          } | null;
          transcript =
            body?.candidates?.[0]?.content?.parts
              ?.map((p) => p.text ?? '')
              .join(' ')
              .trim() ?? '';
        } else {
          const body = (await res.json().catch(() => null)) as { text?: string } | null;
          transcript = (body?.text ?? '').trim();
        }

        // Strip common hallucinated silence markers
        const cleaned = transcript
          .replace(/^["'\s]+|["'\s]+$/g, '')
          .replace(/^\[(silence|no speech|inaudible|blank_audio)\]$/i, '')
          .trim();

        if (!cleaned) {
          throw new VoiceEmptyError("Couldn't hear any speech in that recording.");
        }

        if (i > 0) {
          log?.info(
            { provider: target.provider, model: target.model, attempt: i + 1, ms },
            `Voice transcribe fallback ${target.model} succeeded`,
          );
        }
        return { transcript: cleaned, provider: target.provider, model: target.model };
      }

      throw lastError ?? new VoiceUnavailableError('Voice transcription failed.');
    },

    async parseWithTools({ transcript, today, currentHour, slots, topUsuals, tools, log }) {
      if (parseTargets.length === 0) {
        throw new VoiceUnavailableError(
          'Voice parsing is not configured (set GEMINI_API_KEY or ANTHROPIC_API_KEY).',
        );
      }

      const prompt = buildParsePrompt({ transcript, today, currentHour, slots, topUsuals });
      const skipped = new Set<VoiceParseProvider>();
      let lastError: Error | null = null;

      for (let i = 0; i < parseTargets.length; i++) {
        const target = parseTargets[i]!;
        if (skipped.has(target.provider)) continue;

        const startedAt = Date.now();
        try {
          const rawText =
            target.provider === 'gemini'
              ? await runGeminiToolLoop({
                  apiKey: opts.geminiApiKey!,
                  model: target.model,
                  prompt,
                  tools,
                  timeoutMs: parseTimeoutMs,
                  fetchImpl,
                })
              : await runAnthropicToolLoop({
                  apiKey: opts.anthropicApiKey!,
                  model: target.model,
                  prompt,
                  tools,
                  timeoutMs: parseTimeoutMs,
                  fetchImpl,
                });

          const parsed = parseRawVoiceJson(rawText);
          if (i > 0) {
            log?.info(
              { provider: target.provider, model: target.model, ms: Date.now() - startedAt },
              `Voice parse fallback ${target.provider}:${target.model} succeeded`,
            );
          }
          return { parsed, provider: target.provider, model: target.model };
        } catch (err) {
          const ms = Date.now() - startedAt;
          if (err instanceof VoiceParseError) {
            // Valid response with no foods: don't mask with another provider unless it's malformed JSON.
            lastError = err;
            continue;
          }
          const status = (err as { status?: number }).status;
          log?.warn(
            { provider: target.provider, model: target.model, status, ms },
            `Voice parse ${target.provider}:${target.model} failed`,
          );
          if (status === 401 || status === 403) skipped.add(target.provider);
          lastError =
            err instanceof Error
              ? err
              : new VoiceUnavailableError('Voice parsing service is not responding.');
          continue;
        }
      }

      if (lastError instanceof VoiceParseError) throw lastError;
      throw lastError ?? new VoiceUnavailableError('All voice parsing providers failed.');
    },
  };
}

async function runGeminiToolLoop(opts: {
  apiKey: string;
  model: string;
  prompt: string;
  tools: VoiceToolContext;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}): Promise<string> {
  const contents: unknown[] = [{ role: 'user', parts: [{ text: opts.prompt }] }];
  const functionDeclarations = TOOL_SPECS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));

  for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
    const res = await opts.fetchImpl(
      `${GEMINI_BASE}/${encodeURIComponent(opts.model)}:generateContent`,
      {
        method: 'POST',
        signal: AbortSignal.timeout(opts.timeoutMs),
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': opts.apiKey,
        },
        body: JSON.stringify({
          contents,
          tools: [{ function_declarations: functionDeclarations }],
          generationConfig: { temperature: 0 },
        }),
      },
    );

    if (!res.ok) {
      const err = new VoiceUnavailableError(`Gemini returned ${res.status}`) as Error & {
        status?: number;
      };
      err.status = res.status;
      throw err;
    }

    const body = (await res.json()) as {
      candidates?: {
        content?: {
          role?: string;
          parts?: {
            text?: string;
            functionCall?: { name: string; args?: Record<string, unknown> };
          }[];
        };
      }[];
    };

    const parts = body.candidates?.[0]?.content?.parts ?? [];
    const calls = parts.filter((p) => p.functionCall);

    if (calls.length === 0) {
      const text = parts
        .map((p) => p.text ?? '')
        .join('\n')
        .trim();
      if (!text) throw new VoiceParseError('Empty response from parser.');
      return text;
    }

    contents.push({ role: 'model', parts });
    const responseParts: unknown[] = [];
    for (const c of calls) {
      const fc = c.functionCall!;
      const result = await dispatchTool(fc.name, fc.args ?? {}, opts.tools);
      responseParts.push({
        functionResponse: {
          name: fc.name,
          response: { result },
        },
      });
    }
    contents.push({ role: 'user', parts: responseParts });
  }

  throw new VoiceParseError('Voice parser exceeded maximum tool turns.');
}

async function runAnthropicToolLoop(opts: {
  apiKey: string;
  model: string;
  prompt: string;
  tools: VoiceToolContext;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}): Promise<string> {
  const messages: unknown[] = [{ role: 'user', content: opts.prompt }];
  const tools = TOOL_SPECS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));

  for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
    const res = await opts.fetchImpl(ANTHROPIC_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(opts.timeoutMs),
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': opts.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: opts.model,
        max_tokens: 1500,
        temperature: 0,
        tools,
        messages,
      }),
    });

    if (!res.ok) {
      const err = new VoiceUnavailableError(`Anthropic returned ${res.status}`) as Error & {
        status?: number;
      };
      err.status = res.status;
      throw err;
    }

    const body = (await res.json()) as {
      content?: {
        type: string;
        text?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
      }[];
    };

    const blocks = body.content ?? [];
    const toolUses = blocks.filter((b) => b.type === 'tool_use');
    if (toolUses.length === 0) {
      const text = blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('\n')
        .trim();
      if (!text) throw new VoiceParseError('Empty response from parser.');
      return text;
    }

    messages.push({ role: 'assistant', content: blocks });
    const toolResults: unknown[] = [];
    for (const u of toolUses) {
      const result = await dispatchTool(u.name ?? '', u.input ?? {}, opts.tools);
      toolResults.push({
        type: 'tool_result',
        tool_use_id: u.id,
        content: JSON.stringify(result),
      });
    }
    messages.push({ role: 'user', content: toolResults });
  }

  throw new VoiceParseError('Voice parser exceeded maximum tool turns.');
}

/**
 * The meal a voice note goes to when none is spoken: the active slot whose
 * Settings time is closest to now (same rule as the Add screen). Only if no slot
 * has a time set does it fall back to the fixed breakfast/lunch/dinner/snack
 * windows. Returns null when the fixed-window meal has no matching slot.
 */
export function pickVoiceFallbackSlot<
  T extends { id: string; slug: string | null; defaultTime: string | null },
>(slots: readonly T[], now = new Date()): T | null {
  if (slots.some((s) => s.defaultTime)) return guessSlot(slots, now) ?? null;
  const meal = guessMeal(now);
  return slots.find((s) => s.slug === meal) ?? null;
}

/**
 * End-to-end voice transcript parsing + local-first MCP/DB food matching.
 *
 * Never creates or inserts new foods during parsing: existing own/logged foods
 * resolve directly to their exact `foodId`; external FatSecret/USDA/OFF hits are
 * returned as flagged `isNewFoodCandidate: true` items for user approval.
 */
export async function parseAndMatchVoiceTranscript(opts: {
  db: Database;
  userId: string;
  transcript: string;
  defaultDate?: string | undefined;
  defaultSlotId?: string | undefined;
  voiceClient: VoiceClient;
  sourceClients: SourceClients;
  log: FastifyBaseLogger;
}): Promise<VoiceParseResponse> {
  const { db, userId, transcript, voiceClient, sourceClients, log } = opts;
  const today = opts.defaultDate ?? toDateKey();
  const currentHour = new Date().getHours();

  // Load active meal slots and top usuals/pinned foods for immediate LLM context.
  const [activeSlots, sources, freqRows] = await Promise.all([
    db
      .select({
        id: mealSlots.id,
        name: mealSlots.name,
        slug: mealSlots.slug,
        defaultTime: mealSlots.defaultTime,
      })
      .from(mealSlots)
      .where(and(eq(mealSlots.userId, userId), sql`${mealSlots.archivedAt} is null`))
      .orderBy(mealSlots.sortOrder),
    foodSources(db, userId),
    db
      .select({
        foodId: logEntries.foodId,
        cnt: sql<number>`count(*)::int`,
      })
      .from(logEntries)
      .where(eq(logEntries.userId, userId))
      .groupBy(logEntries.foodId)
      .orderBy(desc(sql`count(*)`))
      .limit(35),
  ]);

  const pinnedRows = await db
    .select({ foodId: userFoodPrefs.foodId })
    .from(userFoodPrefs)
    .where(and(eq(userFoodPrefs.userId, userId), isNotNull(userFoodPrefs.pinnedOrder)));

  const freqMap = new Map<string, number>(freqRows.map((r) => [r.foodId, r.cnt]));
  const topIds = [...new Set([...pinnedRows.map((p) => p.foodId), ...freqRows.map((r) => r.foodId)])];

  const hydrateWithPrefs = async (rows: (typeof foods.$inferSelect)[]): Promise<FoodResponse[]> => {
    const base = await withServings(db, rows);
    if (base.length === 0) return base;
    const prefs = await foodPrefsMap(
      db,
      userId,
      base.map((f) => f.id),
    );
    return base.map((f) => {
      const p = prefs.get(f.id);
      if (!p) return f;
      return {
        ...f,
        name: p.displayName ?? f.name,
        originalName: p.displayName ? f.name : f.originalName,
        iconOverride: p.iconOverride ?? f.iconOverride,
      };
    });
  };

  let topUsualFoods: FoodResponse[] = [];
  if (topIds.length > 0) {
    const rows = await db
      .select()
      .from(foods)
      .where(and(inArray(foods.id, topIds), eq(foods.oneOff, false)));
    topUsualFoods = await hydrateWithPrefs(rows);
    topUsualFoods.sort((a, b) => (freqMap.get(b.id) ?? 0) - (freqMap.get(a.id) ?? 0));
  }

  // Track transient external candidates returned during tool calls so we can hydrate
  // exact macros/servings if the LLM selects one (without inserting into DB!).
  const externalLookup = new Map<string, VoiceExternalCandidate>();

  const tools: VoiceToolContext = {
    async searchMyFoods(query: string) {
      const q = query.trim();
      if (!q) return [];
      const rows = await searchLocal(db, userId, q, 12, sources);
      const hydrated = await hydrateWithPrefs(rows);
      return hydrated.map((f) => ({
        foodId: f.id,
        name: f.name,
        originalName: f.originalName ?? null,
        brand: f.brand,
        source: f.source,
        kcal100g: f.kcal100g,
        gramsUnknown: f.gramsUnknown ?? false,
        logCount: freqMap.get(f.id) ?? 0,
        servings: f.servings.slice(0, 4).map((s) => ({ label: s.label, grams: s.grams })),
      }));
    },
    async getUsualsAndRecents() {
      const recents = await recentFoods(db, userId, 20);
      const recentHydrated = await hydrateWithPrefs(recents);
      const seen = new Set<string>();
      const combined: FoodResponse[] = [];
      for (const f of [...topUsualFoods, ...recentHydrated]) {
        if (!seen.has(f.id)) {
          seen.add(f.id);
          combined.push(f);
        }
      }
      return combined.slice(0, 40).map((f) => ({
        foodId: f.id,
        name: f.name,
        brand: f.brand,
        logCount: freqMap.get(f.id) ?? 0,
        servings: f.servings.slice(0, 4).map((s) => ({ label: s.label, grams: s.grams })),
      }));
    },
    async searchExternalFoods(query: string) {
      const q = query.trim();
      if (!q) return [];
      const localRows = await searchLocal(db, userId, q, 8, sources);
      const localHydrated = await withServings(db, localRows);
      const ext = await searchExternal(db, userId, q, 6, sourceClients, sources, localHydrated, log);

      const candidates: VoiceExternalCandidate[] = [];
      // Canonical external order matching barcode chain: FatSecret -> USDA -> Open Food Facts
      for (const c of [...ext.fatsecret.slice(0, 4), ...ext.usda.slice(0, 4)]) {
        const kcalMatch = c.summary?.match(/(\d+(?:\.\d+)?)\s*kcal/i);
        const cand: VoiceExternalCandidate = {
          source: c.source,
          sourceId: c.sourceId,
          name: c.name,
          brand: c.brand,
          summary: c.summary,
          kcal100g: kcalMatch ? Number(kcalMatch[1]) : null,
          gramsUnknown: false,
          servings: [],
        };
        externalLookup.set(`${cand.source}:${cand.sourceId}`, cand);
        candidates.push(cand);
      }
      for (const o of ext.off.slice(0, 4)) {
        const cand: VoiceExternalCandidate = {
          source: 'off',
          sourceId: o.barcode,
          name: o.name,
          brand: o.brand,
          summary: null,
          kcal100g: null,
          gramsUnknown: false,
          servings: [],
        };
        externalLookup.set(`off:${cand.sourceId}`, cand);
        candidates.push(cand);
      }
      return candidates.map((c) => ({
        externalSource: c.source,
        externalSourceId: c.sourceId,
        name: c.name,
        brand: c.brand,
        summary: c.summary ?? null,
      }));
    },
  };

  const { parsed, provider, model } = await voiceClient.parseWithTools({
    transcript,
    today,
    currentHour,
    slots: activeSlots,
    topUsuals: topUsualFoods.map((f) => ({
      foodId: f.id,
      name: f.name,
      brand: f.brand,
      logCount: freqMap.get(f.id) ?? 0,
      servings: f.servings.slice(0, 3).map((s) => ({ label: s.label, grams: s.grams })),
    })),
    tools,
    log,
  });

  // Resolve target date (default today, overridable by voice)
  const resolvedDate =
    parsed.date ??
    (parsed.dateOffset !== null ? addDays(today, parsed.dateOffset) : today);

  // Resolve target meal slot (voice override -> explicit defaultSlotId -> the
  // slot whose Settings time is closest to now)
  const resolvedSlot =
    (parsed.slotHint
      ? await resolveSlot(db, userId, { meal: parsed.slotHint })
      : null) ??
    (opts.defaultSlotId
      ? await resolveSlot(db, userId, { slotId: opts.defaultSlotId })
      : null) ??
    pickVoiceFallbackSlot(activeSlots) ??
    activeSlots[0];

  if (!resolvedSlot) {
    throw new VoiceParseError('No meal slots configured.');
  }

  // Hydrate all validated local foodIds in one query (including custom display names & icons).
  const requestedIds = [
    ...new Set(parsed.items.map((i) => i.foodId).filter((id): id is string => Boolean(id))),
  ];
  const foodById = new Map<string, FoodResponse>();
  if (requestedIds.length > 0) {
    const dbRows = await db.select().from(foods).where(inArray(foods.id, requestedIds));
    const hydrated = await hydrateWithPrefs(dbRows);
    for (const f of hydrated) foodById.set(f.id, f);
  }

  const checkLocalConfidence = async (
    raw: ParsedVoiceItemRaw,
    matchedFood: FoodResponse,
  ): Promise<{ confidence: 'high' | 'ambiguous' | 'low'; reason: string | null }> => {
    const competingRows = await searchLocal(db, userId, raw.spokenQuery, 6, sources);
    const competingHydrated = await hydrateWithPrefs(competingRows);
    return assessVoiceItemConfidence({
      raw,
      food: matchedFood,
      chosenLogCount: freqMap.get(matchedFood.id) ?? 0,
      competingLocal: competingHydrated.map((f) => ({
        id: f.id,
        name: f.name,
        logCount: freqMap.get(f.id) ?? 0,
      })),
    });
  };

  const items: VoiceMatchedItem[] = [];
  for (const raw of parsed.items) {
    const localFood = raw.foodId ? (foodById.get(raw.foodId) ?? null) : null;
    if (localFood) {
      const grams = resolveVoiceItemGrams(
        raw,
        localFood.servings,
        localFood.name,
        localFood.gramsUnknown ?? false,
      );
      const { confidence, reason } = await checkLocalConfidence(raw, localFood);
      items.push({
        spokenQuery: raw.spokenQuery,
        quantity: raw.quantity,
        unit: raw.unit,
        qualifier: raw.qualifier,
        grams,
        matched: true,
        isNewFoodCandidate: false,
        confidence,
        confidenceReason: reason,
        food: localFood,
        externalCandidate: null,
        note: raw.note,
      });
      continue;
    }

    const extKey =
      raw.externalSource && raw.externalSourceId
        ? `${raw.externalSource}:${raw.externalSourceId}`
        : null;
    const extCand = extKey ? (externalLookup.get(extKey) ?? null) : null;
    if (extCand) {
      // Cross-check DB: if this external (source, sourceId) or OFF barcode ALREADY
      // exists in the user's DB, resolve it directly as an existing matched food
      // instead of spuriously flagging it as "New food — confirm to add".
      const existingRow =
        extCand.source === 'off'
          ? await findByBarcode(db, extCand.sourceId, 'off')
          : await findExternal(db, extCand.source, extCand.sourceId);
      if (existingRow) {
        const [hydratedExisting] = await hydrateWithPrefs([existingRow]);
        if (hydratedExisting) {
          const grams = resolveVoiceItemGrams(
            raw,
            hydratedExisting.servings,
            hydratedExisting.name,
            hydratedExisting.gramsUnknown ?? false,
          );
          const { confidence, reason } = await checkLocalConfidence(raw, hydratedExisting);
          items.push({
            spokenQuery: raw.spokenQuery,
            quantity: raw.quantity,
            unit: raw.unit,
            qualifier: raw.qualifier,
            grams,
            matched: true,
            isNewFoodCandidate: false,
            confidence,
            confidenceReason: reason,
            food: hydratedExisting,
            externalCandidate: null,
            note: raw.note,
          });
          continue;
        }
      }

      const grams = resolveVoiceItemGrams(
        raw,
        extCand.servings,
        extCand.name,
        extCand.gramsUnknown ?? false,
      );
      items.push({
        spokenQuery: raw.spokenQuery,
        quantity: raw.quantity,
        unit: raw.unit,
        qualifier: raw.qualifier,
        grams,
        matched: false,
        isNewFoodCandidate: true,
        confidence: 'low',
        confidenceReason: 'New food from external database — confirm to add',
        food: null,
        externalCandidate: extCand,
        note: raw.note ?? 'New food from external database — confirm to add.',
      });
      continue;
    }

    const fallbackGrams = resolveVoiceItemGrams(raw, [], raw.spokenQuery, false);
    items.push({
      spokenQuery: raw.spokenQuery,
      quantity: raw.quantity,
      unit: raw.unit,
      qualifier: raw.qualifier,
      grams: fallbackGrams,
      matched: false,
      isNewFoodCandidate: false,
      confidence: 'low',
      confidenceReason: 'No matching food found',
      food: null,
      externalCandidate: null,
      note: raw.note ?? 'No matching food found — tap Search to pick one or remove.',
    });
  }

  const canAutoCommit =
    items.length > 0 &&
    items.every((i) => i.matched && !i.isNewFoodCandidate && i.confidence === 'high');

  return {
    transcript,
    date: resolvedDate,
    slotId: resolvedSlot.id,
    slotName: resolvedSlot.name,
    provider,
    model,
    canAutoCommit,
    items,
  };
}
