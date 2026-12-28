/**
 * SKOS reader: projects positioned Turtle triples into concept schemes, collections and concepts
 * with the SKOS Reference's entailments applied.
 *
 * ## What a SKOS document carries as knowledge
 *
 * SKOS (Simple Knowledge Organization System) is how thesauri, taxonomies and subject heading
 * lists publish their structure: a `skos:ConceptScheme` holds `skos:Concept`s, each with one
 * preferred label per language (`skos:prefLabel`), alternatives (`skos:altLabel`,
 * `skos:hiddenLabel`), documentation (`skos:definition`, `skos:scopeNote`, `skos:notation`),
 * hierarchy (`skos:broader`, `skos:narrower`), associative links (`skos:related`) and cross-scheme
 * links (`skos:exactMatch`, `skos:closeMatch`, `skos:broadMatch`, `skos:narrowMatch`,
 * `skos:relatedMatch`). Groups of concepts are `skos:Collection`s (`skos:member`,
 * `skos:memberList`), and labels may be resources of their own (`skosxl:prefLabel` pointing at a
 * `skosxl:Label` whose `skosxl:literalForm` carries the text).
 *
 * ## What the reader applies on top of the statements
 *
 * The SKOS Reference defines its semantic conditions as OWL axioms, so a reader that only copied
 * the stated triples would miss the relations a SKOS consumer is entitled to: `skos:broader` and
 * `skos:narrower` are inverses, `skos:related` is symmetric, `skos:topConceptOf` is the inverse of
 * `skos:hasTopConcept` and a sub-property of `skos:inScheme`, `skos:exactMatch`, `skos:closeMatch`
 * and `skos:relatedMatch` are symmetric, `skos:broadMatch` and `skos:narrowMatch` are inverses,
 * and `skos:member` is read back as `memberOf` on the member. Each relation field therefore holds
 * the stated values plus the entailed ones; transitive closures (`skos:broaderTransitive`) are not
 * materialised, so a vocabulary of ten thousand concepts does not pay a quadratic expansion.
 *
 * ## What counts as a concept
 *
 * A subject becomes a concept when it is typed `skos:Concept` or states any SKOS concept property
 * (`skos:prefLabel`, `skos:broader`, `skos:inScheme`, ...). Real vocabularies leave most concepts
 * untyped — the Finnish YSO test vocabulary types 270 of its concepts but states labels and
 * narrower edges on many more — and a bare IRI that is only the object of another concept's
 * `skos:narrower` is a reference, not a concept with something to say: it gets no concept record.
 * A subject typed `skos:ConceptScheme` is a scheme first; a subject typed `skos:Collection` or
 * `skos:OrderedCollection` is a collection first; only then does typing and predicates decide.
 *
 * Everything the reader returns is ordered by the source and deduplicated: literals sort by their
 * `text@language` key, IRIs by code unit. No meaning is invented beyond the SKOS axioms named
 * above; integrity conditions (S13–S46) are not checked here.
 */

import type { ParsedTriple } from './turtle.js';
import { rdfListItems, triplesBySubject } from './turtle.js';

const SKOS = 'http://www.w3.org/2004/02/skos/core#';
const SKOSXL = 'http://www.w3.org/2008/05/skos-xl#';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const RDFS_COMMENT = 'http://www.w3.org/2000/01/rdf-schema#comment';
const DCT_TITLE = 'http://purl.org/dc/terms/title';
const DCT_DESCRIPTION = 'http://purl.org/dc/terms/description';
const DC_TITLE = 'http://purl.org/dc/elements/1.1/title';
const DC_DESCRIPTION = 'http://purl.org/dc/elements/1.1/description';
const OWL_DEPRECATED = 'http://www.w3.org/2002/07/owl#deprecated';

const CONCEPT = `${SKOS}Concept`;
const CONCEPT_SCHEME = `${SKOS}ConceptScheme`;
const COLLECTION = `${SKOS}Collection`;
const ORDERED_COLLECTION = `${SKOS}OrderedCollection`;

