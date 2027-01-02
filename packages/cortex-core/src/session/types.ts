/**
 * The session continuity profile's data model: summaries, scopes, windows and skill provenance.
 *
 * ## Naming against the layered-memory summary
 *
 * `cortex-memory` already owns a layered-memory `SessionSummary` (`layers.ts`, an L2 derived record
 * with a producer tag). That type is untouched and keeps its export in the memory barrel. This
 * profile's summary is a different value — a recomputable digest over a session's turns, with the
 * open loops and skills it references — and it lives here because the reasoning is pure and the
 * store adapters in `cortex-memory` import it under a local alias.
 */

/** What a retrieval is allowed to look at. */
export type SessionScope = 'session' | 'cross-session' | 'all';

/** Every scope, closed. */
export const SESSION_SCOPES: readonly SessionScope[] = Object.freeze([
  'session',
  'cross-session',
  'all',
]);

/** The schema tag of a stored session summary. */
export const SESSION_SUMMARY_SCHEMA = 'cortex.session.summary/1' as const;
/** The schema tag of a skill provenance record. */
export const SKILL_PROVENANCE_SCHEMA = 'cortex.skill.provenance/1' as const;

/** The kinds of artifact that write skill provenance. */
export type SkillProvenanceKind = 'resource2skill' | 'skill2skills' | 'skillopt';

/** Every provenance kind, closed. */
export const SKILL_PROVENANCE_KINDS: readonly SkillProvenanceKind[] = Object.freeze([
  'resource2skill',
  'skill2skills',
  'skillopt',
]);

/**
 * A session's recomputable summary. `digest` covers the turn set and the character budget only:
 * two summaries with the same turns produce the same digest, which is what makes a summary
 * recomputable rather than trusted.
 */
export interface SessionSummary {
  readonly sessionId: string;
  readonly owner?: string;
  /** Number of turns the summary was computed from. */
  readonly turns: number;
  /** The greatest ordinal among those turns (0 for an empty session). */
  readonly lastOrdinal: number;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly digest: string;
  /** The extractive text, at most the requested character budget. */
  readonly text: string;
  readonly openLoopIds: readonly string[];
  readonly skillIds: readonly string[];
}

/** The same-session multi-turn window: the ordinals it keeps recent and the earlier summary. */
export interface SessionWindow {
  readonly sessionId: string;
  readonly recentOrdinals: readonly number[];
  readonly earlierSummary?: SessionSummary;
}

/** What a skill artifact carries into memory: where it came from and which sessions produced it. */
export interface SkillProvenance {
  readonly artifactId: string;
  readonly kind: SkillProvenanceKind;
  readonly sessionIds: readonly string[];
  readonly skillId?: string;
  readonly digest: string;
  /** An opaque 64-character lowercase hex key computed by the host; never parsed here. */
  readonly environmentKey?: string;
}

/** The environment key's shape: 64 lowercase hex characters. */
export const ENVIRONMENT_KEY_PATTERN = '^[0-9a-f]{64}$';

/** Whether a string has the shape of a valid environment key. */
export function isEnvironmentKey(value: string): boolean {
  if (value.length !== 64) return false;
  for (const ch of value) {
    const code = ch.codePointAt(0) as number;
    const digit = code >= 48 && code <= 57;
    const lower = code >= 97 && code <= 102;
    if (!digit && !lower) return false;
  }
  return true;
}

const CREDENTIAL_PREFIXES: readonly string[] = Object.freeze([
  'ghp_',
  'gho_',
  'ghu_',
  'ghs_',
  'ghr_',
  'github_pat_',
  'sk-',
  'pk_',
  'akia',
  'aiza',
  'xoxb-',
  'xoxp-',
  'xoxa-',
  'xoxr-',
  'xoxs-',
]);

/**
 * Whether a string looks like a credential or key rather than an identifier. Session ids become
 * storage keys and mirror synchronisation keys, so an address or a token pasted into one would be
 * persisted and replicated; the shapes checked here are the common key prefixes, bearer headers,
 * PEM headers, JWT triples and 40/64-character hex keys.
 */
function looksLikeCredential(value: string): boolean {
  const lower = value.toLowerCase();
  for (const prefix of CREDENTIAL_PREFIXES) {
    if (lower.startsWith(prefix)) return true;
  }
  if (lower.startsWith('bearer ') || lower.includes('-----begin ')) return true;
  if (value.startsWith('eyJ') && value.split('.').length === 3) return true;
  return /^[0-9a-f]{40}$/i.test(value) || /^[0-9a-f]{64}$/i.test(value);
}

/**
 * Normalise a session id and refuse shapes that would put an address or a secret into a key.
 * Trims surrounding whitespace, rejects a blank id, an email-shaped id and a credential-shaped
 * id; callers store the returned value so the same id always maps to the same key.
 */
export function normalizeSessionId(sessionId: string): string {
  const trimmed = sessionId.trim();
  if (trimmed === '') throw new SessionScopeError('session id must not be blank');
  const at = trimmed.indexOf('@');
  if (at > 0 && at === trimmed.lastIndexOf('@') && trimmed.slice(at + 1).includes('.')) {
    throw new SessionScopeError('session id must not look like an email address');
  }
  if (looksLikeCredential(trimmed)) {
    throw new SessionScopeError('session id must not look like a credential or key');
  }
  return trimmed;
}

/** Whether a runtime value is one of the three closed scopes. */
export function isSessionScope(value: unknown): value is SessionScope {
  return value === 'session' || value === 'cross-session' || value === 'all';
}

/**
 * Raised when a scope cannot be honoured as asked: an unknown scope name, or a summary or window
 * requested with an invalid argument. Degradation (missing owner or device) is a value, not an
 * error; only a malformed scope throws this.
 */
export class SessionScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionScopeError';
  }
}
