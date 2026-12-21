/**
 * The DISO-OAEI 2026 Task 1 completion arm: candidate-restricted class and individual matching,
 * prompt and parser.
 *
 * ## The individual zone
 *
 * The lexical individual zone in `proposeIndividuals` matches a key (label, qualifier-stripped
 * label, local name or qualifier-stripped alias) only when it is unique on both sides. Same-named
 * individuals -- a country code beside an ethnic group, a direction beside a rating, a unit
 * beside another unit of the same name -- share their key and are therefore left unmatched, and
 * the name alone cannot say which counterpart denotes the same thing. `buildDisoIndividualCompletionItems`
 * lists every unmatched source individual that shares such a key with at least one unmatched
 * target individual, together with the type and short alias text the converter kept, and the
 * individual prompt asks the model to choose only counterparts that denote the same thing.
 * `proposeIndividuals` lives here as well so the lexical zone and the candidate lists compute their
 * keys with one function instead of two copies that could drift.
 *
 * ## Why candidates instead of an inventory
 *
 * The lexical proposer in `alignment.ts` matches a label only when it names exactly one class on
 * each side. That leaves two kinds of class pair unproposed: a label that is ambiguous on one side
 * (`Person` exists twice in Brick, once in SmartEnv) and a pair whose labels share their words in a
 * different order or spelling (`Depot, ammunition` against `Ammunition Depot`). The Conference
 * oracle (`ontology-oaei-oracle.ts`) lists both whole vocabularies in one prompt; here that is
 * impossible — Brick has 2,303 classes and JC3IEDM 2,921, and the six Task 1 pairs would put
 * thousands of names into one call.
 *
 * So every source class that the lexical zone did not relate is given a closed candidate list by
 * deterministic rules: same folded label when that label is ambiguous on either side, otherwise
 * the top-k target classes by Jaccard similarity of camel-case/separator tokens, and finally the
 * classes sharing the same stemmed token bag. The model chooses the listed candidates that denote
 * the same concept — possibly several, because the DISO references align same-named entities
 * many-to-many, and possibly none. That bounds both the prompt and the failure mode: an invented
 * target cannot enter the alignment because the parser maps letters back to declared candidate IDs
 * and refuses anything else by kind. Each class line carries a compact namespace hint and its
 * item's rule tag so the model can use vocabulary and provenance evidence rather than the label
 * alone.
 *
 * ## What is pure arithmetic here
 *
 * Everything except the HTTP call and the JSON file I/O: the item builder, the prompt, the chunker
 * and the parser. It loads no model and reads no clock. The tool owns the client, the budget guard
 * and the usage tally, and the report states which model answered.
 */

import { codePointCompare, type OntologyDocument } from '@agentix-e/cortex-core/ontology';

/** Default candidate list depth per source class. */
export const DISO_COMPLETION_MAX_CANDIDATES = 10;

/** Default Jaccard threshold for the token-overlap rule. */
export const DISO_COMPLETION_JACCARD = 0.6;

/** Why a source class was listed: a shared ambiguous label, a token-overlap neighbourhood or the same token bag. */
export type DisoCompletionRule = 'ambiguous-label' | 'token-overlap' | 'token-bag';

/** One candidate target class. */
export type DisoCompletionCandidate = {
  readonly id: string;
  readonly label: string;
  readonly parents: readonly string[];
  /** The source ontology's definition or comment for this class, when it declares one. */
  readonly note?: string;
};

/** One source class awaiting a decision, with its closed candidate list. */
export type DisoCompletionItem = {
  readonly source: string;
  readonly label: string;
  readonly parents: readonly string[];
  /** The source ontology's definition or comment for this class, when it declares one. */
  readonly note?: string;
  readonly rule: DisoCompletionRule;
  readonly candidates: readonly DisoCompletionCandidate[];
};

/** Which source and target classes the lexical zone already relates. */
export type DisoCompletionMatched = {
  readonly sources: readonly string[];
  readonly targets: readonly string[];
};

/** Candidate-generation limits. */
export type DisoCompletionOptions = {
  readonly maxCandidates?: number;
  readonly jaccardThreshold?: number;
};

/** One individual entry as the DISO converter writes it: an IRI with a label, aliases and types. */
export type DisoIndividualEntry = {
  readonly id: string;
  readonly label?: string;
  readonly aliases?: readonly string[];
  readonly types?: readonly string[];
};

/** One candidate target individual offered for a source individual. */
export type DisoIndividualCompletionCandidate = {
  readonly id: string;
  readonly label: string;
  readonly types: readonly string[];
  readonly aliases: readonly string[];
};

/**
 * One unmatched source individual awaiting a decision, with the closed candidate list built from
 * the lexical individual keys it shares with unmatched target individuals.
 */
export type DisoIndividualCompletionItem = {
  readonly kind: 'individual';
  readonly source: string;
  readonly label: string;
  readonly types: readonly string[];
  readonly aliases: readonly string[];
  readonly rule: 'shared-key';
  readonly candidates: readonly DisoIndividualCompletionCandidate[];
};

/** Which source and target individuals the lexical zone already relates. */
export type DisoIndividualMatched = {
  readonly sources: readonly string[];
  readonly targets: readonly string[];
};

/** Candidate-generation limits for the individual zone. */
export type DisoIndividualCompletionOptions = {
  readonly maxCandidates?: number;
};

/** One correspondence found by the lexical individual zone. */
export type DisoIndividualPair = {
  readonly source: string;
  readonly target: string;
};

/** The two prompt halves, recorded so a reading names the exact text the model answered. */
export type DisoCompletionPrompt = {
  readonly system: string;
  readonly user: string;
};

/** How the model reports its answer: chosen letters or one boolean verdict per listed candidate. */
type DisoCompletionAnswerFormat = 'choices' | 'verdicts';

/** Which class evidence the prompt prints beside each label: names only, or names and definitions. */
type DisoCompletionClassContext = 'none' | 'definition';

/** One accepted correspondence, oriented from the source ontology to the target. */
export type DisoCompletionSelection = {
  readonly source: string;
  readonly target: string;
};

/** Entries in a model answer that were not accepted, counted by kind. */
export type DisoCompletionDropped = {
  readonly malformed: number;
  readonly outOfRange: number;
  readonly badChoice: number;
  readonly duplicateItem: number;
  readonly duplicateTarget: number;
  /** Valid choices beyond the best-ranked one on a single-choice lexical-neighbour list. */
  readonly extraChoice: number;
};

/** The reading of one completion answer: accepted selections or a named parse refusal. */
export type DisoCompletionParseReading =
  | { readonly ok: false; readonly code: 'unparsed' | 'not-an-object' | 'missing-matches' }
  | {
      readonly ok: true;
      readonly selections: readonly DisoCompletionSelection[];
      readonly dropped: DisoCompletionDropped;
    };

type ResolvedOptions = {
  readonly maxCandidates: number;
  readonly jaccardThreshold: number;
};

type TargetRecord = {
  readonly id: string;
  readonly label: string;
  readonly parents: readonly string[];
  readonly folded: string | null;
  readonly tokens: ReadonlySet<string>;
  readonly note: string | undefined;
};

function resolveOptions(options: DisoCompletionOptions): ResolvedOptions {
  const maxCandidates = options.maxCandidates ?? DISO_COMPLETION_MAX_CANDIDATES;
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > 26) {
    throw new RangeError(
      `maxCandidates must be an integer between 1 and 26, got ${JSON.stringify(maxCandidates)}`,
    );
  }
  const jaccardThreshold = options.jaccardThreshold ?? DISO_COMPLETION_JACCARD;
  if (!Number.isFinite(jaccardThreshold) || jaccardThreshold <= 0 || jaccardThreshold > 1) {
    throw new RangeError(
      `jaccardThreshold must be in (0, 1], got ${JSON.stringify(jaccardThreshold)}`,
    );
  }
  return Object.freeze({ maxCandidates, jaccardThreshold });
}

