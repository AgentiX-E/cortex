/**
 * Grounding a mention to an identifier the layer already holds -- and never to one it does not.
 *
 * ## The two failures, and why only one of them looks like one
 *
 * A model asked to tag "biological regulation" returns `GO:0008150`, which is the real identifier
 * for *biological process*: adjacent, plausible, wrong. Asked for something it has never seen, it
 * returns a well-formed identifier that was never declared anywhere. To a pipeline that checks the
 * shape of the answer both read as success, and the second is worse than an abstention -- a
 * fabricated identifier joins the graph, and every join through it is now a lie that no later check
 * can localise, because the lie is indistinguishable from a fact.
 *
 * `SPIRES` scores grounding as *identifier accuracy* with `fabricated identifiers = 0`, and the two
 * halves are one rule here: the identifier that leaves this module is one the caller declared, and
 * the surface it came from is handed back byte for byte. A grounding that "cleans up" the surface has
 * destroyed the evidence of what the document actually said, and the next reader cannot tell a
 * mention that was never in the text from one that was.
 *
 * ## Why the set is an argument rather than a lookup
 *
 * The layer holds no vocabulary and reaches no network (`tools/ontology-independence.mjs` refuses
 * `fetch` and `node:` in this directory). So the closed set is handed in, and what this module adds
 * is the *decision*: given the set and a mention, which identifier is it, or why is it none. That is
 * also what makes the property testable at all -- "no fabricated identifier" is not a measurement
 * over a live service, it is a property of the return type, asserted at runtime as well because the
 * type and the value fail in different places.
 *
 * ## Why an ambiguous label is held rather than guessed
 *
 * Two declared identifiers can legitimately answer to one label: `GO` has synonyms that collide with
 * other terms' preferred labels, and a vocabulary assembled from two sources inherits both spellings.
 * Picking the first is how a grounder becomes a source of silent disagreement -- two runs over the
 * same text disagree, and neither reports anything. So a surface that resolves to two identifiers is
 * *held* with both named, and the caller adds a discriminating alias or proposes the identifier
 * explicitly. A mention that carries a proposal is never ambiguous: the proposal decides.
 *
 * ## What case folding does and does not do
 *
 * Labels are compared after trimming, collapsing inner whitespace and lowercasing without a locale
 * (`toLocaleLowerCase` would fold `I` to `ı` on a Turkish host, so the same document would ground
 * differently on two machines). Case is a spelling difference, not a semantic one. Nothing else is
 * normalised: stemming, punctuation stripping and plural folding are guesses about language, and a
 * grounder that guesses is the failure this module exists to prevent.
 */

import { hexOf, sha256OfBytes, utf8Of } from '../cache/sha256.js';
import { canonicalJson } from './canonical.js';
import { codePointCompare } from './terms.js';

/** One identifier the layer holds, with every surface it answers to. */
export type ClosedId = {
  readonly id: string;
  readonly label: string;
  /**
   * Other spellings that mean this identifier. Always present, empty when there are none.
   *
   * Optional would be a second spelling of "none", and every reader would need `?? []` to fold the
   * two together -- a branch that no test can enter from `declareIds`, which is the only constructor.
   */
  readonly aliases: readonly string[];
};

/** The closed set, and a digest over it so a grounding can name what it was grounded against. */
export type GroundingSet = {
  readonly ids: readonly ClosedId[];
  readonly fingerprint: string;
};

/** Why a declaration is not a set. */
export type IdProblemKind =
  | 'not-a-list'
  | 'not-a-record'
  | 'empty-identifier'
  | 'duplicate-identifier'
  | 'empty-label'
  | 'empty-alias';

/** One problem with the declaration, at the path where the caller can fix it. */
export type IdProblem = {
  readonly path: string;
  readonly problem: IdProblemKind;
  readonly detail: string;
};

/** Either a set, or every problem that stopped it. A set missing one identifier grounds nothing. */
export type IdSetReading =
  | { readonly ok: true; readonly set: GroundingSet }
  | { readonly ok: false; readonly problems: readonly IdProblem[] };

/** Why a mention did not ground. Closed, one sentence each, and every member is reachable. */
export type GroundReason =
  | 'unknown-identifier'
  | 'label-mismatch'
  | 'unknown-label'
  | 'ambiguous-label'
  | 'empty-surface'
  | 'not-a-mention';

/** One sentence per reason, which is the definition of the enum. */
export const GROUND_MEANING: Readonly<Record<GroundReason, string>> = Object.freeze({
  'unknown-identifier':
    'the proposed identifier is not one the layer declared, so accepting it would fabricate an entity',
  'label-mismatch':
    'the identifier is declared, but its label is not the mention, so the identifier names something else',
  'unknown-label': 'no declared identifier answers to the mention, so the vocabulary has a gap',
  'ambiguous-label':
    'more than one declared identifier answers to the mention, and picking one would be a guess',
  'empty-surface': 'the mention carries no text, so there is nothing to preserve or match',
  'not-a-mention': 'the value is not a mention, so it has no surface and no identifier to resolve',
});

