/**
 * The selective oracle pass for the OAEI Conference arm: inventory, prompt, answer reading.
 *
 * ## Why this is a separate pass over unmatched classes
 *
 * The lexical proposer only speaks about labels, so half of the Conference reference (the half
 * whose names differ in wording rather than in casing) is invisible to it. A selective oracle
 * reads the two closed vocabularies and is asked one question — which unmatched source class is
 * equivalent to which unmatched target class — and nothing else. It is a completion pass over the
 * classes the deterministic matcher left unmatched: it cannot undo a lexical proposal, it can only
 * add a correspondence the core's `extendAlignmentZone` admits (declared endpoints, one target per
 * source, the `caller-supplied` cue), and the logical criteria are still checked over the merged
 * model afterwards.
 *
 * ## What is pure arithmetic here
 *
 * Everything except the HTTP call: the inventory of unmatched classes with their immediate parents,
 * the prompt the caller records beside the reading, and the parser that maps names back to declared
 * IDs while refusing unknown, ambiguous or non-string entries and counting each refusal by kind. It
 * loads no model and reads no clock; the tool owns the client, the budget guard and the usage
 * tally, and the report states which model answered.
 */

import {
  codePointCompare,
  type AlignmentZone,
  type OntologyDocument,
} from '@agentix-e/cortex-core/ontology';

import { LLMS4OL_DEEPSEEK_PRO_RATES, llms4olDeepSeekRates } from './ontology-llms4ol.js';

/**
 * One unmatched class as the oracle sees it: its declared ID, display name and structural context.
 *
 * `parents` are the local names of its direct `rdfs:subClassOf` entries; `grandparents` are the
 * local names of those parents' own parents (the two-level lineage an LLM oracle reads as
 * structural evidence); `children` are the display names of the classes that declare this class as
 * a direct parent. All three are sorted and deduplicated sets of display strings.
 */
export type OaeiOracleClass = {
  readonly id: string;
  readonly name: string;
  readonly parents: readonly string[];
  readonly grandparents: readonly string[];
  readonly children: readonly string[];
};

/** The prompt inventory for one ontology pair. */
export type OaeiOracleInventory = {
  readonly matched: readonly { readonly source: string; readonly target: string }[];
  readonly source: readonly OaeiOracleClass[];
  readonly target: readonly OaeiOracleClass[];
};

/** One unmatched property as the property oracle sees it: name, kind, domain and range. */
export type OaeiOracleProperty = {
  readonly id: string;
  readonly name: string;
  readonly kind: 'object' | 'datatype';
  readonly domain: string;
  readonly range: string;
};

/** The prompt inventory for one ontology pair's properties, with aligned classes as context. */
export type OaeiOraclePropertyInventory = {
  readonly matched: readonly { readonly source: string; readonly target: string }[];
  readonly classes: readonly { readonly source: string; readonly target: string }[];
  readonly source: readonly OaeiOracleProperty[];
  readonly target: readonly OaeiOracleProperty[];
};

/** The two prompt halves, recorded so a reading names the exact text the model answered. */
export type OaeiOraclePrompt = {
  readonly system: string;
  readonly user: string;
};

/** One oracle-accepted correspondence, oriented from the source ontology to the target. */
export type OaeiOracleAssignment = {
  readonly source: string;
  readonly target: string;
};

/** Refusals counted while reading an oracle answer. */
export type OaeiOracleDropped = {
  readonly unknownSource: number;
  readonly unknownTarget: number;
  readonly ambiguousName: number;
  readonly nonStringTarget: number;
};

/** The reading of one oracle answer: accepted assignments or a named parse refusal. */
export type OaeiOracleParseReading =
  | { readonly ok: false; readonly code: 'unparsed' | 'not-an-object' }
  | {
      readonly ok: true;
      readonly assignments: readonly OaeiOracleAssignment[];
      readonly dropped: OaeiOracleDropped;
    };

const ORACLE_SYSTEM_PROMPT = [
  'You are completing an ontology alignment between two conference-management ontologies.',
  'Answer with a JSON object only, mapping each unmatched source class name to the one unmatched target class name that denotes the same concept.',
  'Omit any source class you are not confident about; map a source class to at most one target class; never invent a name.',
].join(' ');

function localName(id: string): string {
  return id.slice(Math.max(id.lastIndexOf('#'), id.lastIndexOf('/')) + 1);
}