function localName(id: string): string {
  return id.slice(Math.max(id.lastIndexOf('#'), id.lastIndexOf('/')) + 1);
}

function labelOf(entry: { readonly id: string; readonly label?: string }): string {
  return entry.label ?? localName(entry.id);
}

function foldLabel(text: string): string | null {
  const folded = text.replace(/\s+/gu, ' ').trim().toLowerCase();
  return folded === '' ? null : folded;
}

/** Collapse the whitespace of a definition or comment; a blank note is absent. */
function normalizeNote(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const collapsed = text.replace(/\s+/gu, ' ').trim();
  return collapsed === '' ? undefined : collapsed;
}

/** Longest definition text printed beside one class; longer notes are truncated with an ellipsis. */
const DISO_COMPLETION_NOTE_MAX = 200;

function boundNote(text: string): string {
  const points = Array.from(text);
  return points.length <= DISO_COMPLETION_NOTE_MAX
    ? text
    : `${points.slice(0, DISO_COMPLETION_NOTE_MAX - 1).join('')}…`;
}

/**
 * Fold the two productive British spellings to their American form so that an abbreviation or
 * variant such as `ORGANISATION` meets `Organization` without any ontology-specific table.
 */
function foldSpelling(token: string): string {
  if (token.length > 6 && token.endsWith('isation')) return `${token.slice(0, -7)}ization`;
  if (token.length > 4 && token.endsWith('ise')) return `${token.slice(0, -3)}ize`;
  return token;
}

function tokenSet(text: string): ReadonlySet<string> {
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
    .replace(/[^A-Za-z0-9]+/gu, ' ');
  return new Set(
    spaced
      .split(' ')
      .filter((word) => word !== '')
      .map((word) => foldSpelling(word.toLowerCase())),
  );
}

/**
 * Normalise a token to its stem for the token-bag rule.
 *
 * Only inflectional endings are removed (plural -s/-es/-ies, -ing), so `CoolCommand` and
 * `Cooling Command`, `Depot, chemicals` and `Chemical Depot`, or `Rail facilities` and
 * `Rail Facility` reach the same bag. It is a generic English mechanic, not a per-ontology table.
 */
function stemToken(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length > 4 && token.endsWith('ing')) return token.slice(0, -3);
  if (token.length > 3 && token.endsWith('es')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

function tokenBag(tokens: ReadonlySet<string>): string {
  return [...new Set([...tokens].map(stemToken))].sort(codePointCompare).join(' ');
}

function parentsOf(entry: { readonly subClassOf?: readonly string[] }): readonly string[] {
  return Object.freeze(
    [...new Set((entry.subClassOf ?? []).map(localName))].sort(codePointCompare),
  );
}

/**
 * List the unmatched source classes that have at least one candidate, deterministically.
 *
 * A source class already related by the lexical zone (`matched.sources`) is skipped, and a target
 * class already related (`matched.targets`) never enters a candidate list. The rules are applied in
 * precedence order:
 *
 * 1. `ambiguous-label` — the folded label is shared with at least one unmatched target class and
 *    is not unique on both sides, which is exactly the case the lexical proposer abstains on.
 * 2. `token-overlap` — no ambiguous label match, and at least one target class reaches the Jaccard
 *    threshold on token sets (camel-case and separator boundaries split, case folded).
 * 3. `token-bag` — no pair above, and one or more target classes carry the same stemmed token set
 *    (inflectional suffixes removed), which catches the same name written in another order,
 *    plural or `-ing` form.
 *
 * Items and candidate lists are sorted by code point, so the output depends on the documents alone.
 */
export function buildDisoCompletionItems(
  source: OntologyDocument,
  target: OntologyDocument,
  matched: DisoCompletionMatched,
  options: DisoCompletionOptions = {},
): readonly DisoCompletionItem[] {
  const { maxCandidates, jaccardThreshold } = resolveOptions(options);
  const matchedSources = new Set(matched.sources);
  const matchedTargets = new Set(matched.targets);

  const sourceFolded = new Map<string, number>();
  for (const entry of source.classes) {
    const folded = foldLabel(labelOf(entry));
    if (folded !== null) sourceFolded.set(folded, (sourceFolded.get(folded) ?? 0) + 1);
  }

  const targets: TargetRecord[] = target.classes
    .filter((entry) => !matchedTargets.has(entry.id))
    .map((entry) => {
      const label = labelOf(entry);
      return {
        id: entry.id,
        label,
        parents: parentsOf(entry),
        folded: foldLabel(label),
        tokens: tokenSet(label),
        note: normalizeNote(entry.note),
      };
    });
  const targetById = new Map(targets.map((record) => [record.id, record]));
  const byFold = new Map<string, TargetRecord[]>();
  const byToken = new Map<string, TargetRecord[]>();
  const byBag = new Map<string, TargetRecord[]>();
  for (const record of targets) {
    if (record.folded !== null) {
      const list = byFold.get(record.folded);
      if (list === undefined) byFold.set(record.folded, [record]);
      else list.push(record);
    }
    for (const token of record.tokens) {
      const list = byToken.get(token);
      if (list === undefined) byToken.set(token, [record]);
      else list.push(record);
    }
    const bag = tokenBag(record.tokens);
    if (bag !== '') {
      const list = byBag.get(bag);
      if (list === undefined) byBag.set(bag, [record]);
      else list.push(record);
    }
  }

  const items: DisoCompletionItem[] = [];
  for (const entry of source.classes) {
    if (matchedSources.has(entry.id)) continue;
    const label = labelOf(entry);
    const folded = foldLabel(label);
    let rule: DisoCompletionRule | null = null;
    let chosen: TargetRecord[] = [];
    if (folded !== null) {
      const same = (byFold.get(folded) ?? []).filter((record) => record.id !== entry.id);
      // Every non-null folded label of `source.classes` was counted above, so the key exists.
      const sourceCount = sourceFolded.get(folded) as number;
      if (same.length > 0 && (same.length > 1 || sourceCount > 1)) {
        rule = 'ambiguous-label';
        chosen = [...same].sort((left, right) => codePointCompare(left.id, right.id));
      }
    }
    if (rule === null) {
      const tokens = tokenSet(label);
      if (tokens.size === 0) continue;
      const shared = new Map<string, number>();
      for (const token of tokens) {
        for (const record of byToken.get(token) ?? []) {
          shared.set(record.id, (shared.get(record.id) ?? 0) + 1);
        }
      }
      const scored: { readonly record: TargetRecord; readonly jaccard: number }[] = [];
      for (const [id, intersection] of shared) {
        if (id === entry.id) continue;
        const record = targetById.get(id) as TargetRecord;
        const union = tokens.size + record.tokens.size - intersection;
        const jaccard = intersection / union;
        if (jaccard >= jaccardThreshold) scored.push({ record, jaccard });
      }
      if (scored.length === 0) {
        const sameBag = (byBag.get(tokenBag(tokens)) ?? []).filter(
          (record) => record.id !== entry.id,
        );
        if (sameBag.length === 0) continue;
        rule = 'token-bag';
        chosen = [...sameBag].sort((left, right) => codePointCompare(left.id, right.id));
      } else {
        scored.sort(
          (left, right) =>
            right.jaccard - left.jaccard || codePointCompare(left.record.id, right.record.id),
        );
        rule = 'token-overlap';
        chosen = scored.map((one) => one.record);
      }
    }
    const sourceNote = normalizeNote(entry.note);
    items.push(
      Object.freeze({
        source: entry.id,
        label,
        parents: parentsOf(entry),
        ...(sourceNote === undefined ? {} : { note: sourceNote }),
        rule,
        candidates: Object.freeze(
          chosen.slice(0, maxCandidates).map((record) =>
            Object.freeze({
              id: record.id,
              label: record.label,
              parents: record.parents,
              ...(record.note === undefined ? {} : { note: record.note }),
            }),
          ),
        ),
      }),
    );
  }
  return Object.freeze(items.sort((left, right) => codePointCompare(left.source, right.source)));
}

/**
 * Admit the one-candidate ambiguous-label items that rest on structural evidence.
 *
 * A list of one candidate leaves the model no choice, so asking it is a wasted call and a
 * chance for an unmotivated abstention. The shared label alone is not enough to admit a pair
 * (the reference aligns only one of several same-named classes, so admitting every one-candidate
 * list adds judgeable false positives), but a source class that has at least one named superclass
 * is an internal node of the source hierarchy rather than a top-level alias or stub. That
 * structural anchor plus the exact shared label is enough to admit the single candidate
 * deterministically: every other one-candidate list (top-level classes and the token-overlap and
 * token-bag rules, whose labels differ and therefore carry no identity guarantee) and every
 * multi-candidate list still go to the model. The result is sorted by source and target IRI, so
 * it depends on the items alone.
 */
export function admitDisoCompletionItems(
  items: readonly DisoCompletionItem[],
): readonly DisoCompletionSelection[] {
  const selections: DisoCompletionSelection[] = [];
  for (const item of items) {
    if (item.rule !== 'ambiguous-label') continue;
    if (item.candidates.length !== 1) continue;
    if (item.parents.length === 0) continue;
    const candidate = item.candidates[0] as DisoCompletionCandidate;
    selections.push(Object.freeze({ source: item.source, target: candidate.id }));
  }
  return Object.freeze(
    selections.sort(
      (left, right) =>
        codePointCompare(left.source, right.source) || codePointCompare(left.target, right.target),
    ),
  );
}

/**
 * Resolve a multi-candidate list deterministically when its structure leaves one answer.
 *
 * The completion prompt already names the structural signals it wants the model to use; when a
 * list leaves exactly one reading of them, asking the model only adds sampling variance:
 *
 *  - identical candidates: every candidate has the same folded label and the same parent list,
 *    so the list holds indistinguishable duplicates and every one of them is selected;
 *  - unique namespace hint: exactly one candidate carries the same namespace hint as the source
 *    (`schema.org/Person` against `schema.org/Person`), which is the prompt's namespace rule;
 *  - unique parent: the source has named parents and exactly one candidate shares a parent name
 *    with it, which is the prompt's parent-context rule.
 *
 * The rules are tried in that order; a list none of them resolves stays with the model. The
 * result is sorted by source then target IRI and depends on the items alone.
 */
export function resolveDisoCompletionItems(
  items: readonly DisoCompletionItem[],
): readonly DisoCompletionSelection[] {
  const selections: DisoCompletionSelection[] = [];
  for (const item of items) {
    if (item.candidates.length < 2) continue;
    const candidates = item.candidates as readonly DisoCompletionCandidate[];
    let resolved: readonly string[] | null = null;
    const sourceLabel = foldLabel(item.label);
    const firstParents = [...(candidates[0] as DisoCompletionCandidate).parents]
      .sort(codePointCompare)
      .join('\u0001');
    const identical =
      sourceLabel !== null &&
      candidates.every(
        (candidate) =>
          foldLabel(candidate.label) === sourceLabel &&
          [...candidate.parents].sort(codePointCompare).join('\u0001') === firstParents,
      );
    if (identical) {
      resolved = candidates.map((candidate) => candidate.id);
    }
    if (resolved === null) {
      const sourceHint = iriHint(item.source);
      const hintMatches = candidates.filter((candidate) => iriHint(candidate.id) === sourceHint);
      if (hintMatches.length === 1) resolved = [hintMatches[0]!.id];
    }
    if (resolved === null && item.parents.length > 0) {
      const parents = new Set(item.parents);
      const parentMatches = candidates.filter((candidate) =>
        candidate.parents.some((parent) => parents.has(parent)),
      );
      if (parentMatches.length === 1) resolved = [parentMatches[0]!.id];
    }
    if (resolved === null) continue;
    for (const target of resolved) {
      selections.push(Object.freeze({ source: item.source, target }));
    }
  }
  return Object.freeze(
    selections.sort(
      (left, right) =>
        codePointCompare(left.source, right.source) || codePointCompare(left.target, right.target),
    ),
  );
}

/** The two fields the chunker and the parser read, so class and individual items share them. */
type DisoCompletionItemShape = {
  readonly source: string;
  readonly rule?: string;
  readonly candidates: readonly { readonly id: string }[];
};

/** Split items into batches of at most `batchSize`, preserving order. */
export function chunkDisoCompletionItems<I extends DisoCompletionItemShape>(
  items: readonly I[],
  batchSize: number,
): readonly (readonly I[])[] {
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError(`batchSize must be a positive integer, got ${JSON.stringify(batchSize)}`);
  }
  const batches: (readonly I[])[] = [];
  for (let start = 0; start < items.length; start += batchSize) {
    batches.push(Object.freeze(items.slice(start, start + batchSize)));
  }
  return Object.freeze(batches);
}

