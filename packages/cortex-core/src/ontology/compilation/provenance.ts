/**
 * The envelope every compiled artefact leaves in, and the gate it has to pass to leave at all.
 *
 * ## Why provenance is a refusal rather than a comment
 *
 * An ontology-to-SQL compiler produces strings that will be executed against a customer's database.
 * When one of them is wrong, the only question worth asking is "what was this built from", and a
 * pipeline that answers it by re-running the compiler has already lost the state that made the answer
 * possible. So the answer travels *with* the artefact: which catalogue, by name and by content digest,
 * compiled through which model, by which rules.
 *
 * `emitArtefact` is the single place that checks it, and it refuses rather than annotating. The
 * difference matters: a field that is merely optional is a field that is absent in production and
 * present in the test fixture. A field whose absence stops the artefact is a field.
 *
 * ## The three named refusals that are not shape
 *
 * Shape refusals (`no-provenance`, `snapshot-unnamed`, `digest-unnamed`, `model-unnamed`) are about the
 * envelope. The three that carry the weight are about *agreement*:
 *
 * - `foreign-snapshot` — the artefact names a catalogue, and the process holds a different one. Same
 *   content under another name is still a different deployment, and a query labelled `prod` must not
 *   silently run against what this process calls `staging`.
 * - `digest-mismatch` — the content moved under a name that did not. This is the stale-artefact case:
 *   a column was renamed, and the query compiled before the rename still parses.
 * - `rules-not-canonical` — the rule list is not in one order, so two artefacts built by the same code
 *   from the same input would not be byte-identical. Determinism is the property the fingerprint is
 *   supposed to deliver; an unsorted list quietly withdraws it.
 *
 * All three are checked at emission rather than at construction, which is deliberate: sealing is a
 * cheap operation a compiler calls on every artefact, and verification is the expensive, explicit act a
 * caller performs once, at the boundary where a string becomes executable.
 */

import { codePointCompare } from '../terms.js';
import type { CatalogSnapshot } from './catalog.js';

/** What an artefact says about where it came from. */
export type Provenance = {
  /** The catalogue's name. Checked against the catalogue in hand, not merely carried. */
  readonly snapshotId: string;
  /** The catalogue's content digest, which is what makes a stale artefact detectable. */
  readonly snapshotDigest: string;
  /** The compiled model's fingerprint: catalogue content, vocabulary, and the terms resolved from it. */
  readonly modelFingerprint: string;
  /** The rules applied, in code-point order, with no duplicates. */
  readonly rules: readonly string[];
};

/** A body and the provenance that makes it emittable. */
export type Artefact<T> = {
  readonly body: T;
  readonly provenance: Provenance;
};

/** Why an artefact may not be emitted. */
export type ProvenanceRefusal =
  | 'no-provenance'
  | 'snapshot-unnamed'
  | 'digest-unnamed'
  | 'model-unnamed'
  | 'rules-not-canonical'
  | 'foreign-snapshot'
  | 'digest-mismatch';

/** One sentence per refusal, which is the definition of the enum. */
export const PROVENANCE_MEANING: Readonly<Record<ProvenanceRefusal, string>> = Object.freeze({
  'no-provenance': 'the value carries no provenance, so nothing says what it was compiled from',
  'snapshot-unnamed': 'provenance with no catalogue name cannot be checked against a catalogue',
  'digest-unnamed': 'provenance with no digest cannot detect content that moved',
  'model-unnamed':
    'provenance with no model fingerprint cannot say which vocabulary resolved the terms',
  'rules-not-canonical':
    'the rule list is not in code-point order, so two runs of one compiler would not agree byte for byte',
  'foreign-snapshot': 'the artefact was compiled against a catalogue this process does not hold',
  'digest-mismatch':
    'the catalogue content changed since the artefact was compiled, so it is stale',
});

/** The refusals, derived from the map so the two cannot drift. */
export const PROVENANCE_REFUSALS: readonly ProvenanceRefusal[] = Object.freeze(
  Object.keys(PROVENANCE_MEANING) as ProvenanceRefusal[],
);

/** Either the envelope, or why the value has none. */
export type ProvenanceReading =
  | { readonly ok: true; readonly provenance: Provenance }
  | { readonly ok: false; readonly refusal: ProvenanceRefusal; readonly detail: string };

/** Either the artefact, or why it may not leave. */
export type Emission<T> =
  | { readonly ok: true; readonly artefact: Artefact<T>; readonly snapshot: CatalogSnapshot }
  | { readonly ok: false; readonly refusal: ProvenanceRefusal; readonly detail: string };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function refused(refusal: ProvenanceRefusal, detail: string): ProvenanceReading {
  return { ok: false, refusal, detail: `${detail}. ${PROVENANCE_MEANING[refusal]}` };
}

