/**
 * Loader for the LoCoMo corpus into the shared `BenchmarkDataset` contract.
 *
 * The design decision is deliberate: this module produces `LongMemEvalInstance`
 * rows and hands them to `loadLongMemEval`. Every downstream stage -- the runner,
 * the judge, the cost and report paths -- is therefore the one already measured
 * on LongMemEval, not a second implementation that could drift. LoCoMo differs
 * from LongMemEval in its *corpus shape*, not in what a question is, so the
 * difference belongs in this adapter and nowhere else.
 *
 * Two LoCoMo constructions matter:
 *  * one dialogue is read by many questions, so every row of a sample carries
 *    the same `corpus` id (the runner claims that run atomically);
 *  * `session_N_date_time` keys can exist without a `session_N` body. Reading a
 *    declared-only session as an empty body would shift every later index and
 *    silently mis-attribute evidence, so only sessions with a body are read and
 *    their dates are taken by the same number.
 *
 * Categories are integers in the corpus and carry no names. `categoryToCapability`
 * maps only the three whose reading is unambiguous; the counterfactual and
 * adversarial categories are refused rather than guessed, because defaulting
 * them to extraction would publish a score over a population nobody registered.
 */
import {
  loadLongMemEval,
  type LongMemEvalInstance,
  type LongMemEvalTurn,
} from './longmemeval-loader.js';
import type { BenchmarkDataset, Capability } from '../types.js';

export type LoCoMoTurn = {
  speaker: string;
  dia_id: string;
  text: string;
};

export type LoCoMoQA = {
  question: string;
  answer: string;
  evidence: string[];
  category: number;
};

export type LoCoMoSample = {
  sample_id: string;
  speaker_a?: string;
  speaker_b?: string;
  conversation: Record<string, unknown>;
  qa: LoCoMoQA[];
};

export type LoadLoCoMoOptions = {
  /** Keep only these integer categories; unsupported ones still refuse. */
  categories?: readonly number[];
  /** Cap the number of questions after filtering, keeping dialogue order. */
  limit?: number;
};

export class LoCoMoCategoryError extends Error {
  readonly category: number;
  constructor(category: number) {
    super(
      `LoCoMo category ${JSON.stringify(category)} is not mapped to a capability. ` +
        'Only 1 (multi-hop/MR), 2 (temporal/TR) and 4 (single-hop/IE) have an agreed reading; ' +
        'map a new category explicitly rather than defaulting it to IE.',
    );
    this.name = 'LoCoMoCategoryError';
    this.category = category;
  }
}

/** Map a published LoCoMo integer category to a cortex capability. */
export function categoryToCapability(category: number): Capability {
  switch (category) {
    case 1:
      return 'MR';
    case 2:
      return 'TR';
    case 4:
      return 'IE';
    default:
      throw new LoCoMoCategoryError(category);
  }
}

const SESSION_KEY = /^session_(\d+)$/;

type NumberedSession = { number: number; turns: LoCoMoTurn[] };

/** Session bodies, ascending by their number, ignoring date-only keys. */
function sessionBodies(conversation: Record<string, unknown>): NumberedSession[] {
  const out: NumberedSession[] = [];
  for (const [key, value] of Object.entries(conversation)) {
    const match = SESSION_KEY.exec(key);
    if (match === null || !Array.isArray(value)) continue;
    const turns: LoCoMoTurn[] = [];
    for (const raw of value) {
      if (
        raw !== null &&
        typeof raw === 'object' &&
        typeof (raw as LoCoMoTurn).dia_id === 'string' &&
        typeof (raw as LoCoMoTurn).text === 'string'
      ) {
        const t = raw as LoCoMoTurn;
        turns.push({ speaker: String(t.speaker ?? ''), dia_id: t.dia_id, text: t.text });
      }
    }
    out.push({ number: Number(match[1]), turns });
  }
  out.sort((a, b) => a.number - b.number);
  return out;
}

