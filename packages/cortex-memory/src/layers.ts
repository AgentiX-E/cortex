/**
 * The L2 record contract, and the first producer that costs nothing to run.
 *
 * ## Why this file exists before a paid L2 dispatch exists
 *
 * `DESIGN-LAYERED-MEMORY.md` §7 prices a session summary three ways: a blanket pass over every
 * session at ingest (about 349 CNY at Zhipu `glm-4.6` rates, 150.8 CNY at DeepSeek `deepseek-chat`
 * rates, paid before any question is read), a lazy pass over only the sessions a retrieval touches
 * (about 3.16 CNY per touched session at DeepSeek rates, 500 questions), and an extractive summary
 * that makes no model call. The design refuses the first shape and has no measurement for the
 * second, so the only producer that can be built now is the third. Building it is not a placeholder:
 * it fixes the record shape every later producer has to return, and it gives a paired baseline a
 * model producer can be compared against.
 *
 * ## What a record is, and what it refuses
 *
 * A derived record is a projection with provenance, never an independent store of truth. It carries
 * the ids of the L0 turns it was derived from, and a record whose provenance is empty -- or which
 * cites a turn the caller never supplied -- is refused at construction. The refusals are values
 * (`LayerFailure` with a `kind`), not message strings, so a caller switches on the kind the way it
 * switches on a retrieval refusal.
 *
 * ## Why the memo is single-flight and why a failure is not memoised
 *
 * `(sessionId, promptVersion)` is the key the design states: two prompts cannot share an entry. A
 * question that reaches a session already in flight joins the in-flight call rather than paying for
 * a second one -- that is the whole saving of lazy production, and a plain `Map<string, value>` would
 * lose it on the first concurrent pair. A failed call is removed from the map so a later question
 * can try the same session again: a failure is not a summary.
 *
 * ## What this module deliberately does not do
 *
 * It does not wire a layer into the prompt, does not partition it, and does not register an erasure
 * surface. Those are the rest of T2, and `DESIGN-LAYERED-MEMORY.md` §6 says a layer that cannot
 * show erasure and isolation is not wired into the prompt. Until then this producer is reachable as
 * a value a caller can inspect, with `erase(sessionId)` as the only forgetting hook it owns.
 */
import { createTokenizer, type Tokenizer } from '@agentix-e/cortex-core';
import { assertIsolation, type IsolationContext } from '@agentix-e/cortex-core/isolation';
import { digestOfText } from './envelope.js';
import type { LayerTrace } from './layer-trace.js';

/** The layers a prompt may draw on; L0 is the admitted turn stream itself. */
export type MemoryLayer = 'l0' | 'l1' | 'l2' | 'l3';

/** A layer that is derived from L0 rather than being the L0 stream. */
export type DerivedLayer = Exclude<MemoryLayer, 'l0'>;

/**
 * One derived record. `key` is the record's identity inside its layer, and `sourceTurnIds` is the
 * non-empty set of L0 turns it was computed from.
 */
export interface DerivedRecord {
  readonly layer: DerivedLayer;
  /** Stable key within the layer: a session id for L2, a profile slot for L3. */
  readonly key: string;
  readonly text: string;
  /** L0 turns this was derived from. Empty is refused. */
  readonly sourceTurnIds: readonly string[];
  /** Part of the memo key and reported on the artifact; `null` when no prompt produced it. */
  readonly promptVersion: string | null;
  /**
   * FNV-1a over the producer's prompt, so an artifact can tell two producer prompts apart without
   * keeping a body snapshot (`DESIGN-ERASURE-PROVENANCE.md` §2). Never the text itself.
   */
  readonly promptDigest: string;
  /** The write scope every reading of this record must filter on (`DESIGN-TENANCY-ISOLATION.md`). */
  readonly isolation: IsolationContext;
  readonly tokenizerId: string;
  readonly tokenizerVersion: string;
}

/** One session summary, the only L2 record kind. `key` is the session id. */
export interface SessionSummary extends DerivedRecord {
  readonly layer: 'l2';
  /** Which producer wrote the text, so a paired reading cannot mix the two by accident. */
  readonly producer: 'extractive' | 'model';
}

/** One L0 turn as the summary producer reads it. */
export type SessionTurn = {
  readonly id: string;
  readonly content: string;
};

/** The kinds a layer failure can take. A caller switches on this, never on a message. */
export type LayerErrorKind = 'timeout' | 'budget' | 'provider' | 'refused';