function labelOf(entry: { readonly id: string; readonly label?: string }): string {
  return entry.label ?? localName(entry.id);
}

function classesFor(
  document: OntologyDocument,
  matched: ReadonlySet<string>,
): readonly OaeiOracleClass[] {
  const parentsOf = new Map<string, readonly string[]>();
  const childrenOf = new Map<string, string[]>();
  for (const entry of document.classes) {
    const parents = entry.subClassOf ?? [];
    parentsOf.set(entry.id, parents);
    for (const parent of parents) {
      const listed = childrenOf.get(parent) ?? [];
      listed.push(labelOf(entry));
      childrenOf.set(parent, listed);
    }
  }
  const uniqueSorted = (values: readonly string[]): readonly string[] =>
    Object.freeze([...new Set(values)].sort(codePointCompare));
  const classes = document.classes
    .filter((entry) => !matched.has(entry.id))
    .map((entry) => ({
      id: entry.id,
      name: labelOf(entry),
      parents: uniqueSorted((entry.subClassOf ?? []).map(localName)),
      grandparents: uniqueSorted(
        (entry.subClassOf ?? []).flatMap((parent) =>
          (parentsOf.get(parent) ?? []).map(localName),
        ),
      ),
      children: uniqueSorted(childrenOf.get(entry.id) ?? []),
    }))
    .sort(
      (left, right) =>
        codePointCompare(left.name, right.name) || codePointCompare(left.id, right.id),
    );
  return Object.freeze(classes.map((entry) => Object.freeze(entry)));
}

/**
 * The unmatched classes of both documents, plus the already-proposed pairs as context.
 *
 * A class is matched when the zone already relates it; everything else is listed. Names are the
 * document's labels (the local IRI name when a class has none), which is what the oracle reads and
 * what the parser maps back.
 */
export function oracleInventory(
  source: OntologyDocument,
  target: OntologyDocument,
  zone: AlignmentZone,
): OaeiOracleInventory {
  const sourceNames = new Map(source.classes.map((entry) => [entry.id, labelOf(entry)]));
  const targetNames = new Map(target.classes.map((entry) => [entry.id, labelOf(entry)]));
  const matchedSource = new Set<string>();
  const matchedTarget = new Set<string>();
  const matched: { source: string; target: string }[] = [];
  for (const candidate of zone.candidates) {
    matchedSource.add(candidate.source);
    matchedTarget.add(candidate.target);
    matched.push({
      source: sourceNames.get(candidate.source) ?? localName(candidate.source),
      target: targetNames.get(candidate.target) ?? localName(candidate.target),
    });
  }
  matched.sort(
    (left, right) =>
      codePointCompare(left.source, right.source) || codePointCompare(left.target, right.target),
  );
  return Object.freeze({
    matched: Object.freeze(matched.map((entry) => Object.freeze(entry))),
    source: classesFor(source, matchedSource),
    target: classesFor(target, matchedTarget),
  });
}

function classText(entry: OaeiOracleClass): string {
  return entry.parents.length === 0
    ? entry.name
    : `${entry.name} (subclass of ${entry.parents.join(', ')})`;
}

function describeClass(entry: OaeiOracleClass): string {
  return `- ${classText(entry)}`;
}

/** Build the prompt for one pair from its inventory. */
export function buildOaeiOraclePrompt(inventory: OaeiOracleInventory): OaeiOraclePrompt {
  const list = (entries: readonly OaeiOracleClass[], empty: string): string =>
    entries.length === 0 ? empty : entries.map(describeClass).join('\n');
  const already =
    inventory.matched.length === 0
      ? '(none)'
      : inventory.matched.map((pair) => `- ${pair.source} = ${pair.target}`).join('\n');
  return Object.freeze({
    system: ORACLE_SYSTEM_PROMPT,
    user: [
      'Already aligned (source = target):',
      already,
      '',
      'Unmatched source classes:',
      list(inventory.source, '(none)'),
      '',
      'Unmatched target classes:',
      list(inventory.target, '(none)'),
      '',
      'Return the JSON object {"SourceName": "TargetName", ...} now, or {} when no unmatched source class has a confident equivalent target.',
    ].join('\n'),
  });
}

/**
 * A name index where a repeated name is remembered as ambiguous rather than silently overwritten.
 *
 * The oracle reads names, so a name that occurs twice among the unmatched classes of one side
 * cannot identify a class; the parser refuses every answer that uses it and counts it.
 */