/** Render a LoCoMo turn exactly as the LongMemEval loader renders one. */
function renderTurn(turn: LoCoMoTurn, speakerA: string): LongMemEvalTurn {
  // The corpus carries two named speakers, not a role flag. `speaker_a` is the
  // user whose memory is being tested and `speaker_b` the assistant; assigning
  // roles by name keeps the rendered transcript faithful. An unknown speaker is
  // conservatively treated as the user rather than silently dropped.
  return {
    role: turn.speaker === speakerA ? 'user' : 'assistant',
    content: `${turn.speaker}: ${turn.text}`,
  };
}

/** Which numbered session holds each `dia_id` in the corpus. */
function diaIdToSession(sessions: readonly NumberedSession[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const session of sessions) {
    for (const turn of session.turns) {
      index.set(turn.dia_id, String(session.number));
    }
  }
  return index;
}

/**
 * The ids an evidence element names, when one element names several.
 *
 * Four of the corpus's evidence elements hold more than one id -- `"D8:6; D9:17"`,
 * `"D9:1 D4:4 D4:6"`, `"D22:1 D22:2 D9:10 D9:11"`, `"D21:18 D21:22 D11:15 D11:19"` -- and every one of
 * them used to resolve to nothing, because the lookup ran on the whole element. That is 13 gold ids
 * dropped from four questions, and one of them is LoCoMo cat-1's `conv-26#37`: the reason every
 * published cat-1 denominator reads 281 instead of 282 and the reason that question could never be
 * counted as "delivered".
 *
 * Splitting is a *lookup rule*, not a repair of the corpus: the separators are in the data, every part
 * is resolved through the same map as a single id, and a part that resolves to nothing is reported by
 * name exactly as before. The alternative -- treating the element as one opaque id -- is what silently
 * published a hole as an answer with no gold.
 */
function evidenceIds(evidence: readonly string[]): string[] {
  const ids: string[] = [];
  for (const element of evidence) {
    for (const part of element.split(/[;\s]+/)) {
      if (part !== '' && !ids.includes(part)) ids.push(part);
    }
  }
  return ids;
}

/**
 * Convert one LoCoMo sample into shared-loader rows.
 *
 * `categories`, when given, filters the qa BEFORE conversion. This ordering is
 * load-bearing: an unselected category (3/5) is deliberately unmapped, and
 * running the converter over it first would throw even though the dispatch
 * never asked for it. Run 46220957371 dispatched `categories=4` and aborted on
 * a cat3 question because the filter used to be applied after conversion.
 */
