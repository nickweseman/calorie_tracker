/**
 * Where a write came from (SPEC -> "Every write records its origin").
 * Stored on log entries, foods, goals and weights.
 */

export const ORIGINS = [
  'web',
  'claude',
  'gemini',
  'muse',
  'api',
  'scale',
  'apple_health',
  'vesync',
  'default_freeze',
] as const;
export type Origin = (typeof ORIGINS)[number];

/**
 * The origin of an MCP or API write, from the name the client gave itself:
 * an OAuth client's registered client_name, or an API token's name. Matched
 * case-insensitively on what the name contains; anything unrecognised (or no
 * name at all) is 'api'.
 */
export function originFromClientName(name: string | null | undefined): Origin {
  const n = (name ?? '').toLowerCase();
  if (n.includes('claude')) return 'claude';
  if (n.includes('gemini')) return 'gemini';
  if (n.includes('muse') || n.includes('meta')) return 'muse';
  if (n.includes('health') || n.includes('shortcut')) return 'apple_health';
  return 'api';
}

const LABELS: Record<Origin, string> = {
  web: 'the app',
  claude: 'Claude',
  gemini: 'Gemini',
  muse: 'Meta Muse',
  api: 'the API',
  scale: 'the scale',
  apple_health: 'Apple Health',
  vesync: 'VeSync',
  default_freeze: 'Frozen default',
};

/** "Claude", "Meta Muse", "the API": for "Logged via ...". */
export const originLabel = (origin: Origin): string => LABELS[origin];
