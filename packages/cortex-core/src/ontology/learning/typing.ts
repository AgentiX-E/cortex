/**
 * Term typing: a type from the declared space, or the reason there is none.
 *
 * ## Why the cues are data and not a model
 *
 * `LLMs4OL` scores term typing with the F1 of the assignment against a gold type set, and the
 * published Reuse-task baseline is 0.92. Reaching that with a rule engine is not the claim here —
 * the claim is that a *caller* can state what makes a term one of its types, and that this layer will
 * apply the statement consistently and say why it did. A suffix list, a head word, a prefix: each is
 * a claim about a domain that the domain's owner can check, and none of them is knowledge this layer
 * would have had to invent. A model's proposal enters the same way: it is a claim, it is admitted only
 * if its type is in the space, and it is recorded as coming from the proposer rather than from a cue.
 *
 * ## Why an ambiguous assignment is held rather than ordered
 *
 * Two types can be supported by equal evidence — `-ase` suffix and `Enzyme` head are both declared
 * cues for the same term, and neither is more specific than the other. Choosing by declaration order
 * would make the answer depend on how the caller happened to sort a list, so the same vocabulary
 * would type the same term two ways in two runs. So a tie is *held* and both types are named; the
 * caller resolves it by adding a discriminating cue or by proposing the type explicitly, which always
 * wins. This is the rule `grounding.ts` applies to an ambiguous label, applied one level up.
 *
 * ## The failure that costs the most
 *
 * A wrong type is not the worst outcome; an *invented* type is. A type identifier that no vocabulary
 * declares creates a class no shape can target and no query can join, and every consumer downstream
 * treats it as an ordinary term. So a proposed type outside the space is refused with the identifier
 * it offered, never coerced to the nearest declared one.
 */

import { hexOf, sha256OfBytes, utf8Of } from '../../cache/sha256.js';
import { canonicalJson } from '../canonical.js';
import { codePointCompare } from '../terms.js';
import { normaliseSurface } from './documents.js';

/** How a cue matches a candidate key. Five matchers, each a statement about spelling. */
export type CueKind = 'equals' | 'suffix' | 'prefix' | 'contains' | 'head';

/** One declared cue. `text` is compared after the same normalisation a key went through. */
export type Cue = {
  readonly kind: CueKind;
  readonly text: string;
  /** Contribution to the type's score. Default `1`; a negative weight is a veto, not an error. */
  readonly weight?: number;
};

/** One type in the space: an identifier, the label a reviewer reads, and the cues that support it. */
export type TermType = {
  readonly id: string;
  readonly label: string;
  readonly cues: readonly Cue[];
};

/** The declared space, with the digest a typing can name. */
export type TypeSpace = {
  readonly types: readonly TermType[];
  readonly fingerprint: string;
};

/** Why a declaration is not a type space. */
export type TypeProblemKind =
  | 'not-a-list'
  | 'not-a-record'
  | 'empty-id'
  | 'duplicate-id'
  | 'empty-label'
  | 'unknown-kind'
  | 'empty-cue'
  | 'invalid-weight';

/** One problem with the declaration, at the path where the caller can fix it. */
export type TypeProblem = {
  readonly path: string;
  readonly problem: TypeProblemKind;
  readonly detail: string;
};

/** Either the space, or every problem that stopped it. */
export type TypeSpaceReading =
  | { readonly ok: true; readonly space: TypeSpace }
  | { readonly ok: false; readonly problems: readonly TypeProblem[] };

/** Why a term was not typed. Closed, one sentence each, and every member is reachable. */
export type TypeRefusal = 'not-a-term' | 'empty-key' | 'unknown-type' | 'no-cue' | 'ambiguous-cues';