const PREF_LABEL = `${SKOS}prefLabel`;
const ALT_LABEL = `${SKOS}altLabel`;
const HIDDEN_LABEL = `${SKOS}hiddenLabel`;
const DEFINITION = `${SKOS}definition`;
const SCOPE_NOTE = `${SKOS}scopeNote`;
const NOTATION = `${SKOS}notation`;
const BROADER = `${SKOS}broader`;
const NARROWER = `${SKOS}narrower`;
const RELATED = `${SKOS}related`;
const BROADER_TRANSITIVE = `${SKOS}broaderTransitive`;
const NARROWER_TRANSITIVE = `${SKOS}narrowerTransitive`;
const RELATED_TRANSITIVE = `${SKOS}relatedTransitive`;
const EXACT_MATCH = `${SKOS}exactMatch`;
const CLOSE_MATCH = `${SKOS}closeMatch`;
const BROAD_MATCH = `${SKOS}broadMatch`;
const NARROW_MATCH = `${SKOS}narrowMatch`;
const RELATED_MATCH = `${SKOS}relatedMatch`;
const IN_SCHEME = `${SKOS}inScheme`;
const TOP_CONCEPT_OF = `${SKOS}topConceptOf`;
const HAS_TOP_CONCEPT = `${SKOS}hasTopConcept`;
const MEMBER = `${SKOS}member`;
const MEMBER_LIST = `${SKOS}memberList`;
const NOTE = `${SKOS}note`;
const CHANGE_NOTE = `${SKOS}changeNote`;
const EDITORIAL_NOTE = `${SKOS}editorialNote`;
const EXAMPLE = `${SKOS}example`;
const HISTORY_NOTE = `${SKOS}historyNote`;
const XL_PREF_LABEL = `${SKOSXL}prefLabel`;
const XL_ALT_LABEL = `${SKOSXL}altLabel`;
const XL_HIDDEN_LABEL = `${SKOSXL}hiddenLabel`;
const XL_LITERAL_FORM = `${SKOSXL}literalForm`;

/** Predicates that, stated on a subject, make it a concept (typed or not). */
const CONCEPT_PREDICATES: ReadonlySet<string> = new Set([
  PREF_LABEL,
  ALT_LABEL,
  HIDDEN_LABEL,
  DEFINITION,
  SCOPE_NOTE,
  NOTATION,
  BROADER,
  NARROWER,
  RELATED,
  BROADER_TRANSITIVE,
  NARROWER_TRANSITIVE,
  RELATED_TRANSITIVE,
  EXACT_MATCH,
  CLOSE_MATCH,
  BROAD_MATCH,
  NARROW_MATCH,
  RELATED_MATCH,
  IN_SCHEME,
  TOP_CONCEPT_OF,
  NOTE,
  CHANGE_NOTE,
  EDITORIAL_NOTE,
  EXAMPLE,
  HISTORY_NOTE,
  XL_PREF_LABEL,
  XL_ALT_LABEL,
  XL_HIDDEN_LABEL,
]);

const TITLE_PREDICATES: ReadonlySet<string> = new Set([
  PREF_LABEL,
  RDFS_LABEL,
  DCT_TITLE,
  DC_TITLE,
]);

const DESCRIPTION_PREDICATES: ReadonlySet<string> = new Set([
  RDFS_COMMENT,
  DCT_DESCRIPTION,
  DC_DESCRIPTION,
]);

/** One literal as the document stated it: its lexical text and, when present, its language tag. */
export type SkosLiteralValue = {
  readonly text: string;
  readonly language?: string;
};

/** One concept with its labels, documentation and relations after SKOS entailments. */
export type SkosConcept = {
  readonly iri: string;
  readonly prefLabels: readonly SkosLiteralValue[];
  readonly altLabels: readonly SkosLiteralValue[];
  readonly hiddenLabels: readonly SkosLiteralValue[];
  readonly definitions: readonly SkosLiteralValue[];
  readonly scopeNotes: readonly SkosLiteralValue[];
  readonly notations: readonly SkosLiteralValue[];
  readonly broader: readonly string[];
  readonly narrower: readonly string[];
  readonly related: readonly string[];
  readonly exactMatch: readonly string[];
  readonly closeMatch: readonly string[];
  readonly broadMatch: readonly string[];
  readonly narrowMatch: readonly string[];
  readonly relatedMatch: readonly string[];
  readonly inScheme: readonly string[];
  readonly topConceptOf: readonly string[];
  readonly memberOf: readonly string[];
  readonly deprecated: boolean;
  readonly start: number;
  readonly end: number;
};

