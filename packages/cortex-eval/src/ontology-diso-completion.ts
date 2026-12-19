/**
 * The DISO-OAEI 2026 Task 1 completion arm: candidate-restricted class matching, prompt, parser.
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
 * the top-k target classes by Jaccard similarity of camel-case/separator tokens. The model may
 * only choose one of the listed candidates or null, which bounds both the prompt and the failure
 * mode: an invented target cannot enter the alignment because the parser maps letters back to
 * declared candidate IDs and refuses anything else by kind.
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
};

/** One source class awaiting a decision, with its closed candidate list. */
export type DisoCompletionItem = {
  readonly source: string;
  readonly label: string;
  readonly parents: readonly string[];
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

/** The two prompt halves, recorded so a reading names the exact text the model answered. */
export type DisoCompletionPrompt = {
  readonly system: string;
  readonly user: string;
};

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
    items.push(
      Object.freeze({
        source: entry.id,
        label,
        parents: parentsOf(entry),
        rule,
        candidates: Object.freeze(
          chosen
            .slice(0, maxCandidates)
            .map((record) =>
              Object.freeze({ id: record.id, label: record.label, parents: record.parents }),
            ),
        ),
      }),
    );
  }
  return Object.freeze(items.sort((left, right) => codePointCompare(left.source, right.source)));
}

/** Split items into batches of at most `batchSize`, preserving order. */
export function chunkDisoCompletionItems(
  items: readonly DisoCompletionItem[],
  batchSize: number,
): readonly (readonly DisoCompletionItem[])[] {
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError(`batchSize must be a positive integer, got ${JSON.stringify(batchSize)}`);
  }
  const batches: (readonly DisoCompletionItem[])[] = [];
  for (let start = 0; start < items.length; start += batchSize) {
    batches.push(Object.freeze(items.slice(start, start + batchSize)));
  }
  return Object.freeze(batches);
}

const COMPLETION_SYSTEM_PROMPT = [
  'You match classes between two ontologies.',
  'For each numbered source class you are given a closed list of candidate target classes labelled a, b, ... and a rule tag naming how the list was built.',
  'Each class is shown as: label [namespace hint] (subclass of parents). Compare the namespace hint and the parents of the source with each candidate before deciding.',
  'Choose every candidate that denotes the same concept as the source class.',
  'An ambiguous-label list holds candidates with the same name as the source. Select a candidate when its namespace hint is the same as the source hint or when its parents or vocabulary show the same concept; if several same-named counterparts are genuinely the same concept, select all of them; do not select a candidate whose namespace hint or parents point to a different concept.',
  'A token-overlap or token-bag list holds lexical variants of the source name: plural or singular, word order, inflection, spelling, or a prefix or suffix such as Command or System (for example OccupancySensor matches Occupancy Sensor, GetOccupancyCommand matches Occupancy Command, GasSecuritySystem matches Gas System). Select the one candidate that carries the same head noun and words; do not abstain when a listed candidate is such a lexical variant.',
  'Prefer candidates whose namespace hint matches the source namespace hint or whose parents match the source parents.',
  'Choose none only when no listed candidate denotes the same concept.',
  'Different source classes may choose the same candidate, and one source class may choose several candidates. Never choose a candidate that is not listed.',
  'Reply with a JSON object only: {"matches":[{"item":1,"choices":["a"]},{"item":2,"choices":[]}]} covering every item.',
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

function describeClass(label: string, parents: readonly string[], id: string): string {
  const named = `${label} [${iriHint(id)}]`;
  return parents.length === 0 ? named : `${named} (subclass of ${parents.join(', ')})`;
}

/** Build the prompt for one batch of items of a pair. */
export function buildDisoCompletionPrompt(
  pairId: string,
  items: readonly DisoCompletionItem[],
): DisoCompletionPrompt {
  const lines: string[] = [];
  items.forEach((item, position) => {
    lines.push(
      `${position + 1}. source: ${describeClass(item.label, item.parents, item.source)} [${item.rule}]`,
    );
    item.candidates.forEach((candidate, index) => {
      lines.push(
        `   ${String.fromCharCode(97 + index)}) ${describeClass(candidate.label, candidate.parents, candidate.id)}`,
      );
    });
  });
  return Object.freeze({
    system: COMPLETION_SYSTEM_PROMPT,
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
  });
}

/**
 * Read one completion answer back into declared candidate IDs.
 *
 * The answer is a JSON object whose `matches` array carries entries with an item number and
 * either `choices` (an array of candidate letters, possibly empty) or the single-letter `choice`
 * form. A class may match several listed candidates (several same-named counterparts in the
 * target) and several source classes may match the same candidate (several same-named source
 * classes), so the parser does not impose one-to-one uniqueness; it only maps letters back to the
 * candidates declared for that item. It accepts the object whole or between its first `{` and
 * last `}`, refuses an answer without a `matches` array by name, and counts every rejected entry
 * by kind: `malformed` (not an object), `outOfRange` (item not an integer in 1..items.length),
 * `badChoice` (a choice that is not a listed candidate letter), `duplicateItem` (the same item
 * answered twice) and `duplicateTarget` (the same candidate repeated inside one item). A null,
 * empty-string, empty-list or missing choice is an abstention, not a rejection.
 */
export function parseDisoCompletion(
  content: string,
  items: readonly DisoCompletionItem[],
): DisoCompletionParseReading {
  const answer = extractAnswer(content);
  if (!answer.ok) return Object.freeze({ ok: false as const, code: answer.code });
  const matches: unknown = answer.value.matches;
  if (!Array.isArray(matches)) {
    return Object.freeze({ ok: false as const, code: 'missing-matches' as const });
  }
  const seenItems = new Set<number>();
  const selectedPairs = new Set<string>();
  const selections: DisoCompletionSelection[] = [];
  const dropped = {
    malformed: 0,
    outOfRange: 0,
    badChoice: 0,
    duplicateItem: 0,
    duplicateTarget: 0,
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
    if (raw === null || raw === undefined || raw === '') continue;
    const rawChoices = Array.isArray(raw) ? raw : [raw];
    if (rawChoices.length === 0) continue;
    if (seenItems.has(itemNumber)) {
      dropped.duplicateItem += 1;
      continue;
    }
    const item = items[itemNumber - 1] as DisoCompletionItem;
    let accepted = false;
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
      const candidate = item.candidates[index] as DisoCompletionCandidate;
      const pairKey = `${String(itemNumber)}\u0000${candidate.id}`;
      if (selectedPairs.has(pairKey)) {
        dropped.duplicateTarget += 1;
        continue;
      }
      selectedPairs.add(pairKey);
      accepted = true;
      selections.push(Object.freeze({ source: item.source, target: candidate.id }));
    }
    if (accepted) seenItems.add(itemNumber);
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