function nameIndex(
  entries: readonly { readonly id: string; readonly name: string }[],
): Map<string, string | null> {
  const index = new Map<string, string | null>();
  for (const entry of entries) {
    index.set(entry.name, index.has(entry.name) ? null : entry.id);
  }
  return index;
}

type ExtractResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly code: 'unparsed' | 'not-an-object' };

/** Parse one oracle answer into a plain JSON object, or say which kind of refusal it was. */
function extractAnswer(content: string): ExtractResult {
  const trimmed = content.trim();
  if (trimmed === '') return Object.freeze({ ok: false as const, code: 'unparsed' });
  try {
    const whole: unknown = JSON.parse(trimmed);
    if (whole === null || typeof whole !== 'object' || Array.isArray(whole)) {
      return Object.freeze({ ok: false as const, code: 'not-an-object' });
    }
    return { ok: true, value: whole as Record<string, unknown> };
  } catch {
    // A model may wrap the object in a code fence or one sentence of prose; the object between the
    // first `{` and the last `}` is tried next, and anything else is unparsed.
  }
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start === -1 || end < start) return Object.freeze({ ok: false as const, code: 'unparsed' });
  try {
    const sliced: unknown = JSON.parse(content.slice(start, end + 1));
    return { ok: true, value: sliced as Record<string, unknown> };
  } catch {
    return Object.freeze({ ok: false as const, code: 'unparsed' });
  }
}

/**
 * Read one oracle answer back into declared IDs.
 *
 * The answer is parsed as JSON — whole, then the object between the first `{` and the last `}` so a
 * code fence or one sentence of prose still parses. A valid JSON value that is not an object is
 * `not-an-object`; anything unparseable is `unparsed`. A key that is not an unmatched source class,
 * a value that is not a string or not an unmatched target class, and a name that occurs twice in an
 * inventory list are each counted in `dropped` rather than guessed at.
 */
function parseAssignments(
  content: string,
  sourceEntries: readonly { readonly id: string; readonly name: string }[],
  targetEntries: readonly { readonly id: string; readonly name: string }[],
): OaeiOracleParseReading {
  const answer = extractAnswer(content);
  if (!answer.ok) return Object.freeze({ ok: false as const, code: answer.code });
  const parsed = answer.value;
  const sourceIds = nameIndex(sourceEntries);
  const targetIds = nameIndex(targetEntries);
  const assignments: OaeiOracleAssignment[] = [];
  let unknownSource = 0;
  let unknownTarget = 0;
  let ambiguousName = 0;
  let nonStringTarget = 0;
  for (const [sourceName, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') {
      nonStringTarget += 1;
      continue;
    }
    const sourceId = sourceIds.get(sourceName);
    if (sourceId === undefined) {
      unknownSource += 1;
      continue;
    }
    if (sourceId === null) {
      ambiguousName += 1;
      continue;
    }
    const targetId = targetIds.get(value);
    if (targetId === undefined) {
      unknownTarget += 1;
      continue;
    }
    if (targetId === null) {
      ambiguousName += 1;
      continue;
    }
    assignments.push({ source: sourceId, target: targetId });
  }
  // One entry per declared source ID: the JSON object has unique keys, and a repeated inventory
  // name is recorded as ambiguous rather than mapped, so the source identifier alone is a total order.
  assignments.sort((left, right) => codePointCompare(left.source, right.source));
  return Object.freeze({
    ok: true as const,
    assignments: Object.freeze(assignments.map((entry) => Object.freeze(entry))),
    dropped: Object.freeze({ unknownSource, unknownTarget, ambiguousName, nonStringTarget }),
  });
}

export function parseOaeiOracleAssignments(
  content: string,
  inventory: OaeiOracleInventory,
): OaeiOracleParseReading {
  return parseAssignments(content, inventory.source, inventory.target);
}

/** Read one property-oracle answer back into declared property IDs. */
export function parseOaeiPropertyOracleAssignments(
  content: string,
  inventory: OaeiOraclePropertyInventory,
): OaeiOracleParseReading {
  return parseAssignments(content, inventory.source, inventory.target);
}

