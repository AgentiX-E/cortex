/**
 * The proactive switch and the overlap gate: pure functions, no environment access.
 *
 * ## Why the environment arrives as a value
 *
 * `cortex-core` is zero-I/O: it may not read `process.env`. The host passes its environment record
 * in, and this module applies the repository's boolean spelling rule to the entry. The precedence
 * is fixed — programmatic boolean, then `{ enabled }`, then the environment variable, then off —
 * so a deployment can force a profile on or off without editing a caller, and an unknown spelling
 * is a named configuration error rather than a silent default.
 */

import type { ProactiveSwitch, ProactiveSwitchInput } from './types.js';

/** Raised when a profile switch is given a value that is neither a boolean nor a known spelling. */
export class ProactiveConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProactiveConfigError';
  }
}

/** The environment variable that carries the proactive profile switch. */
export const PROACTIVE_ENV = 'CORTEX_PROACTIVE';
/** The environment variable that carries the session continuity switch. */
export const SESSION_ENV = 'CORTEX_SESSION';

/** The overlap threshold below which a single observation is treated as unrelated. */
export const DEFAULT_OVERLAP_THRESHOLD = 0.4;

const TRUE_SPELLINGS: ReadonlySet<string> = new Set(['1', 'true', 'yes', 'on']);
const FALSE_SPELLINGS: ReadonlySet<string> = new Set(['0', 'false', 'no', 'off']);

/**
 * Resolve a profile switch with four-level priority: boolean input, `{ enabled }` object,
 * environment value, default off. `name` lets the same function serve `CORTEX_SESSION`.
 */
export function resolveProactiveSwitch(
  input: ProactiveSwitchInput | undefined,
  env: Readonly<Record<string, string | undefined>>,
  name: string = PROACTIVE_ENV,
): ProactiveSwitch {
  if (typeof input === 'boolean') return { enabled: input };

  if (input !== undefined) {
    if (
      typeof input === 'object' &&
      input !== null &&
      typeof (input as { enabled?: unknown }).enabled === 'boolean'
    ) {
      return { enabled: (input as { enabled: boolean }).enabled };
    }
    throw new ProactiveConfigError(
      `invalid ${name} switch: expected a boolean or { enabled: boolean }`,
    );
  }

  const raw = env[name];
  if (raw === undefined) return { enabled: false };
  const spelled = raw.trim().toLowerCase();
  if (spelled === '') return { enabled: false };
  if (TRUE_SPELLINGS.has(spelled)) return { enabled: true };
  if (FALSE_SPELLINGS.has(spelled)) return { enabled: false };
  throw new ProactiveConfigError(
    `invalid ${name} value "${raw}": expected one of 1/true/yes/on or 0/false/no/off`,
  );
}

/**
 * Words the overlap score ignores: English function words and the most common Chinese particles.
 * A target made only of these has no informative words and scores zero rather than one.
 */
const STOPWORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'if',
  'then',
  'else',
  'of',
  'to',
  'in',
  'on',
  'at',
  'for',
  'with',
  'by',
  'from',
  'as',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'it',
  'this',
  'that',
  'these',
  'those',
  'i',
  'you',
  'we',
  'they',
  'he',
  'she',
  'my',
  'your',
  'our',
  'their',
  'do',
  'does',
  'did',
  'not',
  'no',
  'so',
  'than',
  'too',
  'very',
  'can',
  'will',
  'would',
  'should',
  'could',
  'about',
  'into',
  'over',
  'after',
  'before',
  'up',
  'down',
  'out',
  'again',
  '的',
  '了',
  '和',
  '与',
  '在',
  '是',
  '我',
  '你',
  '他',
  '她',
  '它',
  '们',
  '这',
  '那',
  '个',
  '把',
  '被',
  '要',
]);

function normalizeWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function informativeWords(text: string): string[] {
  const normalized = normalizeWords(text);
  if (normalized === '') return [];
  const words: string[] = [];
  for (const part of normalized.split(' ')) {
    if (STOPWORDS.has(part)) continue;
    if (!words.includes(part)) words.push(part);
  }
  return words;
}

function hasNonAscii(word: string): boolean {
  for (const ch of word) {
    if ((ch.codePointAt(0) as number) > 0x7f) return true;
  }
  return false;
}

function overlapScore(observationText: string, targets: readonly string[]): number {
  const words: string[] = [];
  for (const target of targets) {
    for (const word of informativeWords(target)) {
      if (!words.includes(word)) words.push(word);
    }
  }
  if (words.length === 0) return 0;

  const normalizedObservation = normalizeWords(observationText);
  if (normalizedObservation === '') return 0;
  const observed = new Set(informativeWords(observationText));
  const padded = ` ${normalizedObservation} `;

  let hits = 0;
  for (const word of words) {
    // A Latin word matches as a whole word; a token that contains non-ASCII characters also
    // matches as a substring because CJK text has no whitespace word boundaries to split on.
    if (observed.has(word) || (hasNonAscii(word) && padded.includes(word))) hits += 1;
  }
  return hits / words.length;
}

/** The fraction of a target's informative words the observation covers, in `[0, 1]`. */
export function scoreOverlap(observationText: string, targets: readonly string[]): number {
  return overlapScore(observationText, targets);
}

/** Whether an observation overlaps an intention's words at or above `threshold`. */
export function proactiveOverlap(
  observationText: string,
  intentionText: string,
  threshold: number = DEFAULT_OVERLAP_THRESHOLD,
): boolean {
  return overlapScore(observationText, [intentionText]) >= threshold;
}