/** One sentence per refusal, which is the definition of the enum. */
export const TYPE_REFUSAL_MEANING: Readonly<Record<TypeRefusal, string>> = Object.freeze({
  'not-a-term': 'the value is not a term claim, so it has no key to type and no type to check',
  'empty-key': 'the claim carries no surface, so there is nothing to match a cue against',
  'unknown-type':
    'the proposed type is not one the caller declared, so accepting it would invent a class nothing can target',
  'no-cue': 'no declared cue supports any type for this term, so the space has a gap',
  'ambiguous-cues':
    'two or more declared types are supported by equal evidence, and choosing one would be a guess',
});

/** The enum as a list, derived from the map so the two cannot drift. */
export const TYPE_REFUSALS: readonly TypeRefusal[] = Object.freeze(
  Object.keys(TYPE_REFUSAL_MEANING) as TypeRefusal[],
);

/** Why one cue matched, so the evidence is a list of reasons and not a score alone. */
export type TypeEvidence = {
  readonly typeId: string;
  readonly cue: Cue;
  readonly weight: number;
};

/** A typed term. `via` says whether a proposer decided or a cue did. */
export type TypedTerm = {
  readonly index: number;
  readonly key: string;
  readonly type: string;
  readonly label: string;
  readonly score: number;
  readonly evidence: readonly TypeEvidence[];
  readonly via: 'proposed' | 'cues';
};

/** A term that was not typed, with the types that came close when there were several. */
export type HeldTermType = {
  readonly index: number;
  readonly key: string;
  readonly reason: TypeRefusal;
  readonly detail: string;
  readonly candidates: readonly string[];
};

/** The batch: what was typed, what was held, and the input size so nothing vanishes. */
export type TypingReport = {
  readonly typed: readonly TypedTerm[];
  readonly held: readonly HeldTermType[];
  readonly total: number;
};

/**
 * One term, as a caller that already holds terms states it.
 *
 * The key is the only required field, because the cues decide from it; `proposed` is the model's own
 * answer and is honoured when it names a declared type.
 */
export type TermClaim = {
  readonly key: string;
  readonly proposed?: string;
};

/** Either the batch report, or the one shape error that made a batch impossible. */
export type Typing =
  | { readonly ok: true; readonly report: TypingReport }
  | { readonly ok: false; readonly reason: 'not-a-list'; readonly detail: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** What a value is, for a message a caller can act on without printing the value. */
function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return typeof value;
}

const CUE_KINDS: readonly CueKind[] = Object.freeze([
  'equals',
  'suffix',
  'prefix',
  'contains',
  'head',
]);

/**
 * Declare the type space.
 *
 * One problem returns none of the space, for the reason `declareIds` does: a space that silently lacks
 * a type does not fail loudly, it holds every term of that type as untyped — and "untyped" is the
 * reason a caller repairs by widening the space, which would widen it wrongly.
 */