const COMPLETION_SYSTEM_PROMPT = [
  'You match classes between two ontologies.',
  'For each numbered source class you are given a closed list of candidate target classes labelled a, b, ... and a rule tag naming how the list was built.',
  'Each class is shown as: label [namespace hint] (subclass of parents).',
  'Choose every candidate that denotes the same concept as the source class.',
  'An ambiguous-label list holds candidates with the same name as the source: choose a candidate only when its namespace hint or parent context supports the equivalence, and choose several only when several same-named counterparts are genuinely equivalent; a shared name alone is not enough.',
  'A token-overlap or token-bag list holds lexical neighbours: choose at most one candidate, the one whose words carry the source concept (for example GetOccupancyCommand matches Occupancy Command).',
  'Prefer candidates whose namespace hint matches the source namespace hint or whose parents match the source parents.',
  'Choose none only when no listed candidate denotes the same concept.',
  'Different source classes may choose the same candidate, and one source class may choose several candidates. Never choose a candidate that is not listed.',
  'Reply with a JSON object only: {"matches":[{"item":1,"choices":["a"]},{"item":2,"choices":[]}]} covering every item.',
].join(' ');

/**
 * The independent-adjudication prompt: the same closed candidate lists and evidence, but every
 * listed candidate must receive a boolean verdict of its own instead of a shared letter list.
 *
 * A single `choices` list lets one answer stand for the whole item: the model writes the best
 * candidate and never states a verdict on the others, and the reasoning line under-selected one
 * of several gold counterparts on every multi-candidate same-name list in run 50698033901. Asking
 * for one boolean per candidate makes each candidate a separate question, which is the binary
 * oracle shape the ontology-matching oracle literature uses, so several equivalent counterparts
 * are marked true independently rather than compared against each other. The item text, the
 * candidate order and the rule guidance are unchanged.
 */
const COMPLETION_VERDICT_SYSTEM_PROMPT = [
  'You match classes between two ontologies.',
  'For each numbered source class you are given a closed list of candidate target classes labelled a, b, ... and a rule tag naming how the list was built.',
  'Each class is shown as: label [namespace hint] (subclass of parents).',
  'Judge every listed candidate independently: decide for each candidate on its own whether it denotes the same concept as the source class, and report a true or false verdict for it.',
  'Do not pick one best candidate: several listed candidates may denote the same concept, and marking one true does not make another false.',
  'An ambiguous-label list holds candidates with the same name as the source: mark a candidate true only when its namespace hint or parent context supports the equivalence; a shared name alone is not enough.',
  'A token-overlap or token-bag list holds lexical neighbours: mark at most one candidate true, the one whose words carry the source concept (for example GetOccupancyCommand matches Occupancy Command).',
  'Prefer candidates whose namespace hint matches the source namespace hint or whose parents match the source parents.',
  'Mark every candidate false only when none listed denotes the same concept. Never mark a candidate true that is not listed.',
  'Reply with a JSON object only: {"matches":[{"item":1,"verdicts":[true,false]},{"item":2,"verdicts":[false]}]} where each verdicts array has exactly one boolean per listed candidate in order a, b, ... and every item is covered.',
].join(' ');