/**
 * The completion ceiling for one oracle call, by model line.
 *
 * Flash answers with a small JSON map, so 2,048 completion tokens is a wide ceiling. The reasoning
 * line spends completion tokens on its chain of thought before the map; the LLMs4OL harness learned
 * that a Flash-sized ceiling truncates it to empty content, so the Pro line gets the same 12,288
 * tokens that harness settled on. The budget guard prices the full ceiling before every call.
 */
export function oracleMaxCompletionTokens(model: string): number {
  return llms4olDeepSeekRates(model) === LLMS4OL_DEEPSEEK_PRO_RATES ? 12288 : 2048;
}

/**
 * Split proposed assignments into batches for the verification pass.
 *
 * The verification call carries a fixed system prompt and a numbered list, so batching bounds the
 * per-call prompt size while keeping each candidate's own evidence separate from its neighbours.
 * Order is preserved: the parse maps item numbers back to the batch positions.
 */
export function oracleVerificationBatches(
  assignments: readonly OaeiOracleAssignment[],
  batchSize: number,
): readonly (readonly OaeiOracleAssignment[])[] {
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError(`batchSize must be a positive integer, got ${JSON.stringify(batchSize)}`);
  }
  const batches: OaeiOracleAssignment[][] = [];
  for (let start = 0; start < assignments.length; start += batchSize) {
    batches.push(assignments.slice(start, start + batchSize));
  }
  return Object.freeze(batches.map((batch) => Object.freeze(batch)));
}

/**
 * Which question the verification pass asks about one candidate pair.
 *
 * `strict` is the conservative record used by the earlier verified arms: only an exact concept
 * identity counts, and synonyms are answered false. `concept` keeps the same false conditions
 * (broader, narrower, part, role, related) but states that different wording of the same concept —
 * synonyms, spelling variants and compound paraphrases — is true, so a proposal the completion pass
 * made on semantic evidence is not rejected for its surface form alone. `concept-context` keeps the
 * `concept` question and adds the pair's structural evidence to each item — the parents, the
 * parents' parents (two-level lineage) and the subclasses — in a natural-language sentence instead
 * of the compact `A (subclass of P) == B` line; the LLM-as-oracle study found natural-language
 * prompts more stable and extended context and synonyms helpful, and listed wider structural
 * context as the next step. Property verification has no subclass hierarchy, so the
 * `concept-context` property prompt keeps the `concept` wording.
 */
export type OaeiVerifyProfile = 'strict' | 'concept' | 'concept-context';

const VERIFY_SYSTEM_PROMPTS: Record<OaeiVerifyProfile, string> = {
  strict: [
    'You are validating candidate equivalences between two conference-management ontologies.',
    'Each item names one source class and one target class with their direct parent classes.',
    'Answer true only when the two classes denote exactly the same concept: every instance of one is necessarily an instance of the other and vice versa.',
    'Answer false when one is broader, narrower, a part, an event, a role, or merely related; when unsure answer false.',
    'Reply with a JSON object only, mapping each item number as a string to true or false, for every item.',
  ].join(' '),
  concept: [
    'You are validating candidate equivalences between two conference-management ontologies.',
    'Each item names one source class and one target class with their direct parent classes.',
    'Answer true when the two classes denote the same concept: every instance of one is necessarily an instance of the other and vice versa.',
    'Different wording is not a reason to answer false: synonyms, spelling variants (for example Organisation and Organization), abbreviations and compound paraphrases of the same concept are true.',
    'Answer false when one is strictly broader, narrower, a part, an event, a role, or merely related; when unsure answer false.',
    'Reply with a JSON object only, mapping each item number as a string to true or false, for every item.',
  ].join(' '),
  'concept-context': [
    'You are validating candidate equivalences between two conference-management ontologies.',
    "Each item names one source class and one target class with their structural context: the classes they are a subclass of, the classes their parents are a subclass of, and the subclasses each class contains.",
    'Answer true when the two classes denote the same concept: every instance of one is necessarily an instance of the other and vice versa.',
    'Different wording is not a reason to answer false: synonyms, spelling variants (for example Organisation and Organization), abbreviations and compound paraphrases of the same concept are true.',
    'Use the structural context as evidence: aligned parents or subclasses support equivalence, while one class being a broader category, a narrower category, a part, an event or a role of the other is false.',
    'Answer false when one is strictly broader, narrower, a part, an event, a role, or merely related; when unsure answer false.',
    'Reply with a JSON object only, mapping each item number as a string to true or false, for every item.',
  ].join(' '),
};