/** The structured refusal shape `DESIGN-LAYERED-MEMORY.md` §3 fixes. */
export interface LayerError {
  readonly kind: LayerErrorKind;
  readonly layer: MemoryLayer;
  readonly retryable: boolean;
  readonly detail: string;
}

/**
 * A thrown `LayerError`.
 *
 * The summary method returns a promise, so a refusal has to travel as a rejection; carrying the
 * four fields on the error keeps the structured shape available to the `catch` without a second
 * union around every result.
 */
export class LayerFailure extends Error implements LayerError {
  readonly kind: LayerErrorKind;
  readonly layer: MemoryLayer;
  readonly retryable: boolean;
  readonly detail: string;

  constructor(error: LayerError) {
    super(`${error.layer} layer ${error.kind}: ${error.detail}`);
    this.name = 'LayerFailure';
    this.kind = error.kind;
    this.layer = error.layer;
    this.retryable = error.retryable;
    this.detail = error.detail;
  }
}

function refused(detail: string): LayerFailure {
  return new LayerFailure({ kind: 'refused', layer: 'l2', retryable: false, detail });
}

function requireNonBlank(value: string, name: string, ErrorType: ErrorConstructor = Error): string {
  if (value.trim() === '') throw new ErrorType(`${name} must not be blank`);
  return value;
}

/** The version a default extractive record reports; changing the selection rule bumps it. */
export const EXTRACTIVE_PROMPT_VERSION = 'extractive-v1';

/**
 * The rule the extractive producer applies, hashed into `promptDigest`. It is a descriptor of the
 * selection rule rather than a model prompt, and it changes only when the rule changes.
 */
const EXTRACTIVE_PROMPT_RULE = 'extractive-v1:turn-order-until-char-ceiling';

/** What the extractive producer needs: the session, its turns, and a declared character ceiling. */
export type ExtractiveSummaryInput = {
  readonly sessionId: string;
  /** A full write scope; a record without one cannot pass `assertIsolation`. */
  readonly isolation: IsolationContext;
  readonly turns: readonly SessionTurn[];
  /** The most characters the summary may print. Required: the product has no default budget. */
  readonly chars: number;
  readonly promptVersion?: string;
  /** Defaults to the package tokenizer; injected so a test can pin the identity it asserts on. */
  readonly tokenizer?: Tokenizer;
};

/**
 * Summarise a session without a model call: first turns in order until the character ceiling is met.
 *
 * Deterministic by construction -- same turns, same ceiling, same bytes -- so it is a baseline a
 * model summary can be paired against, and a fallback a model producer can degrade to. The first
 * turn that does not fit ends the summary rather than being skipped, because a summary that skips
 * its middle and keeps the end claims a continuity the session did not have.
 *
 * When no non-blank turn fits whole, the first one is clipped to the ceiling, so `text` is never
 * empty for a session that has any text at all.
 */
export function extractiveSessionSummary(input: ExtractiveSummaryInput): SessionSummary {
  const sessionId = requireNonBlank(input.sessionId, 'sessionId');
  const isolation = assertIsolation(input.isolation);
  if (input.turns.length === 0) throw new Error('a session summary needs at least one turn');
  if (!Number.isInteger(input.chars) || input.chars <= 0) {
    throw new Error('chars must be a positive integer');
  }

  const rows: { id: string; text: string }[] = [];
  for (const turn of input.turns) {
    const id = requireNonBlank(turn.id, 'turn id');
    const text = turn.content.replace(/\s+/g, ' ').trim();
    if (text !== '') rows.push({ id, text });
  }
  if (rows.length === 0) throw new Error('a session summary needs at least one non-blank turn');

  const lines: string[] = [];
  const sourceTurnIds: string[] = [];
  let used = 0;
  for (const row of rows) {
    const extra = (lines.length === 0 ? 0 : 1) + row.text.length;
    if (used + extra > input.chars) break;
    lines.push(row.text);
    sourceTurnIds.push(row.id);
    used += extra;
  }
  if (lines.length === 0) {
    const first = rows[0]!;
    lines.push(first.text.slice(0, input.chars));
    sourceTurnIds.push(first.id);
  }

  const tokenizer = input.tokenizer ?? createTokenizer();
  return Object.freeze({
    layer: 'l2',
    key: sessionId,
    text: lines.join('\n'),
    sourceTurnIds: Object.freeze(sourceTurnIds),
    promptVersion: input.promptVersion ?? EXTRACTIVE_PROMPT_VERSION,
    promptDigest: digestOfText(EXTRACTIVE_PROMPT_RULE),
    isolation,
    tokenizerId: tokenizer.id,
    tokenizerVersion: tokenizer.version,
    producer: 'extractive',
  });
}