/**
 * A short namespace hint for a class IRI: the last meaningful namespace segment and the local
 * name, e.g. `foaf/Person`, `BrickTag#Active`, `unit/SEC`, `JC3IEDM#ACTION`. It lets the model
 * recognise that two same-labelled classes come from the same vocabulary (schema.org to
 * schema.org, foaf to foaf) without paying for a full IRI in every prompt line.
 */
function iriHint(id: string): string {
  const hash = id.lastIndexOf('#');
  const local = hash >= 0 ? id.slice(hash + 1) : id.slice(id.lastIndexOf('/') + 1);
  const head = hash >= 0 ? id.slice(0, hash) : id.slice(0, id.length - local.length);
  const segments = head
    .split('/')
    .filter((segment) => segment !== '' && !/^https?:$/u.test(segment));
  let name = segments.pop() ?? '';
  if (/^\d+(\.\d+)*$/u.test(name)) name = segments.pop() ?? name;
  name = name.replace(/\.(owl|rdf|rdfs|ttl|xml)$/u, '');
  return name === '' ? local : `${name}${hash >= 0 ? '#' : '/'}${local}`;
}

function describeClass(
  label: string,
  parents: readonly string[],
  id: string,
  note?: string,
  classContext: DisoCompletionClassContext = 'none',
): string {
  const named = `${label} [${iriHint(id)}]`;
  const described = parents.length === 0 ? named : `${named} (subclass of ${parents.join(', ')})`;
  if (classContext !== 'definition' || note === undefined) return described;
  const normalized = normalizeNote(note);
  if (normalized === undefined) return described;
  return `${described} (definition: ${boundNote(normalized)})`;
}

/** Build the prompt for one batch of items of a pair. */
export function buildDisoCompletionPrompt(
  pairId: string,
  items: readonly DisoCompletionItem[],
  format: DisoCompletionAnswerFormat = 'choices',
  classContext: DisoCompletionClassContext = 'none',
): DisoCompletionPrompt {
  const lines: string[] = [];
  items.forEach((item, position) => {
    lines.push(
      `${position + 1}. source: ${describeClass(item.label, item.parents, item.source, item.note, classContext)} [${item.rule}]`,
    );
    item.candidates.forEach((candidate, index) => {
      lines.push(
        `   ${String.fromCharCode(97 + index)}) ${describeClass(candidate.label, candidate.parents, candidate.id, candidate.note, classContext)}`,
      );
    });
  });
  return Object.freeze({
    system: format === 'verdicts' ? COMPLETION_VERDICT_SYSTEM_PROMPT : COMPLETION_SYSTEM_PROMPT,
    user: [`Pair: ${pairId}`, 'Items:', ...lines, '', 'Return the JSON object now.'].join('\n'),
  });
}

type ExtractResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly code: 'unparsed' | 'not-an-object' };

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
    // The slice begins with `{`, so a successful parse is always a JSON object.
    return {
      ok: true,
      value: JSON.parse(content.slice(start, end + 1)) as Record<string, unknown>,
    };
  } catch {
    return Object.freeze({ ok: false as const, code: 'unparsed' });
  }
}

function emptyDropped(): DisoCompletionDropped {
  return Object.freeze({
    malformed: 0,
    outOfRange: 0,
    badChoice: 0,
    duplicateItem: 0,
    duplicateTarget: 0,
    extraChoice: 0,
  });
}

/**
 * Read one completion answer back into declared candidate IDs.
 *
 * The answer is a JSON object whose `matches` array carries entries with an item number and
 * either `choices` (an array of candidate letters, possibly empty), the single-letter `choice`
 * form or the independent-adjudication `verdicts` array (one boolean per listed candidate, in
 * candidate order; a null verdicts value is an abstention, while a non-array or a wrong-length
 * array is a `badChoice` and the item is refused, and a non-boolean verdict is a `badChoice` and
 * that verdict is dropped). A class may match
 * several listed candidates (several same-named counterparts in the target) and several source
 * classes may match the same candidate (several same-named source classes), so the parser does
 * not impose one-to-one uniqueness; it only maps letters or verdict positions back to the
 * candidates declared for that item. It accepts the object whole or between its first `{` and
 * last `}`, refuses an answer without a `matches` array by name, and counts every rejected entry
 * by kind: `malformed` (not an object), `outOfRange` (item not an integer in 1..items.length),
 * `badChoice` (a choice that is not a listed candidate letter), `duplicateItem` (the same item
 * answered twice), `duplicateTarget` (the same candidate repeated inside one item) and
 * `extraChoice` (a valid choice beyond the best-ranked one on a `token-overlap` or `token-bag`
 * list, whose prompt asks for at most one candidate: the candidate list is already ranked by
 * score, so the lowest index answers the question the model was asked). A null, empty-string,
 * empty-list or missing choice is an abstention, not a rejection.
 */
export function parseDisoCompletion<I extends DisoCompletionItemShape>(
  content: string,
  items: readonly I[],
): DisoCompletionParseReading {
  const answer = extractAnswer(content);
  if (!answer.ok) return Object.freeze({ ok: false as const, code: answer.code });
  const matches: unknown = answer.value.matches;
  if (!Array.isArray(matches)) {
    return Object.freeze({ ok: false as const, code: 'missing-matches' as const });
  }
  const seenItems = new Set<number>();
  const selections: DisoCompletionSelection[] = [];
  const dropped = {
    malformed: 0,
    outOfRange: 0,
    badChoice: 0,
    duplicateItem: 0,
    duplicateTarget: 0,
    extraChoice: 0,
  };
  for (const entry of matches) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      dropped.malformed += 1;
      continue;
    }
    const record = entry as Record<string, unknown>;
    const itemNumber = record.item;
    if (
      typeof itemNumber !== 'number' ||
      !Number.isInteger(itemNumber) ||
      itemNumber < 1 ||
      itemNumber > items.length
    ) {
      dropped.outOfRange += 1;
      continue;
    }
    const raw = record.choices !== undefined ? record.choices : record.choice;
    const rawVerdicts = record.verdicts;
    // A verdict answer carries one boolean per listed candidate in candidate order; `choices`
    // keeps precedence when both keys appear.
    const verdictMode = raw === undefined && rawVerdicts !== undefined;
    if (verdictMode) {
      if (rawVerdicts === null) continue;
      if (!Array.isArray(rawVerdicts)) {
        dropped.badChoice += 1;
        continue;
      }
    } else if (raw === null || raw === undefined || raw === '') {
      continue;
    }
    const rawChoices = verdictMode ? [] : Array.isArray(raw) ? raw : [raw];
    if (!verdictMode && rawChoices.length === 0) continue;
    if (seenItems.has(itemNumber)) {
      dropped.duplicateItem += 1;
      continue;
    }
    const item = items[itemNumber - 1] as I;
    const singleChoice = item.rule === 'token-overlap' || item.rule === 'token-bag';
    const chosen: { readonly index: number; readonly target: string }[] = [];
    const seenTargets = new Set<string>();
    if (verdictMode) {
      const verdicts = rawVerdicts as readonly unknown[];
      if (verdicts.length !== item.candidates.length) {
        dropped.badChoice += 1;
        continue;
      }
      verdicts.forEach((verdict, index) => {
        if (typeof verdict !== 'boolean') {
          dropped.badChoice += 1;
          return;
        }
        if (!verdict) return;
        const candidate = item.candidates[index] as I['candidates'][number];
        chosen.push({ index, target: candidate.id });
      });
    } else {
      for (const rawChoice of rawChoices) {
        if (typeof rawChoice !== 'string') {
          dropped.badChoice += 1;
          continue;
        }
        const letter = rawChoice.trim().toLowerCase();
        const index = letter.length === 1 ? letter.charCodeAt(0) - 97 : -1;
        if (index < 0 || index >= item.candidates.length) {
          dropped.badChoice += 1;
          continue;
        }
        const candidate = item.candidates[index] as I['candidates'][number];
        if (seenTargets.has(candidate.id)) {
          dropped.duplicateTarget += 1;
          continue;
        }
        seenTargets.add(candidate.id);
        chosen.push({ index, target: candidate.id });
      }
    }
    // The prompt asks a lexical-neighbour list for at most one candidate; when the model names
    // several, the ranked candidate list decides which one it selected rather than a coin flip.
    if (singleChoice && chosen.length > 1) {
      chosen.sort((left, right) => left.index - right.index);
      dropped.extraChoice += chosen.length - 1;
      chosen.splice(1);
    }
    if (chosen.length === 0) continue;
    seenItems.add(itemNumber);
    for (const selection of chosen) {
      selections.push(Object.freeze({ source: item.source, target: selection.target }));
    }
  }
  selections.sort((left, right) => codePointCompare(left.source, right.source));
  return Object.freeze({
    ok: true as const,
    selections: Object.freeze(selections),
    dropped: Object.freeze(dropped),
  });
}