/** The enum as a list, derived from the map so the two cannot drift. */
export const GROUND_REASONS: readonly GroundReason[] = Object.freeze(
  Object.keys(GROUND_MEANING) as GroundReason[],
);

/** A mention as a model wrote it: the surface, and the identifier it proposed if it proposed one. */
export type Mention = {
  readonly surface: string;
  readonly proposed?: string;
};

/** Which declared surface the mention matched. */
export type GroundVia = 'proposed' | 'label' | 'alias';

/** A mention that resolved. `surface` is the input, unchanged. */
export type Grounded = {
  readonly index: number;
  readonly surface: string;
  readonly id: string;
  readonly label: string;
  readonly via: GroundVia;
};

/** A mention that did not, with the identifiers that could have answered it when there are several. */
export type HeldMention = {
  readonly index: number;
  readonly surface: string;
  readonly reason: GroundReason;
  readonly detail: string;
  readonly candidates: readonly string[];
};

/** The batch: everything that resolved, everything held, and the count that must be zero. */
export type GroundingReport = {
  readonly grounded: readonly Grounded[];
  readonly held: readonly HeldMention[];
  /**
   * Literal `0`, not `number`.
   *
   * Every identifier here came out of the set, so a fabricated count is not a measurement this code
   * takes -- it is a consequence of the only path an identifier can travel. The field exists because
   * `SPIRES` asks for it, the type exists so no future branch can increment it, and a test walks the
   * results to confirm the property the type states.
   */
  readonly fabricated: 0;
  /** Input mentions, so `grounded.length + held.length === total` is checkable and nothing vanishes. */
  readonly total: number;
};

/** Either the batch report, or the one shape error that made a batch impossible. */
export type Grounding =
  | { readonly ok: true; readonly report: GroundingReport }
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

/**
 * The comparison form of a surface: trimmed, inner runs collapsed, lowercased without a locale.
 *
 * Deliberately the whole of the normalisation. Everything a human would call "the same word" beyond
 * this -- plural, punctuation, stemming -- is a claim about language that this layer cannot check.
 */
function normalise(text: string): string {
  return text.trim().replace(/\s+/gu, ' ').toLowerCase();
}

/**
 * Declare the identifiers a mention may ground to.
 *
 * A declaration with one problem returns none of its set: a set that silently lacks an identifier
 * does not fail loudly, it holds every mention of that identifier as unknown -- and "unknown" is a
 * reason a caller is expected to repair by extending the vocabulary, which would extend it wrongly.
 */