export function declareTypeSpace(input: unknown): TypeSpaceReading {
  if (!Array.isArray(input)) {
    return {
      ok: false,
      problems: Object.freeze([
        {
          path: '$',
          problem: 'not-a-list',
          detail: `$: expected a list of types, found ${describe(input)}`,
        },
      ]),
    };
  }
  const problems: TypeProblem[] = [];
  const types: TermType[] = [];
  const seen = new Map<string, number>();
  for (const [index, entry] of input.entries()) {
    const path = `$[${index}]`;
    if (!isRecord(entry)) {
      problems.push({
        path,
        problem: 'not-a-record',
        detail: `${path}: expected a record with an id and a label, found ${describe(entry)}`,
      });
      continue;
    }
    const rawId = entry['id'];
    if (typeof rawId !== 'string' || rawId.trim() === '') {
      problems.push({
        path: `${path}.id`,
        problem: 'empty-id',
        detail: `${path}.id: expected a non-empty string, found ${describe(rawId)}`,
      });
      continue;
    }
    const id = rawId.trim();
    const earlier = seen.get(id);
    if (earlier !== undefined) {
      problems.push({
        path: `${path}.id`,
        problem: 'duplicate-id',
        detail: `${path}.id: ${id} is already declared at $[${earlier}], and one id cannot name two types`,
      });
      continue;
    }
    const rawLabel = entry['label'];
    if (typeof rawLabel !== 'string' || rawLabel.trim() === '') {
      problems.push({
        path: `${path}.label`,
        problem: 'empty-label',
        detail: `${path}.label: expected a non-empty string, found ${describe(rawLabel)}`,
      });
      continue;
    }
    const rawCues = entry['cues'];
    if (!Array.isArray(rawCues)) {
      problems.push({
        path: `${path}.cues`,
        problem: 'not-a-list',
        detail: `${path}.cues: expected a list of cues, found ${describe(rawCues)}`,
      });
      continue;
    }
    const cues: Cue[] = [];
    let broken = false;
    for (const [position, cue] of rawCues.entries()) {
      const at = `${path}.cues[${position}]`;
      if (!isRecord(cue)) {
        problems.push({
          path: at,
          problem: 'not-a-record',
          detail: `${at}: expected a record with a kind and a text, found ${describe(cue)}`,
        });
        broken = true;
        continue;
      }
      const kind = cue['kind'];
      if (typeof kind !== 'string' || !CUE_KINDS.includes(kind as CueKind)) {
        problems.push({
          path: `${at}.kind`,
          problem: 'unknown-kind',
          detail: `${at}.kind: expected one of ${CUE_KINDS.join(', ')}, found ${describe(kind)}`,
        });
        broken = true;
        continue;
      }
      const text = cue['text'];
      if (typeof text !== 'string' || text.trim() === '') {
        problems.push({
          path: `${at}.text`,
          problem: 'empty-cue',
          detail: `${at}.text: expected a non-empty string, found ${describe(text)}`,
        });
        broken = true;
        continue;
      }
      const rawWeight = cue['weight'];
      if (
        rawWeight !== undefined &&
        (typeof rawWeight !== 'number' || !Number.isFinite(rawWeight))
      ) {
        problems.push({
          path: `${at}.weight`,
          problem: 'invalid-weight',
          detail: `${at}.weight: expected a finite number, found ${describe(rawWeight)}`,
        });
        broken = true;
        continue;
      }
      cues.push(
        Object.freeze({
          kind: kind as CueKind,
          text: normaliseSurface(text),
          ...(rawWeight === undefined ? {} : { weight: rawWeight }),
        }),
      );
    }
    if (broken) continue;
    seen.set(id, index);
    types.push(Object.freeze({ id, label: rawLabel.trim(), cues: Object.freeze(cues) }));
  }
  if (problems.length > 0) return { ok: false, problems: Object.freeze(problems) };
  const ordered = [...types].sort((left, right) => codePointCompare(left.id, right.id));
  return {
    ok: true,
    space: Object.freeze({
      types: Object.freeze(ordered),
      fingerprint: hexOf(sha256OfBytes(utf8Of(canonicalJson(ordered)))),
    }),
  };
}

/** Whether one cue supports one key. */
function matches(cue: Cue, key: string): boolean {
  switch (cue.kind) {
    case 'equals':
      return key === cue.text;
    case 'suffix':
      return key.endsWith(cue.text);
    case 'prefix':
      return key.startsWith(cue.text);
    case 'contains':
      return key.includes(cue.text);
    case 'head': {
      const words = key.split(' ');
      return words[words.length - 1] === cue.text;
    }
  }
}

function held(
  index: number,
  key: string,
  reason: TypeRefusal,
  detail: string,
  candidates: readonly string[] = [],
): HeldTermType {
  return Object.freeze({
    index,
    key,
    reason,
    detail: `${detail}. ${TYPE_REFUSAL_MEANING[reason]}`,
    candidates: Object.freeze([...candidates]),
  });
}