/** One concept scheme: its titles, descriptions and top concepts. */
export type SkosScheme = {
  readonly iri: string;
  readonly titles: readonly SkosLiteralValue[];
  readonly descriptions: readonly SkosLiteralValue[];
  readonly topConcepts: readonly string[];
  readonly conceptCount: number;
  readonly start: number;
  readonly end: number;
};

/** One collection (group): its labels, members and whether it is ordered. */
export type SkosCollection = {
  readonly iri: string;
  readonly prefLabels: readonly SkosLiteralValue[];
  readonly members: readonly string[];
  readonly ordered: boolean;
  readonly start: number;
  readonly end: number;
};

/** What a SKOS Turtle document carries, in document order. */
type SkosVocabulary = {
  readonly schemes: readonly SkosScheme[];
  readonly concepts: readonly SkosConcept[];
  readonly collections: readonly SkosCollection[];
};

/** A literal object as a value, or `undefined` when the object is an IRI or blank node. */
function literalValue(triple: ParsedTriple): SkosLiteralValue | undefined {
  if (triple.object.kind !== 'literal') return undefined;
  if (triple.object.language === undefined) return { text: triple.object.text };
  return { text: triple.object.text, language: triple.object.language };
}

function compareText(a: string, b: string): number {
  return Number(a > b) - Number(a < b);
}

/** The key a literal deduplicates and sorts by: its text, qualified by `@language` when tagged. */
function literalKey(value: SkosLiteralValue): string {
  return value.language === undefined ? value.text : `${value.text}@${value.language}`;
}

function sortedLiterals(values: readonly SkosLiteralValue[]): SkosLiteralValue[] {
  const unique = new Map<string, SkosLiteralValue>();
  for (const value of values) {
    const key = literalKey(value);
    if (!unique.has(key)) unique.set(key, value);
  }
  return [...unique.values()].sort((a, b) => compareText(literalKey(a), literalKey(b)));
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareText);
}

function addEdge(map: Map<string, Set<string>>, to: string, from: string): void {
  const entry = map.get(to);
  if (entry === undefined) map.set(to, new Set([from]));
  else entry.add(from);
}

function edgesOf(map: Map<string, Set<string>>, key: string): string[] {
  return sortedUnique(map.get(key) ?? []);
}

/** The smallest span that covers every listed statement. */
function spanOf(statements: readonly ParsedTriple[]): { start: number; end: number } {
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const statement of statements) {
    if (statement.spanStart < start) start = statement.spanStart;
    if (statement.spanEnd > end) end = statement.spanEnd;
  }
  return { start, end };
}

type Entailments = {
  readonly broader: Map<string, Set<string>>;
  readonly narrower: Map<string, Set<string>>;
  readonly related: Map<string, Set<string>>;
  readonly exactMatch: Map<string, Set<string>>;
  readonly closeMatch: Map<string, Set<string>>;
  readonly broadMatch: Map<string, Set<string>>;
  readonly narrowMatch: Map<string, Set<string>>;
  readonly relatedMatch: Map<string, Set<string>>;
  readonly topConceptOf: Map<string, Set<string>>;
  readonly hasTopConcept: Map<string, Set<string>>;
  readonly memberOf: Map<string, Set<string>>;
};

const emptyEntailments = (): Entailments => ({
  broader: new Map(),
  narrower: new Map(),
  related: new Map(),
  exactMatch: new Map(),
  closeMatch: new Map(),
  broadMatch: new Map(),
  narrowMatch: new Map(),
  relatedMatch: new Map(),
  topConceptOf: new Map(),
  hasTopConcept: new Map(),
  memberOf: new Map(),
});

/** Collect the inverse and symmetric edges every SKOS property carries. */
function collectEntailments(triples: readonly ParsedTriple[]): Entailments {
  const entailments = emptyEntailments();
  const symmetric: Readonly<Record<string, Map<string, Set<string>>>> = {
    [BROADER]: entailments.narrower,
    [NARROWER]: entailments.broader,
    [RELATED]: entailments.related,
    [EXACT_MATCH]: entailments.exactMatch,
    [CLOSE_MATCH]: entailments.closeMatch,
    [BROAD_MATCH]: entailments.narrowMatch,
    [NARROW_MATCH]: entailments.broadMatch,
    [RELATED_MATCH]: entailments.relatedMatch,
    [HAS_TOP_CONCEPT]: entailments.topConceptOf,
    [TOP_CONCEPT_OF]: entailments.hasTopConcept,
    [MEMBER]: entailments.memberOf,
  };
  for (const triple of triples) {
    const target = symmetric[triple.predicate.text];
    if (target !== undefined) addEdge(target, triple.object.text, triple.subject.text);
  }
  return entailments;
}