export function declareIds(input: unknown): IdSetReading {
  if (!Array.isArray(input)) {
    return {
      ok: false,
      problems: Object.freeze([
        {
          path: '$',
          problem: 'not-a-list',
          detail: `$: expected a list of identifiers, found ${describe(input)}`,
        },
      ]),
    };
  }
  const problems: IdProblem[] = [];
  const ids: ClosedId[] = [];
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
        problem: 'empty-identifier',
        detail: `${path}.id: expected a non-empty string, found ${describe(rawId)}`,
      });
      continue;
    }
    const id = rawId.trim();
    const earlier = seen.get(id);
    if (earlier !== undefined) {
      problems.push({
        path: `${path}.id`,
        problem: 'duplicate-identifier',
        detail: `${path}.id: ${id} is already declared at $[${earlier}], and one identifier cannot name two things`,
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
    const rawAliases = entry['aliases'];
    const aliases: string[] = [];
    if (rawAliases !== undefined) {
      if (!Array.isArray(rawAliases)) {
        problems.push({
          path: `${path}.aliases`,
          problem: 'not-a-list',
          detail: `${path}.aliases: expected a list, found ${describe(rawAliases)}`,
        });
        continue;
      }
      let broken = false;
      for (const [position, alias] of rawAliases.entries()) {
        if (typeof alias !== 'string' || alias.trim() === '') {
          problems.push({
            path: `${path}.aliases[${position}]`,
            problem: 'empty-alias',
            detail: `${path}.aliases[${position}]: expected a non-empty string, found ${describe(alias)}`,
          });
          broken = true;
          continue;
        }
        aliases.push(alias.trim());
      }
      if (broken) continue;
    }
    seen.set(id, index);
    // `aliases: []` always, never absent: `{label}` and `{label, aliases: []}` are one set, and a
    // fingerprint that told them apart would make the same vocabulary re-declare as a different one.
    ids.push(Object.freeze({ id, label: rawLabel.trim(), aliases: Object.freeze(aliases) }));
  }
  if (problems.length > 0) return { ok: false, problems: Object.freeze(problems) };
  return { ok: true, set: freezeSet(ids) };
}

/**
 * The set, with its digest.
 *
 * Sorted by identifier before hashing, because a set has no order: the same vocabulary read from two
 * files in two orders is the same closed set, and a fingerprint over declaration order would make a
 * grounding from one file fail to match a grounding from the other for no reason a reader could see.
 */
function freezeSet(ids: readonly ClosedId[]): GroundingSet {
  const ordered = [...ids].sort((left, right) => codePointCompare(left.id, right.id));
  const fingerprint = hexOf(sha256OfBytes(utf8Of(canonicalJson(ordered))));
  return Object.freeze({ ids: Object.freeze(ordered), fingerprint });
}

/** The two lookups grounding needs, built once per batch. */
type IdIndex = {
  readonly byId: ReadonlyMap<string, ClosedId>;
  readonly byName: ReadonlyMap<string, readonly ClosedId[]>;
};

function indexOf(set: GroundingSet): IdIndex {
  const byId = new Map<string, ClosedId>();
  const byName = new Map<string, ClosedId[]>();
  for (const entry of set.ids) {
    byId.set(entry.id, entry);
    for (const form of [entry.label, ...entry.aliases]) {
      const key = normalise(form);
      const bucket = byName.get(key);
      if (bucket === undefined) {
        byName.set(key, [entry]);
        continue;
      }
      // The same identifier reaching one key twice (a label repeated as an alias) is one candidate:
      // listing it twice would report an ambiguity that does not exist.
      if (!bucket.some((candidate) => candidate.id === entry.id)) bucket.push(entry);
    }
  }
  return { byId, byName };
}

/** A held mention, with the sentence that defines its reason appended so no detail is free text. */
function held(
  index: number,
  surface: string,
  reason: GroundReason,
  detail: string,
  candidates: readonly string[] = [],
): HeldMention {
  return Object.freeze({
    index,
    surface,
    reason,
    detail: `${detail}. ${GROUND_MEANING[reason]}`,
    candidates: Object.freeze([...candidates]),
  });
}

function resolve(index: number, entry: unknown, ids: IdIndex): Grounded | HeldMention {
  if (!isRecord(entry)) {
    return held(
      index,
      '',
      'not-a-mention',
      `$[${index}]: expected a record, found ${describe(entry)}`,
    );
  }
  const surface = entry['surface'];
  if (typeof surface !== 'string') {
    return held(
      index,
      '',
      'not-a-mention',
      `$[${index}].surface: expected a string, found ${describe(surface)}`,
    );
  }
  const key = normalise(surface);
  if (key === '') {
    return held(index, surface, 'empty-surface', `$[${index}].surface is blank`);
  }
  const proposed = entry['proposed'];
  if (proposed !== undefined && typeof proposed !== 'string') {
    return held(
      index,
      surface,
      'not-a-mention',
      `$[${index}].proposed: expected an identifier, found ${describe(proposed)}`,
    );
  }
  if (proposed !== undefined) {
    const declared = ids.byId.get(proposed);
    if (declared === undefined) {
      return held(
        index,
        surface,
        'unknown-identifier',
        `${JSON.stringify(proposed)} is not one of the ${ids.byId.size} declared identifiers`,
        [proposed],
      );
    }
    const forms = [declared.label, ...declared.aliases].map((form) => normalise(form));
    if (!forms.includes(key)) {
      return held(
        index,
        surface,
        'label-mismatch',
        `${declared.id} is declared as ${JSON.stringify(declared.label)}`,
        [declared.id],
      );
    }
    return Object.freeze({
      index,
      surface,
      id: declared.id,
      label: declared.label,
      via: 'proposed',
    });
  }
  const candidates = ids.byName.get(key) ?? [];
  if (candidates.length === 0) {
    return held(
      index,
      surface,
      'unknown-label',
      `nothing declared answers to ${JSON.stringify(surface.trim())}`,
    );
  }
  if (candidates.length > 1) {
    return held(
      index,
      surface,
      'ambiguous-label',
      `${candidates.map((candidate) => candidate.id).join(', ')} all answer to ${JSON.stringify(surface.trim())}`,
      candidates.map((candidate) => candidate.id),
    );
  }
  const only = candidates[0] as ClosedId;
  return Object.freeze({
    index,
    surface,
    id: only.id,
    label: only.label,
    via: normalise(only.label) === key ? 'label' : 'alias',
  });
}

/**
 * Ground a batch of mentions against the set.
 *
 * The index is built once per call, because a batch is the unit a caller has: grounding one mention
 * at a time would rebuild a map of the whole vocabulary per mention, and the API that invites that
 * is the API that pays for it.
 */
export function groundMentions(set: GroundingSet, mentions: unknown): Grounding {
  if (!Array.isArray(mentions)) {
    return {
      ok: false,
      reason: 'not-a-list',
      detail: `$: expected a list of mentions, found ${describe(mentions)}`,
    };
  }
  const ids = indexOf(set);
  const grounded: Grounded[] = [];
  const heldMentions: HeldMention[] = [];
  for (const [index, mention] of mentions.entries()) {
    const outcome = resolve(index, mention, ids);
    if ('reason' in outcome) heldMentions.push(outcome);
    else grounded.push(outcome);
  }
  return {
    ok: true,
    report: Object.freeze({
      grounded: Object.freeze(grounded),
      held: Object.freeze(heldMentions),
      fabricated: 0,
      total: mentions.length,
    }),
  };
}
