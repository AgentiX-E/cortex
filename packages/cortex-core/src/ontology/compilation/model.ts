/**
 * The compiled model: a vocabulary's terms, each bound to the relation and column that answer it.
 *
 * ## Why compilation is a separate step from resolution
 *
 * Resolving a question's words against a schema is a *matching* problem, and matching is where a
 * plausible-but-wrong answer costs the most: `revenue` matching `refunds.amount` produces a query that
 * runs, returns a number, and is wrong. Compilation moves every decision that can be made from the
 * schema alone — does this term name a table, does it name a column, do two terms claim the same
 * column — in front of the matching, so that a term that could match two things is refused before
 * anybody asks a question.
 *
 * The output is therefore total: `CompiledTerm.attribute` is `''` rather than absent, because "this
 * term names the relation itself" is a decision, and an optional field is a decision deferred to every
 * reader.
 *
 * ## The fingerprint, and what it does not cover
 *
 * `fingerprint` is taken over the catalogue's digest, the vocabulary id, and the resolved terms in IRI
 * order. Two consequences are the contract:
 *
 * - **the same snapshot and the same vocabulary produce the same fingerprint**, byte for byte, in any
 *   process, which is what `O-66` promises and what makes an artefact's provenance checkable later;
 * - **a renamed column changes it**, because the catalogue's digest changed, even though the
 *   vocabulary file did not.
 *
 * It deliberately does not cover the order the vocabulary listed its terms in: a file reordered by a
 * formatter is the same model.
 */

import { sha256Hex } from '../../cache/sha256.js';
import { canonicalJson } from '../canonical.js';
import { codePointCompare } from '../terms.js';
import { tableIndex, type CatalogSnapshot } from './catalog.js';

/** What a term names. */
export type TermKind = 'attribute' | 'entity' | 'relation';

/** The kinds as a list. */
export const TERM_KINDS: readonly TermKind[] = Object.freeze(['attribute', 'entity', 'relation']);

/** One term as a caller declares it. */
export type VocabularyTerm = {
  /** The IRI, which is the identity. Two terms with one IRI are one term declared twice. */
  readonly iri: string;
  /** The human label. Unique across the vocabulary, case-insensitively, after normalisation. */
  readonly label: string;
  /** Other ways a question may name it. Also unique across the vocabulary. */
  readonly synonyms?: readonly string[];
  readonly kind: TermKind;
  /** The table the term names or lives in. Required: a term bound to no table answers nothing. */
  readonly relation: string;
  /** The column, for `attribute` terms. Forbidden for `entity` and `relation`. */
  readonly attribute?: string;
};

/** A vocabulary: an identifier and its terms. */
export type Vocabulary = {
  readonly id: string;
  readonly terms: readonly VocabularyTerm[];
};

/** One resolved term. `attribute: ''` means the term names the relation, not a column in it. */
export type CompiledTerm = {
  readonly iri: string;
  readonly label: string;
  readonly synonyms: readonly string[];
  readonly kind: TermKind;
  readonly relation: string;
  readonly attribute: string;
};

/** The compiled model. */
export type CompiledModel = {
  readonly vocabularyId: string;
  readonly terms: readonly CompiledTerm[];
  readonly fingerprint: string;
};

/** Why a vocabulary does not compile against a catalogue. */
export type ModelProblemKind =
  | 'not-a-vocabulary'
  | 'empty-vocabulary-id'
  | 'empty-terms'
  | 'empty-iri'
  | 'duplicate-iri'
  | 'empty-label'
  | 'unknown-term-kind'
  | 'unknown-relation'
  | 'unknown-attribute'
  | 'attribute-required'
  | 'attribute-forbidden'
  | 'duplicate-target'
  | 'duplicate-label';

/** One sentence per kind, which is the definition of the enum. */
export const MODEL_PROBLEM_MEANING: Readonly<Record<ModelProblemKind, string>> = Object.freeze({
  'not-a-vocabulary': 'the value is not a record, so it declares no vocabulary',
  'empty-vocabulary-id': 'a vocabulary with no name cannot be named by a fingerprint',
  'empty-terms': 'a vocabulary with no terms resolves nothing',
  'empty-iri': 'a term with no IRI cannot be identified, only spelled',
  'duplicate-iri': 'two terms with one IRI are one term declared twice',
  'empty-label': 'a term with no label cannot be matched against a question',
  'unknown-term-kind': 'a term of unknown kind is neither a table, a column, nor a relation',
  'unknown-relation': 'the term binds to a table this catalogue does not have',
  'unknown-attribute': 'the term binds to a column its table does not have',
  'attribute-required': 'an attribute term with no column names nothing',
  'attribute-forbidden': 'an entity or relation that names a column binds two things at once',
  'duplicate-target': 'two terms resolve to one column, so a question naming either is ambiguous',
  'duplicate-label': 'two terms answer to one label, so a question using it resolves to neither',
});