/** A zeroed dropped counter, exported for callers that accumulate across calls. */
export function emptyDisoCompletionDropped(): DisoCompletionDropped {
  return emptyDropped();
}

/** Fold a name to its alphanumeric lowercase key: `Country_AO_ANGOLA` and `angola` share `angola`. */
function normalizeName(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * A trailing parenthetical qualifier on a name is a disambiguator, not part of the name:
 * `Hour (unit of temporal duration)` and `Hour` denote the same individual, and the alias
 * `Croatia (local name: Hrvatska)` names Croatia. Stripping it adds an alternate key; uniqueness
 * on both sides still decides whether that key may be used.
 */
const TRAILING_QUALIFIER = /\s*\([^()]*\)\s*$/u;

function unqualified(text: string): string | null {
  const stripped = text.replace(TRAILING_QUALIFIER, '').trim();
  return stripped === '' ? null : stripped;
}

function individualLabel(entry: DisoIndividualEntry): string {
  const label: unknown = (entry as { readonly label?: unknown }).label;
  return typeof label === 'string' && label !== '' ? label : localName(entry.id);
}

/**
 * Every lexical key of one individual: its label (or local name when unlabelled), the label
 * without a trailing qualifier, and each short alias with and without a trailing qualifier.
 * Non-string aliases and empty keys are skipped, so a malformed fixture cannot invent a key.
 */
function individualKeys(entry: DisoIndividualEntry | null | undefined): readonly string[] {
  if (
    entry === null ||
    entry === undefined ||
    typeof entry !== 'object' ||
    typeof entry.id !== 'string' ||
    entry.id === ''
  ) {
    return [];
  }
  const primary = individualLabel(entry);
  const keys = new Set<string>();
  const add = (text: unknown): void => {
    if (typeof text !== 'string') return;
    const key = normalizeName(text);
    if (key !== '') keys.add(key);
  };
  add(primary);
  const base = unqualified(primary);
  if (base !== null) add(base);
  const aliases: unknown = (entry as { readonly aliases?: unknown }).aliases;
  if (Array.isArray(aliases)) {
    for (const alias of aliases as readonly unknown[]) {
      add(alias);
      if (typeof alias === 'string') {
        const aliasBase = unqualified(alias);
        if (aliasBase !== null) add(aliasBase);
      }
    }
  }
  return [...keys];
}

function individualTypes(entry: DisoIndividualEntry): readonly string[] {
  const types: unknown = (entry as { readonly types?: unknown }).types;
  if (!Array.isArray(types)) return Object.freeze([]);
  const names = new Set<string>();
  for (const kind of types as readonly unknown[]) {
    if (typeof kind === 'string' && kind !== '') names.add(localName(kind));
  }
  return Object.freeze([...names].sort(codePointCompare));
}

function individualAliases(entry: DisoIndividualEntry): readonly string[] {
  const aliases: unknown = (entry as { readonly aliases?: unknown }).aliases;
  if (!Array.isArray(aliases)) return Object.freeze([]);
  const names = new Set<string>();
  for (const alias of aliases as readonly unknown[]) {
    if (typeof alias === 'string' && alias !== '') names.add(alias);
  }
  return Object.freeze([...names]);
}

/**
 * Pair individuals whose lexical key is unique on both sides.
 *
 * An individual's keys are its label (or local name when unlabelled), the label without a
 * trailing parenthetical qualifier, and each short alias with and without such a qualifier. A key
 * shared by two entities on either side is ambiguous and never matched; an edge is proposed for
 * every key held by exactly one source and exactly one target. The DISO references align
 * same-named entities many-to-many, so one entity may hold several edges through different keys
 * (a JC3IEDM code `LUX` meets both the unit `lux` and `Country_LU_LUXEMBOURG` through its label
 * and its "Luxembourg" alias); uniqueness is enforced per key, not by a one-edge degree limit,
 * and an exact repeated pair coming from two keys is emitted once.
 */
export function proposeIndividuals(
  sourceIndividuals: readonly DisoIndividualEntry[],
  targetIndividuals: readonly DisoIndividualEntry[],
): readonly DisoIndividualPair[] {
  const source: readonly DisoIndividualEntry[] = Array.isArray(sourceIndividuals)
    ? sourceIndividuals
    : [];
  const target: readonly DisoIndividualEntry[] = Array.isArray(targetIndividuals)
    ? targetIndividuals
    : [];
  const collect = (entries: readonly DisoIndividualEntry[]) => {
    const byKey = new Map<string, { count: number; id: string }>();
    for (const entry of entries) {
      for (const key of individualKeys(entry)) {
        const current = byKey.get(key);
        if (current === undefined) byKey.set(key, { count: 1, id: entry.id });
        else current.count += 1;
      }
    }
    return byKey;
  };
  const sourceByKey = collect(source);
  const targetByKey = collect(target);
  const seen = new Set<string>();
  const pairs: DisoIndividualPair[] = [];
  for (const [key, left] of sourceByKey) {
    if (left.count !== 1) continue;
    const right = targetByKey.get(key);
    if (right === undefined || right.count !== 1) continue;
    const id = `${left.id}\u0000${right.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    pairs.push(Object.freeze({ source: left.id, target: right.id }));
  }
  return Object.freeze(pairs);
}

/**
 * The folded, qualifier-stripped label of an individual, or null when nothing is left. This is
 * the identity anchor a one-candidate item is checked against.
 */
function labelBaseKey(entry: DisoIndividualEntry): string | null {
  const base = unqualified(individualLabel(entry));
  if (base === null) return null;
  const key = normalizeName(base);
  return key === '' ? null : key;
}

function isNumericSuffixOf(local: string, base: string): boolean {
  const prefix = `${base}-`;
  if (!local.startsWith(prefix)) return false;
  return /^\d+$/.test(local.slice(prefix.length));
}

/**
 * Whether a one-candidate individual item may be offered to the model.
 *
 * A list of one gives the model no choice, so it admits only a candidate anchored in identity
 * rather than in a shared alias text:
 *
 *  - the label bases (qualifier stripped, folded to alphanumerics) must be equal; a match held
 *    only through a short alias (`AGO` with alias "Angola" against `ANGOLA`) is refused because
 *    the label names a different member of a same-named cluster;
 *  - when the candidate's IRI local name also names an unsuffixed source individual, a
 *    numeric-suffixed variant of that name (`N-1` beside `N`) is refused: the exact local name is
 *    the identity tie, and a suffixed sibling cannot claim it through its label alone. IRI local
 *    names compare case-sensitively, so a unit `METRE-1` against a target local name `metre`
 *    keeps its item.
 */
function admitsSingleIndividualCandidate(
  entry: DisoIndividualEntry,
  candidate: DisoIndividualEntry,
  sourceLocals: ReadonlySet<string>,
): boolean {
  const sourceLabel = labelBaseKey(entry);
  if (sourceLabel === null || sourceLabel !== labelBaseKey(candidate)) return false;
  const candidateLocal = localName(candidate.id);
  const sourceLocal = localName(entry.id);
  if (sourceLocal !== candidateLocal && sourceLocals.has(candidateLocal)) {
    if (isNumericSuffixOf(sourceLocal, candidateLocal)) return false;
  }
  return true;
}

/**
 * List every unmatched source individual whose lexical key is shared with an unmatched target
 * individual, with the closed candidate list and the type/alias context the converter kept.
 *
 * A key qualifies only when it is ambiguous on at least one side (held by more than one source or
 * more than one target individual); a key unique on both sides was already proposed by
 * `proposeIndividuals` and produces no item. Matched sources are skipped, matched targets never
 * enter a candidate list, and candidates are deduplicated by id, sorted by code point and capped
 * at `maxCandidates`. A list that holds exactly one candidate passes the stricter admission check
 * in `admitsSingleIndividualCandidate`; a multi-candidate list is offered as is. Non-object entries
 * and entries without a non-empty string id are skipped.
 */
export function buildDisoIndividualCompletionItems(
  sourceIndividuals: readonly DisoIndividualEntry[],
  targetIndividuals: readonly DisoIndividualEntry[],
  matched: DisoIndividualMatched,
  options: DisoIndividualCompletionOptions = {},
): readonly DisoIndividualCompletionItem[] {
  const maxCandidates = options.maxCandidates ?? DISO_COMPLETION_MAX_CANDIDATES;
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > 26) {
    throw new RangeError(
      `maxCandidates must be an integer between 1 and 26, got ${JSON.stringify(maxCandidates)}`,
    );
  }
  const matchedSources = new Set(matched.sources);
  const matchedTargets = new Set(matched.targets);
  const source = Array.isArray(sourceIndividuals) ? sourceIndividuals : [];
  const target = Array.isArray(targetIndividuals) ? targetIndividuals : [];
  const sourceByKey = new Map<string, number>();
  const sourceLocals = new Set<string>();
  for (const entry of source) {
    if (
      entry !== null &&
      typeof entry === 'object' &&
      typeof entry.id === 'string' &&
      entry.id !== ''
    ) {
      sourceLocals.add(localName(entry.id));
    }
    for (const key of individualKeys(entry)) {
      sourceByKey.set(key, (sourceByKey.get(key) ?? 0) + 1);
    }
  }
  const targetByKey = new Map<string, DisoIndividualEntry[]>();
  for (const entry of target) {
    for (const key of individualKeys(entry)) {
      const list = targetByKey.get(key);
      if (list === undefined) targetByKey.set(key, [entry]);
      else list.push(entry);
    }
  }
  const items: DisoIndividualCompletionItem[] = [];
  for (const entry of source) {
    const keys = individualKeys(entry);
    if (keys.length === 0) continue;
    if (matchedSources.has(entry.id)) continue;
    const chosen = new Map<string, DisoIndividualEntry>();
    for (const key of keys) {
      const targets = targetByKey.get(key);
      if (targets === undefined) continue;
      if (targets.length === 1 && sourceByKey.get(key) === 1) continue;
      for (const candidate of targets) {
        if (!matchedTargets.has(candidate.id)) chosen.set(candidate.id, candidate);
      }
    }
    if (chosen.size === 0) continue;
    const pooled = [...chosen.values()].sort((left, right) => codePointCompare(left.id, right.id));
    if (pooled.length === 1 && !admitsSingleIndividualCandidate(entry, pooled[0]!, sourceLocals)) {
      continue;
    }
    const candidates = pooled.slice(0, maxCandidates).map((candidate) =>
      Object.freeze({
        id: candidate.id,
        label: individualLabel(candidate),
        types: individualTypes(candidate),
        aliases: individualAliases(candidate),
      }),
    );
    items.push(
      Object.freeze({
        kind: 'individual' as const,
        source: entry.id,
        label: individualLabel(entry),
        types: individualTypes(entry),
        aliases: individualAliases(entry),
        rule: 'shared-key' as const,
        candidates: Object.freeze(candidates),
      }),
    );
  }
  return Object.freeze(items.sort((left, right) => codePointCompare(left.source, right.source)));
}

/**
 * Admit the one-candidate individual items whose labels match and that carry no alias text.
 *
 * A list of one candidate gives the model no choice. A shared label alone is not enough to admit
 * one (same-named individuals exist on both sides, and the reference aligns only some of them), so
 * this rule requires positive name evidence: both the source and the candidate have no short alias
 * text, and their labels fold to the same name. An item with alias text on either side stays with
 * the model because the alias may name a different member of the same-name cluster (a JC3IEDM
 * code `LOW-1` with a usage description is not the tag `Low`). One refinement: when the source
 * and candidate labels are identical after whitespace folding (same spelling and same case), the
 * descriptive source alias no longer vetoes admission, provided the candidate is alias-free and
 * the source local name carries no `-N` numbering (a numbered local name such as `S-2` still
 * names one member of a cluster). The result is sorted by source and target IRI, so it depends on
 * the items alone.
 */
function exactName(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

function isNumberedLocalName(id: string): boolean {
  return /-\d+$/u.test(localName(id));
}

export function admitDisoIndividualCompletionItems(
  items: readonly DisoIndividualCompletionItem[],
): readonly DisoCompletionSelection[] {
  const selections: DisoCompletionSelection[] = [];
  for (const item of items) {
    if (item.candidates.length !== 1) continue;
    const candidate = item.candidates[0] as DisoIndividualCompletionCandidate;
    if (candidate.aliases.length !== 0) continue;
    const aliasFree = item.aliases.length === 0;
    const foldedMatch = normalizeName(item.label) === normalizeName(candidate.label);
    const exactMatch =
      exactName(item.label) === exactName(candidate.label) && !isNumberedLocalName(item.source);
    if (!(aliasFree ? foldedMatch : exactMatch)) continue;
    selections.push(Object.freeze({ source: item.source, target: candidate.id }));
  }
  return Object.freeze(
    selections.sort(
      (left, right) =>
        codePointCompare(left.source, right.source) || codePointCompare(left.target, right.target),
    ),
  );
}

const INDIVIDUAL_COMPLETION_SYSTEM_PROMPT = [
  'You match individuals (named things such as countries, units, currencies, ranks and codes) between two ontologies.',
  'For each numbered source individual you are given a closed list of candidate target individuals labelled a, b, ... and a rule tag naming how the list was built.',
  'Each individual is shown as: label [namespace hint] (type: ...; alias: ...).',
  'Choose every candidate that denotes the same real-world thing as the source individual.',
  'A shared-key list holds candidates that share a name or a short alias with the source: a shared name alone is not enough, because several same-named individuals can exist on one side; use the alias text and the type to tell them apart.',
  'Choose several only when several listed counterparts genuinely denote the same thing; choose none when no listed candidate does -- an abstention is expected when the shared name belongs to different things.',
  'Never choose a candidate that is not listed.',
  'Reply with a JSON object only: {"matches":[{"item":1,"choices":["a"]},{"item":2,"choices":[]}]} covering every item.',
].join(' ');

/** The independent-adjudication prompt for individual shared-key lists. */
const INDIVIDUAL_COMPLETION_VERDICT_SYSTEM_PROMPT = [
  'You match individuals (named things such as countries, units, currencies, ranks and codes) between two ontologies.',
  'For each numbered source individual you are given a closed list of candidate target individuals labelled a, b, ... and a rule tag naming how the list was built.',
  'Each individual is shown as: label [namespace hint] (type: ...; alias: ...).',
  'Judge every listed candidate independently: decide for each candidate on its own whether it denotes the same real-world thing as the source individual, and report a true or false verdict for it.',
  'Do not pick one best candidate: several listed candidates may denote the same thing, and marking one true does not make another false.',
  'A shared-key list holds candidates that share a name or a short alias with the source: a shared name alone is not enough, because several same-named individuals can exist on one side; use the alias text and the type to tell them apart.',
  'Mark a candidate true only when the alias text and type support it; mark every candidate false when none listed does -- an abstention is expected when the shared name belongs to different things. Never mark a candidate true that is not listed.',
  'Reply with a JSON object only: {"matches":[{"item":1,"verdicts":[true,false]},{"item":2,"verdicts":[false]}]} where each verdicts array has exactly one boolean per listed candidate in order a, b, ... and every item is covered.',
].join(' ');

function describeIndividual(
  label: string,
  types: readonly string[],
  aliases: readonly string[],
  id: string,
): string {
  const details: string[] = [];
  if (types.length > 0) details.push(`type: ${types.join(', ')}`);
  if (aliases.length > 0) details.push(`alias: ${aliases.join(' | ')}`);
  const named = `${label} [${iriHint(id)}]`;
  return details.length === 0 ? named : `${named} (${details.join('; ')})`;
}

/** Build the prompt for one batch of individual items of a pair. */
export function buildDisoIndividualCompletionPrompt(
  pairId: string,
  items: readonly DisoIndividualCompletionItem[],
  format: DisoCompletionAnswerFormat = 'choices',
): DisoCompletionPrompt {
  const lines: string[] = [];
  items.forEach((item, position) => {
    lines.push(
      `${position + 1}. source: ${describeIndividual(item.label, item.types, item.aliases, item.source)} [${item.rule}]`,
    );
    item.candidates.forEach((candidate, index) => {
      lines.push(
        `   ${String.fromCharCode(97 + index)}) ${describeIndividual(candidate.label, candidate.types, candidate.aliases, candidate.id)}`,
      );
    });
  });
  return Object.freeze({
    system:
      format === 'verdicts'
        ? INDIVIDUAL_COMPLETION_VERDICT_SYSTEM_PROMPT
        : INDIVIDUAL_COMPLETION_SYSTEM_PROMPT,
    user: [`Pair: ${pairId}`, 'Items:', ...lines, '', 'Return the JSON object now.'].join('\n'),
  });
}

/**
 * One named entity the same-name extension pass reads: a class or an individual.
 *
 * The extension pass starts from a source entity the alignment already relates to a same-named
 * target and asks whether a second, still unclaimed same-kind target of the same folded name is a
 * genuine counterpart too. The DISO references align same-named entities many-to-many, so a
 * source that already met one same-named target can still meet another; the shared name alone
 * does not decide it, which is why the model answers the closed list.
 */
export type DisoExtensionEntity = {
  readonly id: string;
  readonly label?: string;
  readonly subClassOf?: readonly string[];
  readonly note?: string;
  readonly aliases?: readonly string[];
  readonly types?: readonly string[];
};

/** One ontology side of the extension pass: its document classes and its individual inventory. */
export type DisoExtensionOntology = {
  readonly document: OntologyDocument;
  readonly individuals?: readonly DisoIndividualEntry[];
};

/** One target entity offered to the extension pass, with the evidence the prompt prints. */
export type DisoExtensionCandidate = {
  readonly id: string;
  readonly kind: 'class' | 'individual';
  readonly label: string;
  readonly parents: readonly string[];
  readonly note?: string;
  readonly types: readonly string[];
  readonly aliases: readonly string[];
};

/**
 * One already-matched source entity awaiting a decision on its unclaimed same-name counterparts:
 * the target(s) it is already related to and the closed list of unclaimed same-kind targets that
 * carry the same folded name.
 */
export type DisoExtensionItem = {
  readonly source: string;
  readonly kind: 'class' | 'individual';
  readonly label: string;
  readonly parents: readonly string[];
  readonly note?: string;
  readonly types: readonly string[];
  readonly aliases: readonly string[];
  readonly existing: readonly DisoExtensionCandidate[];
  readonly rule: 'same-name-extension';
  readonly candidates: readonly DisoExtensionCandidate[];
};

type ExtensionEntity = {
  readonly kind: 'class' | 'individual';
  readonly id: string;
  readonly label: string;
  readonly folded: string | null;
  readonly parents: readonly string[];
  readonly note: string | undefined;
  readonly types: readonly string[];
  readonly aliases: readonly string[];
};

function extensionCandidateOf(entity: ExtensionEntity): DisoExtensionCandidate {
  return Object.freeze({
    id: entity.id,
    kind: entity.kind,
    label: entity.label,
    parents: entity.parents,
    ...(entity.note === undefined ? {} : { note: entity.note }),
    types: entity.types,
    aliases: entity.aliases,
  });
}

function collectExtensionEntities(ontology: DisoExtensionOntology): readonly ExtensionEntity[] {
  const entities: ExtensionEntity[] = [];
  const classes = ontology.document.classes;
  if (Array.isArray(classes)) {
    for (const entry of classes) {
      if (
        entry === null ||
        typeof entry !== 'object' ||
        typeof entry.id !== 'string' ||
        entry.id === ''
      ) {
        continue;
      }
      const label = labelOf(entry);
      entities.push({
        kind: 'class',
        id: entry.id,
        label,
        folded: foldLabel(label),
        parents: parentsOf(entry),
        note: normalizeNote(entry.note),
        types: Object.freeze([]),
        aliases: Object.freeze([]),
      });
    }
  }
  const individuals = ontology.individuals;
  if (Array.isArray(individuals)) {
    for (const entry of individuals) {
      if (
        entry === null ||
        typeof entry !== 'object' ||
        typeof entry.id !== 'string' ||
        entry.id === ''
      ) {
        continue;
      }
      const label = individualLabel(entry);
      entities.push({
        kind: 'individual',
        id: entry.id,
        label,
        folded: foldLabel(label),
        parents: Object.freeze([]),
        note: undefined,
        types: individualTypes(entry),
        aliases: individualAliases(entry),
      });
    }
  }
  return entities;
}

function sameNameKindPair(source: ExtensionEntity, target: ExtensionEntity): boolean {
  return (
    source.kind === target.kind &&
    source.folded !== null &&
    source.folded === target.folded &&
    source.id !== target.id
  );
}

/**
 * List every already-matched source entity that has at least one unclaimed same-kind target of
 * the same folded name, with the matched same-name counterpart(s) and the closed candidate list.
 *
 * The pass is the many-to-many complement of the lexical zones: a source entity that the
 * alignment already relates to a same-named target may still denote a second same-named target
 * in another vocabulary, and the reference aligns such pairs many-to-many. Only a same-kind
 * target whose folded label equals the source's folded label and that no current pair claims
 * enters the list; a matched target never enters it, and the source's already matched same-name
 * counterpart(s) are printed beside the item as context. Items, candidates and existing lists are
 * sorted by code point and capped at `maxCandidates`, so the output depends on the inputs alone.
 */
export function buildDisoExtensionItems(
  sourceOntology: DisoExtensionOntology,
  targetOntology: DisoExtensionOntology,
  pairs: readonly DisoCompletionSelection[],
  options: DisoCompletionOptions = {},
): readonly DisoExtensionItem[] {
  const maxCandidates = options.maxCandidates ?? DISO_COMPLETION_MAX_CANDIDATES;
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > 26) {
    throw new RangeError(
      `maxCandidates must be an integer between 1 and 26, got ${JSON.stringify(maxCandidates)}`,
    );
  }
  const sources = collectExtensionEntities(sourceOntology);
  const targets = collectExtensionEntities(targetOntology);
  const sourceById = new Map(sources.map((entity) => [entity.id, entity]));
  const targetById = new Map(targets.map((entity) => [entity.id, entity]));
  const claimed = new Set<string>();
  const existingBySource = new Map<string, Map<string, ExtensionEntity>>();
  for (const pair of pairs) {
    claimed.add(pair.target);
    const source = sourceById.get(pair.source);
    const target = targetById.get(pair.target);
    if (source === undefined || target === undefined) continue;
    if (!sameNameKindPair(source, target)) continue;
    const bucket = existingBySource.get(source.id) ?? new Map<string, ExtensionEntity>();
    bucket.set(target.id, target);
    existingBySource.set(source.id, bucket);
  }
  const items: DisoExtensionItem[] = [];
  for (const source of sources) {
    const existing = existingBySource.get(source.id);
    if (existing === undefined || existing.size === 0) continue;
    const candidates = targets
      .filter((target) => !claimed.has(target.id) && sameNameKindPair(source, target))
      .sort((left, right) => codePointCompare(left.id, right.id));
    if (candidates.length === 0) continue;
    items.push(
      Object.freeze({
        source: source.id,
        kind: source.kind,
        label: source.label,
        parents: source.parents,
        ...(source.note === undefined ? {} : { note: source.note }),
        types: source.types,
        aliases: source.aliases,
        existing: Object.freeze(
          [...existing.values()]
            .sort((left, right) => codePointCompare(left.id, right.id))
            .map(extensionCandidateOf),
        ),
        rule: 'same-name-extension' as const,
        candidates: Object.freeze(candidates.slice(0, maxCandidates).map(extensionCandidateOf)),
      }),
    );
  }
  return Object.freeze(items.sort((left, right) => codePointCompare(left.source, right.source)));
}

/**
 * Accept the model's extension selections that satisfy the structural precondition.
 *
 * The item builder decided which candidates were offered against the alignment state it was
 * handed; the scorer's alignment state also contains the deterministic extensions that ran after
 * completion, so every proposal is re-checked against the pairs the scorer is about to publish:
 * the target must still be unclaimed, the source must already be related to a same-kind target of
 * the same folded name, and the proposal must be a same-kind same-folded-name pair. Duplicates
 * and pairs already present are dropped; the result is sorted by source then target IRI.
 */
export function acceptDisoExtensionSelections(
  sourceOntology: DisoExtensionOntology,
  targetOntology: DisoExtensionOntology,
  pairs: readonly DisoCompletionSelection[],
  proposed: readonly DisoCompletionSelection[],
): readonly DisoCompletionSelection[] {
  const sources = collectExtensionEntities(sourceOntology);
  const targets = collectExtensionEntities(targetOntology);
  const sourceById = new Map(sources.map((entity) => [entity.id, entity]));
  const targetById = new Map(targets.map((entity) => [entity.id, entity]));
  const claimed = new Set(pairs.map((pair) => pair.target));
  const existing = new Set<string>();
  const existingSources = new Set<string>();
  for (const pair of pairs) {
    const source = sourceById.get(pair.source);
    const target = targetById.get(pair.target);
    if (source === undefined || target === undefined) continue;
    if (!sameNameKindPair(source, target)) continue;
    existing.add(`${pair.source}\u0000${pair.target}`);
    existingSources.add(source.id);
  }
  const seen = new Set<string>();
  const accepted: DisoCompletionSelection[] = [];
  for (const pair of proposed) {
    if (pair === null || typeof pair !== 'object') continue;
    if (typeof pair.source !== 'string' || typeof pair.target !== 'string') continue;
    const key = `${pair.source}\u0000${pair.target}`;
    if (seen.has(key) || existing.has(key) || claimed.has(pair.target)) continue;
    if (!existingSources.has(pair.source)) continue;
    const source = sourceById.get(pair.source);
    const target = targetById.get(pair.target);
    if (source === undefined || target === undefined) continue;
    if (!sameNameKindPair(source, target)) continue;
    seen.add(key);
    accepted.push(Object.freeze({ source: pair.source, target: pair.target }));
  }
  return Object.freeze(
    accepted.sort(
      (left, right) =>
        codePointCompare(left.source, right.source) || codePointCompare(left.target, right.target),
    ),
  );
}

const EXTENSION_SYSTEM_PROMPT = [
  'You match classes and individuals between two ontologies.',
  'For each numbered source entity you are given the same-name target it is already aligned to, and a closed list of still unclaimed candidates of the same kind and the same name labelled a, b, ...',
  'The source is already aligned to the existing target; decide which listed candidates ALSO denote the same concept as the source.',
  "Choose a candidate only when it is the same concept in another vocabulary (for example a re-exported class or a domain ontology's counterpart), not merely a broader, narrower, upper-ontology or same-named but different concept.",
  'Each entity is shown as: label [namespace hint] (subclass of parents). Prefer candidates whose namespace hint or parents support the equivalence.',
  'Choose none when no listed candidate is the same concept. Never choose a candidate that is not listed.',
  'Reply with a JSON object only: {"matches":[{"item":1,"choices":["a"]},{"item":2,"choices":[]}]} covering every item.',
].join(' ');

const EXTENSION_VERDICT_SYSTEM_PROMPT = [
  'You match classes and individuals between two ontologies.',
  'For each numbered source entity you are given the same-name target it is already aligned to, and a closed list of still unclaimed candidates of the same kind and the same name labelled a, b, ...',
  'Judge every listed candidate independently: decide for each candidate on its own whether it ALSO denotes the same concept as the source, and report a true or false verdict for it.',
  "Choose a candidate only when it is the same concept in another vocabulary (for example a re-exported class or a domain ontology's counterpart), not merely a broader, narrower, upper-ontology or same-named but different concept.",
  'Each entity is shown as: label [namespace hint] (subclass of parents). Prefer candidates whose namespace hint or parents support the equivalence.',
  'Mark every candidate false when none listed is the same concept. Never mark a candidate true that is not listed.',
  'Reply with a JSON object only: {"matches":[{"item":1,"verdicts":[true,false]},{"item":2,"verdicts":[false]}]} where each verdicts array has exactly one boolean per listed candidate in order a, b, ... and every item is covered.',
].join(' ');

function describeExtensionEntity(
  entity: Omit<DisoExtensionCandidate, 'id'>,
  id: string,
  classContext: DisoCompletionClassContext,
): string {
  if (entity.kind === 'individual') {
    return describeIndividual(entity.label, entity.types, entity.aliases, id);
  }
  return describeClass(entity.label, entity.parents, id, entity.note, classContext);
}

/** Build the prompt for one batch of same-name extension items of a pair. */
export function buildDisoExtensionPrompt(
  pairId: string,
  items: readonly DisoExtensionItem[],
  format: DisoCompletionAnswerFormat = 'choices',
  classContext: DisoCompletionClassContext = 'none',
): DisoCompletionPrompt {
  const lines: string[] = [];
  items.forEach((item, position) => {
    lines.push(
      `${position + 1}. source: ${describeExtensionEntity(item, item.source, classContext)} [${item.rule}]`,
    );
    for (const one of item.existing) {
      lines.push(`   already matched to: ${describeExtensionEntity(one, one.id, classContext)}`);
    }
    item.candidates.forEach((candidate, index) => {
      lines.push(
        `   ${String.fromCharCode(97 + index)}) ${describeExtensionEntity(candidate, candidate.id, classContext)}`,
      );
    });
  });
  return Object.freeze({
    system: format === 'verdicts' ? EXTENSION_VERDICT_SYSTEM_PROMPT : EXTENSION_SYSTEM_PROMPT,
    user: [`Pair: ${pairId}`, 'Items:', ...lines, '', 'Return the JSON object now.'].join('\n'),
  });
}