/**
 * Attach provenance to a body.
 *
 * `rules` is copied and frozen, because an artefact that shares its rule array with a caller's mutable
 * list can be made non-canonical after sealing and before emission, which would turn a proof into a
 * race. The copy is shallow and the array is short; the array is also the only mutable part.
 */
export function sealArtefact<T>(body: T, provenance: Provenance): Artefact<T> {
  return Object.freeze({
    body,
    provenance: Object.freeze({
      snapshotId: provenance.snapshotId,
      snapshotDigest: provenance.snapshotDigest,
      modelFingerprint: provenance.modelFingerprint,
      rules: Object.freeze([...provenance.rules]),
    }),
  });
}

/** Read the envelope of a value that may not have one. */
export function readProvenance(value: unknown): ProvenanceReading {
  if (!isRecord(value) || !isRecord(value['provenance'])) {
    return refused('no-provenance', 'the value has no provenance record');
  }
  const provenance = value['provenance'];
  const snapshotId = provenance['snapshotId'];
  const snapshotDigest = provenance['snapshotDigest'];
  const modelFingerprint = provenance['modelFingerprint'];
  const rules = provenance['rules'];
  if (typeof snapshotId !== 'string' || snapshotId.trim() === '') {
    return refused(
      'snapshot-unnamed',
      `provenance.snapshotId is ${typeof snapshotId === 'string' ? 'empty' : 'not a string'}`,
    );
  }
  if (typeof snapshotDigest !== 'string' || snapshotDigest.trim() === '') {
    return refused(
      'digest-unnamed',
      `provenance.snapshotDigest is ${typeof snapshotDigest === 'string' ? 'empty' : 'not a string'}`,
    );
  }
  if (typeof modelFingerprint !== 'string' || modelFingerprint.trim() === '') {
    return refused(
      'model-unnamed',
      `provenance.modelFingerprint is ${typeof modelFingerprint === 'string' ? 'empty' : 'not a string'}`,
    );
  }
  if (!Array.isArray(rules) || !rules.every((rule): rule is string => typeof rule === 'string')) {
    return refused('rules-not-canonical', 'provenance.rules is not a list of strings');
  }
  return {
    ok: true,
    provenance: Object.freeze({
      snapshotId,
      snapshotDigest,
      modelFingerprint,
      rules: Object.freeze([...rules]),
    }),
  };
}

/**
 * The gate: an artefact whose provenance disagrees with the catalogue in hand does not leave.
 *
 * Takes `unknown` because this is the boundary where a value that is *supposed* to be an artefact
 * arrives — from a cache, a queue, or a previous process. A parameter typed `Artefact<T>` would have
 * pre-approved the one case the check exists for.
 */
export function emitArtefact<T>(value: unknown, snapshot: CatalogSnapshot): Emission<T> {
  const read = readProvenance(value);
  if (!read.ok) return { ok: false, refusal: read.refusal, detail: read.detail };
  const { provenance } = read;
  if (provenance.snapshotId !== snapshot.id) {
    return {
      ok: false,
      refusal: 'foreign-snapshot',
      detail: `artefact names ${provenance.snapshotId}, this process holds ${snapshot.id}. ${PROVENANCE_MEANING['foreign-snapshot']}`,
    };
  }
  if (provenance.snapshotDigest !== snapshot.digest) {
    return {
      ok: false,
      refusal: 'digest-mismatch',
      detail: `artefact was compiled against ${provenance.snapshotDigest}, this catalogue hashes to ${snapshot.digest}. ${PROVENANCE_MEANING['digest-mismatch']}`,
    };
  }
  let previous = '';
  let first = true;
  for (const [index, current] of provenance.rules.entries()) {
    // Strictly increasing, so a duplicate is refused for the same reason as a swap: either way the
    // list is not the one order the fingerprint is taken over.
    if (!first && codePointCompare(previous, current) >= 0) {
      return {
        ok: false,
        refusal: 'rules-not-canonical',
        detail: `rules[${index - 1}] = ${previous}, rules[${index}] = ${current}. ${PROVENANCE_MEANING['rules-not-canonical']}`,
      };
    }
    previous = current;
    first = false;
  }
  return { ok: true, artefact: value as Artefact<T>, snapshot };
}

/** The provenance a compiler builds before it knows anything unusual happened. */
export function provenanceOf(
  snapshot: CatalogSnapshot,
  modelFingerprint: string,
  rules: readonly string[],
): Provenance {
  return Object.freeze({
    snapshotId: snapshot.id,
    snapshotDigest: snapshot.digest,
    modelFingerprint,
    rules: Object.freeze([...rules].sort(codePointCompare)),
  });
}