/** The kinds, derived from the map so the two cannot drift. */
export const MODEL_PROBLEMS: readonly ModelProblemKind[] = Object.freeze(
  Object.keys(MODEL_PROBLEM_MEANING) as ModelProblemKind[],
);

/** One problem, at the path of the term that caused it. */
export type ModelProblem = {
  readonly path: string;
  readonly kind: ModelProblemKind;
  readonly detail: string;
};

/** Either the model, or every reason the vocabulary does not compile. */
export type ModelReading =
  | { readonly ok: true; readonly model: CompiledModel }
  | { readonly ok: false; readonly problems: readonly ModelProblem[] };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

function problem(path: string, kind: ModelProblemKind, detail: string): ModelProblem {
  return { path, kind, detail: `${path}: ${detail}. ${MODEL_PROBLEM_MEANING[kind]}` };
}

function ordered(problems: readonly ModelProblem[]): readonly ModelProblem[] {
  return Object.freeze([...problems].sort((a, b) => codePointCompare(a.path, b.path)));
}

/** Lower-cased and trimmed, which is the form a label is compared in. */
function normalise(text: string): string {
  return text.trim().toLowerCase();
}

/** One term read from its declaration, with every check that does not need its neighbours. */
function readTerm(
  value: unknown,
  path: string,
  tables: ReadonlyMap<string, { columns: readonly { name: string }[] }>,
  problems: ModelProblem[],
): CompiledTerm | undefined {
  if (!isRecord(value)) {
    problems.push(problem(path, 'not-a-vocabulary', `expected a record, found ${describe(value)}`));
    return undefined;
  }
  const iri = value['iri'];
  if (typeof iri !== 'string' || iri.trim() === '') {
    problems.push(
      problem(`${path}.iri`, 'empty-iri', `expected a non-empty string, found ${describe(iri)}`),
    );
    return undefined;
  }
  const label = value['label'];
  if (typeof label !== 'string' || label.trim() === '') {
    problems.push(
      problem(
        `${path}.label`,
        'empty-label',
        `expected a non-empty string, found ${describe(label)}`,
      ),
    );
    return undefined;
  }
  const kind = value['kind'];
  if (typeof kind !== 'string' || !TERM_KINDS.includes(kind as TermKind)) {
    problems.push(
      problem(
        `${path}.kind`,
        'unknown-term-kind',
        `${describe(kind)} is not one of ${TERM_KINDS.join(', ')}`,
      ),
    );
    return undefined;
  }
  const relation = value['relation'];
  if (typeof relation !== 'string' || relation.trim() === '') {
    problems.push(
      problem(
        `${path}.relation`,
        'unknown-relation',
        `expected a table name, found ${describe(relation)}`,
      ),
    );
    return undefined;
  }
  const table = tables.get(relation.trim());
  if (table === undefined) {
    problems.push(
      problem(
        `${path}.relation`,
        'unknown-relation',
        `${relation.trim()} is not a table in this catalogue`,
      ),
    );
    return undefined;
  }
  const attribute = value['attribute'];
  const hasAttribute = attribute !== undefined && attribute !== null;
  if (kind === 'attribute' && !hasAttribute) {
    problems.push(
      problem(`${path}.attribute`, 'attribute-required', `an attribute term needs a column`),
    );
    return undefined;
  }
  if (kind !== 'attribute' && hasAttribute) {
    problems.push(
      problem(
        `${path}.attribute`,
        'attribute-forbidden',
        `a ${kind} term names a table, not a column`,
      ),
    );
    return undefined;
  }
  let column = '';
  if (hasAttribute) {
    if (typeof attribute !== 'string' || attribute.trim() === '') {
      problems.push(
        problem(
          `${path}.attribute`,
          'attribute-required',
          `expected a column name, found ${describe(attribute)}`,
        ),
      );
      return undefined;
    }
    column = attribute.trim();
    if (!table.columns.some((entry) => entry.name === column)) {
      problems.push(
        problem(
          `${path}.attribute`,
          'unknown-attribute',
          `${relation.trim()} has no column ${column}`,
        ),
      );
      return undefined;
    }
  }
  const synonyms = value['synonyms'];
  const alias: string[] = [];
  if (Array.isArray(synonyms)) {
    for (const [index, entry] of synonyms.entries()) {
      if (typeof entry !== 'string' || entry.trim() === '') {
        problems.push(
          problem(
            `${path}.synonyms[${index}]`,
            'empty-label',
            `expected a non-empty string, found ${describe(entry)}`,
          ),
        );
        continue;
      }
      alias.push(entry.trim());
    }
  }
  return Object.freeze({
    iri: iri.trim(),
    label: label.trim(),
    synonyms: Object.freeze(alias),
    kind: kind as TermKind,
    relation: relation.trim(),
    attribute: column,
  });
}