/**
 * Read the triples of a SKOS Turtle document into schemes, concepts and collections. Returns
 * empty lists when the document states nothing in the SKOS vocabulary.
 */
export function readSkos(triples: readonly ParsedTriple[]): SkosVocabulary {
  const index = triplesBySubject(triples);
  const entailments = collectEntailments(triples);
  const schemeSubjects: [string, readonly ParsedTriple[]][] = [];
  const collectionSubjects: [string, readonly ParsedTriple[]][] = [];
  const conceptSubjects: [string, readonly ParsedTriple[]][] = [];
  for (const [subject, own] of index) {
    const types = new Set(
      own.filter((t) => t.predicate.text === RDF_TYPE).map((t) => t.object.text),
    );
    if (types.has(CONCEPT_SCHEME)) {
      schemeSubjects.push([subject, own]);
      continue;
    }
    if (types.has(COLLECTION) || types.has(ORDERED_COLLECTION)) {
      collectionSubjects.push([subject, own]);
      continue;
    }
    if (types.has(CONCEPT) || own.some((t) => CONCEPT_PREDICATES.has(t.predicate.text))) {
      conceptSubjects.push([subject, own]);
      continue;
    }
    if (own.some((t) => t.predicate.text === MEMBER || t.predicate.text === MEMBER_LIST)) {
      collectionSubjects.push([subject, own]);
    }
  }
  const memberOfFromLists = new Map<string, Set<string>>();
  const collections = collectionSubjects.map(([subject, own]) =>
    collectionOf(subject, own, index, memberOfFromLists),
  );
  const concepts = conceptSubjects.map(([subject, own]) =>
    conceptOf(subject, own, index, entailments, memberOfFromLists),
  );
  const schemes = schemeSubjects.map(([subject, own]) =>
    schemeOf(subject, own, entailments, concepts),
  );
  return { schemes, concepts, collections };
}

function schemeOf(
  subject: string,
  own: readonly ParsedTriple[],
  entailments: Entailments,
  concepts: readonly SkosConcept[],
): SkosScheme {
  const titles: SkosLiteralValue[] = [];
  const descriptions: SkosLiteralValue[] = [];
  for (const triple of own) {
    const value = literalValue(triple);
    if (value === undefined) continue;
    if (TITLE_PREDICATES.has(triple.predicate.text)) titles.push(value);
    else if (DESCRIPTION_PREDICATES.has(triple.predicate.text)) descriptions.push(value);
  }
  const topConcepts = sortedUnique([
    ...own.filter((t) => t.predicate.text === HAS_TOP_CONCEPT).map((t) => t.object.text),
    ...edgesOf(entailments.hasTopConcept, subject),
  ]);
  const span = spanOf(own);
  return {
    iri: subject,
    titles: sortedLiterals(titles),
    descriptions: sortedLiterals(descriptions),
    topConcepts,
    conceptCount: concepts.filter((concept) => concept.inScheme.includes(subject)).length,
    start: span.start,
    end: span.end,
  };
}

function collectionOf(
  subject: string,
  own: readonly ParsedTriple[],
  index: ReadonlyMap<string, readonly ParsedTriple[]>,
  memberOfFromLists: Map<string, Set<string>>,
): SkosCollection {
  const prefLabels: SkosLiteralValue[] = [];
  const members: string[] = [];
  let ordered = false;
  for (const triple of own) {
    const predicate = triple.predicate.text;
    if (predicate === PREF_LABEL || predicate === RDFS_LABEL) {
      const value = literalValue(triple);
      if (value !== undefined) prefLabels.push(value);
      continue;
    }
    if (predicate === RDF_TYPE && triple.object.text === ORDERED_COLLECTION) ordered = true;
    if (predicate === MEMBER) members.push(triple.object.text);
    if (predicate === MEMBER_LIST) {
      ordered = true;
      for (const cell of rdfListItems(index, triple.object.text) ?? []) {
        members.push(cell.object.text);
        addEdge(memberOfFromLists, cell.object.text, subject);
      }
    }
  }
  const span = spanOf(own);
  return {
    iri: subject,
    prefLabels: sortedLiterals(prefLabels),
    members: sortedUnique(members),
    ordered,
    start: span.start,
    end: span.end,
  };
}