export function sampleToInstances(
  sample: LoCoMoSample,
  categories?: readonly number[],
  onUnresolved?: (id: string, questionId: string) => void,
): LongMemEvalInstance[] {
  const bodies = sessionBodies(sample.conversation);
  const dates = bodies.map((s) =>
    String(sample.conversation[`session_${s.number}_date_time`] ?? ''),
  );
  const speakerA = String(sample.speaker_a ?? '');
  const haystack_sessions = bodies.map((s) => s.turns.map((turn) => renderTurn(turn, speakerA)));
  // `answer_session_ids` names sessions by number; `goldTurnsOf` in the shared
  // loader can only intersect them against `haystack_session_ids`, which must be
  // index-aligned with `haystack_sessions`. Omitting it made every LoCoMo gold
  // annotation empty (0 of 841 cat4 rows on the real corpus, runs 46225363204/
  // 46234631581). Emit both arrays from the same `bodies` so they cannot drift.
  const haystack_session_ids = bodies.map((s) => String(s.number));
  const byDia = diaIdToSession(bodies);

  // Anchor question_id to the ORIGINAL qa index, not the index after filtering.
  // question_id is the pairing join key (paired-test.ts, sampling.ts): if it
  // shifted with the category selection, the same question would change identity
  // between runs with different selections and paired n would silently shrink.
  // Keep the ordinal from before the filter so the id is selection-invariant.
  const indexedQa = sample.qa.map((qa, ordinal) => ({ qa, ordinal }));
  const selectedQa =
    categories === undefined
      ? indexedQa
      : indexedQa.filter(({ qa }) => categories.includes(qa.category));
  return selectedQa.map(({ qa, ordinal }) => {
    const questionId = `${sample.sample_id}#${ordinal}`;
    // The published corpus carries 9 unresolvable evidence ids out of 2,815
    // (e.g. "D", "D:11:26", session numbers past the dialogue's range) and four
    // elements that name several ids at once ("D8:6; D9:17", "D9:1 D4:4 D4:6").
    // The packed ones are split rather than dropped -- see `evidenceIds` -- so
    // what reaches the hook below is an id no element of the corpus can name.
    // Refusing the batch aborts before any question is answered, and silently
    // dropping the id would hide a broken denominator. Keep the question -- it
    // is still answerable and gradeable -- drop only the gold session it cannot
    // name, and report every dropped id through the hook.
    const resolvable = evidenceIds(qa.evidence).filter((id) => {
      if (byDia.has(id)) return true;
      onUnresolved?.(id, questionId);
      return false;
    });
    // Refuse an unmapped category before emitting the row. The capability
    // itself is carried by the `question_type` tag below, so the shared
    // loader's single mapping table remains the only place capability is read.
    categoryToCapability(qa.category);
    return {
      question_id: questionId,
      // Tag the raw integer category so the single capability table in
      // longmemeval-loader resolves it; the mapping stays in one place.
      question_type: `locomo-cat${qa.category}`,
      question: qa.question,
      answer: qa.answer,
      haystack_dates: dates,
      haystack_sessions,
      // Index-aligned with haystack_sessions so the shared loader can resolve
      // answer_session_ids into gold turns. Both come from `bodies` above.
      haystack_session_ids,
      // Evidence session numbers, deduplicated, in corpus order. Unresolvable
      // ids were reported via onUnresolved and are absent here; when none
      // resolve the array is empty, so the shared loader records no goldTurns
      // rather than inventing evidence.
      answer_session_ids: [...new Set(resolvable.map((id) => byDia.get(id)!))],
      // One dialogue, one corpus: several questions read the same history.
      corpus: sample.sample_id,
    };
  });
}

/** Convert LoCoMo samples into a `BenchmarkDataset` via the shared loader. */
export function loadLoCoMo(
  samples: readonly LoCoMoSample[],
  options: LoadLoCoMoOptions = {},
): BenchmarkDataset {
  if (options.categories !== undefined) {
    for (const category of options.categories) {
      categoryToCapability(category); // refuse an unsupported filter up front
    }
  }
  if (options.limit !== undefined && (!Number.isFinite(options.limit) || options.limit < 0)) {
    throw new Error(`loadLoCoMo limit must be a non-negative finite number, got ${options.limit}`);
  }

  const instances: LongMemEvalInstance[] = [];
  const unresolved: string[] = [];
  for (const sample of samples) {
    // Pass `categories` into the converter (filter BEFORE conversion) so an
    // unselected cat3/5 never reaches categoryToCapability -- the same contract
    // selectDatasetInstances already honours. Threading onUnresolved here too
    // keeps the two public entry points identical: without it this path dropped
    // the corpus's 9 bad gold ids with no log while the other reported them.
    const rows = sampleToInstances(sample, options.categories, (id, qid) => {
      unresolved.push(`${qid}:${id}`);
    });
    instances.push(...rows);
    if (options.limit !== undefined && instances.length >= options.limit) {
      break;
    }
  }
  if (unresolved.length > 0) {
    console.log(
      `LoCoMo: ${unresolved.length} unresolvable evidence id(s) skipped from gold: ` +
        unresolved.join(', '),
    );
  }
  const capped = options.limit === undefined ? instances : instances.slice(0, options.limit);
  const dataset = loadLongMemEval(capped);
  dataset.name = 'locomo';
  return dataset;
}
