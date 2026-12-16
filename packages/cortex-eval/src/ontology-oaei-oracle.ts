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

/** One unmatched class as the oracle sees it: its declared ID, display name and parents' names. */
export type OaeiOracleClass = {
  readonly id: string;
  readonly name: string;
  readonly parents: readonly string[];
};

/** The prompt inventory for one ontology pair. */
export type OaeiOracleInventory = {
  readonly matched: readonly { readonly source: string; readonly target: string }[];
  readonly source: readonly OaeiOracleClass[];
  readonly target: readonly OaeiOracleClass[];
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
  const classes = document.classes
    .filter((entry) => !matched.has(entry.id))
    .map((entry) => ({
      id: entry.id,
      name: labelOf(entry),
      parents: Object.freeze(
        [...new Set((entry.subClassOf ?? []).map(localName))].sort(codePointCompare),
      ),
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

function describeClass(entry: OaeiOracleClass): string {
  return entry.parents.length === 0
    ? `- ${entry.name}`
    : `- ${entry.name} (subclass of ${entry.parents.join(', ')})`;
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
function nameIndex(entries: readonly OaeiOracleClass[]): Map<string, string | null> {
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
export function parseOaeiOracleAssignments(
  content: string,
  inventory: OaeiOracleInventory,
): OaeiOracleParseReading {
  const answer = extractAnswer(content);
  if (!answer.ok) return Object.freeze({ ok: false as const, code: answer.code });
  const parsed = answer.value;
  const sourceIds = nameIndex(inventory.source);
  const targetIds = nameIndex(inventory.target);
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