/** Two terms may not claim one column, and two terms may not answer to one label. */
function checkUniqueness(terms: readonly CompiledTerm[], problems: ModelProblem[]): void {
  const targets = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const term of terms) {
    const target = `${term.relation}\u0000${term.attribute}`;
    const owner = targets.get(target);
    if (owner !== undefined) {
      problems.push(
        problem(
          `${term.iri}`,
          'duplicate-target',
          `${owner} and ${term.iri} both resolve to ${term.relation}.${term.attribute === '' ? '(row)' : term.attribute}`,
        ),
      );
    } else {
      targets.set(target, term.iri);
    }
    for (const spelling of [term.label, ...term.synonyms]) {
      const key = normalise(spelling);
      const claimant = labels.get(key);
      if (claimant !== undefined) {
        problems.push(
          problem(
            `${term.iri}`,
            'duplicate-label',
            `${claimant} and ${term.iri} are both called ${spelling}`,
          ),
        );
        continue;
      }
      labels.set(key, term.iri);
    }
  }
}

/**
 * Compile a vocabulary against a catalogue.
 *
 * Takes `unknown` because a vocabulary arrives as parsed JSON — a file, a registry entry, or a model's
 * proposal that a human approved. The checks are the reason the parameter is not a `Vocabulary`.
 */
export function compileModel(snapshot: CatalogSnapshot, description: unknown): ModelReading {
  if (!isRecord(description)) {
    return {
      ok: false,
      problems: ordered([
        problem('$', 'not-a-vocabulary', `expected a record, found ${describe(description)}`),
      ]),
    };
  }
  const problems: ModelProblem[] = [];
  const id = description['id'];
  if (typeof id !== 'string' || id.trim() === '') {
    problems.push(
      problem('$.id', 'empty-vocabulary-id', `expected a non-empty string, found ${describe(id)}`),
    );
  }
  const rawTerms = description['terms'];
  const terms: CompiledTerm[] = [];
  if (!Array.isArray(rawTerms) || rawTerms.length === 0) {
    problems.push(
      problem('$.terms', 'empty-terms', `expected a non-empty list, found ${describe(rawTerms)}`),
    );
  } else {
    const tables = tableIndex(snapshot);
    const seen = new Set<string>();
    for (const [index, element] of rawTerms.entries()) {
      const term = readTerm(element, `$.terms[${index}]`, tables, problems);
      if (term === undefined) continue;
      if (seen.has(term.iri)) {
        problems.push(
          problem(`$.terms[${index}].iri`, 'duplicate-iri', `${term.iri} is declared twice`),
        );
        continue;
      }
      seen.add(term.iri);
      terms.push(term);
    }
    checkUniqueness(terms, problems);
  }
  if (problems.length > 0) return { ok: false, problems: ordered(problems) };

  const sorted = [...terms].sort((a, b) => codePointCompare(a.iri, b.iri));
  const fingerprint = sha256Hex(
    canonicalJson({
      catalogue: snapshot.digest,
      vocabulary: (id as string).trim(),
      terms: sorted,
    }),
  );
  return {
    ok: true,
    model: Object.freeze({
      vocabularyId: (id as string).trim(),
      terms: Object.freeze(sorted),
      fingerprint,
    }),
  };
}

/**
 * The term a question's word names, if exactly one does.
 *
 * Unambiguous by construction — `compileModel` refused any vocabulary in which two terms answer to one
 * label — so this returns a term or nothing, and never a choice.
 */
export function matchTerm(model: CompiledModel, mention: string): CompiledTerm | undefined {
  const key = normalise(mention);
  return model.terms.find(
    (term) =>
      normalise(term.label) === key || term.synonyms.some((alias) => normalise(alias) === key),
  );
}