function conceptOf(
  subject: string,
  own: readonly ParsedTriple[],
  index: ReadonlyMap<string, readonly ParsedTriple[]>,
  entailments: Entailments,
  memberOfFromLists: ReadonlyMap<string, Set<string>>,
): SkosConcept {
  const prefLabels: SkosLiteralValue[] = [];
  const altLabels: SkosLiteralValue[] = [];
  const hiddenLabels: SkosLiteralValue[] = [];
  const definitions: SkosLiteralValue[] = [];
  const scopeNotes: SkosLiteralValue[] = [];
  const notations: SkosLiteralValue[] = [];
  const lists: Readonly<Record<string, SkosLiteralValue[]>> = {
    [PREF_LABEL]: prefLabels,
    [ALT_LABEL]: altLabels,
    [HIDDEN_LABEL]: hiddenLabels,
    [DEFINITION]: definitions,
    [SCOPE_NOTE]: scopeNotes,
    [NOTATION]: notations,
  };
  const xlLists: Readonly<Record<string, SkosLiteralValue[]>> = {
    [XL_PREF_LABEL]: prefLabels,
    [XL_ALT_LABEL]: altLabels,
    [XL_HIDDEN_LABEL]: hiddenLabels,
  };
  const relations = new Map<string, string[]>();
  let deprecated = false;
  for (const triple of own) {
    const predicate = triple.predicate.text;
    const literal = literalValue(triple);
    if (literal !== undefined) {
      lists[predicate]?.push(literal);
      if (predicate === OWL_DEPRECATED && triple.object.text === 'true') deprecated = true;
      continue;
    }
    const xlTarget = xlLists[predicate];
    if (xlTarget !== undefined) {
      const form = index
        .get(triple.object.text)
        ?.find((candidate) => candidate.predicate.text === XL_LITERAL_FORM);
      const xlValue = form === undefined ? undefined : literalValue(form);
      if (xlValue !== undefined) xlTarget.push(xlValue);
      continue;
    }
    const bucket = relations.get(predicate);
    if (bucket === undefined) relations.set(predicate, [triple.object.text]);
    else bucket.push(triple.object.text);
  }
  const stated = (predicate: string): string[] => relations.get(predicate) ?? [];
  const broader = sortedUnique([...stated(BROADER), ...edgesOf(entailments.broader, subject)]);
  const narrower = sortedUnique([...stated(NARROWER), ...edgesOf(entailments.narrower, subject)]);
  const topConceptOf = sortedUnique([
    ...stated(TOP_CONCEPT_OF),
    ...edgesOf(entailments.topConceptOf, subject),
  ]);
  const span = spanOf(own);
  return {
    iri: subject,
    prefLabels: sortedLiterals(prefLabels),
    altLabels: sortedLiterals(altLabels),
    hiddenLabels: sortedLiterals(hiddenLabels),
    definitions: sortedLiterals(definitions),
    scopeNotes: sortedLiterals(scopeNotes),
    notations: sortedLiterals(notations),
    broader,
    narrower,
    related: sortedUnique([...stated(RELATED), ...edgesOf(entailments.related, subject)]),
    exactMatch: sortedUnique([...stated(EXACT_MATCH), ...edgesOf(entailments.exactMatch, subject)]),
    closeMatch: sortedUnique([...stated(CLOSE_MATCH), ...edgesOf(entailments.closeMatch, subject)]),
    broadMatch: sortedUnique([...stated(BROAD_MATCH), ...edgesOf(entailments.broadMatch, subject)]),
    narrowMatch: sortedUnique([
      ...stated(NARROW_MATCH),
      ...edgesOf(entailments.narrowMatch, subject),
    ]),
    relatedMatch: sortedUnique([
      ...stated(RELATED_MATCH),
      ...edgesOf(entailments.relatedMatch, subject),
    ]),
    inScheme: sortedUnique([...stated(IN_SCHEME), ...topConceptOf]),
    topConceptOf,
    memberOf: sortedUnique([
      ...edgesOf(entailments.memberOf, subject),
      ...(memberOfFromLists.get(subject) ?? []),
    ]),
    deprecated,
    start: span.start,
    end: span.end,
  };
}