/** Options for the lazy, memoised producer. */
export type LazySummaryOptions = {
  /**
   * The producer. It receives the request and an abort signal built from the deadline and the
   * caller's own signal, and returns a summary whose provenance and key are checked before it is
   * accepted. It may return a value or a promise.
   */
  summarize: (
    request: {
      readonly sessionId: string;
      readonly turns: readonly SessionTurn[];
      readonly isolation: IsolationContext;
    },
    signal: AbortSignal,
  ) => Promise<SessionSummary> | SessionSummary;
  /** The prompt version this producer writes; a different version is a different memo entry. */
  readonly promptVersion: string;
  /** Optional per-call deadline in milliseconds; absent means only the caller's signal applies. */
  readonly deadlineMs?: number;
  /**
   * Optional instrumentation: quota admission before a call and one content-free event per call
   * (`layer-trace.ts`). Absent means no admission check and no event recorded.
   */
  readonly trace?: LayerTrace;
  /**
   * Declared cost of one admitted call in CNY, charged to the trace's `costCny` quota before the call.
   *
   * A rate is the caller's declaration rather than the product's: this package owns no price list
   * (`DESIGN-LAYERED-MEMORY.md` §4.2). Absent means the call is admitted at zero cost, which keeps
   * `maxCostCny` inert unless the caller names one.
   */
  readonly costPerCallCny?: number;
};

/** The memoised L2 facade a caller holds. */
export interface LazySessionSummaries {
  /** Produce or return the memoised summary for one session. */
  summaryOf(
    request: {
      readonly sessionId: string;
      readonly turns: readonly SessionTurn[];
      readonly isolation: IsolationContext;
    },
    signal?: AbortSignal,
  ): Promise<SessionSummary>;
  /** Number of memo entries currently held, in-flight calls included. */
  size(): number;
  /** Forget every memo entry for one session, across prompt versions; returns how many were held. */
  erase(sessionId: string): number;
}