function resolve(index: number, entry: unknown, space: TypeSpace): TypedTerm | HeldTermType {
  if (!isRecord(entry)) {
    return held(
      index,
      '',
      'not-a-term',
      `$[${index}]: expected a record, found ${describe(entry)}`,
    );
  }
  const rawKey = entry['key'];
  if (typeof rawKey !== 'string') {
    return held(
      index,
      '',
      'not-a-term',
      `$[${index}].key: expected a string, found ${describe(rawKey)}`,
    );
  }
  const key = normaliseSurface(rawKey);
  if (key === '') return held(index, rawKey, 'empty-key', `$[${index}].key is blank`);
  const proposed = entry['proposed'];
  if (proposed !== undefined && typeof proposed !== 'string') {
    return held(
      index,
      key,
      'not-a-term',
      `$[${index}].proposed: expected a type identifier, found ${describe(proposed)}`,
    );
  }
  if (proposed !== undefined) {
    const declared = space.types.find((type) => type.id === proposed);
    if (declared === undefined) {
      return held(
        index,
        key,
        'unknown-type',
        `${JSON.stringify(proposed)} is not one of the ${space.types.length} declared types`,
        [proposed],
      );
    }
    return Object.freeze({
      index,
      key,
      type: declared.id,
      label: declared.label,
      score: Number.POSITIVE_INFINITY,
      evidence: Object.freeze([]),
      via: 'proposed',
    });
  }
  const scores = space.types.map((type) => {
    const evidence: TypeEvidence[] = [];
    let score = 0;
    for (const cue of type.cues) {
      if (!matches(cue, key)) continue;
      const weight = cue.weight ?? 1;
      evidence.push(Object.freeze({ typeId: type.id, cue, weight }));
      score += weight;
    }
    return { type, evidence, score };
  });
  const supported = scores.filter((one) => one.evidence.length > 0);
  if (supported.length === 0) {
    return held(index, key, 'no-cue', `no declared cue matches ${JSON.stringify(key)}`);
  }
  const best = supported.reduce((left, right) => (right.score > left.score ? right : left));
  const tied = supported.filter((one) => one.score === best.score);
  if (tied.length > 1) {
    return held(
      index,
      key,
      'ambiguous-cues',
      tied.map((one) => one.type.id).join(', ') +
        ` all score ${best.score} for ${JSON.stringify(key)}`,
      tied.map((one) => one.type.id),
    );
  }
  return Object.freeze({
    index,
    key,
    type: best.type.id,
    label: best.type.label,
    score: best.score,
    evidence: Object.freeze([...best.evidence]),
    via: 'cues',
  });
}

/**
 * Type a batch of term claims.
 *
 * A claim that carries `proposed` is decided by the proposer — the same rule `groundMentions` applies
 * to an identifier — because a model that has read the domain may know something the cues do not, and
 * the type space is what keeps that knowledge inside a closed set. Everything else is typed by the
 * declared cues, and the report separates the two so a measurement can say which arm scored.
 */
export function assignTypes(space: TypeSpace, terms: unknown): Typing {
  if (!Array.isArray(terms)) {
    return {
      ok: false,
      reason: 'not-a-list',
      detail: `$: expected a list of term claims, found ${describe(terms)}`,
    };
  }
  return { ok: true, report: typeClaims(space, terms) };
}

/**
 * The typing itself, over a list the caller has already established is a list.
 *
 * Held claims are not refusals: a term with no matching cue, or with two equally supported types, is
 * still reported — per claim, with the reason. The only thing this cannot do is decide that its
 * argument is not an array, which is why a caller that has its own candidates never sees `Typing`.
 */
export function typeClaims(space: TypeSpace, claims: readonly TermClaim[]): TypingReport {
  const typed: TypedTerm[] = [];
  const heldTypes: HeldTermType[] = [];
  for (const [index, entry] of claims.entries()) {
    const outcome = resolve(index, entry, space);
    if ('reason' in outcome) heldTypes.push(outcome);
    else typed.push(outcome);
  }
  return Object.freeze({
    typed: Object.freeze(typed),
    held: Object.freeze(heldTypes),
    total: claims.length,
  });
}