function classIndex(entries: readonly OaeiOracleClass[]): ReadonlyMap<string, OaeiOracleClass> {
  return new Map(entries.map((entry) => [entry.id, entry]));
}

function classOrGhost(index: ReadonlyMap<string, OaeiOracleClass>, id: string): OaeiOracleClass {
  return index.get(id) ?? { id, name: localName(id), parents: [], grandparents: [], children: [] };
}

function classEvidence(entry: OaeiOracleClass): string {
  const list = (values: readonly string[]): string =>
    values.length === 0 ? 'none' : values.join(', ');
  return `subclass of: ${list(entry.parents)}; parents' parents: ${list(entry.grandparents)}; subclasses: ${list(entry.children)}`;
}

/**
 * Build the strict verification prompt for one batch of proposed assignments.
 *
 * A proposal call is asked to complete both vocabularies, which an uncalibrated model answers by
 * pairing too many classes; the verification call asks a narrower question — is this particular
 * pair the same concept — and receives each pair's own labels and parents rather than the whole
 * inventory, so unrelated names cannot influence the verdict. An endpoint missing from the
 * inventory is still described by its local name rather than dropped, so a caller can see the item.
 * The `concept-context` profile renders the same batch as sentences carrying the two-level lineage
 * and the subclasses; the earlier profiles keep the compact numbered lines byte for byte so their
 * recorded readings reproduce.
 */
export function buildOaeiOracleVerificationPrompt(
  inventory: OaeiOracleInventory,
  batch: readonly OaeiOracleAssignment[],
  profile: OaeiVerifyProfile = 'strict',
): OaeiOraclePrompt {
  const source = classIndex(inventory.source);
  const target = classIndex(inventory.target);
  const items = batch.map((assignment, position) =>
    profile === 'concept-context'
      ? `${position + 1}. The source class is "${classOrGhost(source, assignment.source).name}" (${classEvidence(classOrGhost(source, assignment.source))}). The target class is "${classOrGhost(target, assignment.target).name}" (${classEvidence(classOrGhost(target, assignment.target))}). Do these two classes denote the same concept?`
      : `${position + 1}. source ${classText(classOrGhost(source, assignment.source))} == target ${classText(classOrGhost(target, assignment.target))}`,
  );
  return Object.freeze({
    system: VERIFY_SYSTEM_PROMPTS[profile],
    user: [
      profile === 'concept-context'
        ? 'Candidate class equivalences, each with its structural context:'
        : 'Candidate equivalences:',
      ...items,
      '',
      'Return the JSON object mapping each item number to true or false now.',
    ].join('\n'),
  });
}

/** The reading of one verification answer: the kept subset or a named parse refusal. */
export type OaeiOracleVerdictReading =
  | { readonly ok: false; readonly code: 'unparsed' | 'not-an-object' }
  | {
      readonly ok: true;
      readonly kept: readonly OaeiOracleAssignment[];
      readonly dropped: number;
      readonly missing: number;
      readonly invalid: number;
    };

/**
 * Read a verification answer back into the subset of the batch that passed.
 *
 * Only an explicit boolean `true` keeps an item; `false`, a missing number, or an entry whose key
 * is not an item number or whose value is not a boolean all leave the item out. `invalid` counts
 * the ignored entries, `missing` counts items without any valid boolean verdict, and `dropped` is
 * the batch size minus the kept count so the three counts cannot disagree.
 */
export function parseOaeiOracleVerdicts(
  content: string,
  batch: readonly OaeiOracleAssignment[],
): OaeiOracleVerdictReading {
  const answer = extractAnswer(content);
  if (!answer.ok) return Object.freeze({ ok: false as const, code: answer.code });
  const seen = new Map<number, boolean>();
  let invalid = 0;
  for (const [key, value] of Object.entries(answer.value)) {
    if (!/^[1-9]\d*$/.test(key)) {
      invalid += 1;
      continue;
    }
    const index = Number(key);
    if (index > batch.length || typeof value !== 'boolean') {
      invalid += 1;
      continue;
    }
    seen.set(index, value);
  }
  let missing = 0;
  const kept: OaeiOracleAssignment[] = [];
  batch.forEach((assignment, position) => {
    const verdict = seen.get(position + 1);
    if (verdict === undefined) missing += 1;
    else if (verdict) kept.push(assignment);
  });
  return Object.freeze({
    ok: true as const,
    kept: Object.freeze(kept.map((entry) => Object.freeze(entry))),
    dropped: batch.length - kept.length,
    missing,
    invalid,
  });
}