function failureOf(error: unknown, signal: AbortSignal): LayerFailure {
  if (error instanceof LayerFailure) return error;
  if (signal.aborted) {
    return new LayerFailure({
      kind: 'timeout',
      layer: 'l2',
      retryable: true,
      detail: 'summary deadline reached',
    });
  }
  if (error instanceof Error && error.name === 'SpendCapExceededError') {
    return new LayerFailure({
      kind: 'budget',
      layer: 'l2',
      retryable: false,
      detail: error.message,
    });
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new LayerFailure({ kind: 'provider', layer: 'l2', retryable: true, detail });
}

const SCOPE_FIELDS = ['teamId', 'userId', 'agentId', 'sessionId', 'taskId'] as const;

function sameIsolation(a: IsolationContext, b: IsolationContext): boolean {
  return SCOPE_FIELDS.every((field) => (a[field] ?? null) === (b[field] ?? null));
}

function scopeKey(scope: IsolationContext): string {
  return SCOPE_FIELDS.map((field) => scope[field] ?? '').join('\u0001');
}

function checkSummary(
  value: SessionSummary,
  sessionId: string,
  promptVersion: string,
  turnIds: ReadonlySet<string>,
  isolation: IsolationContext,
): SessionSummary {
  if (value === null || typeof value !== 'object') throw refused('producer returned no record');
  if (value.layer !== 'l2') throw refused(`producer returned layer ${String(value.layer)}`);
  if (value.key !== sessionId)
    throw refused(`producer returned key ${String(value.key)} for ${sessionId}`);
  if (value.promptVersion !== promptVersion) {
    throw refused(
      `producer returned prompt version ${String(value.promptVersion)}, not ${promptVersion}`,
    );
  }
  if (
    value.isolation === undefined ||
    value.isolation === null ||
    typeof value.isolation !== 'object' ||
    !sameIsolation(value.isolation, isolation)
  ) {
    throw refused('producer returned a record without the request isolation scope');
  }
  if (!Array.isArray(value.sourceTurnIds) || value.sourceTurnIds.length === 0) {
    throw refused('a summary without provenance is refused');
  }
  for (const id of value.sourceTurnIds) {
    if (!turnIds.has(id)) throw refused(`provenance names unknown turn ${String(id)}`);
  }
  if (typeof value.text !== 'string' || value.text.trim() === '') {
    throw refused('producer returned blank text');
  }
  if (typeof value.promptDigest !== 'string' || value.promptDigest.trim() === '') {
    throw refused('producer returned a record without a prompt digest');
  }
  return value;
}

/**
 * Wrap an injected producer in the memo and the refusals the design requires.
 *
 * Validation of the options happens here rather than at first use, so a misconfigured producer
 * fails at construction instead of after a session has already been paid for.
 */
export function createLazySessionSummaries(options: LazySummaryOptions): LazySessionSummaries {
  const { summarize, promptVersion, deadlineMs, trace, costPerCallCny } = options;
  requireNonBlank(promptVersion, 'promptVersion');
  if (deadlineMs !== undefined && (!Number.isInteger(deadlineMs) || deadlineMs <= 0)) {
    throw new Error('deadlineMs must be a positive integer');
  }
  if (costPerCallCny !== undefined && (!Number.isFinite(costPerCallCny) || costPerCallCny < 0)) {
    throw new Error('costPerCallCny must be a non-negative finite number');
  }

  type Entry = {
    readonly promise: Promise<SessionSummary>;
    readonly sessionId: string;
  };
  const held = new Map<string, Entry>();

  const run = async (
    request: {
      readonly sessionId: string;
      readonly turns: readonly SessionTurn[];
      readonly isolation: IsolationContext;
    },
    isolation: IsolationContext,
    callerSignal: AbortSignal | undefined,
  ): Promise<SessionSummary> => {
    const sessionId = requireNonBlank(request.sessionId, 'sessionId');
    const turnIds = new Set(request.turns.map((turn) => turn.id));
    const signals: AbortSignal[] = [];
    if (deadlineMs !== undefined) signals.push(AbortSignal.timeout(deadlineMs));
    if (callerSignal !== undefined) signals.push(callerSignal);
    // One signal for the producer to watch. With neither a deadline nor a caller signal there is
    // nothing to abort, and a fresh controller's signal is the shape the producer signature asks
    // for without inventing an expiry it was never given.
    const signal = signals.length === 0 ? new AbortController().signal : AbortSignal.any(signals);

    const admitted = trace?.admit({
      layer: 'l2',
      producer: 'summary',
      chars: request.turns.reduce((total, turn) => total + turn.content.length, 0),
      ...(costPerCallCny === undefined ? {} : { costCny: costPerCallCny }),
    });
    if (admitted !== undefined && admitted !== null) throw new LayerFailure(admitted);
    const started = Date.now();
    let produced: SessionSummary;
    try {
      produced = await summarize({ sessionId, turns: request.turns, isolation }, signal);
    } catch (error) {
      const failure = failureOf(error, signal);
      trace?.complete({
        layer: 'l2',
        producer: 'summary',
        outcome: failure.kind,
        durationMs: Date.now() - started,
        chars: 0,
      });
      throw failure;
    }
    let checked: SessionSummary;
    try {
      checked = checkSummary(produced, sessionId, promptVersion, turnIds, isolation);
    } catch (error) {
      trace?.complete({
        layer: 'l2',
        producer: 'summary',
        outcome: 'refused',
        durationMs: Date.now() - started,
        chars: 0,
      });
      throw error;
    }
    trace?.complete({
      layer: 'l2',
      producer: 'summary',
      outcome: 'ok',
      durationMs: Date.now() - started,
      chars: checked.text.length,
    });
    return checked;
  };

  return {
    summaryOf(request, signal) {
      // Validate the scope before the memo lookup: a blank or partial scope must never share an
      // entry with another request, and a key built over "undefined" would do exactly that.
      let scope: IsolationContext;
      try {
        scope = assertIsolation(request.isolation);
      } catch (error) {
        return Promise.reject(refused(String(error)));
      }
      const key = `${scopeKey(scope)}\u0002${request.sessionId}\u0000${promptVersion}`;
      const existing = held.get(key);
      if (existing !== undefined) return existing.promise;
      const promise = run(request, scope, signal);
      held.set(key, { promise, sessionId: request.sessionId });
      void promise.catch(() => {
        if (held.get(key)?.promise === promise) held.delete(key);
      });
      return promise;
    },
    size: () => held.size,
    erase(sessionId) {
      let removed = 0;
      for (const [key, entry] of [...held.entries()]) {
        if (entry.sessionId === sessionId) {
          held.delete(key);
          removed += 1;
        }
      }
      return removed;
    },
  };
}

/**
 * One L1 atom as the L3 fold reads it. Atoms are projections with provenance (`DESIGN-EXTRACTION-PATH.md`),
 * so an atom names the L0 turns it came from and the fold copies that provenance onto the profile slot.
 */
export type ProfileAtom = {
  readonly id: string;
  readonly kind: string;
  readonly text: string;
  readonly sourceTurnIds: readonly string[];
};

/** One L3 profile slot: a deterministic fold over atoms of one declared kind. */
export interface Profile extends DerivedRecord {
  readonly layer: 'l3';
  readonly producer: 'fold';
  /** The atom ids the slot printed, in selection order. */
  readonly sourceAtomIds: readonly string[];
}

/** What the L3 fold needs: the atoms, the kinds it may read, and a declared character ceiling. */
export type ExtractiveProfilesInput = {
  readonly isolation: IsolationContext;
  readonly atoms: readonly ProfileAtom[];
  /** Atom kinds this fold may fold; every other kind is ignored rather than rejected. */
  readonly kinds: readonly string[];
  readonly chars: number;
  readonly promptVersion?: string;
  readonly tokenizer?: Tokenizer;
};

const EXTRACTIVE_PROFILE_PROMPT_VERSION = 'profile-fold-v1';

/**
 * Fold L1 atoms into L3 profile slots without a model call.
 *
 * One slot per declared kind that has at least one non-blank atom. Atoms keep the order they arrived
 * in, the first atom that does not fit ends the slot, and the provenance is the ordered union of the
 * included atoms' turn ids; the slot also records which atom ids it printed. Output order is the
 * declared kind order, so the same inputs print the same bytes.
 */
export function extractiveProfiles(input: ExtractiveProfilesInput): readonly Profile[] {
  const isolation = assertIsolation(input.isolation);
  if (!Number.isInteger(input.chars) || input.chars <= 0) {
    throw new Error('chars must be a positive integer');
  }
  if (input.kinds.length === 0) throw new Error('kinds must name at least one atom kind');
  const seen = new Set<string>();
  for (const kind of input.kinds) {
    const name = requireNonBlank(kind, 'kind');
    if (seen.has(name)) throw new Error(`kind ${name} is declared twice`);
    seen.add(name);
  }
  const tokenizer = input.tokenizer ?? createTokenizer();
  const promptVersion = input.promptVersion ?? EXTRACTIVE_PROFILE_PROMPT_VERSION;
  const promptDigest = digestOfText(`${promptVersion}:${input.kinds.join(',')}`);

  const profiles: Profile[] = [];
  for (const kind of input.kinds) {
    const lines: string[] = [];
    const sourceTurnIds: string[] = [];
    const sourceAtomIds: string[] = [];
    let used = 0;
    for (const atom of input.atoms) {
      if (atom.kind !== kind) continue;
      const id = requireNonBlank(atom.id, 'atom id');
      if (!Array.isArray(atom.sourceTurnIds) || atom.sourceTurnIds.length === 0) {
        throw new Error(`atom ${id} has no provenance`);
      }
      const text = atom.text.replace(/\s+/g, ' ').trim();
      if (text === '') continue;
      const extra = (lines.length === 0 ? 0 : 1) + text.length;
      if (used + extra > input.chars) break;
      lines.push(text);
      sourceAtomIds.push(id);
      for (const turnId of atom.sourceTurnIds) {
        if (!sourceTurnIds.includes(turnId)) sourceTurnIds.push(turnId);
      }
      used += extra;
    }
    if (lines.length === 0) continue;
    profiles.push(
      Object.freeze({
        layer: 'l3' as const,
        key: kind,
        text: lines.join('\n'),
        sourceTurnIds: Object.freeze(sourceTurnIds),
        sourceAtomIds: Object.freeze(sourceAtomIds),
        promptVersion,
        promptDigest,
        isolation,
        tokenizerId: tokenizer.id,
        tokenizerVersion: tokenizer.version,
        producer: 'fold' as const,
      }),
    );
  }
  return Object.freeze(profiles);
}