function propertyLabel(entry: { readonly id: string; readonly label?: string }): string {
  return entry.label ?? localName(entry.id);
}

function propertyOf(
  document: OntologyDocument,
  matched: ReadonlySet<string>,
): readonly OaeiOracleProperty[] {
  const properties = document.properties
    .filter((entry) => !matched.has(entry.id))
    .map((entry) => ({
      id: entry.id,
      name: propertyLabel(entry),
      kind: entry.kind,
      domain: localName(entry.domain),
      range: localName(entry.range),
    }))
    .sort(
      (left, right) =>
        codePointCompare(left.name, right.name) || codePointCompare(left.id, right.id),
    );
  return Object.freeze(properties.map((entry) => Object.freeze(entry)));
}

function classMatchesOf(
  source: OntologyDocument,
  target: OntologyDocument,
  classes: AlignmentZone | undefined,
): readonly { readonly source: string; readonly target: string }[] {
  if (classes === undefined) return Object.freeze([]);
  const sourceNames = new Map(source.classes.map((entry) => [entry.id, labelOf(entry)]));
  const targetNames = new Map(target.classes.map((entry) => [entry.id, labelOf(entry)]));
  const pairs = classes.candidates.map((candidate) => ({
    source: sourceNames.get(candidate.source) ?? localName(candidate.source),
    target: targetNames.get(candidate.target) ?? localName(candidate.target),
  }));
  pairs.sort(
    (left, right) =>
      codePointCompare(left.source, right.source) || codePointCompare(left.target, right.target),
  );
  return Object.freeze(pairs.map((entry) => Object.freeze(entry)));
}

/**
 * The unmatched properties of both documents, with the class alignment as context.
 *
 * A property is unmatched when the property zone already relates it; a property whose domain or
 * range the ontology does not declare is absent from the document by construction and therefore
 * never listed. Aligned class pairs are carried as context because a property's domain and range
 * are the strongest structural evidence available when its name differs between vocabularies.
 */
export function oraclePropertyInventory(
  source: OntologyDocument,
  target: OntologyDocument,
  zone: AlignmentZone,
  classes?: AlignmentZone,
): OaeiOraclePropertyInventory {
  const sourceNames = new Map(source.properties.map((entry) => [entry.id, propertyLabel(entry)]));
  const targetNames = new Map(target.properties.map((entry) => [entry.id, propertyLabel(entry)]));
  const matchedSource = new Set<string>();
  const matchedTarget = new Set<string>();
  const matched: { source: string; target: string }[] = [];
  for (const candidate of zone.candidates) {
    matchedSource.add(candidate.source);
    matchedTarget.add(candidate.target);
    matched.push({
      source: sourceNames.get(candidate.source) ?? localName(candidate.source),
      target: targetNames.get(candidate.target) ?? localName(candidate.target),
    });
  }
  matched.sort(
    (left, right) =>
      codePointCompare(left.source, right.source) || codePointCompare(left.target, right.target),
  );
  return Object.freeze({
    matched: Object.freeze(matched.map((entry) => Object.freeze(entry))),
    classes: classMatchesOf(source, target, classes),
    source: propertyOf(source, matchedSource),
    target: propertyOf(target, matchedTarget),
  });
}

function propertyText(entry: OaeiOracleProperty): string {
  return `${entry.name} (${entry.kind}; domain ${entry.domain}; range ${entry.range})`;
}

const PROPERTY_ORACLE_SYSTEM_PROMPT = [
  'You are completing an ontology alignment between two conference-management ontologies.',
  'Match unmatched source properties to unmatched target properties that express the same relation.',
  'Respect property kind: object properties align with object properties, datatype properties with datatype properties.',
  "Use each property's domain and range as context; propose a pair only when the two properties mean the same thing.",
  'Answer with a JSON object only, mapping each unmatched source property name to the one unmatched target property name.',
  'Omit any source property you are not confident about; map a source property to at most one target property; never invent a name.',
].join(' ');

/** Build the property-oracle prompt for one pair. */
export function buildOaeiPropertyOraclePrompt(
  inventory: OaeiOraclePropertyInventory,
): OaeiOraclePrompt {
  const list = (entries: readonly OaeiOracleProperty[], empty: string): string =>
    entries.length === 0 ? empty : entries.map((entry) => `- ${propertyText(entry)}`).join('\n');
  const pairs = (
    entries: readonly { readonly source: string; readonly target: string }[],
  ): string =>
    entries.length === 0
      ? '(none)'
      : entries.map((pair) => `- ${pair.source} = ${pair.target}`).join('\n');
  return Object.freeze({
    system: PROPERTY_ORACLE_SYSTEM_PROMPT,
    user: [
      'Already aligned classes (source = target):',
      pairs(inventory.classes),
      '',
      'Already aligned properties (source = target):',
      pairs(inventory.matched),
      '',
      'Unmatched source properties:',
      list(inventory.source, '(none)'),
      '',
      'Unmatched target properties:',
      list(inventory.target, '(none)'),
      '',
      'Return the JSON object {"SourceName": "TargetName", ...} now, or {} when no unmatched source property has a confident equivalent target.',
    ].join('\n'),
  });
}

const PROPERTY_VERIFY_SYSTEM_PROMPTS: Record<OaeiVerifyProfile, string> = {
  strict: [
    'You are validating candidate equivalences between properties of two conference-management ontologies.',
    'Each item names one source property and one target property with its kind, domain and range.',
    'Answer true only when the two properties express exactly the same relation with the same meaning and compatible domains and ranges.',
    'Answer false when one is broader, narrower, inverse, a different relation, or only shares a domain or range; when unsure answer false.',
    'Reply with a JSON object only, mapping each item number as a string to true or false, for every item.',
  ].join(' '),
  concept: [
    'You are validating candidate equivalences between properties of two conference-management ontologies.',
    'Each item names one source property and one target property with its kind, domain and range.',
    'Answer true when the two properties express the same relation with the same meaning and compatible domains and ranges.',
    'Different wording is not a reason to answer false: synonyms, spelling variants (for example organise and organize), abbreviations and compound paraphrases of the same relation are true.',
    'Answer false when one is strictly broader, narrower, inverse, a different relation, or only shares a domain or range; when unsure answer false.',
    'Reply with a JSON object only, mapping each item number as a string to true or false, for every item.',
  ].join(' '),
  // A property has a kind, a domain and a range, not a subclass hierarchy, so the `concept-context`
  // class wording has no extra structural evidence to carry here and the `concept` question stands.
  'concept-context': [
    'You are validating candidate equivalences between properties of two conference-management ontologies.',
    'Each item names one source property and one target property with its kind, domain and range.',
    'Answer true when the two properties express the same relation with the same meaning and compatible domains and ranges.',
    'Different wording is not a reason to answer false: synonyms, spelling variants (for example organise and organize), abbreviations and compound paraphrases of the same relation are true.',
    'Answer false when one is strictly broader, narrower, inverse, a different relation, or only shares a domain or range; when unsure answer false.',
    'Reply with a JSON object only, mapping each item number as a string to true or false, for every item.',
  ].join(' '),
};

function propertyIndex(
  entries: readonly OaeiOracleProperty[],
): ReadonlyMap<string, OaeiOracleProperty> {
  return new Map(entries.map((entry) => [entry.id, entry]));
}

function propertyOrGhost(
  index: ReadonlyMap<string, OaeiOracleProperty>,
  id: string,
): OaeiOracleProperty {
  return (
    index.get(id) ?? {
      id,
      name: localName(id),
      kind: 'object',
      domain: '?',
      range: '?',
    }
  );
}

/** Build the strict verification prompt for one batch of proposed property assignments. */
export function buildOaeiPropertyOracleVerificationPrompt(
  inventory: OaeiOraclePropertyInventory,
  batch: readonly OaeiOracleAssignment[],
  profile: OaeiVerifyProfile = 'strict',
): OaeiOraclePrompt {
  const source = propertyIndex(inventory.source);
  const target = propertyIndex(inventory.target);
  const items = batch.map(
    (assignment, position) =>
      `${position + 1}. source ${propertyText(propertyOrGhost(source, assignment.source))} == target ${propertyText(propertyOrGhost(target, assignment.target))}`,
  );
  return Object.freeze({
    system: PROPERTY_VERIFY_SYSTEM_PROMPTS[profile],
    user: [
      'Candidate property equivalences:',
      ...items,
      '',
      'Return the JSON object mapping each item number to true or false now.',
    ].join('\n'),
  });
}
