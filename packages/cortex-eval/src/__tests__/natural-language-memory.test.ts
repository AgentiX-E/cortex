import { describe, it, expect } from 'vitest';
import type { EmbeddingModel, LLM } from '@agentix-e/cortex-core';
import {
  NaturalLanguageMemorySystem,
  buildQaPrompt,
  buildConservativeQaPrompt,
  buildTemporalQaPrompt,
  buildTemporalEventLookupPrompt,
  buildTemporalEventExtractionPrompt,
  buildAggregationQaPrompt,
  buildLegacyAggregationQaPrompt,
  detectBareAbstention,
  buildDerivationQaPrompt,
  classifyAggregationKind,
  buildPreferencePrompt,
  buildKnowledgeUpdatePrompt,
  buildFactExtractionPrompt,
  buildQueryExpansionPrompt,
  buildQueryExpansionPromptWith,
  buildTemporalQueryExpansionPrompt,
  buildMultiSessionQueryExpansionPrompt,
  buildDerivationQueryExpansionPrompt,
  expandLexicalVariants,
  formatStructuredContext,
  parseQueryExpansion,
  truncateText,
  truncateSession,
  parseQaAnswer,
  parseRecommendationAnswer,
  parseAggregationAnswer,
  isUserTurn,
  isAssistantTurn,
  clearEmbeddingCache,
  type DecisionTrace,
  type NaturalLanguageMemorySystemOptions,
} from '../natural-language-memory.js';
import { classifyKnowledgeUpdateQualifier } from '../fact-store.js';
// Imported from the module that declares it, not re-exported through the memory
// system: a missing re-export resolves to `undefined` at runtime and would
// silently downgrade the engine to its defaults, turning an isolation test into
// a no-op that still passes.
import { EXTENDED_ENGINE_OPTIONS } from '../temporal-engine.js';
import { HashEmbedding } from '../embedding.js';
import type { Answer } from '../types.js';
import { tableEmbedding } from './test-embedding.js';

function scriptedLlm(fn: (prompt: string) => string): LLM {
  return {
    complete: async (prompt) => fn(prompt),
    completeStructured: async <T>() => ({}) as T,
  };
}

describe('buildQaPrompt', () => {
  it('includes the question, context, and abstention instruction', () => {
    const prompt = buildQaPrompt('What is X?', 'context line');
    expect(prompt).toContain('Question: What is X?');
    expect(prompt).toContain('context line');
    expect(prompt).toContain('UNANSWERABLE');
  });

  it('decomposes reading into note-extraction then reasoning (CoN)', () => {
    const prompt = buildQaPrompt('What is X?', 'context line');
    expect(prompt).toContain('Work in two steps');
    expect(prompt).toContain('Step 1 — Silently read each turn');
    expect(prompt).toContain('Step 2 — Answer the question using ONLY those identified facts');
  });

  it('tells the model to choose among candidates instead of abstaining', () => {
    const prompt = buildQaPrompt('What is my current city?', 'context');
    expect(prompt).toContain('more than one possible answer');
    expect(prompt).toContain('NOT a reason to abstain');
    expect(prompt).toContain('offers no answer to the question at all');
  });

  it('accepts a custom abstention token', () => {
    const prompt = buildQaPrompt('Q?', 'ctx', 'NONE');
    expect(prompt).toContain('NONE');
  });

  it('renders the context as a JSON array', () => {
    const prompt = buildQaPrompt('What is X?', '[2023/03/04] user: I finished a book.');
    expect(prompt).toContain('Context (a JSON array of turns');
    expect(prompt).toContain('"date":"2023/03/04"');
    expect(prompt).toContain('"role":"user"');
  });
});

describe('chain-of-note output contract', () => {
  // Every prompt that spreads `conInstruction()` must carry the same output
  // contract, or the model writes out its Step 1 notes and never answers.
  const builders: Array<[string, (question: string, context: string) => string]> = [
    ['buildQaPrompt', (q, c) => buildQaPrompt(q, c)],
    ['buildPreferencePrompt', (q, c) => buildPreferencePrompt(q, c)],
    ['buildTemporalQaPrompt', (q, c) => buildTemporalQaPrompt(q, c)],
    ['buildTemporalEventLookupPrompt', (q, c) => buildTemporalEventLookupPrompt(q, c)],
  ];

  it.each(builders)('%s forbids writing the step-1 notes out', (_name, build) => {
    expect(build('Q?', 'ctx')).toContain('do NOT write them out');
  });

  it.each(builders)('%s fixes the reply to a single labelled answer line', (_name, build) => {
    const prompt = build('Q?', 'ctx');
    expect(prompt).toContain('exactly this form');
    expect(prompt).toContain('Answer: <');
  });

  it.each(builders)('%s never asks the model to write notes down', (_name, build) => {
    expect(build('Q?', 'ctx')).not.toMatch(/In Step 1, note\b/);
  });

  it('leaves the deterministic extraction prompt free of the contract', () => {
    // The event-extraction prompt only copies dates, so CoN narration there
    // would add cost without improving the deterministic arithmetic.
    const prompt = buildTemporalEventExtractionPrompt('Q?', 'ctx', undefined, ['hint']);
    expect(prompt).not.toContain('Work in two steps');
  });
});

describe('formatStructuredContext', () => {
  it('returns an empty JSON array for empty input', () => {
    expect(formatStructuredContext('')).toBe('[]');
  });

  it('parses a dated turn into date, role, and content fields', () => {
    const json = formatStructuredContext('[2023/03/04 (Sat) 00:06] user: I finished a book.');
    const parsed = JSON.parse(json);
    expect(parsed).toEqual([{ date: '2023/03/04', role: 'user', content: 'I finished a book.' }]);
  });

  it('parses an undated turn into role and content fields', () => {
    const json = formatStructuredContext('user: I like coffee.');
    const parsed = JSON.parse(json);
    expect(parsed).toEqual([{ role: 'user', content: 'I like coffee.' }]);
  });

  it('preserves a turn without a role prefix as a bare content object', () => {
    const json = formatStructuredContext('plain text turn');
    const parsed = JSON.parse(json);
    expect(parsed).toEqual([{ content: 'plain text turn' }]);
  });

  it('parses multiple turns into an ordered JSON array', () => {
    const json = formatStructuredContext(
      '[2023/03/04] user: first turn\n[2023/03/05] assistant: second turn',
    );
    const parsed = JSON.parse(json);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({ date: '2023/03/04', role: 'user', content: 'first turn' });
    expect(parsed[1]).toEqual({ date: '2023/03/05', role: 'assistant', content: 'second turn' });
  });

  it("keeps a truncated turn's marker attached to its own turn", () => {
    const json = formatStructuredContext('[2023/03/04] user: a long turn\n[truncated]');
    const parsed = JSON.parse(json);
    expect(parsed).toEqual([
      { date: '2023/03/04', role: 'user', content: 'a long turn\n[truncated]' },
    ]);
  });
});

describe('formatStructuredContext — time-window annotation', () => {
  const window = { start: '2023/03/13', end: '2023/03/17' };
  const context = [
    '[2023/03/01] user: far before the window',
    '[2023/03/10] user: three days before the window',
    '[2023/03/13] user: the first day of the window',
    '[2023/03/16] user: inside the window',
    '[2023/03/18] user: one day after the window',
  ].join('\n');

  it('marks in-window turns and dates every out-of-window turn by its distance', () => {
    const parsed = JSON.parse(formatStructuredContext(context, window));
    expect(parsed).toEqual([
      { date: '2023/03/01', role: 'user', content: 'far before the window' },
      {
        date: '2023/03/10',
        role: 'user',
        content: 'three days before the window',
        timeWindow: "3 days outside the question's time window",
      },
      {
        date: '2023/03/13',
        role: 'user',
        content: 'the first day of the window',
        timeWindow: "in the question's time window",
      },
      {
        date: '2023/03/16',
        role: 'user',
        content: 'inside the window',
        timeWindow: "in the question's time window",
      },
      {
        date: '2023/03/18',
        role: 'user',
        content: 'one day after the window',
        timeWindow: "1 day outside the question's time window",
      },
    ]);
  });

  it('leaves turns beyond the annotation horizon unmarked', () => {
    // A turn four days outside carries no signal beyond "not the window", and
    // annotating every distant turn would flood the prompt with noise; the
    // absence of the field is the default/irrelevant state.
    const parsed = JSON.parse(
      formatStructuredContext(
        '[2023/03/01] user: far before\n[2023/03/21] user: far after',
        window,
      ),
    );
    expect(parsed).toEqual([
      { date: '2023/03/01', role: 'user', content: 'far before' },
      { date: '2023/03/21', role: 'user', content: 'far after' },
    ]);
  });

  it('annotates the exact boundary of the horizon as still meaningful', () => {
    const parsed = JSON.parse(
      formatStructuredContext('[2023/03/10] user: exactly three days out', window),
    );
    expect(parsed[0]).toEqual({
      date: '2023/03/10',
      role: 'user',
      content: 'exactly three days out',
      timeWindow: "3 days outside the question's time window",
    });
  });

  it('omits the field entirely when no window is supplied', () => {
    // The disabled path must be byte-identical to the pre-feature output, so an
    // ablation isolates the annotation rather than any incidental re-formatting.
    const withWindow = formatStructuredContext(context, window);
    const withoutWindow = formatStructuredContext(context);
    expect(withoutWindow).not.toBe(withWindow);
    expect(
      JSON.parse(withoutWindow).every((turn: Record<string, unknown>) => !('timeWindow' in turn)),
    ).toBe(true);
  });

  it('does not annotate turns without a date', () => {
    const parsed = JSON.parse(formatStructuredContext('user: undated turn', window));
    expect(parsed).toEqual([{ role: 'user', content: 'undated turn' }]);
  });

  it('annotates a single-day window boundary correctly', () => {
    const single = { start: '2023/04/08', end: '2023/04/08' };
    const parsed = JSON.parse(
      formatStructuredContext('[2023/04/07] user: yesterday\n[2023/04/08] user: today', single),
    );
    expect(parsed[0]!.timeWindow).toBe("1 day outside the question's time window");
    expect(parsed[1]!.timeWindow).toBe("in the question's time window");
  });
});

describe('buildConservativeQaPrompt', () => {
  it('keeps the loose abstention wording and omits the candidate-choosing instruction', () => {
    const prompt = buildConservativeQaPrompt('What is X?', 'context line');
    expect(prompt).toContain('Question: What is X?');
    expect(prompt).toContain('context line');
    expect(prompt).toContain('UNANSWERABLE');
    expect(prompt).toContain('no relevant information at all');
    expect(prompt).not.toContain('more than one possible answer');
    expect(prompt).not.toContain('NOT a reason to abstain');
  });

  it('accepts a custom abstention token', () => {
    const prompt = buildConservativeQaPrompt('Q?', 'ctx', 'NONE');
    expect(prompt).toContain('NONE');
  });

  it('refuses to abstain merely because a near-miss entity is present', () => {
    // Every ABS question in LongMemEval-S is a near-miss trap: the question
    // names an entity the conversation never mentions, while a close relative is
    // present ("table tennis" vs "tennis", "Dr. Johnson" vs "Dr. Smith"). The
    // pre-fix wording ("no relevant information at all") reads as satisfied by
    // that near miss, so the model answers instead of abstaining. The prompt has
    // to say the match must be exact.
    const prompt = buildConservativeQaPrompt(
      'How often do I see Dr. Johnson?',
      '[2023/01/08] user: I see Dr. Smith every week.',
    );
    expect(prompt).toContain('the question names');
    expect(prompt).toContain('not the same');
  });

  it('renders the context as raw turns, matching every other single-session prompt', () => {
    // The abstention prompt must keep the same context rendering as its
    // siblings. Switching it to `formatStructuredContext` was tried and reverted:
    // it changes the per-turn character cost, so bundling it with the admission
    // cap would make a single A/B carry two independent edits and attribute the
    // result to neither.
    const prompt = buildConservativeQaPrompt(
      'Q?',
      '[2023/01/08] user: I like blue.\n[2023/01/09] user: I like red.',
    );
    expect(prompt).toContain('[2023/01/08] user: I like blue.');
    expect(prompt).not.toContain('"content"');
  });

  it('omits the entity-identity sentence only when it is explicitly disabled', () => {
    // The sentence and the admission cap shipped in the same commit, so nothing
    // measured so far separates them: the sentence is present for all 30 ABS
    // questions. This option exists so an A/B can run the cap *without* it and
    // attribute the recovery to one edit or the other. Default-on, because the
    // shipped configuration is what production runs.
    const context = '[2023/01/08] user: I see Dr. Smith every week.';
    const withSentence = buildConservativeQaPrompt('How often do I see Dr. Johnson?', context);
    const withoutSentence = buildConservativeQaPrompt(
      'How often do I see Dr. Johnson?',
      context,
      undefined,
      { entityIdentityClause: false },
    );
    expect(withSentence).toContain('not the same');
    expect(withoutSentence).not.toContain('not the same');
    // Only the clause is dropped: the abstention contract and the context stay.
    expect(withoutSentence).toContain('no relevant information at all');
    expect(withoutSentence).toContain(context);
  });

  it('adds the candidate-discrimination instruction only when asked', () => {
    // This builder has its OWN switch, separate from `buildQaPrompt`'s. The rerank
    // arm answers through `buildConservativeQaPrompt`, so a switch wired only into
    // the other builder would be reachable on a path the arm never takes -- the two
    // options exist independently for exactly that reason. Both arms are asserted,
    // because "the instruction appears" alone cannot distinguish "the switch works"
    // from "the instruction is unconditional".
    const context = '[2023/01/08] user: I keep two bikes.';
    const on = buildConservativeQaPrompt('Which bike is newer?', context, undefined, {
      candidateDiscrimination: true,
    });
    const off = buildConservativeQaPrompt('Which bike is newer?', context);
    expect(on).toContain('Pick the candidate that answers the question');
    expect(off).not.toContain('Pick the candidate that answers the question');
    // The instruction is additive: the conservative abstention contract stays.
    expect(on).toContain('no relevant information at all');
  });
});

describe('answerAbstention admission budget', () => {
  /**
   * Measured on run 35004814319 / 34915402976: session-coherent admission grew
   * the ABS prompt by a mean of 8,232 characters and pushed 13 of the 30 ABS
   * questions past 40,000 characters, a regime that did not contain a single ABS
   * question in the previous run. In that regime the abstention rate fell to
   * 61.5% against 94.1% below it, and the rank correlation between prompt length
   * and abstention went from +0.011 (p = 0.98) to -0.395 (permutation p = 0.032).
   *
   * ABS has no evidence session to complete: its expected answer is that no
   * evidence exists. Session completion can therefore only append turns that
   * compete with the abstention, which is why this path must not spend budget on
   * them.
   */
  const turns: string[] = [];
  for (let i = 1; i <= 24; i++) {
    const day = String((i % 28) + 1).padStart(2, '0');
    turns.push(`[2023/01/${day}] user: filler turn number ${i} about routine topics.`);
  }
  // The near-miss the question is built around lives in the first turn.
  turns[0] = '[2023/01/01] user: I see Dr. Smith every week.';

  it('admits the hit turn but not its whole session', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'UNANSWERABLE';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: new HashEmbedding(64),
      llm,
      topK: 1,
      contextRadius: 0,
    });
    // 24 turns form one session; only the first is the retrieved hit.
    await system.answerAbstention('How often do I see Dr. Johnson?', turns, [turns]);
    const qaPrompt = prompts[prompts.length - 1]!;
    const admitted = (qaPrompt.match(/filler turn number/g) ?? []).length;
    // This is the regression: session completion admits the whole 24-turn
    // session (measured 23 filler turns). The abstention path must cap admission
    // instead, so none of the session's non-hit turns may appear.
    expect(admitted).toBe(0);
    expect(qaPrompt).toContain('Dr. Smith');
  });

  it('keeps the contextRadius neighbours the pre-session-completion path had', async () => {
    // The abstention path must return to its pre-4955d8e shape, which was hits
    // plus `contextRadius` neighbours -- NOT hits alone. A hit taken without its
    // neighbour loses the reply that answers it, and the neighbouring turn is
    // also the near-miss the abstention decision has to reason about.
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'UNANSWERABLE';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: new HashEmbedding(64),
      llm,
      topK: 1,
      contextRadius: 1,
    });
    await system.answerAbstention('How often do I see Dr. Johnson?', turns, [turns]);
    const qaPrompt = prompts[prompts.length - 1]!;
    // The hit (turn 1) plus its one neighbour (turn 2), and nothing beyond.
    expect(qaPrompt).toContain('filler turn number 2');
    expect(qaPrompt).not.toContain('filler turn number 3');
    expect(qaPrompt).not.toContain('filler turn number 24');
  });

  it('enforces the abstention ceiling at the production shape of 15 hits', async () => {
    // The end-to-end version of the `expandContextWindowBounded` contract: at the
    // real topK (15) and radius (1) the unbounded window would be 45 turns, and
    // the abstention path must stop at 30.
    //
    // This ceiling is load-bearing, not cosmetic: on run 35019792901 it bound on
    // 29 of 30 abstention questions and the block went 24/30 -> 29/30, with every
    // flip on a question it bound and none on a question it did not. What it
    // actually controls is prompt size, which is why the assertion below counts
    // rendered turns rather than trusting the parameter.
    const corpus: string[] = [];
    for (let i = 0; i < 60; i++) {
      corpus.push(`[2023/01/01] user: distinct filler sentence number ${i} here.`);
    }
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'UNANSWERABLE';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: new HashEmbedding(64),
      llm,
      topK: 15,
      contextRadius: 1,
    });
    await system.answerAbstention('How often do I see Dr. Johnson?', corpus, [corpus]);
    const qaPrompt = prompts[prompts.length - 1]!;
    const admitted = (qaPrompt.match(/distinct filler sentence number/g) ?? []).length;
    expect(admitted).toBeGreaterThan(0);
    expect(admitted).toBeLessThanOrEqual(30);
  });

  it('honours an explicit abstentionAdmissionBudget', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'UNANSWERABLE';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: new HashEmbedding(64),
      llm,
      topK: 15,
      contextRadius: 1,
      abstentionAdmissionBudget: 8,
    });
    const corpus = Array.from(
      { length: 60 },
      (_, i) => `[2023/01/01] user: distinct filler sentence number ${i} here.`,
    );
    await system.answerAbstention('How often do I see Dr. Johnson?', corpus, [corpus]);
    const qaPrompt = prompts[prompts.length - 1]!;
    const admitted = (qaPrompt.match(/distinct filler sentence number/g) ?? []).length;
    expect(admitted).toBeLessThanOrEqual(8);
  });

  it('does not regress the other single-session paths to the capped mode', async () => {
    // The cap is scoped to abstention. Every other path still completes the
    // session, which is what carries the qualifier a knowledge-update or
    // extraction answer needs.
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('Specific items:')) return 'topic';
        return 'the answer';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: new HashEmbedding(64),
      llm,
      topK: 1,
      contextRadius: 0,
    });
    await system.answer('What do I do every week?', turns, [turns]);
    const qaPrompt = prompts[prompts.length - 1]!;
    // Session completion is intact here: the far end of the hit's session is
    // admitted even though contextRadius is 0.
    expect(qaPrompt).toContain('filler turn number 24');
  });
});

describe('buildTemporalQaPrompt', () => {
  it('supplies the question date and date-reading instructions', () => {
    const prompt = buildTemporalQaPrompt('How many weeks ago?', 'ctx', '2023/03/15');
    expect(prompt).toContain('2023/03/15');
    expect(prompt).toContain('YYYY/MM/DD');
    expect(prompt).toContain('Question: How many weeks ago?');
  });

  it('decomposes reading into note-extraction then reasoning (CoN)', () => {
    const prompt = buildTemporalQaPrompt('How many weeks ago?', 'ctx', '2023/03/15');
    expect(prompt).toContain('Work in two steps');
    expect(prompt).toContain('Step 1 — Silently read each turn');
    expect(prompt).toContain('Step 2 — Answer the question using ONLY those identified facts');
  });

  it('omits the reference line when no question date is given', () => {
    const prompt = buildTemporalQaPrompt('Which happened first?', 'ctx');
    expect(prompt).not.toContain('use it as "today"');
  });
});

describe('buildTemporalEventLookupPrompt', () => {
  it('directs the model to extract the entity instead of computing elapsed time', () => {
    const prompt = buildTemporalEventLookupPrompt(
      'What was the event two weeks ago?',
      'ctx',
      '2023/07/01',
    );
    expect(prompt).toContain('What was the event two weeks ago?');
    expect(prompt).toContain('2023/07/01');
    expect(prompt).toContain('Do NOT count, compute elapsed time');
    expect(prompt).toContain('extract the event, person, object, place, or value');
    expect(prompt).not.toContain('compute the elapsed days/weeks/months');
  });

  it('decomposes reading into note-extraction then reasoning (CoN)', () => {
    const prompt = buildTemporalEventLookupPrompt('What was the event?', 'ctx', '2023/07/01');
    expect(prompt).toContain('Work in two steps');
    expect(prompt).toContain('Step 1 — Silently read each turn');
    expect(prompt).toContain('Step 2 — Answer the question using ONLY those identified facts');
  });

  it('supplies the question date as the "today" reference', () => {
    const prompt = buildTemporalEventLookupPrompt('Q?', 'ctx', '2023/04/01');
    expect(prompt).toContain('The question was asked on 2023/04/01');
    expect(prompt).toContain('use it as "today"');
  });

  it('omits the reference line when no question date is given', () => {
    const prompt = buildTemporalEventLookupPrompt('Q?', 'ctx');
    expect(prompt).not.toContain('use it as "today"');
  });

  it('accepts a custom abstention token', () => {
    const prompt = buildTemporalEventLookupPrompt('Q?', 'ctx', '2023/04/01', 'NONE');
    expect(prompt).toContain('NONE');
  });

  it('supplies the resolved date window when a time range is given', () => {
    const prompt = buildTemporalEventLookupPrompt('Q?', 'ctx', '2023/04/10', 'UNANSWERABLE', {
      start: '2023/03/20',
      end: '2023/04/03',
    });
    expect(prompt).toContain('resolves to 2023/03/20 through 2023/04/03');
    expect(prompt).toContain('locate the turn(s) dated in or nearest to this window');
  });
});

describe('buildTemporalEventExtractionPrompt', () => {
  it('asks the LLM to copy event dates without computing arithmetic', () => {
    const prompt = buildTemporalEventExtractionPrompt(
      'How many weeks ago did I receive the chandelier?',
      'context line',
      '2023/04/01',
    );
    expect(prompt).toContain('How many weeks ago did I receive the chandelier?');
    expect(prompt).toContain('context line');
    expect(prompt).toContain('2023/04/01');
    expect(prompt).toContain('Do NOT compute');
    expect(prompt).toContain('JSON');
  });

  it('omits the reference line when no question date is given', () => {
    const prompt = buildTemporalEventExtractionPrompt('Which happened first?', 'ctx');
    expect(prompt).not.toContain('The question was asked on');
  });

  it('instructs the model to report relative dates verbatim, not convert them', () => {
    const prompt = buildTemporalEventExtractionPrompt(
      'How long had I been bird watching when I attended the workshop?',
      'ctx',
      '2023/05/21',
    );
    expect(prompt).toContain('relative to the turn that states it');
    expect(prompt).toContain('VERBATIM');
    expect(prompt).toContain('a month ago');
    expect(prompt).toContain('omit that event entirely');
    expect(prompt).toContain('Do NOT convert it to an absolute date');
  });

  it('never asks the model to convert relative times to absolute dates', () => {
    const prompt = buildTemporalEventExtractionPrompt('Which happened first?', 'ctx');
    // The engine performs relative-to-absolute conversion with exact arithmetic,
    // so the prompt must not ask the model to do that arithmetic itself.
    expect(prompt).not.toContain('2023/04/21');
    expect(prompt).not.toContain('treat the question date as "today"');
  });

  it('anchors relative event dates to the turn that states them', () => {
    const prompt = buildTemporalEventExtractionPrompt(
      'How many days ago did I attend a baking class?',
      'ctx',
      '2023/04/10',
    );
    expect(prompt).toContain('turnDate');
    expect(prompt).toContain('relative to its OWN date');
  });

  it('lists the pre-identified event hints as guidance', () => {
    const prompt = buildTemporalEventExtractionPrompt(
      'Which happened first, A or B?',
      'ctx',
      '2023/10/01',
      ['event A', 'event B'],
    );
    expect(prompt).toContain('The question likely refers to these event(s):');
    expect(prompt).toContain('- event A');
    expect(prompt).toContain('- event B');
  });

  it('omits the hints section when no event hints are provided', () => {
    const prompt = buildTemporalEventExtractionPrompt('How many weeks ago?', 'ctx');
    expect(prompt).not.toContain('The question likely refers to these event(s):');
  });

  it('includes a worked example that anchors the input-output mapping', () => {
    const prompt = buildTemporalEventExtractionPrompt('How many weeks ago?', 'ctx');
    expect(prompt).toContain('Example:');
    expect(prompt).toContain('"events"');
  });

  it('suppresses generic event hints for ordering questions', () => {
    const prompt = buildTemporalEventExtractionPrompt(
      'What is the order of the three trips I took?',
      'ctx',
      '2023/10/01',
      ['took trip', 'took trip', 'took trip'],
      'ordering',
    );
    expect(prompt).not.toContain('The question likely refers to these event(s):');
    expect(prompt).not.toContain('- took trip');
  });

  it('instructs ordering questions to name each event specifically', () => {
    const prompt = buildTemporalEventExtractionPrompt(
      'What is the order of the three trips I took?',
      'ctx',
      '2023/10/01',
      [],
      'ordering',
    );
    expect(prompt).toContain('SPECIFIC name');
    expect(prompt).toContain('generic phrase');
    expect(prompt).toContain('order');
  });

  it('still lists event hints for non-ordering questions', () => {
    const prompt = buildTemporalEventExtractionPrompt(
      'How many weeks ago did I receive the chandelier?',
      'ctx',
      '2023/10/01',
      ['receive chandelier'],
      'relative',
    );
    expect(prompt).toContain('The question likely refers to these event(s):');
    expect(prompt).toContain('- receive chandelier');
  });
});

describe('buildAggregationQaPrompt', () => {
  it('instructs the LLM to enumerate items before counting', () => {
    const prompt = buildAggregationQaPrompt('How many X?', 'session evidence');
    expect(prompt).toContain('MULTIPLE conversation sessions');
    expect(prompt).toContain('Step 1 — Enumerate');
    expect(prompt).toContain('exchange');
    expect(prompt).toContain('Question: How many X?');
    expect(prompt).toContain('session evidence');
  });

  it('tells the model not to re-filter the enumerated items in step 2', () => {
    const prompt = buildAggregationQaPrompt('How many X?', 'ctx');
    expect(prompt).toContain('do NOT re-filter or exclude any of them');
  });

  it('instructs the model to compute the answer type the question asks for', () => {
    const prompt = buildAggregationQaPrompt('How many hours in total?', 'ctx');
    expect(prompt).toContain('sum the durations, NOT the item count');
    expect(prompt).toContain('sum the amounts');
    expect(prompt).toContain('report that value or event, NOT a count');
  });

  it('forbids substituting a related verb for the exact action', () => {
    const prompt = buildAggregationQaPrompt('How many projects have I led?', 'ctx');
    expect(prompt).toContain('Do NOT substitute or infer a different verb');
    expect(prompt).toContain('"participated"');
    expect(prompt).toContain('"led"');
  });

  it('accepts a custom abstention token', () => {
    const prompt = buildAggregationQaPrompt('Q?', 'ctx', 'NONE');
    expect(prompt).toContain('NONE');
  });
});

describe('detectBareAbstention', () => {
  const TOKEN = 'UNANSWERABLE';

  it('flags a lone abstention token', () => {
    expect(detectBareAbstention('UNANSWERABLE', TOKEN)).toBe(true);
  });

  /**
   * The prompt contract ends with "Answer: <final answer>", so the labelled form
   * is the one a compliant model writes — and on run 34791592602 it is the form
   * every TR and IE abstention arrived in (19 of 19, all exactly 20 characters:
   * `Answer: UNANSWERABLE`). The parser recognises it: `parseQaAnswer` strips the
   * label and tests `UNANSWERABLE`, returning null. This helper tested the RAW
   * string instead, so `isAbstentionValue('Answer: UNANSWERABLE')` was false and
   * the retry was blind to the very shape the prompt asks for. A bare abstention
   * is a statement about the model's willingness to work, not about the spelling
   * it chose, so the label must not decide it.
   */
  it('flags an abstention written in the labelled form the prompt requests', () => {
    expect(detectBareAbstention('Answer: UNANSWERABLE', TOKEN)).toBe(true);
    expect(detectBareAbstention('ANSWER: unanswerable', TOKEN)).toBe(true);
  });

  it('flags the "Final answer:" spelling of the same labelled form', () => {
    expect(detectBareAbstention('Final answer: UNANSWERABLE', TOKEN)).toBe(true);
  });

  /**
   * The guard against over-matching. A `Step 1` ledger followed by a labelled
   * abstention is a verdict, and the label match is anchored to the whole
   * response precisely so that it cannot reach past the reasoning: with the
   * multiline flag the ledger case would strip down to `UNANSWERABLE` and be
   * re-asked, which is the noise the bare/reasoned distinction exists to avoid.
   */
  it('clears a labelled abstention that follows reasoning', () => {
    const reasoned = [
      'Step 1 — Enumerate every item matching the requested action:',
      '  - marathon | ran | 2023/04/02',
      'Step 2 — No item matches the exact action.',
      'Answer: UNANSWERABLE',
    ].join('\n');
    expect(detectBareAbstention(reasoned, TOKEN)).toBe(false);
  });

  it('flags a token wrapped in quotes or padded with surrounding whitespace', () => {
    expect(detectBareAbstention('"UNANSWERABLE"', TOKEN)).toBe(true);
    expect(detectBareAbstention('  UNANSWERABLE\n', TOKEN)).toBe(true);
    expect(detectBareAbstention('unanswerable', TOKEN)).toBe(true);
  });

  it('clears a token wrapped in a sentence, because the parser does not treat that as an abstention', () => {
    // The membership test is deliberately exact — it delegates to
    // `isAbstentionValue`, the same predicate the answer parser uses. A response
    // that merely CONTAINS the token is not an abstention anywhere in the
    // pipeline: `parseAggregationAnswer` would return the surrounding text as an
    // answer, so re-asking it as a "bare abstention" would be re-asking a
    // question that was already answered.
    expect(detectBareAbstention('The evidence is UNANSWERABLE here.', TOKEN)).toBe(false);
    expect(detectBareAbstention('UNANSWERABLE\nActually, 3.', TOKEN)).toBe(false);
  });

  it('clears a token carrying trailing punctuation, which the parser does not match either', () => {
    // `stripWrappingQuotes` removes quotes, not a full stop, so
    // `isAbstentionValue('UNANSWERABLE.')` is false and the response is not an
    // abstention anywhere in the pipeline. Classifying it as bare here would
    // make the helper disagree with the parser that consumes its verdict.
    expect(detectBareAbstention('UNANSWERABLE.', TOKEN)).toBe(false);
  });

  it('clears an abstention that follows a Step 1 ledger', () => {
    // This is the distinction the retry turns on: a model that wrote its
    // ledger did the work and reached a verdict, so re-asking it is noise.
    const reasoned = [
      'Step 1 — Enumerate every item matching the requested action:',
      '  - marathon | ran | 2023/04/02',
      'Step 2 — No item matches the exact action.',
      'UNANSWERABLE',
    ].join('\n');
    expect(detectBareAbstention(reasoned, TOKEN)).toBe(false);
  });

  it('clears a long prose abstention even without a Step heading', () => {
    // The long form is still a verdict: the model explained which candidate
    // items it considered and why none qualifies. Only the silent skip is the
    // defect, so length alone must be enough to clear a response.
    const prose = [
      'The context mentions several runs, but none of them is dated to the week',
      'the question asks about, and the two candidate sessions disagree on the',
      'distance, so no reliable count can be established from the evidence.',
      'UNANSWERABLE',
    ].join('\n');
    expect(prose.length).toBeGreaterThan(40);
    expect(detectBareAbstention(prose, TOKEN)).toBe(false);
  });

  it('clears a normal answer', () => {
    expect(detectBareAbstention('Answer: 3', TOKEN)).toBe(false);
  });

  it('clears an empty response, which is not an abstention at all', () => {
    // An empty string never matched the token, so `isAbstentionValue` is false
    // upstream and the parse failure is handled by the existing path.
    expect(detectBareAbstention('', TOKEN)).toBe(false);
  });

  it('honours a custom abstention token', () => {
    expect(detectBareAbstention('NONE', 'NONE')).toBe(true);
    expect(detectBareAbstention('UNANSWERABLE', 'NONE')).toBe(false);
  });

  /**
   * The second axis, measured on `46416614554` / `c18a7dc8`.
   *
   * A provider that inlines a reasoning model's trace puts the marker between the trace and the answer,
   * and `parseAggregationAnswer` unwraps it — so the parser calls this reply a decline. This predicate
   * did not, and the retry it arms is the one that exists for exactly this shape. Two readers, one
   * reply, two verdicts: `packages/cortex-memory/src/__tests__/thinking-trace-classification.test.ts`
   * asserts the same property on the product's three readers.
   */
  it('flags a traced abstention, as the parser beside it already reads it', () => {
    const traced =
      'Let me check the evidence.\nNone of it states the number.\n</think>UNANSWERABLE';
    expect(parseAggregationAnswer(traced, TOKEN)).toBeNull();
    expect(detectBareAbstention(traced, TOKEN)).toBe(true);
  });

  it('still clears a trace that goes on to answer', () => {
    // The marker is not the signal; what follows it is.
    expect(detectBareAbstention('working\n</think>Answer: 3', TOKEN)).toBe(false);
  });
});

describe('MR aggregation abstention boundary', () => {
  // Root-caused on LongMemEval-S: 53% of wrong MR answers are LLM abstentions,
  // and 15 of those 20 have every evidence session already retrieved. The model
  // sees the facts but abstains on questions whose answer must be DERIVED
  // (average, percentage, sum, difference, elapsed time) or combined across
  // sessions. The aggregation prompt must say so explicitly.
  it('forbids abstaining merely because facts must be combined across sessions', () => {
    const prompt = buildAggregationQaPrompt('How many X in total?', 'ctx');
    expect(prompt).toContain('Combining facts across several sessions is NOT a reason to abstain');
  });

  it('forbids abstaining when the answer must be computed', () => {
    const prompt = buildAggregationQaPrompt('How much in total?', 'ctx');
    expect(prompt).toContain('Needing to derive the answer is NOT a reason to abstain');
  });

  it('names the derivation forms that must be computed, not abstained', () => {
    const prompt = buildAggregationQaPrompt('What is the average?', 'ctx');
    expect(prompt).toContain('a sum, a difference, an average, a percentage, an elapsed time');
    expect(prompt).toContain('a date read from the context');
    expect(prompt).toContain('compute it');
  });

  it('keeps the original abstention-token line intact', () => {
    const prompt = buildAggregationQaPrompt('Q?', 'ctx');
    expect(prompt).toContain(
      'Respond with exactly "UNANSWERABLE" ONLY if the context contains no relevant information at all.',
    );
  });

  it('requires the Step 1 enumeration before an abstention is allowed', () => {
    // Measured on LongMemEval-S: across 968 MR decisions the model returned a
    // BARE `UNANSWERABLE` 35 times — the whole response, under 40 characters,
    // with no Step 1 ledger and no Step 2 reasoning. In those runs it never
    // wrote down what it had read, so the abstention is a skip, not a verdict.
    // The prohibition has to be on the ORDER of the work, which the three soft
    // clauses above do not express: "ONLY if there is no relevant information"
    // is a condition the model believes it satisfies the moment it gives up.
    const prompt = buildAggregationQaPrompt('How many X?', 'ctx');
    expect(prompt).toContain('Do NOT write');
    expect(prompt).toContain('Step 1');
    expect(prompt).toContain('Confirm that you completed Step 1');
  });

  it('scopes the enumeration-first rule to the aggregation prompt', () => {
    const rule = 'Confirm that you completed Step 1';
    expect(buildQaPrompt('Q?', 'ctx')).not.toContain(rule);
    expect(buildTemporalQaPrompt('Q?', 'ctx')).not.toContain(rule);
    expect(buildPreferencePrompt('Q?', 'ctx')).not.toContain(rule);
    // The legacy prompt is the MR ablation control: hardening it would
    // confound the ablation that measures the CoT prompt's contribution.
    expect(buildLegacyAggregationQaPrompt('Q?', 'ctx')).not.toContain(rule);
  });

  it('keeps the boundary scoped to the aggregation prompt', () => {
    // The other CoN prompts carry their own, tighter abstention wording; the
    // multi-session boundary must not leak into them.
    expect(buildQaPrompt('Q?', 'ctx')).not.toContain(
      'across several sessions is NOT a reason to abstain',
    );
    expect(buildTemporalQaPrompt('Q?', 'ctx')).not.toContain(
      'across several sessions is NOT a reason to abstain',
    );
    expect(buildPreferencePrompt('Q?', 'ctx')).not.toContain(
      'across several sessions is NOT a reason to abstain',
    );
  });

  it('leaves the legacy aggregation baseline untouched', () => {
    // The legacy prompt is the MR ablation control; changing it would confound
    // the ablation that measures the CoT prompt's contribution.
    expect(buildLegacyAggregationQaPrompt('How many X?', 'ctx')).not.toContain(
      'Needing to derive the answer is NOT a reason to abstain',
    );
  });
});

describe('buildLegacyAggregationQaPrompt', () => {
  it('keeps the pre-CoT inline counting rules without enumeration', () => {
    const prompt = buildLegacyAggregationQaPrompt('How many X?', 'session evidence');
    expect(prompt).toContain('MULTIPLE conversation sessions');
    expect(prompt).toContain('Counting rules:');
    expect(prompt).toContain('TWO items total');
    expect(prompt).toContain('Question: How many X?');
    expect(prompt).toContain('session evidence');
    expect(prompt).not.toContain('Step 1 — Enumerate');
  });

  it('accepts a custom abstention token', () => {
    const prompt = buildLegacyAggregationQaPrompt('Q?', 'ctx', 'NONE');
    expect(prompt).toContain('NONE');
  });
});

describe('classifyAggregationKind', () => {
  it('routes derivation questions (compute a value from specific numbers)', () => {
    expect(classifyAggregationKind('What percentage of packed shoes did I wear?')).toBe(
      'derivation',
    );
    expect(classifyAggregationKind('What is the average age of my family?')).toBe('derivation');
    expect(classifyAggregationKind('How much older am I than the average?')).toBe('derivation');
    expect(classifyAggregationKind('What is the difference in price between the two?')).toBe(
      'derivation',
    );
    expect(classifyAggregationKind('What is the minimum amount I could get?')).toBe('derivation');
    expect(classifyAggregationKind('How old was I when Alex was born?')).toBe('derivation');
    // Duration/elapsed, age-difference, future-age, and difference-by-margin are
    // all computations the enumeration prompt cannot express (see the audit), so
    // they must route to derivation.
    expect(classifyAggregationKind('How long have I been working in my current role?')).toBe(
      'derivation',
    );
    expect(classifyAggregationKind('How many years older is my grandma than me?')).toBe(
      'derivation',
    );
    expect(
      classifyAggregationKind('How many years will I be when my friend Rachel gets married?'),
    ).toBe('derivation');
    expect(
      classifyAggregationKind('How many minutes did I exceed my target time by in the marathon?'),
    ).toBe('derivation');
  });

  it('keeps enumeration questions (count / sum / temporal) on the aggregation prompt', () => {
    expect(classifyAggregationKind('How many items of clothing do I need?')).toBe('enumeration');
    expect(classifyAggregationKind('How much money in total did I spend?')).toBe('enumeration');
    expect(classifyAggregationKind('What time did I go to bed?')).toBe('enumeration');
    // Near-miss negative controls: these share lexical surface with the new
    // derivation phrasings but ask for a count / a stated value, not a computed
    // difference, so they must NOT be re-routed.
    expect(classifyAggregationKind('How many years of experience do I have in total?')).toBe(
      'enumeration',
    );
    expect(classifyAggregationKind('How many minutes did I run in the marathon?')).toBe(
      'enumeration',
    );
    expect(classifyAggregationKind('How long is the warranty on my laptop?')).toBe('enumeration');
  });
});

describe('buildDerivationQaPrompt', () => {
  it('identifies specific numbers instead of enumerating items', () => {
    const prompt = buildDerivationQaPrompt('What percentage did I wear?', 'ctx');
    expect(prompt).toContain('Identify the specific numbers');
    expect(prompt).not.toContain('Enumerate every item');
  });

  it('names the derivation formulas', () => {
    const prompt = buildDerivationQaPrompt('What is the average?', 'ctx');
    expect(prompt).toContain('part ÷ whole × 100');
    expect(prompt).toContain('sum of the values ÷ number of values');
    expect(prompt).toContain('larger − smaller');
  });

  it('names the duration, age-difference, future-age, and margin formulas', () => {
    const prompt = buildDerivationQaPrompt('Q?', 'ctx');
    expect(prompt).toContain('how many years older/younger');
    expect(prompt).toContain('total tenure − time spent before X');
    expect(prompt).toContain('current age + years until X');
    expect(prompt).toContain('actual − target');
  });

  // Completeness invariant: every newly supported derivation phrasing must
  // route to the derivation prompt AND find a matching Step-2 instruction there.
  // Removing either the classifier branch or the formula breaks this test, so a
  // question can never again be routed to a prompt that cannot answer it.
  it('pairs every new derivation phrasing with a matching formula (completeness invariant)', () => {
    const fixtures: Array<[string, string]> = [
      ['How long have I been working in my current role?', 'total tenure − time spent before X'],
      ['How many years older is my grandma than me?', 'how many years older/younger'],
      [
        'How many years will I be when my friend Rachel gets married?',
        'current age + years until X',
      ],
      ['How many minutes did I exceed my target time by in the marathon?', 'actual − target'],
    ];
    for (const [question, formula] of fixtures) {
      expect(classifyAggregationKind(question)).toBe('derivation');
      expect(buildDerivationQaPrompt(question, 'ctx')).toContain(formula);
    }
  });

  it('carries the multi-session abstention boundary', () => {
    const prompt = buildDerivationQaPrompt('Q?', 'ctx');
    expect(prompt).toContain('Combining facts across several sessions is NOT a reason to abstain');
    expect(prompt).toContain('Needing to derive the answer is NOT a reason to abstain');
  });

  it('accepts a custom abstention token', () => {
    const prompt = buildDerivationQaPrompt('Q?', 'ctx', 'NONE');
    expect(prompt).toContain('NONE');
  });

  it('leaves the enumeration aggregation prompt untouched', () => {
    expect(buildAggregationQaPrompt('Q?', 'ctx')).not.toContain('Identify the specific numbers');
  });
});

describe('buildPreferencePrompt', () => {
  it('instructs the model to generate a preference-aligned recommendation', () => {
    const prompt = buildPreferencePrompt('Can you recommend a show?', 'I like stand-up comedy.');
    expect(prompt).toContain('recommendation');
    expect(prompt).toContain('preference');
    expect(prompt).toContain('I like stand-up comedy.');
    expect(prompt).toContain('Question: Can you recommend a show?');
  });

  it('decomposes reading into note-extraction then reasoning (CoN)', () => {
    const prompt = buildPreferencePrompt('Can you recommend a show?', 'I like stand-up comedy.');
    expect(prompt).toContain('Work in two steps');
    expect(prompt).toContain('Step 1 — Silently read each turn');
    expect(prompt).toContain('Step 2 — Recommend something concrete');
  });

  it('requires the recommendation to name the user-specified options', () => {
    const prompt = buildPreferencePrompt('Any video editing resources?', 'I use Premiere Pro.');
    expect(prompt).toContain('specific');
    expect(prompt).toContain('brands, products, topics');
  });

  it('accepts a custom abstention token', () => {
    const prompt = buildPreferencePrompt('Q?', 'ctx', 'NONE');
    expect(prompt).toContain('NONE');
  });
});

describe('recommendation vs extractive answer contract', () => {
  // Preference questions compose a suggestion from the identified preferences,
  // so they must NOT inherit the extractive "restate only, in a short phrase"
  // contract. Measured on LongMemEval-S, that contract pushed abstention on the
  // 29 single-session-preference questions from 3.45% to 21.84%: the model read
  // "add nothing" as "there is nothing to say" and abstained.
  it('frees the preference prompt from the extractive Step 2', () => {
    const prompt = buildPreferencePrompt('Any tips?', 'ctx');
    expect(prompt).not.toContain('using ONLY those identified facts');
    expect(prompt).toContain('builds on those identified preferences');
  });

  it('frees the preference prompt from the short-phrase reply shape', () => {
    const prompt = buildPreferencePrompt('Any tips?', 'ctx');
    expect(prompt).not.toContain('a word, name, number, or short phrase');
    expect(prompt).toContain('one to three sentences');
  });

  it.each([
    ['buildQaPrompt', (q: string, c: string) => buildQaPrompt(q, c)],
    ['buildTemporalQaPrompt', (q: string, c: string) => buildTemporalQaPrompt(q, c)],
    [
      'buildTemporalEventLookupPrompt',
      (q: string, c: string) => buildTemporalEventLookupPrompt(q, c),
    ],
  ])('%s keeps the extractive Step 2 and reply shape untouched', (_name, build) => {
    const prompt = build('Q?', 'ctx');
    expect(prompt).toContain('Step 2 — Answer the question using ONLY those identified facts');
    expect(prompt).toContain('Answer: <a word, name, number, or short phrase>');
  });
});

describe('buildKnowledgeUpdatePrompt', () => {
  it('instructs the model to map time qualifiers to the matching value', () => {
    const prompt = buildKnowledgeUpdatePrompt('What was my previous city?', 'I moved to Shanghai.');
    expect(prompt).toContain('previous');
    expect(prompt).toContain('older');
    expect(prompt).toContain('I moved to Shanghai.');
    expect(prompt).toContain('Question: What was my previous city?');
  });

  it('covers current/latest qualifiers with the later-value rule', () => {
    const prompt = buildKnowledgeUpdatePrompt('What is my current city?', 'ctx');
    expect(prompt).toContain('current');
    expect(prompt).toContain('newer');
  });

  it('enumerates distinct values before selecting the time-qualified one', () => {
    const prompt = buildKnowledgeUpdatePrompt('What is my current city?', 'ctx');
    expect(prompt).toContain('Step 1');
    expect(prompt).toContain('Step 2');
    expect(prompt).toContain('Enumerate');
    expect(prompt).toContain('BOTH the old and the new value');
  });

  it('accepts a custom abstention token', () => {
    const prompt = buildKnowledgeUpdatePrompt('Q?', 'ctx', 'NONE');
    expect(prompt).toContain('NONE');
  });

  /**
   * A knowledge-update question with NO time qualifier ("How long have I had my
   * cat, Luna?") cannot be answered by any of the three qualifier branches, so
   * the model's only defined terminal was the abstain token. Measured on
   * LongMemEval-S: questions classified `other` are 65% of KU (47/72) and
   * abstain at 14.89% versus 4.00% for `previous`/`current` (z = 2.801), and
   * 6.8 of every 7 such abstentions had the gold answer verbatim in the
   * retrieved context — including one at top1Score 0.911.
   */
  it('gives a Step 2 rule for a question that states no time qualifier', () => {
    const prompt = buildKnowledgeUpdatePrompt('How long have I had my cat, Luna?', 'ctx');
    expect(prompt).toContain('NO time qualifier');
  });

  it('breaks a no-qualifier tie toward the value from the latest turn', () => {
    const prompt = buildKnowledgeUpdatePrompt('How often do I see my therapist?', 'ctx');
    // The tie-break has to be stated, otherwise a multi-value subject leaves the
    // model with several candidates and no rule for choosing among them.
    expect(prompt).toMatch(/NO time qualifier[\s\S]*LATEST/);
  });

  it('states that an absent time qualifier is not a reason to abstain', () => {
    const prompt = buildKnowledgeUpdatePrompt('How long have I had my cat, Luna?', 'ctx');
    // Mirrors the guardrail that `buildAggregationQaPrompt` already carries and
    // that measurably suppresses spurious abstention on the MR path.
    expect(prompt).toContain('NO time qualifier');
    expect(prompt).toContain('NOT a reason to abstain');
  });

  it('states that finding only one value is not a reason to abstain', () => {
    const prompt = buildKnowledgeUpdatePrompt('How long have I had my cat, Luna?', 'ctx');
    expect(prompt).toMatch(/only ONE value[\s\S]*NOT a reason to abstain/);
  });

  /**
   * Completeness invariant: the prompt's Step 2 must supply a selection rule for
   * EVERY value `classifyKnowledgeUpdateQualifier` can return. This is the test
   * whose absence let the defect ship — the three qualifier tests above passed
   * while 65% of KU questions had no applicable rule at all.
   *
   * Each row first pins the fixture to its qualifier so the table cannot rot
   * into testing the wrong branch, and each rule string is distinct so a change
   * that collapses two branches onto one would be caught.
   */
  it('provides a selection rule for every value the qualifier classifier returns', () => {
    const selectionRule: Record<ReturnType<typeof classifyKnowledgeUpdateQualifier>, string> = {
      previous: 'EARLIER',
      current: 'LATER',
      // The no-qualifier case is the one that was missing entirely.
      other: 'NO time qualifier',
    };
    const fixtures: Array<[ReturnType<typeof classifyKnowledgeUpdateQualifier>, string]> = [
      ['previous', 'What was my previous city?'],
      ['current', 'What is my current city?'],
      ['other', 'How long have I had my cat, Luna?'],
    ];
    for (const [qualifier, question] of fixtures) {
      expect(classifyKnowledgeUpdateQualifier(question)).toBe(qualifier);
      expect(buildKnowledgeUpdatePrompt(question, 'ctx')).toContain(selectionRule[qualifier]);
    }
    // Every value of the codomain is covered, so a fourth qualifier cannot be
    // added without adding a rule here.
    expect(Object.keys(selectionRule).sort()).toEqual(['current', 'other', 'previous']);
  });
});

describe('buildFactExtractionPrompt', () => {
  it('asks the LLM to extract subject/object/date triples without selecting', () => {
    const prompt = buildFactExtractionPrompt('What is my current city?', 'context line');
    expect(prompt).toContain('What is my current city?');
    expect(prompt).toContain('context line');
    expect(prompt).toContain('subject');
    expect(prompt).toContain('JSON');
    expect(prompt).toContain('Do NOT');
  });

  it('includes a worked example anchoring the triple format', () => {
    const prompt = buildFactExtractionPrompt('What is my current city?', 'ctx');
    expect(prompt).toContain('Example:');
    expect(prompt).toContain('"facts"');
    expect(prompt).toContain('date');
  });
});

describe('truncateText', () => {
  it('returns the text unchanged when within the budget', () => {
    expect(truncateText('short', 10)).toBe('short');
  });

  it('truncates and marks oversized text', () => {
    expect(truncateText('abcdef', 3)).toBe('abc\n[truncated]');
  });

  it('does not split a surrogate pair at the truncation boundary', () => {
    // 'a' + '😀' (a surrogate pair) + 'b'; a cut at 2 code units lands between
    // the two halves of the emoji and would leave a lone high surrogate.
    const result = truncateText('a😀b', 2);
    expect(result).toBe('a\n[truncated]');
    expect(result).not.toContain('\uD83D');
  });
});

describe('truncateSession', () => {
  it('returns short text unchanged', () => {
    expect(truncateSession('short', 100)).toBe('short');
  });

  /**
   * There is deliberately no "no marker when nothing was cut" test here.
   *
   * Such a test existed, and it was worthless in two different ways before it was
   * deleted -- which is worth recording, because the second way is the instructive one.
   *
   * The first version passed a 35-character session against a budget of 500 and asserted
   * the output was unchanged. It passed because `text.length <= maxChars` returned the
   * text at the top of the function: the marker was never reached. An assertion whose
   * comment claims it exercises a branch has to be checked against where execution
   * actually went, and the coverage report said plainly that the early-return lines ran
   * while the marker lines did not.
   *
   * The second version tried to satisfy both conditions at once -- longer than the budget,
   * yet every turn intact -- and never found an input, because no such input exists. That
   * is a property of the function, not a gap in the search: reaching the marker requires
   * `text.length > maxChars`, and every turn contributes to either `userChars` or the
   * assistant guards, so a session with nothing dropped and nothing clipped can only be
   * one with `textLength <= maxChars`. The two conditions are contradictory. An exhaustive
   * sweep of 1,225,156 over-budget sessions (up to eight turns, bodies 0-8 characters,
   * budgets 1-300) produced no counterexample, and `tsc` independently reported the
   * bookkeeping flag as written and never read.
   *
   * The marker is therefore unconditional in the implementation, and this test file does
   * not pretend otherwise. The remaining cases below cover every reachable reason a
   * session is marked.
   */
  it('marks a session whose user turn was dropped whole', () => {
    // Reaching the marker at all means something was lost. Here it is a whole user turn:
    // two 49-character turns against a budget of 60 leaves the second one out entirely,
    // and its text must not appear even as a fragment.
    const turn = (body: string): string => `[2023/02/15] user: ${body}`;
    const text = [turn('a'.repeat(30)), turn('b'.repeat(30))].join('\n');
    const result = truncateSession(text, 60);
    expect(result).toContain('a'.repeat(30));
    expect(result).toContain('[truncated]');
    expect(result).not.toContain('b');
  });

  it('marks a session that was cut even when every surviving turn is whole', () => {
    // The other half of the marker decision, and the harder half to reach. The
    // tests above that assert a marker all reach it through a CLIPPED turn -- the
    // assistant head or a user fragment -- so they would still pass if the marker
    // were emitted from inside those branches. What they leave unexercised is a
    // session where the cut is a whole DROPPED turn while every turn that survives
    // is emitted intact: nothing in the output looks abbreviated, yet evidence was
    // lost and the reader has to be told.
    //
    // The turn's own text is 49 characters -- `[2023/02/15] user: ` is 19 of them
    // -- and the budget is 60, so the first turn fits whole with 11 characters over.
    // The second turn of the same size cannot fit on what remains and is dropped
    // whole; the trailing assistant turn has nothing left to spend. The budget is
    // stated as a plain number rather than derived from the constant so that a
    // change to the prefix has to be matched here deliberately.
    const turn = (body: string): string => `[2023/02/15] user: ${body}`;
    const text = [
      turn('a'.repeat(30)),
      turn('b'.repeat(30)),
      `[2023/02/15] assistant: ${'c'.repeat(30)}`,
    ].join('');
    const result = truncateSession(text, 60);
    // The surviving turn is whole -- proven by its 30 `a`s arriving intact, exactly
    // as the turn supplied them.
    expect(result).toContain('a'.repeat(30));
    expect(result).toContain('[truncated]');
    // The dropped turn left no fragment: a partial admission would be a different
    // code path and would make this test pass for the wrong reason.
    expect(result).not.toContain('b');
  });

  it('preserves user turns while capping verbose assistant turns', () => {
    const text = [
      '[2023/02/15] user: fact about boots',
      `[2023/02/15] assistant: ${'x'.repeat(500)}`,
      '[2023/02/15] user: another fact',
    ].join('\n');
    const result = truncateSession(text, 500);
    expect(result).toContain('fact about boots');
    expect(result).toContain('another fact');
    expect(result).not.toContain('x'.repeat(500));
  });

  it('marks the session when truncation occurs', () => {
    const text = `[2023/02/15] user: fact\n[2023/02/15] assistant: ${'y'.repeat(300)}`;
    expect(truncateSession(text, 150)).toContain('[truncated]');
  });

  it('stops keeping user turns once the budget is exhausted', () => {
    const text = [
      '[2023/02/15] user: first fact',
      '[2023/02/15] user: second fact that exceeds the budget',
    ].join('\n');
    const result = truncateSession(text, 30);
    expect(result).toContain('first fact');
    expect(result).not.toContain('second fact');
    expect(result).toContain('[truncated]');
  });

  /**
   * LongMemEval-S sessions interleave long user narrations (which carry every
   * fact) with verbose assistant replies (which carry none). The default
   * per-session budget is 2000 characters, so a correct implementation has to
   * hold several complete user turns, not just the first one that fits.
   */
  function longMemEvalShapedSession(userTurns: number): string {
    const turns: string[] = [];
    for (let i = 0; i < userTurns; i++) {
      turns.push(`[2023/02/15 (Wed) 0${i % 10}:00] user: fact ${i} ` + 'u'.repeat(880));
      turns.push(`[2023/02/15 (Wed) 0${i % 10}:30] assistant: ` + 'a'.repeat(1400));
    }
    return turns.join('');
  }

  it('keeps every user turn that fits, not only the first', () => {
    const result = truncateSession(longMemEvalShapedSession(6), 2000);
    expect((result.match(/\] user:/g) ?? []).length).toBeGreaterThan(1);
  });

  it('spends the budget it was given instead of abandoning it', () => {
    // Guards the specific defect: an early `break` stopped the scan at the
    // first oversized user turn and returned with most of the allowance unused.
    // Measured over 316 gold sessions, that left a median of 325 of 2000 chars.
    const result = truncateSession(longMemEvalShapedSession(6), 2000);
    expect(result.replace('\n[truncated]', '').length).toBeGreaterThan(0.8 * 2000);
  });

  it('lets a later short user turn survive an oversized earlier one', () => {
    const text = `[2023/02/15] user: ${'a'.repeat(2500)}` + '[2023/02/15] user: SHORT_FACT';
    expect(truncateSession(text, 2000)).toContain('SHORT_FACT');
  });

  it('does not let assistant heads crowd out a later user turn', () => {
    // Five heads at 200 chars each would consume a 1000-char budget outright if
    // they were admitted ahead of the user turn that follows them.
    const text = ['a', 'b', 'c', 'd', 'e']
      .map((c) => `[2023/02/15] assistant: ${c.repeat(5000)}`)
      .join('');
    expect(truncateSession(text + '[2023/02/15] user: LATER_FACT', 1000)).toContain('LATER_FACT');
  });

  it('keeps the head of a session whose every user turn exceeds the budget', () => {
    const result = truncateSession(`[2023/02/15] user: ${'a'.repeat(500)}`, 100);
    expect(result).toContain('[2023/02/15] user:');
    expect(result).toContain('[truncated]');
  });

  /**
   * A user turn that does not fit whole must still contribute its head.
   *
   * The greedy front-to-back pass keeps complete user turns until the budget
   * runs out, then stops. When the next user turn is larger than the REMAINING
   * budget, the old behaviour discarded it entirely and returned with budget
   * unspent — so a session could discard its evidence turn while sitting on
   * hundreds of unused characters. Measured over 344 LongMemEval-S multi-session
   * gold sessions, 64 (18.6%) contain at least one user turn that does not fit,
   * and the median case leaves real budget behind.
   *
   * The scenario below mirrors `8cf4d046`: five short opening turns consume
   * 1,462 of 2,000 chars, and the sixth — the only turn stating the GPA — is
   * 987 chars and was dropped, leaving 538 chars unused.
   */
  it('spends leftover budget on a user turn that does not fit whole', () => {
    const shortTurns = [549, 259, 221, 177, 256].map(
      (len, i) => `[2023/02/15] user: opening ${i} ` + 'o'.repeat(len - 20),
    );
    const evidence = `[2023/02/15] user: GPA_EVIDENCE ${'e'.repeat(960)}`;
    const text = [...shortTurns, evidence].join('');
    const result = truncateSession(text, 2000);
    expect(result).toContain('GPA_EVIDENCE');
  });

  it('prefers the largest dropped user turn when several do not fit', () => {
    const text = [
      `[2023/02/15] user: ${'a'.repeat(1900)}`,
      `[2023/02/15] user: SMALL_DROP ${'b'.repeat(200)}`,
      `[2023/02/15] user: LARGE_DROP ${'c'.repeat(600)}`,
    ].join('');
    const result = truncateSession(text, 2000);
    expect(result).toContain('LARGE_DROP');
  });

  it('never displaces a complete user turn to admit a partial one', () => {
    // The complete turns are allocated first; only budget that is genuinely left
    // over may be spent on a partial turn. Dropping a whole turn to make room
    // for a fragment would trade a certain fact for a possible one.
    const text = [
      `[2023/02/15] user: ${'a'.repeat(1900)}`,
      '[2023/02/15] user: COMPLETE_FACT',
      `[2023/02/15] user: PARTIAL ${'c'.repeat(600)}`,
    ].join('');
    const result = truncateSession(text, 2000);
    expect(result).toContain('COMPLETE_FACT');
  });

  it('leaves a session whose user turns all fit byte-identical apart from head caps', () => {
    // When every user turn fits, the leftover-budget rule must not invent a
    // partial turn: the only permitted change is capping the assistant reply.
    const text = [
      '[2023/02/15] user: first fact',
      `[2023/02/15] assistant: ${'x'.repeat(3000)}`,
      '[2023/02/15] user: second fact',
    ].join('');
    const result = truncateSession(text, 2000);
    expect(result).toContain('first fact');
    expect(result).toContain('second fact');
    // No user turn was admitted partially, so no user turn carries a cut.
    for (const line of result.split('\n')) {
      if (line.includes('] user:')) {
        expect(line).not.toContain('[truncated]');
      }
    }
  });
});

describe('buildQueryExpansionPrompt', () => {
  it('asks for concrete evidence phrases', () => {
    const prompt = buildQueryExpansionPrompt('How many items of clothing?');
    expect(prompt).toContain('How many items of clothing?');
    expect(prompt).toContain('Specific items:');
  });

  it('instructs pairing an entity with its property instead of a bare noun', () => {
    const prompt = buildQueryExpansionPrompt('What is the name of my cat?');
    expect(prompt).toContain('property');
    expect(prompt).toContain('Do NOT list a bare category noun');
  });

  it('instructs against inventing names not stated in the question', () => {
    const prompt = buildQueryExpansionPrompt('What game did I finally beat?');
    expect(prompt).toContain('Do NOT invent');
  });

  it('includes a worked example anchoring the entity+property mapping', () => {
    const prompt = buildQueryExpansionPrompt('What is the name of my cat?');
    expect(prompt).toContain('Example:');
    expect(prompt).toContain('name of the cat');
  });

  it('does NOT decompose conjunctions by default', () => {
    // R4 is opt-in: the graded path stays fused until an ablation measures the
    // decomposition, so the default prompt must not carry the instruction.
    const prompt = buildQueryExpansionPrompt('Did I use chili or tomatoes?');
    expect(prompt).not.toContain('TWO OR MORE');
    expect(prompt).not.toContain('plus the combined phrase');
  });
});

describe('buildQueryExpansionPromptWith', () => {
  it('adds one-phrase-per-operand decomposition when enabled', () => {
    const prompt = buildQueryExpansionPromptWith('Did I use chili or tomatoes?', {
      decomposeConjunctions: true,
    });
    expect(prompt).toContain('TWO OR MORE');
    expect(prompt).toContain('list a SEPARATE phrase for EACH one, plus the combined phrase');
    expect(prompt).toContain('Do NOT merge distinct operands into a single phrase');
  });

  it('keeps every shared instruction when decomposition is enabled', () => {
    // The ablation compares the two variants as the ONLY difference, so the
    // decomposed prompt must be a strict superset of the fused one. Anything
    // dropped here would confound the comparison with an unrelated prompt change.
    const fused = buildQueryExpansionPrompt('Did I use chili or tomatoes?');
    const decomposed = buildQueryExpansionPromptWith('Did I use chili or tomatoes?', {
      decomposeConjunctions: true,
    });
    const shared = [
      'You are helping retrieve evidence from a conversation memory.',
      'phrase the entity TOGETHER with that property',
      'Do NOT list a bare category noun',
      'Do NOT invent names, titles, or terms',
      'Output ONLY a comma-separated list of short phrases',
      'name of the cat',
      'Specific items:',
    ];
    for (const line of shared) {
      expect(fused).toContain(line);
      expect(decomposed).toContain(line);
    }
    // And the ONLY added lines are the decomposition instruction.
    const added = decomposed.split('\n').filter((l) => !fused.split('\n').includes(l));
    expect(added).toHaveLength(2);
  });

  it('retains the fused phrase so a corpus with both operands is not penalised', () => {
    const prompt = buildQueryExpansionPromptWith('Did I use chili or tomatoes?', {
      decomposeConjunctions: true,
    });
    expect(prompt).toContain('plus the combined phrase');
  });

  it('is identical to the default prompt when decomposition is not requested', () => {
    const q = 'Where did I buy the bookshelf?';
    expect(buildQueryExpansionPromptWith(q, {})).toBe(buildQueryExpansionPrompt(q));
    expect(buildQueryExpansionPromptWith(q, { decomposeConjunctions: false })).toBe(
      buildQueryExpansionPrompt(q),
    );
  });
});

describe('buildTemporalQueryExpansionPrompt', () => {
  it('asks for event descriptions with a verb, not bare nouns', () => {
    const prompt = buildTemporalQueryExpansionPrompt(
      'How many weeks ago did I receive the chandelier?',
    );
    expect(prompt).toContain('How many weeks ago did I receive the chandelier?');
    expect(prompt).toContain('Specific events:');
    expect(prompt).toContain('action verb');
    expect(prompt).toContain('bare object nouns');
  });
});

describe('buildMultiSessionQueryExpansionPrompt', () => {
  it('asks for activity phrases with an action, not bare nouns', () => {
    const prompt = buildMultiSessionQueryExpansionPrompt('How many projects have I led?');
    expect(prompt).toContain('How many projects have I led?');
    expect(prompt).toContain('Specific activities:');
    expect(prompt).toContain('action');
    expect(prompt).toContain('bare object nouns');
  });
});

// The expansion the LLM returns restates the QUESTION's vocabulary, so a
// relational question ("number of siblings") produces phrases containing
// "sibling" while the evidence says "sister"/"brother". Every retrieval channel
// then shares the same blind spot and the evidence is unreachable regardless of
// budget. These tests pin the deterministic vocabulary bridge that closes it.
describe('expandLexicalVariants', () => {
  it('maps a relational noun to the terms the evidence actually uses', () => {
    const variants = expandLexicalVariants('What is the total number of siblings I have?');
    expect(variants).toContain('sister');
    expect(variants).toContain('brother');
  });

  it('matches the surface form regardless of case and plurality', () => {
    const singular = expandLexicalVariants('Do I have a sibling?');
    const plural = expandLexicalVariants('How many SIBLINGS do I have?');
    expect(singular).toContain('sister');
    expect(plural).toContain('sister');
  });

  it('is deterministic: repeated calls return the same list in the same order', () => {
    const question = 'What is the total number of siblings I have?';
    expect(expandLexicalVariants(question)).toEqual(expandLexicalVariants(question));
  });

  it('does not duplicate a variant already named in the question', () => {
    // "sisters" is already the question's own word, so it must not be emitted as
    // a variant; only the unseen siblings of the relation are added.
    const variants = expandLexicalVariants('How many sisters do I have?');
    expect(variants).not.toContain('sisters');
    expect(variants).not.toContain('sister');
    expect(variants).toContain('brother');
  });

  it('returns an empty list for a question with no mapped content noun', () => {
    expect(expandLexicalVariants('What is the capital of France?')).toEqual([]);
  });

  it('does not match a term inside an unrelated longer word', () => {
    // Guard against substring matching: "siblinghood" is not the mapped noun and
    // "brotherly" must not trigger the "brother" relation by accident.
    expect(expandLexicalVariants('What is brotherly love?')).toEqual([]);
    expect(expandLexicalVariants('Discuss siblinghood as a concept.')).toEqual([]);
  });

  it('covers each mapped relation so a missing entry cannot silently disable it', () => {
    // One fixture per table row: a relation that loses its entry stops being
    // bridged, and the failure would otherwise only show as a recall regression
    // on a benchmark run rather than as a test failure.
    const fixtures: Array<[string, string[]]> = [
      ['How many siblings do I have?', ['sister', 'brother']],
      ['How many parents do I have?', ['mother', 'father', 'mom', 'dad']],
      ['How many grandparents do I have?', ['grandmother', 'grandfather', 'grandma', 'grandpa']],
      ['How many spouses have I had?', ['husband', 'wife']],
      ['How many children do I have?', ['son', 'daughter']],
    ];
    for (const [question, expected] of fixtures) {
      expect(expandLexicalVariants(question)).toEqual(expected);
    }
  });

  it('matches a single member of a relation, not only the collective noun', () => {
    // A question naming one relative still needs the others for a count, so the
    // table entry must trigger on the members too.
    expect(expandLexicalVariants('How many sisters do I have?')).toContain('brother');
    expect(expandLexicalVariants('Do I have a wife?')).toContain('husband');
    expect(expandLexicalVariants('How many daughters?')).toContain('son');
  });

  it('de-duplicates a variant across overlapping relations', () => {
    const variants = expandLexicalVariants('How many parents and spouses do I have?');
    expect(new Set(variants).size).toBe(variants.length);
  });
});

describe('buildDerivationQueryExpansionPrompt', () => {
  it('asks for the operands/facts to retrieve, not activities', () => {
    const prompt = buildDerivationQueryExpansionPrompt('How old was I when Alex was born?');
    expect(prompt).toContain('How old was I when Alex was born?');
    expect(prompt).toContain('Specific facts to retrieve:');
    expect(prompt).not.toContain('Specific activities:');
  });

  it('names the user own age/birthday as a required operand for age-at-event questions', () => {
    const prompt = buildDerivationQueryExpansionPrompt('How old was I when Alex was born?');
    expect(prompt).toContain('my age');
    expect(prompt).toContain('my birthday');
  });

  // Completeness invariant mirroring the answer-prompt one: every aggregation
  // kind has a matching expansion prompt, so a derivation question can never
  // fall through to the activity expansion whose output omits its operands.
  it('pairs each aggregation kind with its expansion prompt (completeness invariant)', () => {
    const expansionMarker: Record<ReturnType<typeof classifyAggregationKind>, string> = {
      derivation: 'Specific facts to retrieve:',
      enumeration: 'Specific activities:',
    };
    const fixtures: Array<[ReturnType<typeof classifyAggregationKind>, string]> = [
      ['derivation', 'How old was I when Alex was born?'],
      ['enumeration', 'How many projects have I led?'],
    ];
    for (const [kind, question] of fixtures) {
      expect(classifyAggregationKind(question)).toBe(kind);
      const derivationPrompt = buildDerivationQueryExpansionPrompt(question);
      const enumerationPrompt = buildMultiSessionQueryExpansionPrompt(question);
      const prompt = kind === 'derivation' ? derivationPrompt : enumerationPrompt;
      expect(prompt).toContain(expansionMarker[kind]);
      expect(prompt).not.toContain(
        expansionMarker[kind === 'derivation' ? 'enumeration' : 'derivation'],
      );
    }
    expect(Object.keys(expansionMarker).sort()).toEqual(['derivation', 'enumeration']);
  });
});

describe('parseQueryExpansion', () => {
  it('splits comma, newline, and semicolon separated phrases', () => {
    expect(parseQueryExpansion('a, b\n c; d')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('drops empty entries', () => {
    expect(parseQueryExpansion(' a, , b ')).toEqual(['a', 'b']);
  });
});

describe('parseQaAnswer', () => {
  it('returns the trimmed answer', () => {
    expect(parseQaAnswer('  blue  ')).toBe('blue');
  });

  it('returns null for the abstention token (case-insensitive)', () => {
    expect(parseQaAnswer('UNANSWERABLE')).toBeNull();
    expect(parseQaAnswer('unanswerable')).toBeNull();
  });

  it('returns null for empty input', () => {
    expect(parseQaAnswer('   ')).toBeNull();
  });

  it('strips surrounding quotes', () => {
    expect(parseQaAnswer('"blue"')).toBe('blue');
    expect(parseQaAnswer("'blue'")).toBe('blue');
  });

  it('extracts the labelled answer from a chain-of-note narration', () => {
    const raw =
      'Step 1 — relevant facts: the user attended a bird watching workshop.\n' +
      'Step 2 — from 2023/04/01 to 2023/05/01 is 30 days.\n\n' +
      'Answer: 4';
    expect(parseQaAnswer(raw)).toBe('4');
  });

  it('keeps a plain answer without an answer label unchanged', () => {
    expect(parseQaAnswer('blue')).toBe('blue');
  });

  it('drops step headers and bullets when the model ignored the output contract', () => {
    // Regression: on `7a349da` the model wrote out its Step 1 notes and never
    // reached Step 2 on 7.5% of questions, leaking the whole narration into the
    // extracted answer.
    const raw =
      '**Step 1 — Relevant user facts:**\n' +
      '- The user is interested in video editing.\n' +
      '- The user uses Adobe Premiere Pro.\n' +
      '\n' +
      'These resources directly build on your Lumetri Color Panel knowledge.';
    expect(parseQaAnswer(raw)).toBe(
      'These resources directly build on your Lumetri Color Panel knowledge.',
    );
  });

  it('drops an ordered-list narration and keeps the concluding line', () => {
    const raw =
      '1. The user flew United in March.\n2. The user flew American in April.\nUnited Airlines';
    expect(parseQaAnswer(raw)).toBe('United Airlines');
  });

  it('drops markdown headings from a narration', () => {
    const raw = '## Relevant turns\nThe user moved to Seattle in March.\n';
    expect(parseQaAnswer(raw)).toBe('The user moved to Seattle in March.');
  });

  it('caps a runaway narration at its first sentence boundary', () => {
    // Regression: one temporal answer ran to 33,504 characters of self-talk.
    const runaway = 'Given the data, the most flights are with United. '.repeat(500);
    const parsed = parseQaAnswer(runaway);
    expect(parsed).toBe('Given the data, the most flights are with United.');
  });

  it('hard-caps a narration that offers no sentence boundary', () => {
    expect(parseQaAnswer('x'.repeat(5000))).toBe('x'.repeat(200));
  });

  it('falls back to the capped original when every line is scaffolding', () => {
    // Deliberate, not an oversight: of the 33 leaked `7a349da` responses only 4
    // contain the ground truth verbatim, and one of those carries it inside a
    // bullet. Returning the capped original keeps that answer reachable while
    // still bounding a runaway generation.
    expect(parseQaAnswer('- bullet one\n- bullet two')).toBe('- bullet one\n- bullet two');
  });

  it('preserves a ground truth that only appears inside a note bullet', () => {
    // Regression for the temporal answer "United Airlines", whose only mention
    // sits in the model's Step 1 bullet list rather than in a conclusion.
    const raw =
      'Step 1 — Relevant turns and dates:\n' +
      '- 2023/04/27: User mentions a March business trip to Chicago with United Airlines.\n' +
      '- 2023/04/27: User mentions a direct flight with Southwest Airlines to Las Vegas.';
    expect(parseQaAnswer(raw)).toContain('United Airlines');
  });

  it('caps the scaffolding fallback so a runaway cannot reach the judge', () => {
    const raw = '- the user flew United in March. - the user flew American in April. '.repeat(200);
    const parsed = parseQaAnswer(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.length).toBeLessThanOrEqual(200);
  });

  it('keeps a short unlabelled answer untouched', () => {
    expect(parseQaAnswer('United Airlines.')).toBe('United Airlines.');
  });

  it('prefers the labelled answer over the surrounding narration', () => {
    const raw =
      'Step 1 — notes that should never have been written.\n- bullet\n\nAnswer: United Airlines';
    expect(parseQaAnswer(raw)).toBe('United Airlines');
  });

  it('recognises an abstention that follows the answer label', () => {
    expect(parseQaAnswer('Step 1 — nothing relevant.\nAnswer: UNANSWERABLE')).toBeNull();
  });
});

describe('parseRecommendationAnswer', () => {
  // A 3-sentence recommendation legitimately exceeds the 200-char extractive cap
  // but must survive the recommendation parser, whose cap is wide enough for a
  // short paragraph yet still tight enough to stop a runaway generation.
  const rec = [
    'Start with a Sony-compatible flash such as the Godox V1 for your A7R IV.',
    'Add a Gitzo GT3543LS tripod that carries your 24-70mm f/2.8 lens.',
    'Finish with an Anker PowerCore 20000 PD battery pack for on-location power.',
  ].join(' ');

  it('returns the trimmed answer', () => {
    expect(parseRecommendationAnswer('  Godox V1.  ')).toBe('Godox V1.');
  });

  it('returns null for the abstention token', () => {
    expect(parseRecommendationAnswer('UNANSWERABLE')).toBeNull();
  });

  it('returns null for empty input', () => {
    expect(parseRecommendationAnswer('   ')).toBeNull();
  });

  it('honours a custom abstention token', () => {
    expect(parseRecommendationAnswer('NONE', 'NONE')).toBeNull();
  });

  it('strips surrounding quotes', () => {
    expect(parseRecommendationAnswer('"Godox V1."')).toBe('Godox V1.');
  });

  it('keeps a multi-sentence recommendation the extractive cap would truncate', () => {
    expect(rec.length).toBeGreaterThan(200);
    expect(rec.length).toBeLessThan(400);
    expect(parseRecommendationAnswer(rec)).toBe(rec);
    // The extractive parser still truncates the same input at 200 chars, proving
    // the recommendation parser is the one that widened the cap.
    expect(parseQaAnswer(rec)).toBe(rec.split('. ')[0] + '.');
  });

  it('drops step scaffolding before applying the wider cap', () => {
    const raw = '**Step 1 — preferences:**\n- Sony A7R IV\n- 24-70mm f/2.8 lens\n\n' + rec;
    expect(parseRecommendationAnswer(raw)).toBe(rec);
  });

  it('caps a runaway recommendation at its first sentence', () => {
    const runaway = 'A Sony-compatible flash like the Godox V1 is ideal. '.repeat(100);
    expect(parseRecommendationAnswer(runaway)).toBe(
      'A Sony-compatible flash like the Godox V1 is ideal.',
    );
  });

  it('hard-caps a boundary-free recommendation at 400 chars', () => {
    expect(parseRecommendationAnswer('x'.repeat(5000))).toBe('x'.repeat(400));
  });

  it('prefers the labelled answer over narration', () => {
    const raw =
      'Step 1 — notes that should never have been written.\n- bullet\n\n' +
      'Answer: Godox V1 flash and a Gitzo tripod.';
    expect(parseRecommendationAnswer(raw)).toBe('Godox V1 flash and a Gitzo tripod.');
  });
});

describe('parseAggregationAnswer', () => {
  it('extracts the labelled final answer', () => {
    const raw = '- navy blazer | pick up | 2023/02/15\n- boots | return | 2023/02/15\nAnswer: 3';
    expect(parseAggregationAnswer(raw)).toBe('3');
  });

  it('accepts a final answer label', () => {
    expect(parseAggregationAnswer('item one\nitem two\nFinal answer: 2')).toBe('2');
  });

  it('reads a label with leading whitespace and whitespace around the colon', () => {
    expect(parseAggregationAnswer('  Final answer : 7')).toBe('7');
    expect(parseAggregationAnswer('\tAnswer\t:\t8')).toBe('8');
  });

  it('continues past a label that lacks its colon and reads the next one', () => {
    expect(parseAggregationAnswer('Answerable: no\nAnswer: yes')).toBe('yes');
  });

  it('reads the value from a later line when the label ends the line', () => {
    expect(parseAggregationAnswer('Answer:\n\n42')).toBe('42');
  });

  it('lets a bare label fall through to the narration path rather than answer with the label', () => {
    expect(parseAggregationAnswer('Answer:')).toBe('Answer:');
    expect(parseQaAnswer('Answer:\n')).toBe('Answer:');
  });

  it('ignores an intermediate Count line in favour of the final Answer', () => {
    const raw = 'Count: 5 distinct projects led or currently leading.\n\nAnswer: 5';
    expect(parseAggregationAnswer(raw)).toBe('5');
  });

  it('falls back to the last non-empty line', () => {
    expect(parseAggregationAnswer('evidence line\n3')).toBe('3');
  });

  it('abstains when the last line is an evidence bullet', () => {
    expect(parseAggregationAnswer('- blazer | pick up')).toBeNull();
  });

  it('returns null for the abstention token (case-insensitive)', () => {
    expect(parseAggregationAnswer('UNANSWERABLE')).toBeNull();
    expect(parseAggregationAnswer('unanswerable')).toBeNull();
  });

  it('returns null when the labelled answer is the abstention token', () => {
    // The model can follow the "Answer:" format even while abstaining.
    expect(parseAggregationAnswer('...\nAnswer: UNANSWERABLE')).toBeNull();
    expect(parseAggregationAnswer('Final answer: "UNANSWERABLE"')).toBeNull();
  });

  it('returns null for empty input', () => {
    expect(parseAggregationAnswer('   ')).toBeNull();
  });

  it('strips surrounding quotes from the final answer', () => {
    expect(parseAggregationAnswer('Answer: "blue"')).toBe('blue');
  });

  it('reads the decision after a reasoning trace marker rather than the prompt before it', () => {
    // Run `46416614554`'s `c18a7dc8` delivered its trace inside `content`, closed by a marker,
    // with the model's prompt copied back above it. `lastNonEmptyLine` then answered with the
    // prompt's closing `QUESTION:` line glued to the token, which is neither a decision nor an
    // answer -- and 100 characters of it were scored as a wrong answer.
    const raw =
      'Step 1 — list every item.\nEVIDENCE:\nSession 1\n1. user: hi\nQUESTION: how many?</think>UNANSWERABLE';
    expect(parseAggregationAnswer(raw)).toBeNull();
  });

  it('treats a trace that ends on the marker as having said nothing', () => {
    // A model that stopped after reasoning made no decision, and this parser renders silence as
    // `null` rather than as an empty answer -- the opposite of `cortex-memory`'s `parseAnswer`,
    // which distinguishes the two. Each parser keeps its own contract; neither reads the trace.
    expect(parseAggregationAnswer('reasoning only\n</think>\n')).toBeNull();
  });

  it('unwraps at the last marker when the trace quotes the marker itself', () => {
    // A trace explaining the protocol can quote the tag. Splitting at the first one would leave
    // the rest of the trace as the answer; only what follows the final marker is addressed to the
    // reader.
    expect(parseAggregationAnswer('a </think> b\n</think>UNANSWERABLE')).toBeNull();
    expect(parseAggregationAnswer('a </think> b\n</think>3')).toBe('3');
  });
});

describe('isUserTurn', () => {
  it('recognises a date-prefixed user turn', () => {
    expect(isUserTurn('[2023/01/08] user: I visited MoMA')).toBe(true);
    expect(isUserTurn('[2023/01/08 (Thu) 03:50] user: hello')).toBe(true);
  });

  it('rejects assistant turns', () => {
    expect(isUserTurn('[2023/01/08] assistant: verbose response')).toBe(false);
    expect(isUserTurn('assistant: no date')).toBe(false);
  });

  it('recognises an unprefixed user turn', () => {
    expect(isUserTurn('user: My favorite color is blue.')).toBe(true);
  });

  it('returns false for plain text without a role prefix', () => {
    expect(isUserTurn('My favorite color is blue.')).toBe(false);
  });
});

describe('isAssistantTurn', () => {
  it('recognises a date-prefixed assistant turn', () => {
    expect(isAssistantTurn('[2023/01/08] assistant: verbose response')).toBe(true);
    expect(isAssistantTurn('[2023/01/08 (Thu) 03:50] assistant: hello')).toBe(true);
  });

  it('rejects user turns', () => {
    expect(isAssistantTurn('[2023/01/08] user: I visited MoMA')).toBe(false);
    expect(isAssistantTurn('user: no date')).toBe(false);
  });

  it('returns false for plain text without a role prefix', () => {
    expect(isAssistantTurn('My favorite color is blue.')).toBe(false);
  });
});

describe('NaturalLanguageMemorySystem', () => {
  const embedding = new HashEmbedding(64);

  it('generates an answer from the retrieved context via the LLM', async () => {
    const llm = scriptedLlm((prompt) =>
      prompt.includes('favorite color') ? 'blue' : 'UNANSWERABLE',
    );
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answer('What is the favorite color?', [
      'My favorite color is blue.',
    ]);
    expect(answer).toBe('blue');
  });

  it('abstains before calling the LLM when retrieval is below threshold', async () => {
    let called = false;
    const llm = scriptedLlm(() => {
      called = true;
      return 'UNANSWERABLE';
    });
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      abstainThreshold: 0.99,
      // Disable expansion so this test exercises the threshold path without an
      // expansion LLM call.
      enableQueryExpansion: false,
    });
    const answer = await system.answer('What is the favorite color?', [
      'My favorite color is blue.',
    ]);
    expect(answer).toBeNull();
    expect(called).toBe(false);
  });

  it('reports a negative best score instead of a fabricated zero', async () => {
    // With every retrieved turn anti-parallel to the question, the strongest cosine
    // is negative. `maxHitScore` seeded its max at 0, so it reported 0 and a
    // threshold of 0 (the real dispatch setting) failed to abstain: the system
    // answered a question for which it had only contradictory evidence, and the
    // decision trace recorded a confidence it never measured. The trace must carry
    // the true negative score and the system must abstain at threshold 0.
    const query = 'anti-parallel question';
    const turn = 'opposite turn';
    const antiEmbedding = tableEmbedding({ [query]: [1, 0], [turn]: [-1, 0] }, 2);
    let called = false;
    const llm = scriptedLlm(() => {
      called = true;
      return 'blue';
    });
    const traces: DecisionTrace[] = [];
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: antiEmbedding,
      llm,
      abstainThreshold: 0,
      enableQueryExpansion: false,
      onDecision: (t) => traces.push(t),
    });
    const answer = await system.answer(query, [turn]);
    expect(answer).toBeNull();
    expect(called).toBe(false);
    expect(traces[0]?.top1Score).toBeCloseTo(-1, 10);
  });

  it('returns null when the LLM abstains', async () => {
    const llm = scriptedLlm(() => 'UNANSWERABLE');
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answer('What is the phone number?', ['My favorite color is blue.']);
    expect(answer).toBeNull();
  });

  it('never abstains when abstention is disabled (baseline)', async () => {
    const llm = scriptedLlm(() => 'UNANSWERABLE');
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      enableAbstention: false,
    });
    const answer = await system.answer('What is the phone number?', ['My favorite color is blue.']);
    expect(answer).toBe('unknown');
  });

  it('reuses a cached LLM answer across systems sharing the answer cache', async () => {
    let qaCalls = 0;
    const llm: LLM = {
      complete: async (prompt) => {
        if (!prompt.includes('Specific items:')) qaCalls++;
        return 'blue';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const answerCache = new Map<string, string>();
    const make = (name: string) =>
      new NaturalLanguageMemorySystem(name, {
        embedding,
        llm,
        answerCache,
        enableQueryExpansion: false,
        topK: 1,
      });
    const a = make('a');
    const b = make('b');
    expect(await a.answer('What is the favorite color?', ['My favorite color is blue.'])).toBe(
      'blue',
    );
    expect(await b.answer('What is the favorite color?', ['My favorite color is blue.'])).toBe(
      'blue',
    );
    // The QA prompt is byte-identical for the two systems (same prompt builder,
    // same abstain token, same retrieved context), so the second system must hit
    // the shared cache instead of re-billing the LLM.
    expect(qaCalls).toBe(1);
  });

  it('does not reuse a cached answer for a different prompt', async () => {
    let qaCalls = 0;
    const llm: LLM = {
      complete: async (prompt) => {
        if (!prompt.includes('Specific items:')) qaCalls++;
        return prompt.includes('green') ? 'green' : 'blue';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const answerCache = new Map<string, string>();
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      answerCache,
      enableQueryExpansion: false,
      topK: 1,
    });
    expect(await system.answer('What color?', ['My favorite color is blue.'])).toBe('blue');
    expect(await system.answer('What color?', ['My favorite color is green.'])).toBe('green');
    // Different retrieved context -> different prompt -> cache miss on the second.
    expect(qaCalls).toBe(2);
  });

  it('returns null when no context is ingested and abstention is enabled', async () => {
    const llm = scriptedLlm(() => 'blue');
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    expect(await system.answer('What is X?', [])).toBeNull();
  });

  it('passes temperature 0 to the LLM by default for determinism', async () => {
    let captured: number | undefined;
    const llm: LLM = {
      complete: async (_prompt, opts) => {
        captured = opts?.temperature;
        return 'blue';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    await system.answer('What is the favorite color?', ['My favorite color is blue.']);
    expect(captured).toBe(0);
  });

  it('caches embeddings across instances to avoid recomputation', async () => {
    clearEmbeddingCache();
    let embedCalls = 0;
    const counting: EmbeddingModel = {
      dimension: () => 64,
      embed: async (texts) => {
        embedCalls += texts.length;
        return texts.map(() => new Float64Array(64));
      },
    };
    const llm = scriptedLlm(() => 'blue');
    const s1 = new NaturalLanguageMemorySystem('s1', {
      embedding: counting,
      llm,
      enableQueryExpansion: false,
    });
    const s2 = new NaturalLanguageMemorySystem('s2', {
      embedding: counting,
      llm,
      enableQueryExpansion: false,
    });
    await s1.answer('What is X?', ['turn A']);
    await s2.answer('What is X?', ['turn A']);
    // 'What is X?' and 'turn A' are each embedded once despite two instances.
    expect(embedCalls).toBe(2);
  });

  it('skips re-ingesting turns already indexed in the same instance', async () => {
    clearEmbeddingCache();
    let embedCalls = 0;
    const counting: EmbeddingModel = {
      dimension: () => 64,
      embed: async (texts) => {
        embedCalls += texts.length;
        return texts.map(() => new Float64Array(64));
      },
    };
    const llm = scriptedLlm(() => 'blue');
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: counting,
      llm,
      enableQueryExpansion: false,
    });
    await system.answer('What is X?', ['turn A']);
    await system.answer('What is X?', ['turn A']);
    // The shared embedding cache serves the second call, so the turn and query
    // are each embedded exactly once despite two independent per-question indexes.
    expect(embedCalls).toBe(2);
  });

  it('batches multiple turns into a single embedding request', async () => {
    clearEmbeddingCache();
    let embedCallCount = 0;
    const counting: EmbeddingModel = {
      dimension: () => 64,
      embed: async (texts) => {
        embedCallCount++;
        return texts.map(() => new Float64Array(64));
      },
    };
    const llm = scriptedLlm(() => 'blue');
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: counting,
      llm,
      enableQueryExpansion: false,
    });
    await system.answer('What is X?', ['turn A', 'turn B', 'turn C']);
    // One batched ingest for the three turns plus one query embedding.
    expect(embedCallCount).toBe(2);
  });

  it('isolates retrieval per question (no cross-question leakage)', async () => {
    clearEmbeddingCache();
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'blue';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      topK: 1,
      enableQueryExpansion: false,
    });
    await system.answer('What is zzzalpha?', ['zzzalpha fact']);
    await system.answer('What is zzzbeta?', ['zzzbeta fact']);
    // The second question's retrieved context must not contain the first question's turn.
    expect(prompts[1]).toContain('zzzbeta fact');
    expect(prompts[1]).not.toContain('zzzalpha fact');
  });

  it('expands the question before single-session retrieval by default', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('Specific items:')) {
          return 'crystal chandelier';
        }
        return 'blue';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    await system.answer('How many weeks ago did I receive the chandelier?', [
      'I received a crystal chandelier from my aunt.',
    ]);
    // Query expansion runs first, then the QA answer prompt.
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('Specific items:');
    expect(prompts[1]).toContain('Question: How many weeks ago');
  });

  it('indexes only user turns so assistant chatter never reaches the LLM', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('Specific items:')) {
          return 'color';
        }
        return prompt.includes('favorite color is blue') ? 'blue' : 'UNANSWERABLE';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm, topK: 2 });
    const answer = await system.answer('What is the favorite color?', [
      '[2023/01/08] assistant: verbose chatter that must not be injected',
      '[2023/01/09] user: My favorite color is blue.',
    ]);
    expect(answer).toBe('blue');
    const qaPrompt = prompts[prompts.length - 1]!;
    expect(qaPrompt).toContain('favorite color is blue');
    expect(qaPrompt).not.toContain('verbose chatter');
  });

  it('falls back to all turns when no user turn is present', async () => {
    const llm = scriptedLlm((prompt) =>
      prompt.includes('favorite color is blue') ? 'blue' : 'UNANSWERABLE',
    );
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answer('What is the favorite color?', [
      '[2023/01/08] assistant: My favorite color is blue.',
    ]);
    // No user turn exists, so the system falls back to the assistant-only turn.
    expect(answer).toBe('blue');
  });

  it('caps an oversized turn before injecting it into the single-session prompt', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('Specific items:')) {
          return 'color';
        }
        return 'blue';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      maxTurnChars: 20,
      enableQueryExpansion: false,
    });
    await system.answer('What is the favorite color?', ['[2023/01/09] user: ' + 'x'.repeat(500)]);
    const qaPrompt = prompts[prompts.length - 1]!;
    // The oversized turn is truncated to the per-turn budget, not injected verbatim.
    expect(qaPrompt).not.toContain('x'.repeat(500));
    expect(qaPrompt).toContain('[truncated]');
  });

  it('answerAssistant retrieves from assistant turns instead of filtering them out', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('Specific items:')) {
          return 'color';
        }
        return prompt.includes('assistant said blue') ? 'blue' : 'UNANSWERABLE';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm, topK: 2 });
    const answer = await system.answerAssistant('What did I say my favorite color was?', [
      '[2023/01/08] assistant: The assistant said blue.',
    ]);
    expect(answer).toBe('blue');
    const qaPrompt = prompts[prompts.length - 1]!;
    expect(qaPrompt).toContain('assistant said blue');
  });

  it('answerAbstention uses the conservative prompt with the loose wording', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('Specific items:')) {
          return 'color';
        }
        return 'UNANSWERABLE';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answerAbstention('What is the meaning of life?', [
      '[2023/01/08] user: I like the color blue.',
    ]);
    expect(answer).toBeNull();
    // The final QA prompt must use the conservative (loose) abstention wording.
    const qaPrompt = prompts[prompts.length - 1]!;
    expect(qaPrompt).toContain('no relevant information at all');
    expect(qaPrompt).not.toContain('NOT a reason to abstain');
  });

  /**
   * The entity-identity clause, forwarded through the abstention path.
   *
   * `answerAbstention` builds its QA prompt through a local `conservativePrompt`
   * closure that spreads `{ entityIdentityClause }` only when the option is
   * defined. Every other test reaches that closure with the option absent, so the
   * spread's truthy arm -- the one that actually forwards the clause -- ran zero
   * times across the whole suite (instrumented on the line: `defined=false` 50
   * times, `defined=true` never).
   *
   * That mattered because this closure is where the switch previously died: it
   * accepted three arguments and silently dropped the fourth, so the clause could
   * not appear on this path however the system was configured. The unit test above
   * covers `buildConservativeQaPrompt` given the option; this one covers the
   * plumbing that has to hand it the option in the first place, which is the half
   * that was broken.
   */
  it('forwards the entity-identity clause through the abstention prompt closure', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'UNANSWERABLE';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      entityIdentityClause: true,
    });
    await system.answerAbstention('How often do I see Dr. Johnson?', [
      '[2023/01/08] user: I see Dr. Smith every week.',
    ]);
    const qaPrompt = prompts[prompts.length - 1]!;
    // The clause itself, not merely a flag: the sentence text is what the option
    // controls, and asserting on `true` would pass even if the spread dropped it.
    expect(qaPrompt).toContain('not the same');
  });

  it('forwards candidate discrimination through both abstention prompt layers', async () => {
    // Two forwards, one test, because neither half is observable without the other.
    // The outer half is `respondWith`, which reads `candidateDiscrimination` off
    // the system's options and passes it to the builder -- a site where the option
    // was previously not passed at all, so no configuration could reach it. The
    // inner half is the `conservativePrompt` closure inside `answerAbstention`,
    // which takes the options object and re-selects the flag before calling
    // `buildConservativeQaPrompt`. A test that reached only one of them would still
    // pass with the other severed; asserting on the instruction TEXT, rather than
    // on the flag, is what makes the assertion sensitive to both hops.
    //
    // The on and off runs share everything except the flag, so the instruction is
    // the only difference between the two prompts.
    const collect = async (candidateDiscrimination: boolean): Promise<string> => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          return 'UNANSWERABLE';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        candidateDiscrimination,
      });
      await system.answerAbstention('How often do I see Dr. Johnson?', [
        '[2023/01/08] user: I see Dr. Smith every week.',
      ]);
      return prompts[prompts.length - 1]!;
    };

    const on = await collect(true);
    const off = await collect(false);
    // The instruction opens by telling the reader to prefer a labelled candidate
    // over a merely related turn; that wording is what `candidateDiscrimination`
    // adds, and it is asserted verbatim so a rewrite of the constant fails here.
    expect(on).toContain('Pick the candidate that answers the question');
    expect(off).not.toContain('Pick the candidate that answers the question');
    // The rest of the conservative contract is untouched by the flag.
    expect(off).toContain('no relevant information at all');
  });

  it('answerPreference generates a recommendation instead of abstaining', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('Specific items:')) {
          return 'video editing';
        }
        return 'Adobe Premiere Pro advanced tutorials';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answerPreference(
      'Can you recommend some resources for video editing?',
      ['[2023/05/20] user: I edit with Adobe Premiere Pro.'],
    );
    expect(answer).toBe('Adobe Premiere Pro advanced tutorials');
    // The final prompt must be the generative preference prompt, not the
    // extractive QA prompt that would push the model to abstain.
    const qaPrompt = prompts[prompts.length - 1]!;
    expect(qaPrompt).toContain('recommendation');
    expect(qaPrompt).toContain('I edit with Adobe Premiere Pro.');
  });

  it('answerPreference retrieves from all turns including assistant turns', async () => {
    const llm: LLM = {
      complete: async (prompt) => {
        if (prompt.includes('Specific items:')) {
          return 'show';
        }
        return prompt.includes('assistant noted Netflix')
          ? 'a Netflix stand-up special'
          : 'UNANSWERABLE';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm, topK: 2 });
    const answer = await system.answerPreference('Can you recommend a show tonight?', [
      '[2023/05/20] assistant: The assistant noted Netflix.',
    ]);
    expect(answer).toBe('a Netflix stand-up special');
  });

  it('answerKnowledgeUpdate uses the time-qualifier-aware prompt', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('Specific items:')) {
          return 'city';
        }
        return 'Shanghai';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answerKnowledgeUpdate('What is my current city?', [
      '[2023/01/08] user: I lived in Beijing.',
      '[2023/03/04] user: I moved to Shanghai.',
    ]);
    expect(answer).toBe('Shanghai');
    // The final prompt must be the knowledge-update prompt, not the generic QA
    // prompt, so the model maps "current" to the later value.
    const qaPrompt = prompts[prompts.length - 1]!;
    expect(qaPrompt).toContain('previous');
    expect(qaPrompt).toContain('I moved to Shanghai');
  });

  it('answerKnowledgeUpdate sends the no-qualifier rule for a question with no time qualifier', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return '9 months';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answerKnowledgeUpdate('How long have I had my cat, Luna?', [
      "[2023/11/30] user: I've had my cat, Luna, for about 9 months now.",
    ]);
    expect(answer).toBe('9 months');
    // Wiring guard: the fix has to reach the model through the KU path, not just
    // exist in the builder. LongMemEval-S abstained on this exact shape of
    // question while holding the answer verbatim in the retrieved context.
    const qaPrompt = prompts[prompts.length - 1]!;
    expect(qaPrompt).toContain('NO time qualifier');
    expect(qaPrompt).toContain('How long have I had my cat, Luna?');
  });

  it('answerKnowledgeUpdate selects the current value bitemporally from extracted facts', async () => {
    const llm: LLM = {
      complete: async () => 'city',
      completeStructured: async <T>() =>
        ({
          facts: [
            { subject: 'city', predicate: 'resides_in', object: 'Beijing', date: '2023/01/08' },
            { subject: 'city', predicate: 'resides_in', object: 'Shanghai', date: '2023/03/04' },
          ],
        }) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answerKnowledgeUpdate('What is my current city?', [
      '[2023/01/08] user: I lived in Beijing.',
      '[2023/03/04] user: I moved to Shanghai.',
    ]);
    expect(answer).toBe('Shanghai');
  });

  it('answerKnowledgeUpdate selects the previous value bitemporally', async () => {
    const llm: LLM = {
      complete: async () => 'city',
      completeStructured: async <T>() =>
        ({
          facts: [
            { subject: 'city', predicate: 'resides_in', object: 'Beijing', date: '2023/01/08' },
            { subject: 'city', predicate: 'resides_in', object: 'Shanghai', date: '2023/03/04' },
          ],
        }) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answerKnowledgeUpdate('What was my previous city?', [
      '[2023/01/08] user: I lived in Beijing.',
      '[2023/03/04] user: I moved to Shanghai.',
    ]);
    expect(answer).toBe('Beijing');
  });

  it('answerKnowledgeUpdate falls back when fact extraction returns empty', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('Specific items:')) return 'city';
        return 'Shanghai';
      },
      completeStructured: async <T>() => ({ facts: [] }) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answerKnowledgeUpdate('What is my current city?', [
      '[2023/03/04] user: I moved to Shanghai.',
    ]);
    expect(answer).toBe('Shanghai');
    expect(prompts.some((p) => p.includes('previous'))).toBe(true);
  });

  it('answerKnowledgeUpdate skips the bitemporal path when disabled', async () => {
    let structuredCalled = false;
    const llm: LLM = {
      complete: async (prompt) => (prompt.includes('Specific items:') ? 'city' : 'Shanghai'),
      completeStructured: async <T>() => {
        structuredCalled = true;
        return { facts: [] } as T;
      },
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      enableBitemporalKnowledgeUpdate: false,
    });
    const answer = await system.answerKnowledgeUpdate('What is my current city?', [
      '[2023/03/04] user: I moved to Shanghai.',
    ]);
    expect(structuredCalled).toBe(false);
    expect(answer).toBe('Shanghai');
  });

  it('answerKnowledgeUpdate selects the current and previous values bitemporally', async () => {
    // The bitemporal path reads the subject's (object, date) history and picks
    // by exact date order, so the model never has to reason about which value a
    // qualifier selects. Both qualifiers are exercised because they traverse
    // opposite ends of the extracted history.
    const history = [
      { subject: 'city', object: 'Shanghai', date: '2023/03/04' },
      { subject: 'city', object: 'Beijing', date: '2023/06/01' },
    ];
    for (const [question, expected] of [
      ['What is my current city?', 'Beijing'],
      ['What was my previous city?', 'Shanghai'],
    ] as const) {
      const llm: LLM = {
        complete: async () => 'should not be used',
        completeStructured: async <T>() => ({ facts: history }) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
      // The date-bearing turns are what retrieval recalls; the assertion below
      // pins that the bitemporal path, not the CoT prompt, produced the answer.
      const answer = await system.answerKnowledgeUpdate(question, [
        '[2023/03/04] user: I moved to Shanghai.',
        '[2023/06/01] user: I moved to Beijing.',
      ]);
      expect(answer).toBe(expected);
    }
  });

  it('answerKnowledgeUpdate falls back when extraction fails or yields no usable subject', async () => {
    // A provider error, an empty history, and a malformed history must all defer
    // to the CoT prompt rather than surfacing an error or guessing from partial
    // data.
    for (const extraction of [
      async () => {
        throw new Error('provider returned non-JSON');
      },
      async <T>() => ({ facts: [] }) as T,
      async <T>() => ({ facts: 'not-an-array' }) as unknown as T,
    ]) {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          return 'Beijing';
        },
        completeStructured: extraction,
      };
      const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
      const answer = await system.answerKnowledgeUpdate('What is my current city?', [
        '[2023/03/04] user: I moved to Shanghai.',
      ]);
      expect(answer).toBe('Beijing');
      // The CoT prompt maps the qualifier explicitly; it is what the fallback
      // must reach.
      expect(prompts.some((p) => p.includes('previous'))).toBe(true);
    }
  });

  it('answerKnowledgeUpdate falls back when no fact matches the requested qualifier', async () => {
    // The extraction succeeded and names a subject, but that subject has only
    // one dated value, so there is no "previous" one to select. The path must
    // defer to the CoT prompt instead of reporting the current value as if it
    // were the earlier one.
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'Beijing';
      },
      completeStructured: async <T>() =>
        ({ facts: [{ subject: 'city', object: 'Beijing', date: '2023/06/01' }] }) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answerKnowledgeUpdate('What was my previous city?', [
      '[2023/06/01] user: I moved to Beijing.',
    ]);
    expect(answer).toBe('Beijing');
    expect(prompts.some((p) => p.includes('previous'))).toBe(true);
  });

  it('answerTemporal runs event expansion and computes weeks from extracted events', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'receive crystal chandelier from aunt';
      },
      completeStructured: async <T>() =>
        ({ events: [{ name: 'receive chandelier', date: '2023/03/04' }] }) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answerTemporal(
      'How many weeks ago did I receive the chandelier?',
      ['[2023/03/04] user: I received a crystal chandelier from my aunt.'],
      '2023/04/01',
    );
    // Event-level query expansion runs, then the deterministic engine computes
    // the elapsed weeks from the extracted event date without an LLM QA call.
    expect(prompts[0]).toContain('Specific events:');
    expect(answer).toBe('4');
  });

  it('answerTemporal passes the expansion phrases as event hints to extraction', async () => {
    const structuredPrompts: string[] = [];
    const llm: LLM = {
      complete: async () => 'receive crystal chandelier from aunt',
      completeStructured: async <T>(prompt: string) => {
        structuredPrompts.push(prompt);
        return { events: [{ name: 'receive chandelier', date: '2023/03/04' }] } as T;
      },
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    await system.answerTemporal(
      'How many weeks ago did I receive the chandelier?',
      ['[2023/03/04] user: I received a crystal chandelier from my aunt.'],
      '2023/04/01',
    );
    // The extraction prompt carries the pre-identified event hint so the LLM
    // locates that event instead of re-deriving it from scratch.
    expect(structuredPrompts[0]).toContain('- receive crystal chandelier from aunt');
  });

  it('answerTemporal falls back to the LLM prompt when structured extraction throws', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('Specific events:')) {
          return 'chandelier';
        }
        return '4 weeks';
      },
      completeStructured: async () => {
        throw new Error('provider returned non-JSON');
      },
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answerTemporal(
      'How many weeks ago did I receive the chandelier?',
      ['[2023/03/04] user: I received a crystal chandelier from my aunt.'],
      '2023/04/01',
    );
    // The extraction failure routes back to the date-reading QA prompt.
    const qaPrompt = prompts[prompts.length - 1]!;
    expect(qaPrompt).toContain('YYYY/MM/DD');
    expect(answer).toBe('4 weeks');
  });

  it('answerTemporal falls back when the extraction returns no events', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('Specific events:')) {
          return 'chandelier';
        }
        return 'UNANSWERABLE';
      },
      completeStructured: async <T>() => ({ events: [] }) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answerTemporal(
      'How many weeks ago did I receive the chandelier?',
      ['[2023/03/04] user: I received a crystal chandelier from my aunt.'],
      '2023/04/01',
    );
    // No events extracted → the deterministic engine returns null → LLM QA path.
    expect(answer).toBeNull();
    expect(prompts.some((p) => p.includes('YYYY/MM/DD'))).toBe(true);
  });

  it('answerTemporal routes event-lookup questions to the lookup prompt', async () => {
    const prompts: string[] = [];
    let structuredCalled = false;
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('Specific events:')) {
          return 'The Nightingale';
        }
        return 'The Nightingale by Kristin Hannah';
      },
      completeStructured: async <T>() => {
        structuredCalled = true;
        return {} as T;
      },
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    await system.answerTemporal(
      'Which book did I finish a week ago?',
      ['[2023/03/04] user: I finished The Nightingale.'],
      '2023/04/01',
    );
    // "Which book … ago" asks for an event, not a count, so the deterministic
    // path (and its structured extraction) is skipped entirely.
    expect(structuredCalled).toBe(false);
    const qaPrompt = prompts[prompts.length - 1]!;
    // The lookup prompt asks the model to extract the entity at the time anchor
    // instead of computing an elapsed time the question never asked for.
    expect(qaPrompt).toContain('Do NOT count, compute elapsed time');
    expect(qaPrompt).not.toContain('compute the elapsed days/weeks/months');
  });

  it('skips the deterministic path when enableDeterministicTemporal is false', async () => {
    let structuredCalled = false;
    const llm: LLM = {
      complete: async (prompt) => (prompt.includes('Specific events:') ? 'chandelier' : '4 weeks'),
      completeStructured: async <T>() => {
        structuredCalled = true;
        return {} as T;
      },
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      enableDeterministicTemporal: false,
    });
    const answer = await system.answerTemporal(
      'How many weeks ago did I receive the chandelier?',
      ['[2023/03/04] user: I received a crystal chandelier from my aunt.'],
      '2023/04/01',
    );
    // Without the deterministic path, no structured extraction runs and the
    // LLM QA prompt returns '4 weeks'.
    expect(structuredCalled).toBe(false);
    expect(answer).toBe('4 weeks');
  });

  it('skips the deterministic path when the question date is absent', async () => {
    let structuredCalled = false;
    const llm: LLM = {
      complete: async (prompt) => (prompt.includes('Specific events:') ? 'chandelier' : '4 weeks'),
      completeStructured: async <T>() => {
        structuredCalled = true;
        return {} as T;
      },
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    const answer = await system.answerTemporal('How many weeks ago did I receive the chandelier?', [
      '[2023/03/04] user: I received a crystal chandelier from my aunt.',
    ]);
    expect(structuredCalled).toBe(false);
    expect(answer).toBe('4 weeks');
  });

  it('annotates in-window and near-miss turns when enableTimeWindowAnnotation is on', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'my aunt';
      },
      completeStructured: async <T>() => ({ events: [] }) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      enableTimeWindowAnnotation: true,
      // Weekday resolution is a measured refinement, off by default; the
      // annotation needs a window, so the test enables it explicitly. This
      // mirrors the ablation, which holds the engine constant across both arms.
      temporalEngineOptions: EXTENDED_ENGINE_OPTIONS,
    });
    // 2023/04/10 is a Monday, so "last Saturday" resolves to a single day,
    // 2023/04/08 — the deterministic weekday path feeding the annotation.
    // The wording is pinned to "what did I do", whose `other` kind skips the
    // deterministic answer path: that keeps this test an isolation test of the
    // annotation itself. A kind like `eventLookup` would be answered by the LLM
    // via the lookup prompt, which renders its own structured context and never
    // consults the annotated turn list — the annotation would then be
    // unreachable, and the test would pass or fail for reasons unrelated to it.
    await system.answerTemporal(
      'What did I do last Saturday?',
      [
        '[2023/03/04] user: I bought some wire-wrapped jewelry-making tools.',
        '[2023/04/07] user: I visited my aunt for tea.',
        '[2023/04/08] user: I received a crystal chandelier from my aunt as a gift.',
        '[2023/04/30] user: I received a necklace from my sister.',
      ],
      '2023/04/10',
    );
    const prompt = prompts[prompts.length - 1]!;
    // The in-window turn is labelled as the anchor, as a field on its own JSON
    // object so the turn list itself is never rewritten...
    expect(prompt).toContain(
      '{"date":"2023/04/08","role":"user","content":"I received a crystal chandelier from my aunt as a gift.","timeWindow":"in the question\'s time window"}',
    );
    // ...the adjacent near miss is labelled with its distance...
    expect(prompt).toContain('"timeWindow":"1 day outside the question\'s time window"');
    // ...and the prompt explains what the field means, or the reader cannot use
    // it. The field's presence doubles as the instruction trigger.
    expect(prompt).toContain('"timeWindow"');
    expect(prompt).toContain('Prefer an in-window turn');
    // A turn far outside the window and an undateable turn carry no field at
    // all: a wrong or universal label would drown the signal.
    expect(prompt).toContain(
      '{"date":"2023/03/04","role":"user","content":"I bought some wire-wrapped jewelry-making tools."}',
    );
    expect(prompt).toContain(
      '{"date":"2023/04/30","role":"user","content":"I received a necklace from my sister."}',
    );
    // The label is never a filter: every turn is still present, unmodified and
    // in order, so a mislabelled window can mislead the reader but can never
    // delete evidence.
    for (const content of [
      'I bought some wire-wrapped jewelry-making tools.',
      'I visited my aunt for tea.',
      'I received a crystal chandelier from my aunt as a gift.',
      'I received a necklace from my sister.',
    ]) {
      expect(prompt).toContain(content);
    }
  });

  it('leaves the context unannotated when the feature is off', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'my aunt';
      },
      completeStructured: async <T>() => ({ events: [] }) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
    await system.answerTemporal(
      'What did I do last Saturday?',
      ['[2023/04/08] user: I received a crystal chandelier from my aunt as a gift.'],
      '2023/04/10',
    );
    const prompt = prompts[prompts.length - 1]!;
    // Default-off: the graded path is byte-identical to the pre-feature state.
    expect(prompt).not.toContain('"timeWindow"');
  });

  it('does not annotate when the question has no resolvable window', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'my aunt';
      },
      completeStructured: async <T>() => ({ events: [] }) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      enableTimeWindowAnnotation: true,
    });
    await system.answerTemporal(
      'What did I do last Saturday?',
      ['[2023/04/08] user: I received a crystal chandelier from my aunt.'],
      'not-a-date',
    );
    expect(prompts[prompts.length - 1]!).not.toContain('"timeWindow"');
  });

  it('does not annotate when the retrieved context is empty', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'my aunt';
      },
      completeStructured: async <T>() => ({ events: [] }) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      enableTimeWindowAnnotation: true,
    });
    const answer = await system.answerTemporal('What did I do last Saturday?', [], '2023/04/10');
    // No context → no turn is ever rendered, so no annotation can be produced
    // and the answer short-circuits to abstention.
    expect(answer).toBeNull();
    expect(prompts.some((p) => p.includes('"timeWindow"'))).toBe(false);
  });

  it('annotates only the turns within the horizon of the resolved window', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'my aunt';
      },
      completeStructured: async <T>() => ({ events: [] }) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      enableTimeWindowAnnotation: true,
      temporalEngineOptions: EXTENDED_ENGINE_OPTIONS,
    });
    await system.answerTemporal(
      'What did I do last Saturday?',
      // 2023/02/30 matches the dated-turn shape but is not a real calendar date,
      // and 2023/05/20 sits beyond the annotation horizon. Neither may be
      // labelled: a wrong label is worse than none, and marking everything would
      // drown the signal. All four turns must still be present and in order.
      [
        '[2023/02/30] user: I filed the report.',
        '[2023/04/08] user: I received a crystal chandelier from my aunt.',
        '[2023/05/20] user: I repotted the ferns.',
        '[2023/06/01] user: I took the train to Brighton.',
      ],
      '2023/04/10',
    );
    const prompt = prompts[prompts.length - 1]!;
    expect(prompt).toContain(
      '{"date":"2023/04/08","role":"user","content":"I received a crystal chandelier from my aunt.","timeWindow":"in the question\'s time window"}',
    );
    // An unparseable date is never labelled.
    expect(prompt).toContain('{"date":"2023/02/30","role":"user","content":"I filed the report."}');
    // Beyond the horizon the field is omitted.
    expect(prompt).toContain(
      '{"date":"2023/05/20","role":"user","content":"I repotted the ferns."}',
    );
    expect(prompt).toContain(
      '{"date":"2023/06/01","role":"user","content":"I took the train to Brighton."}',
    );
    // Exactly one turn carries the field, and the turn list is complete. The
    // count is anchored on the JSON key form so the instruction sentence that
    // explains the field is not mistaken for a labelled turn.
    expect(prompt.match(/"timeWindow":/g)).toHaveLength(1);
    expect(prompt.match(/"role":"user"/g)).toHaveLength(4);
  });

  it('never labels a turn whose date cannot be parsed', async () => {
    // Two shapes reach the renderer with a date that is not a real calendar
    // date. Neither may be labelled: a wrong label is worse than none, because
    // the reader trusts it over its own reading of the date.
    //
    // A zero-padded but senseless date (month 00) sorts far from the window, so
    // it falls outside the horizon and is left unmarked. Only the genuinely
    // in-window turn is labelled, and both turns survive in order.
    const senseless = formatStructuredContext(
      '[2023/00/00] user: I filed the report.\n[2023/04/08] user: I saw my aunt.',
      { start: '2023/04/08', end: '2023/04/08' },
    );
    expect(senseless).toContain(
      '{"date":"2023/00/00","role":"user","content":"I filed the report."}',
    );
    expect(senseless).toContain('"timeWindow":"in the question\'s time window"');
    expect(senseless.match(/"timeWindow":/g)).toHaveLength(1);
    expect(senseless.match(/"role":"user"/g)).toHaveLength(2);

    // A non-zero-padded date does not match the dated-turn shape at all, so it
    // is rendered as a content-only turn rather than being mislabelled.
    const unpadded = formatStructuredContext('[2023/1/5] user: I filed the report.', {
      start: '2023/04/08',
      end: '2023/04/08',
    });
    expect(unpadded).toBe('[{"content":"[2023/1/5] user: I filed the report."}]');
  });

  it('falls back when structured extraction throws or returns no events', async () => {
    // Both failure modes must reach the LLM fallback rather than surfacing an
    // error or an empty answer: a provider returning non-JSON, and a well-formed
    // response that simply carries no events.
    for (const extraction of [
      async () => {
        throw new Error('provider returned non-JSON');
      },
      async <T>() => ({ events: [] }) as T,
      async <T>() => ({ events: 'not-an-array' }) as unknown as T,
    ]) {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          return 'my aunt';
        },
        completeStructured: extraction,
      };
      const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
      const answer = await system.answerTemporal(
        'How many weeks ago did I receive the chandelier?',
        ['[2023/03/04] user: I received a crystal chandelier from my aunt.'],
        '2023/04/01',
      );
      expect(answer).toBe('my aunt');
      // The fallback prompt carries the question date so the model can compute
      // the elapsed time the deterministic path could not.
      expect(prompts[prompts.length - 1]!).toContain('The question was asked on 2023/04/01');
    }
  });

  it('clearEmbeddingCache invalidates the shared cache', async () => {
    clearEmbeddingCache();
    let embedCalls = 0;
    const counting: EmbeddingModel = {
      dimension: () => 64,
      embed: async (texts) => {
        embedCalls += texts.length;
        return texts.map(() => new Float64Array(64));
      },
    };
    const llm = scriptedLlm(() => 'blue');
    const makeSystem = (): NaturalLanguageMemorySystem =>
      new NaturalLanguageMemorySystem('s', {
        embedding: counting,
        llm,
        enableQueryExpansion: false,
      });
    await makeSystem().answer('What is X?', ['turn A']);
    clearEmbeddingCache();
    // A fresh instance has an empty turn index, so both the query and the turn
    // are re-embedded after the cache is cleared.
    await makeSystem().answer('What is X?', ['turn A']);
    expect(embedCalls).toBe(4);
  });

  it('traces the abstain reason via onDecision', async () => {
    clearEmbeddingCache();
    const traces: DecisionTrace[] = [];
    const llm = scriptedLlm(() => 'blue');
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      abstainThreshold: 0.99,
      onDecision: (t) => traces.push(t),
    });
    await system.answer('What is X?', ['turn A']);
    expect(traces).toHaveLength(1);
    expect(traces[0]!.abstained).toBe(true);
    expect(traces[0]!.reason).toBe('threshold');
  });

  it('traces the llm abstain reason when the LLM returns UNANSWERABLE', async () => {
    clearEmbeddingCache();
    const traces: DecisionTrace[] = [];
    const llm = scriptedLlm(() => 'UNANSWERABLE');
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      onDecision: (t) => traces.push(t),
    });
    await system.answer('What is X?', ['turn A']);
    expect(traces).toHaveLength(1);
    expect(traces[0]!.abstained).toBe(true);
    expect(traces[0]!.reason).toBe('llm');
  });

  it('traces the answered reason when the LLM produces an answer', async () => {
    clearEmbeddingCache();
    const traces: DecisionTrace[] = [];
    const llm = scriptedLlm(() => 'blue');
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      onDecision: (t) => traces.push(t),
    });
    await system.answer('What is X?', ['turn A']);
    expect(traces[0]!.abstained).toBe(false);
    expect(traces[0]!.reason).toBe('answered');
  });

  it('traces the empty reason for empty context', async () => {
    clearEmbeddingCache();
    const traces: DecisionTrace[] = [];
    const llm = scriptedLlm(() => 'blue');
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      onDecision: (t) => traces.push(t),
    });
    await system.answer('What is X?', []);
    expect(traces[0]!.abstained).toBe(true);
    expect(traces[0]!.reason).toBe('empty');
  });

  it('records retrieved evidence, raw LLM output, and answer in the trace', async () => {
    clearEmbeddingCache();
    const traces: DecisionTrace[] = [];
    const llm = scriptedLlm(() => 'blue');
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      onDecision: (t) => traces.push(t),
    });
    await system.answer('What is the favorite color?', ['My favorite color is blue.']);
    expect(traces[0]!.retrieved).toContain('favorite color is blue');
    expect(traces[0]!.llmRaw).toBe('blue');
    expect(traces[0]!.answer).toBe('blue');
  });

  it('surfaces the expansion phrases in the single-session decision trace', async () => {
    clearEmbeddingCache();
    const traces: DecisionTrace[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        if (prompt.includes('Specific items:')) {
          return 'crystal chandelier';
        }
        return 'blue';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      onDecision: (t) => traces.push(t),
    });
    await system.answer('What is X?', ['turn A']);
    expect(traces[0]!.expansionQueries).toEqual(['crystal chandelier']);
  });

  it('leaves raw LLM output undefined when the LLM is not called', async () => {
    clearEmbeddingCache();
    const traces: DecisionTrace[] = [];
    const llm = scriptedLlm(() => 'blue');
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      abstainThreshold: 0.99,
      onDecision: (t) => traces.push(t),
    });
    await system.answer('What is X?', ['turn A']);
    expect(traces[0]!.reason).toBe('threshold');
    expect(traces[0]!.llmRaw).toBeUndefined();
    expect(traces[0]!.answer).toBeNull();
  });

  it('reuses query expansion from a shared cache across system instances', async () => {
    clearEmbeddingCache();
    let expansionCalls = 0;
    const llm: LLM = {
      complete: async (prompt) => {
        if (prompt.includes('Specific items:')) {
          expansionCalls += 1;
          return 'color';
        }
        return 'blue';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const cache = new Map<string, string[]>();
    const makeSystem = (name: string) =>
      new NaturalLanguageMemorySystem(name, { embedding, llm, queryExpansionCache: cache });
    await makeSystem('a').answer('What is the color?', ['[2023/01/08] user: color is blue.']);
    await makeSystem('b').answer('What is the color?', ['[2023/01/08] user: color is blue.']);
    // The second system reuses the first system's expansion instead of re-calling
    // the LLM for the same question + expansion builder.
    expect(expansionCalls).toBe(1);
  });

  describe('answerSessions', () => {
    it('retrieves whole sessions and answers from the aggregated evidence', async () => {
      const llm = scriptedLlm((prompt) =>
        prompt.includes('favorite color') ? 'blue' : 'UNANSWERABLE',
      );
      const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
      const answer = await system.answerSessions('What is the favorite color?', [
        ['My favorite color is blue.'],
        ['unrelated session'],
      ]);
      expect(answer).toBe('blue');
    });

    it('expands multi-session questions with activity-level phrases', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific activities:')) {
            return 'led project';
          }
          return '2';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
      await system.answerSessions('How many projects have I led?', [
        ['I led a consumer research project.'],
      ]);
      // The multi-session path uses activity-level (action + object) expansion,
      // not the bare-object expansion used by single-session questions.
      expect(prompts.some((p) => p.includes('Specific activities:'))).toBe(true);
    });

    // The retrieval bug these cover: the question says "siblings" and the LLM
    // expansion repeats that word, but the evidence says "sisters"/"brother". No
    // channel can reach it, because every query shares the question's vocabulary.
    //
    // The geometry below is what makes the test discriminating. `HashEmbedding`
    // has no lexical meaning, and with few candidate sessions a `topK` of 10
    // retrieves everything no matter what the query is — a hash-backed version of
    // this test passes with the fix removed. So the vocabulary is placed at
    // explicit angles AND enough distractors are supplied that every channel cap
    // actually binds:
    //   - 14 distractors aligned with the question's word fill the centroid cap
    //     (topK=10) and, via the expansion phrases, the expansion cap too;
    //   - the evidence sessions are aligned ONLY with the variant words.
    // The gold is then unreachable unless the widened vocabulary really reaches
    // the channels. Distractor count is load-bearing: with fewer than `topK` the
    // cap does not bind and the test stops discriminating.
    it('widens retrieval with lexical variants when the evidence uses other wording', async () => {
      clearEmbeddingCache();
      const traces: DecisionTrace[] = [];
      const QUESTION = 'What is the total number of siblings I have?';
      const DIM = 4;
      // Axis 0 = the question's own word ("siblings"); axes 1/2 = the variants.
      const table: Record<string, number[]> = {
        [QUESTION]: [1, 0, 0, 0],
        sister: [0, 1, 0, 0],
        brother: [0, 0, 1, 0],
      };
      const sessions: string[][] = [];
      for (let i = 0; i < 14; i++) {
        const text = `distractor ${i} about siblings`;
        table[text] = [1, 0, 0, 0];
        sessions.push([text]);
      }
      const sistersSession = 'I come from a family with 3 sisters.';
      const brotherSession = 'I should mention that I have a brother.';
      table[sistersSession] = [0, 1, 0, 0];
      table[brotherSession] = [0, 0, 1, 0];
      sessions.push([sistersSession], [brotherSession]);

      const llm: LLM = {
        complete: async (prompt) => {
          if (prompt.includes('Specific activities:')) {
            // Reproduces the real failure: the expansion restates the question's
            // own word and never names the variants.
            return 'sibling count, count siblings, list siblings';
          }
          return 'Answer: 4';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', {
        embedding: tableEmbedding(table, DIM),
        llm,
        onDecision: (t) => traces.push(t),
      });
      await system.answerSessions(QUESTION, sessions);

      // The retrieved context is the observable proof that the widened vocabulary
      // reached the search: every cap is saturated by distractor sessions that are
      // orthogonal to the evidence, so these can only appear if a variant query
      // matched them.
      const retrieved = traces[0]!.retrieved;
      expect(retrieved).toContain(sistersSession);
      expect(retrieved).toContain(brotherSession);
    });

    it('leaves retrieval unchanged when the question has no mapped relation', async () => {
      clearEmbeddingCache();
      const traces: DecisionTrace[] = [];
      const queries: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          if (prompt.includes('Specific activities:')) {
            queries.push(prompt);
            return 'led project';
          }
          return 'Answer: 2';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', {
        embedding: new HashEmbedding(64),
        llm,
        onDecision: (t) => traces.push(t),
      });
      // "projects" has no entry in the variant table, so this question must take
      // exactly the pre-existing path: the widening is targeted at relations the
      // corpus words differently, not a blanket inflation of every query set.
      expect(expandLexicalVariants('How many projects have I led?')).toEqual([]);
      await system.answerSessions('How many projects have I led?', [
        ['I led a consumer research project.'],
      ]);
      expect(traces).toHaveLength(1);
      expect(traces[0]!.reason).toBe('answered');
    });

    it('caps the total injected aggregation evidence to a budget', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific activities:')) {
            return 'color';
          }
          return 'blue';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        maxAggregationChars: 50,
        enableQueryExpansion: false,
      });
      await system.answerSessions('What is the favorite color?', [
        ['My favorite color is blue and I have many other facts to share.'],
        ['Another session with more unrelated content here.'],
      ]);
      const aggregationPrompt = prompts[prompts.length - 1]!;
      // The joined evidence is capped to the total budget, so it cannot grow
      // unbounded with the number of retrieved sessions.
      expect(aggregationPrompt).toContain('[truncated]');
    });

    it('parses the enumerated final answer from the aggregation response', async () => {
      const llm = scriptedLlm(
        () => '- blazer | pick up | 2023/02/15\n- boots | return | 2023/02/15\nAnswer: 3',
      );
      const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
      const answer = await system.answerSessions('How many items?', [
        ['I need to pick up a blazer.'],
        ['I need to return boots.'],
      ]);
      expect(answer).toBe('3');
    });

    it('does not threshold-abstain the session path with only abstainThreshold set', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          return prompt.includes('Specific activities:') ? 'color' : 'blue';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        // This threshold governs the single-session path only; the session path
        // needs sessionAbstainThreshold to abstain on similarity.
        abstainThreshold: 0.99,
      });
      const answer = await system.answerSessions('What is the favorite color?', [
        ['My favorite color is blue.'],
      ]);
      // The aggregation prompt is still reached and answers, because top-1
      // session similarity is a poor abstention signal for multi-session answers.
      expect(answer).toBe('blue');
      expect(prompts).toHaveLength(2);
    });

    it('threshold-abstains the session path when sessionAbstainThreshold is set', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          return 'blue';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        sessionAbstainThreshold: 0.99,
      });
      const answer = await system.answerSessions('What is the favorite color?', [
        ['My favorite color is blue.'],
      ]);
      expect(answer).toBeNull();
      // Query expansion calls the LLM once; the aggregation prompt is never
      // reached because the session threshold abstains before it.
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain('Specific activities:');
    });

    it('returns null for empty sessions when abstention is enabled', async () => {
      const llm = scriptedLlm(() => 'blue');
      const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
      expect(await system.answerSessions('What is X?', [[], []])).toBeNull();
    });

    it('filters assistant turns out of the aggregated evidence', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific activities:')) {
            return 'color';
          }
          return 'blue';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
      await system.answerSessions('What is the favorite color?', [
        [
          '[2023/01/08] user: My favorite color is blue.',
          '[2023/01/08] assistant: verbose noise that should be dropped',
        ],
      ]);
      // The user turn survives; the assistant turn is removed before aggregation.
      const aggregationPrompt = prompts[prompts.length - 1]!;
      expect(aggregationPrompt).toContain('My favorite color is blue');
      expect(aggregationPrompt).not.toContain('verbose noise');
    });

    it('skips query expansion when disabled', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          return prompt.includes('favorite color is blue') ? 'blue' : 'UNANSWERABLE';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        enableQueryExpansion: false,
      });
      const answer = await system.answerSessions('What is the favorite color?', [
        ['My favorite color is blue.'],
      ]);
      expect(answer).toBe('blue');
      // Only the aggregation LLM call happens; no query-expansion prompt.
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).not.toContain('Specific activities:');
    });

    it('falls back to base recall when query expansion returns empty', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific activities:')) {
            return '';
          }
          return prompt.includes('favorite color is blue') ? 'blue' : 'UNANSWERABLE';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
      const answer = await system.answerSessions('What is the favorite color?', [
        ['My favorite color is blue.'],
      ]);
      expect(answer).toBe('blue');
    });

    it('injects whole sessions and aggregates evidence for multi-session answers', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific activities:')) {
            return 'color';
          }
          return prompt.includes('favorite color is blue') ? 'blue' : 'UNANSWERABLE';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
      const answer = await system.answerSessions('What is the favorite color?', [
        [
          'My favorite color is blue.',
          'some unrelated chatter about weather',
          'more unrelated chatter',
        ],
        ['another unrelated session'],
      ]);
      expect(answer).toBe('blue');
      // The final prompt is the aggregation prompt, which receives the injected
      // whole-session evidence and the enumerate-then-count instruction.
      const aggregationPrompt = prompts[prompts.length - 1]!;
      expect(aggregationPrompt).toContain('favorite color is blue');
      expect(aggregationPrompt).toContain('Step 1 — Enumerate');
    });

    it('never abstains on empty sessions when abstention is disabled', async () => {
      const llm = scriptedLlm(() => 'blue');
      const system = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        enableAbstention: false,
      });
      expect(await system.answerSessions('What is X?', [[], []])).toBe('unknown');
    });

    it('routes the MR path through a custom aggregation prompt when configured', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific activities:')) {
            return 'color';
          }
          return prompt.includes('CUSTOM AGGREGATION MARKER') ? 'blue' : 'UNANSWERABLE';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        aggregationPrompt: (q, ctx) => `CUSTOM AGGREGATION MARKER\nQuestion: ${q}\n${ctx}`,
      });
      const answer = await system.answerSessions('What is the favorite color?', [
        ['My favorite color is blue.'],
      ]);
      expect(answer).toBe('blue');
      const aggregationPrompt = prompts[prompts.length - 1]!;
      expect(aggregationPrompt).toContain('CUSTOM AGGREGATION MARKER');
      expect(aggregationPrompt).not.toContain('Step 1 — Enumerate');
    });

    it('routes derivation questions to the derivation prompt and operand expansion', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific facts to retrieve:')) {
            return 'my age, my birthday, packed shoes';
          }
          return '40%';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
      const answer = await system.answerSessions('What percentage of packed shoes did I wear?', [
        ['I packed 5 pairs of shoes and wore 2.'],
      ]);
      expect(answer).toBe('40%');
      // The first LLM call is the operand expansion, not the activity expansion.
      expect(prompts[0]).toContain('Specific facts to retrieve:');
      expect(prompts[0]).not.toContain('Specific activities:');
      // The final call is the derivation answer prompt.
      const finalPrompt = prompts[prompts.length - 1]!;
      expect(finalPrompt).toContain('Identify the specific numbers');
      expect(finalPrompt).not.toContain('Step 1 — Enumerate');
    });

    it('keeps enumeration questions on the activity expansion prompt', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific activities:')) {
            return 'led project';
          }
          return '2';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', { embedding, llm });
      const answer = await system.answerSessions('How many projects have I led?', [
        ['I led one project.'],
      ]);
      expect(answer).toBe('2');
      expect(prompts[0]).toContain('Specific activities:');
      expect(prompts[0]).not.toContain('Specific facts to retrieve:');
    });

    it('never overrides a custom aggregation prompt for derivation questions', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific facts to retrieve:')) {
            return 'packed shoes';
          }
          return prompt.includes('CUSTOM AGGREGATION MARKER') ? '40%' : 'UNANSWERABLE';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        aggregationPrompt: (q, ctx) => `CUSTOM AGGREGATION MARKER\nQuestion: ${q}\n${ctx}`,
      });
      const answer = await system.answerSessions('What percentage of packed shoes did I wear?', [
        ['I packed 5 pairs of shoes and wore 2.'],
      ]);
      expect(answer).toBe('40%');
      const finalPrompt = prompts[prompts.length - 1]!;
      expect(finalPrompt).toContain('CUSTOM AGGREGATION MARKER');
      expect(finalPrompt).not.toContain('Identify the specific numbers');
    });

    describe('turn-level recall', () => {
      const QUESTION = 'How many model kits have I built?';
      const EVIDENCE = 'I assembled a vintage model kit';
      const FILLER = 'the weather was pleasant that day';
      const DIM = 3;
      /** Place a unit vector at an exact cosine of `x` against [1, 0, 0]. */
      const at = (x: number): number[] => [x, Math.sqrt(1 - x * x), 0];
      const TABLE: Record<string, readonly number[]> = {
        [QUESTION]: [1, 0, 0],
        [EVIDENCE]: at(0.9),
        [FILLER]: [0, 1, 0],
        d0: at(0.5),
        d1: at(0.5),
        d2: at(0.5),
        d3: at(0.5),
      };

      /**
       * One long session whose single on-topic turn is surrounded by turns that
       * are orthogonal to the question, plus four uniformly related distractors.
       * The diluted session's centroid lands at cosine ~0.106 against the
       * question, far below the distractors' 0.5, so session-granularity
       * retrieval drops the evidence session altogether.
       */
      const dilutedSessions = (): string[][] => [
        [FILLER, FILLER, FILLER, FILLER, EVIDENCE, FILLER, FILLER, FILLER],
        ['d0'],
        ['d1'],
        ['d2'],
        ['d3'],
      ];

      /** Answer the fixtures and return the final aggregation prompt. */
      async function finalPrompt(
        overrides: Partial<NaturalLanguageMemorySystemOptions>,
        sessions: string[][],
        table: Record<string, readonly number[]> = TABLE,
        question: string = QUESTION,
      ): Promise<string> {
        const prompts: string[] = [];
        const llm: LLM = {
          complete: async (prompt) => {
            prompts.push(prompt);
            return 'Answer: 2';
          },
          completeStructured: async <T>() => ({}) as T,
        };
        const system = new NaturalLanguageMemorySystem('s', {
          embedding: tableEmbedding(table, DIM),
          llm,
          // Expansion is off so the comparison isolates a single channel.
          enableQueryExpansion: false,
          sessionTopK: 1,
          ...overrides,
        });
        await system.answerSessions(question, sessions);
        return prompts[prompts.length - 1]!;
      }

      it('recovers a session whose evidence turn is diluted by unrelated turns', async () => {
        const off = await finalPrompt({ turnRecallSessions: 0 }, dilutedSessions());
        const on = await finalPrompt({ turnRecallSessions: 3 }, dilutedSessions());
        // Session-granularity retrieval never reaches the evidence session...
        expect(off).not.toContain(EVIDENCE);
        // ...turn-granularity scoring does.
        expect(on).toContain(EVIDENCE);
      });

      it('only ever adds sessions, never drops a retrieved one', async () => {
        const off = await finalPrompt({ turnRecallSessions: 0 }, dilutedSessions());
        const on = await finalPrompt({ turnRecallSessions: 3 }, dilutedSessions());
        // Whatever the centroid path injected stays injected.
        for (const d of ['d0', 'd1', 'd2', 'd3']) {
          if (off.includes(d)) {
            expect(on).toContain(d);
          }
        }
        expect(off).toContain('d0');
        expect(on!.length).toBeGreaterThan(off.length);
      });

      it('leaves the top-1 score (and therefore abstention) untouched', async () => {
        // The diluted session's turn cosine (0.9) beats the best centroid cosine
        // (0.5). Were the two channels merged by score, the added session would
        // become hits[0] and lift the score across this threshold.
        const answer = async (turnRecallSessions: number): Promise<Answer> =>
          new NaturalLanguageMemorySystem('s', {
            embedding: tableEmbedding(TABLE, DIM),
            llm: scriptedLlm(() => 'Answer: 2'),
            enableQueryExpansion: false,
            sessionTopK: 1,
            sessionAbstainThreshold: 0.7,
            turnRecallSessions,
          }).answerSessions(QUESTION, dilutedSessions());
        // Both arms abstain on the same centroid score: the turn channel changes
        // the evidence, never the abstention signal.
        expect(await answer(0)).toBeNull();
        expect(await answer(3)).toBeNull();
      });

      it('admits at most turnRecallSessions extra sessions', async () => {
        const q = 'How many items are there?';
        const texts = ['QX0', 'QX1', 'QX2', 'QX3', 'QX4', 'QX5'];
        const table: Record<string, readonly number[]> = { [q]: [1, 0, 0] };
        texts.forEach((t, i) => {
          table[t] = at(0.9 - i * 0.1);
        });
        const sessions = texts.map((t) => [t]);
        const on = await finalPrompt({ turnRecallSessions: 2 }, sessions, table, q);
        // The centroid channel contributes QX0; the turn channel fills exactly
        // two more slots with the next-best sessions.
        expect(on).toContain('QX0');
        expect(on).toContain('QX1');
        expect(on).toContain('QX2');
        expect(on).not.toContain('QX3');
        expect(on).not.toContain('QX4');
        expect(on).not.toContain('QX5');
      });

      it('adds no embedding traffic once the haystack is cached', async () => {
        const base = tableEmbedding(TABLE, DIM);
        let embedded = 0;
        const counting: EmbeddingModel = {
          dimension: () => DIM,
          embed: async (texts) => {
            embedded += texts.length;
            return base.embed(texts);
          },
        };
        const sessions = dilutedSessions();
        const run = async (turnRecallSessions: number): Promise<void> => {
          await new NaturalLanguageMemorySystem('s', {
            embedding: counting,
            llm: scriptedLlm(() => 'Answer: 2'),
            enableQueryExpansion: false,
            sessionTopK: 1,
            turnRecallSessions,
          }).answerSessions(QUESTION, sessions);
        };
        await run(0);
        const after = embedded;
        // Turn vectors are the same vectors the centroid path already computed,
        // so scoring at turn granularity costs no additional provider traffic.
        await run(3);
        expect(embedded).toBe(after);
      });
    });
  });

  /**
   * The dominant MR error is set membership: the model merges two items that the
   * question counts separately (an exchange counted as one item) or admits an
   * item that should have been excluded. The arithmetic is sound and a ledger
   * self-consistency check would regress correct answers, so the repair has to
   * revisit membership rather than restate the rules.
   */
  describe('aggregation critique', () => {
    const EVIDENCE = [
      ['I need to pick up my dry cleaning for the navy blue blazer.'],
      [
        'I need to return some boots to Zara. I exchanged them for a larger size.',
        "I just haven't had a chance to pick them up yet.",
      ],
    ];

    function system(
      overrides: Partial<ConstructorParameters<typeof NaturalLanguageMemorySystem>[1]> = {},
    ) {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific activities:')) {
            return 'pick up, return';
          }
          // The revision prompt contains the critique verbatim, so it must be
          // matched FIRST: testing for the critique marker alone would classify
          // the revision as the critique and never exercise the second pass.
          if (prompt.includes('Re-do the task')) {
            return 'Answer: 3';
          }
          if (prompt.includes('Check these specifically')) {
            return 'MISSED: the exchange is two items (return the old boots, pick up the new pair)';
          }
          return '- navy blue blazer | pick up\n- boots from Zara | pick up\nAnswer: 2';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      return {
        prompts,
        system: new NaturalLanguageMemorySystem('s', { embedding, llm, ...overrides }),
      };
    }

    /** The first-pass and revision markers, in the order the prompt builders emit. */
    const CRITIQUE_MARKER = 'Check these specifically';
    const REVISION_MARKER = 'Re-do the task';

    it('does not run a critique pass by default', async () => {
      const { prompts, system: s } = system();
      await s.answerSessions(
        'How many items of clothing do I need to pick up or return?',
        EVIDENCE,
      );
      expect(prompts.some((p) => p.includes(CRITIQUE_MARKER))).toBe(false);
    });

    it('runs a critique pass when enabled, and only for enumeration questions', async () => {
      const { prompts, system: s } = system({ enableAggregationCritique: true });
      await s.answerSessions(
        'How many items of clothing do I need to pick up or return?',
        EVIDENCE,
      );
      expect(prompts.some((p) => p.includes(CRITIQUE_MARKER) && !p.includes(REVISION_MARKER))).toBe(
        true,
      );
    });

    it('asks the critique to revisit membership without being given the answer', async () => {
      const { prompts, system: s } = system({ enableAggregationCritique: true });
      await s.answerSessions(
        'How many items of clothing do I need to pick up or return?',
        EVIDENCE,
      );
      const critique = prompts.find(
        (p) => p.includes(CRITIQUE_MARKER) && !p.includes(REVISION_MARKER),
      )!;
      // The critique must see the first pass's ledger so it can inspect
      // membership, and the evidence so it can verify against the source.
      expect(critique).toContain('navy blue blazer');
      expect(critique).toContain('boots from Zara');
      // It must not be handed the first pass's number: a critique shown the
      // answer it is meant to check agrees with it.
      expect(critique).not.toContain('Answer: 2');
    });

    it('re-asks the original prompt with the critique folded in, not a new question', async () => {
      const { prompts, system: s } = system({ enableAggregationCritique: true });
      await s.answerSessions(
        'How many items of clothing do I need to pick up or return?',
        EVIDENCE,
      );
      const last = prompts[prompts.length - 1]!;
      // The revision call is the SAME task with the critique appended, so the
      // ledger format and the Answer: contract are unchanged.
      expect(last).toContain('How many items of clothing do I need to pick up or return?');
      expect(last).toContain(REVISION_MARKER);
      expect(last).toContain("Step 1 — Enumerate every item matching the question's EXACT action");
    });

    it('returns the revised answer from the second pass', async () => {
      const { system: s } = system({ enableAggregationCritique: true });
      const answer = await s.answerSessions(
        'How many items of clothing do I need to pick up or return?',
        EVIDENCE,
      );
      expect(answer).toBe('3');
    });

    it('keeps the first pass when the critique reports no issue', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific activities:')) return 'pick up';
          if (prompt.includes(CRITIQUE_MARKER)) return 'No issue found.';
          return 'Answer: 2';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const s = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        enableAggregationCritique: true,
      });
      expect(
        await s.answerSessions(
          'How many items of clothing do I need to pick up or return?',
          EVIDENCE,
        ),
      ).toBe('2');
      // With no issue reported there is no revision call at all, so a clean
      // audit costs exactly one extra LLM call and never a second answer.
      expect(prompts.some((p) => p.includes(REVISION_MARKER))).toBe(false);
    });

    it('returns an empty critique only once a real ledger reaches the audit', async () => {
      // The test above does NOT exercise the no-issue branch, and asserting that
      // it did would be false. Its first-pass response is the bare string
      // `'Answer: 2'`, which contains neither a `Step 1` heading nor a `Step 2`
      // one, so `extractAggregationLedger` first falls back to the whole response
      // and then strips the `Answer:` line -- leaving the empty string. The ledger
      // guard in `critiqueAggregationLedger` therefore returns early and the
      // critique is never requested at all, which is why the arm that maps a
      // "no issue" critique to `''` reported zero executions.
      //
      // This test supplies the missing precondition: a first pass that DOES carry
      // a Step 1 ledger. The LLM is then genuinely asked to audit it and answers
      // with the no-issue phrase, so the `''` arm runs and its consequence is
      // observable -- no revision call, and the first pass's number survives.
      const prompts: string[] = [];
      const firstPass = [
        'Step 1 — Enumerate every item matching the question',
        '- navy blue blazer | pick up',
        '- boots from Zara | pick up',
        'Step 2 — Count the items',
        'Answer: 2',
      ].join('\n');
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific activities:')) return 'pick up';
          if (prompt.includes(CRITIQUE_MARKER)) return 'No issue found.';
          if (prompt.includes(REVISION_MARKER)) return 'Answer: 99';
          return firstPass;
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const s = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        enableAggregationCritique: true,
      });
      const answer = await s.answerSessions(
        'How many items of clothing do I need to pick up or return?',
        EVIDENCE,
      );

      // The critique WAS requested -- this is the precondition the sibling test
      // lacks, and without it the rest of this test would be vacuous.
      const critiquePrompts = prompts.filter((p) => p.includes(CRITIQUE_MARKER));
      expect(critiquePrompts.length).toBeGreaterThan(0);
      // It was shown the ledger items and not the first pass's number.
      expect(critiquePrompts[0]).toContain('navy blue blazer');
      expect(critiquePrompts[0]).not.toContain('Answer: 2');
      // A no-issue critique must not become a revision, and the first pass stands.
      expect(prompts.some((p) => p.includes(REVISION_MARKER))).toBe(false);
      expect(answer).toBe('2');
    });

    it('does not critique a derivation question', async () => {
      const { prompts, system: s } = system({ enableAggregationCritique: true });
      await s.answerSessions('What percentage of my shoes did I wear?', EVIDENCE);
      expect(prompts.some((p) => p.includes(CRITIQUE_MARKER))).toBe(false);
    });

    it('caches the critique result so a repeated prompt is not re-sent', async () => {
      const prompts: string[] = [];
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific activities:')) return 'pick up, return';
          if (prompt.includes(REVISION_MARKER)) return 'Answer: 3';
          if (prompt.includes(CRITIQUE_MARKER)) return 'MISSED: the exchange is two items';
          return '- navy blue blazer | pick up\nAnswer: 2';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const s = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        answerCache: new Map<string, string>(),
        enableAggregationCritique: true,
      });
      const question = 'How many items of clothing do I need to pick up or return?';
      await s.answerSessions(question, EVIDENCE);
      const afterFirst = prompts.filter((p) => p.includes(CRITIQUE_MARKER)).length;
      await s.answerSessions(question, EVIDENCE);
      const afterSecond = prompts.filter((p) => p.includes(CRITIQUE_MARKER)).length;
      expect(afterFirst).toBe(1);
      expect(afterSecond).toBe(1);
    });

    it('falls back to the first pass when the revision abstains', async () => {
      let calls = 0;
      const llm: LLM = {
        complete: async (prompt) => {
          calls++;
          if (prompt.includes('Specific activities:')) return 'pick up';
          if (prompt.includes(REVISION_MARKER)) return 'UNANSWERABLE';
          if (prompt.includes(CRITIQUE_MARKER)) return 'MISSED: something';
          return '- blazer | pick up\nAnswer: 2';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const s = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        enableAggregationCritique: true,
      });
      const answer = await s.answerSessions(
        'How many items of clothing do I need to pick up or return?',
        EVIDENCE,
      );
      // The revision ran (so the pass is not a no-op) but its abstention did not
      // replace a usable first-pass answer.
      expect(calls).toBeGreaterThan(2);
      expect(answer).toBe('2');
    });

    it('falls back to the first pass when the revision is unparseable', async () => {
      const llm: LLM = {
        complete: async (prompt) => {
          if (prompt.includes('Specific activities:')) return 'pick up';
          if (prompt.includes(REVISION_MARKER)) return '- blazer | pick up';
          if (prompt.includes(CRITIQUE_MARKER)) return 'MISSED: something';
          return '- blazer | pick up\nAnswer: 2';
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const s = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        enableAggregationCritique: true,
      });
      expect(
        await s.answerSessions(
          'How many items of clothing do I need to pick up or return?',
          EVIDENCE,
        ),
      ).toBe('2');
    });
  });

  /**
   * The retry is a contract-enforcement pass, not a second opinion. Measured on
   * LongMemEval-S, the model sometimes answers a bare `UNANSWERABLE` without
   * ever writing its Step 1 ledger — it declines to read rather than reading and
   * failing. Re-asking the SAME prompt is what a human supervisor would do, and
   * it is safe here because the retry can only replace an abstention (a
   * guaranteed loss) with a parsed answer.
   */
  describe('bare-abstention retry', () => {
    const EVIDENCE = [
      ['I need to pick up my dry cleaning for the navy blue blazer.'],
      ['I need to return some boots to Zara.'],
    ];
    const QUESTION = 'How many items of clothing do I need to pick up or return?';

    /**
     * Scripted LLM whose aggregation answers are drawn from a queue: the first
     * response is returned to the first aggregation call, the second to the
     * next, and the last entry is sticky so an unexpected extra call cannot
     * silently change the assertion.
     */
    function queueSystem(responses: string[], overrides: Record<string, unknown> = {}) {
      const prompts: string[] = [];
      let call = 0;
      const llm: LLM = {
        complete: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Specific activities:')) return 'pick up, return';
          const reply = responses[Math.min(call, responses.length - 1)]!;
          call++;
          return reply;
        },
        completeStructured: async <T>() => ({}) as T,
      };
      return {
        prompts,
        calls: () => call,
        system: new NaturalLanguageMemorySystem('s', {
          embedding,
          llm,
          ...overrides,
        } as ConstructorParameters<typeof NaturalLanguageMemorySystem>[1]),
      };
    }

    it('re-asks once with an identical instruction over the same evidence', async () => {
      // The stub here is a scripted QUEUE, so the second response is
      // deliberately different from the first -- which is how this test pins
      // the prompt rather than the outcome. A real endpoint at temperature 0
      // returns the same abstention for the same bytes; the queue returns
      // whatever it was handed, so any change to the second PROMPT shows up as
      // a change in the prompts recorded here.
      const { prompts, calls, system: s } = queueSystem(['UNANSWERABLE', 'Answer: 2']);
      await s.answerSessions(QUESTION, EVIDENCE);
      expect(calls()).toBe(2);
      // The re-ask is byte-identical BY DECISION, not by oversight. Varying it
      // was implemented and measured: run 35162802298 fired 14 times and
      // recovered 0, on a population where 10 of the 14 had their evidence in
      // the context and 5 had it at top1Score 1.000. A different wording is not
      // the lever. See analysis/verdicts/p28-retry-redesign-verdict.md.
      const aggregationPrompts = prompts.filter((p) => p.includes('Step 1 — Enumerate'));
      expect(aggregationPrompts).toHaveLength(2);
      expect(aggregationPrompts[0]).toBe(aggregationPrompts[1]);
    });

    it('resolves the re-ask from a configured answer cache instead of re-billing', async () => {
      // This configuration IS production: the ablation harness always sets an
      // `answerCache` (it shares one across paired arms to hold the model
      // constant). Eight tests in this block once omitted it, which is how a
      // retry that silently did nothing stayed invisible.
      //
      // With the prompt held equal, the re-ask's key is the one the first
      // attempt just wrote, so it resolves from memory. The observable
      // consequence is that only ONE model call happens, and the answer stays
      // null -- the re-ask asks the bytes that were already declined.
      const { calls, system: s } = queueSystem(['UNANSWERABLE', 'Answer: 2'], {
        answerCache: new Map<string, string>(),
      });
      expect(await s.answerSessions(QUESTION, EVIDENCE)).toBeNull();
      expect(calls()).toBe(1);
    });

    it('keeps the first answer cached for later callers while retrying afresh', async () => {
      // The cache still has to do its job: a repeated question must not re-bill
      // the provider. Both the first attempt AND the retry are cache-first now,
      // each under its own key -- the retry prompt is a deterministic function
      // of the first, so the second call of the same question finds both
      // entries and makes no new request at all.
      const cache = new Map<string, string>();
      const { calls, system: s } = queueSystem(['UNANSWERABLE', 'Answer: 2'], {
        answerCache: cache,
      });
      await s.answerSessions(QUESTION, EVIDENCE);
      const after = calls();
      await s.answerSessions(QUESTION, EVIDENCE);
      expect(calls()).toBe(after);
    });

    it('does not re-ask when the first pass already answered', async () => {
      const { calls, system: s } = queueSystem(['Answer: 2', 'Answer: 9']);
      expect(await s.answerSessions(QUESTION, EVIDENCE)).toBe('2');
      expect(calls()).toBe(1);
    });

    it('does not re-ask when the model recorded a Step 1 ledger before abstaining', async () => {
      const ledgerAbstention = [
        'Step 1 — Enumerate every item matching the requested action:',
        '  - navy blue blazer | pick up | 2023/04/02',
        'Step 2 — No item matches the exact action.',
        'UNANSWERABLE',
      ].join('\n');
      const { calls, system: s } = queueSystem([ledgerAbstention, 'Answer: 2']);
      expect(await s.answerSessions(QUESTION, EVIDENCE)).toBeNull();
      // The model did the work and reached a verdict; re-asking it would cost a
      // call without changing the outcome.
      expect(calls()).toBe(1);
    });

    it('does not re-ask when a long prose abstention explains the decision', async () => {
      // The measured distribution is bimodal and leaves no grey zone: every one
      // of the 35 bare abstentions across 968 decisions was exactly 12 characters
      // (the token alone), and every one of the 27 reasoned abstentions was at
      // least 360 characters and opened with a Step 1 ledger. This case pins the
      // reasoned end at its most adversarial: a response that OPENS with the
      // token yet continues with prose must still not be re-asked, because the
      // parser reads it as an answer, not an abstention.
      const proseAbstention = [
        'UNANSWERABLE — the context mentions a blazer and a pair of boots, but',
        'neither session states that the pick-up or the return is still',
        'outstanding, and the two candidate sessions disagree on the store, so',
        'no count can be established from the evidence given.',
      ].join('\n');
      expect(proseAbstention.length).toBeGreaterThan(40);
      expect(detectBareAbstention(proseAbstention, 'UNANSWERABLE')).toBe(false);
      const { calls, system: s } = queueSystem([proseAbstention, 'Answer: 2']);
      await s.answerSessions(QUESTION, EVIDENCE);
      expect(calls()).toBe(1);
    });

    it('keeps the abstention when the retry abstains too', async () => {
      const { calls, system: s } = queueSystem(['UNANSWERABLE', 'UNANSWERABLE']);
      expect(await s.answerSessions(QUESTION, EVIDENCE)).toBeNull();
      // The retry is bounded at one: it must not loop on a model that keeps
      // declining.
      expect(calls()).toBe(2);
    });

    it('does not adopt an unparseable retry, and reports the original abstention', async () => {
      // The retry is triggered by a bare abstention (a legitimate reason to
      // re-ask), but the RE-ASK itself comes back unparseable — a bullet-only
      // list, which `parseAggregationAnswer` rejects because its last line is an
      // evidence bullet rather than an answer.
      //
      // Why the assertion is on the trace rather than on the return value: with
      // an unparseable retry BOTH the guarded and the unguarded code abstain —
      // the guarded version keeps the token, the unguarded one adopts a bullet
      // reply the parser also rejects. The return value is blind to the guard,
      // so asserting only on it would be vacuous. The trace's `llmRaw` is where
      // the difference shows: only the guarded path still reports the model's
      // original abstention verbatim.
      const traces: { llmRaw?: string; abstained: boolean; reason: string }[] = [];
      const { calls, system: s } = queueSystem(
        ['UNANSWERABLE', '- blazer | pick up | 2023/04/02'],
        {
          onDecision: (t: { llmRaw?: string; abstained: boolean; reason: string }) =>
            traces.push(t),
        },
      );
      expect(await s.answerSessions(QUESTION, EVIDENCE)).toBeNull();
      // Exactly one re-ask: the retry is bounded and does not recurse on a
      // second failure.
      expect(calls()).toBe(2);
      expect(traces).toHaveLength(1);
      expect(traces[0]!.llmRaw).toBe('UNANSWERABLE');
      expect(traces[0]!.abstained).toBe(true);
      expect(traces[0]!.reason).toBe('llm');
    });

    it('can be disabled, which restores the single-pass behaviour', async () => {
      const { calls, system: s } = queueSystem(['UNANSWERABLE', 'Answer: 2'], {
        enableAbstentionRetry: false,
      });
      expect(await s.answerSessions(QUESTION, EVIDENCE)).toBeNull();
      expect(calls()).toBe(1);
    });
  });

  /**
   * The retry's fire state is the only readout that distinguishes "the feature
   * is inert on this dataset" from "the feature was never wired in" — two
   * situations that produce a byte-identical ablation table. These tests pin the
   * signal at both levels: the flag is only recorded when the pass is ARMED, and
   * it is set when the pass fires even if the re-ask itself abstains.
   */
  describe('retry fire instrumentation', () => {
    const EVIDENCE = [
      ['I need to pick up my dry cleaning for the navy blue blazer.'],
      ['I need to return some boots to Zara.'],
    ];
    const QUESTION = 'How many items of clothing do I need to pick up or return?';

    function traced(responses: string[], overrides: Record<string, unknown> = {}) {
      const traces: DecisionTrace[] = [];
      let call = 0;
      const llm: LLM = {
        complete: async (prompt) => {
          if (prompt.includes('Specific activities:')) return 'pick up, return';
          const reply = responses[Math.min(call, responses.length - 1)]!;
          call++;
          return reply;
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        onDecision: (trace) => traces.push(trace),
        ...overrides,
      } as ConstructorParameters<typeof NaturalLanguageMemorySystem>[1]);
      return { traces, calls: () => call, system };
    }

    it('records armed-without-fire when the first pass answers', async () => {
      const { traces, system: s } = traced(['Answer: 2']);
      expect(await s.answerSessions(QUESTION, EVIDENCE)).toBe('2');
      expect(traces).toHaveLength(1);
      // Armed is not the same as fired: an armed pass that never sees a bare
      // abstention has had no opportunity, and reporting it as a fire would
      // inflate the fire rate and misattribute an inert run to a working one.
      expect(traces[0]!.retryArmed).toBe(true);
      expect(traces[0]!.retryFired).toBe(false);
    });

    it('records a fire even when the re-ask abstains again', async () => {
      const { traces, system: s } = traced(['UNANSWERABLE', 'UNANSWERABLE']);
      expect(await s.answerSessions(QUESTION, EVIDENCE)).toBeNull();
      // The re-ask happened; its outcome is a separate fact. Counting only
      // SUCCESSFUL retries would make the fire count a restatement of the gain
      // count and destroy the diagnostic's independence from Δaccuracy.
      expect(traces[0]!.retryArmed).toBe(true);
      expect(traces[0]!.retryFired).toBe(true);
      expect(traces[0]!.abstained).toBe(true);
    });

    it('records a fire when the re-ask recovers an answer', async () => {
      const { traces, system: s } = traced(['UNANSWERABLE', 'Answer: 2']);
      expect(await s.answerSessions(QUESTION, EVIDENCE)).toBe('2');
      expect(traces[0]!.retryArmed).toBe(true);
      expect(traces[0]!.retryFired).toBe(true);
      expect(traces[0]!.abstained).toBe(false);
      expect(traces[0]!.answer).toBe('2');
    });

    it('does not report the retry as armed when the pass is disabled', async () => {
      const { traces, system: s } = traced(['UNANSWERABLE', 'Answer: 2'], {
        enableAbstentionRetry: false,
      });
      expect(await s.answerSessions(QUESTION, EVIDENCE)).toBeNull();
      // The control arm's traces must be distinguishable from an armed arm that
      // simply never saw a bare abstention, or a report that aggregates traces
      // cannot assert the control disarmament held.
      expect(traces[0]!.retryArmed).toBeUndefined();
      expect(traces[0]!.retryFired).toBeUndefined();
    });

    it('arms the retry on the single-session path now that it serves every path but abstention', async () => {
      // The retry used to exist only on the multi-session aggregation path. That
      // scoping was measured as harmful: on run 34791592602 all 15 TR and all 4
      // IE abstentions were the bare form and all 19 were wrong with the evidence
      // already in the prompt, so a multi-session-only retry left 19 guaranteed
      // losses unguarded. The single exception is the abstention path, below.
      const { traces, system: s } = traced(['Answer: 2']);
      await s.answer(QUESTION, ['Q: where do I live? A: Shanghai.']);
      expect(traces).toHaveLength(1);
      expect(traces[0]!.retryArmed).toBe(true);
      expect(traces[0]!.retryFired).toBe(false);
    });
  });

  /**
   * The retry's SCOPE, which is where the defect lived. Two independent faults
   * had to be present before a bare abstention outside multi-session could
   * survive: the pass was only armed on one path, and its membership test
   * disagreed with the parser about what an abstention looks like. Either alone
   * is inert, so neither is separable at the benchmark level — they are kept
   * separable here, at the unit level, where each can be neutered on its own.
   */
  describe('bare-abstention retry scope', () => {
    const TR_QUESTION = 'Who did I go with to the music event last Saturday?';
    const TR_CONTEXT = ['[2023/04/15] user: I went to the concert with my parents.'];
    const TR_DATE = '2023/04/22';

    /**
     * Every query-expansion prompt ends with a `Specific …:` marker, but the
     * wording differs per path — `Specific items:` for the plain QA path,
     * `Specific activities:` for multi-session, `Specific events:` for temporal.
     * Matching the family rather than one spelling is what lets a single helper
     * serve all of them; matching only `Specific events:` silently let the QA
     * path's expansion call consume a queued answer, which is a defect in the
     * harness that would have shown up as an unexplained extra call.
     */
    const isExpansionPrompt = (prompt: string): boolean => /^Specific \w[^\n]*:$/m.test(prompt);

    /** A model that answers the expansion query, then walks a queue of answers. */
    function scoped(responses: string[], overrides: Record<string, unknown> = {}) {
      const traces: DecisionTrace[] = [];
      const expansionPrompts: string[] = [];
      let call = 0;
      const llm: LLM = {
        complete: async (prompt) => {
          if (isExpansionPrompt(prompt)) {
            expansionPrompts.push(prompt);
            return 'music event, concert';
          }
          const reply = responses[Math.min(call, responses.length - 1)]!;
          call++;
          return reply;
        },
        completeStructured: async <T>() => ({}) as T,
      };
      const system = new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        onDecision: (trace) => traces.push(trace),
        ...overrides,
      } as ConstructorParameters<typeof NaturalLanguageMemorySystem>[1]);
      return { traces, expansionPrompts, calls: () => call, system };
    }

    it('re-asks a temporal question that declines in the labelled form', async () => {
      // `Answer: UNANSWERABLE` is the shape the prompt contract asks for, and it
      // is the shape all 15 TR abstentions arrived in on run 34791592602. The
      // detector once tested the raw string, so the labelled form escaped it.
      const { traces, calls, system: s } = scoped(['Answer: UNANSWERABLE', 'Answer: my parents']);
      expect(await s.answerTemporal(TR_QUESTION, TR_CONTEXT, TR_DATE)).toBe('my parents');
      expect(calls()).toBe(2);
      expect(traces[0]!.retryArmed).toBe(true);
      expect(traces[0]!.retryFired).toBe(true);
    });

    it('re-asks a single-session question that declines in the labelled form', async () => {
      const { traces, system: s } = scoped(['Answer: UNANSWERABLE', 'Answer: Shanghai']);
      expect(await s.answer('Where do I live?', ['Q: where do I live? A: Shanghai.'])).toBe(
        'Shanghai',
      );
      expect(traces[0]!.retryArmed).toBe(true);
      expect(traces[0]!.retryFired).toBe(true);
    });

    it('leaves an abstention question alone, because there the abstention is the answer', async () => {
      // The safety case, and the reason the switch exists at all: 26 of the 30
      // ABS questions are correctly declined, all in the bare form. Re-asking
      // them would spend a model call converting right answers into wrong ones.
      const { traces, calls, system: s } = scoped(['Answer: UNANSWERABLE', 'Answer: Shanghai']);
      expect(
        await s.answerAbstention('Where do I live?', ['Q: where do I live? A: Shanghai.']),
      ).toBe(null);
      // One call, not two: the retry never armed, so it never fired.
      expect(calls()).toBe(1);
      expect(traces[0]!.retryArmed).toBeUndefined();
      expect(traces[0]!.retryFired).toBeUndefined();
    });

    it('stays disarmed on the temporal path when the caller forbids the pass', async () => {
      // The ablation's control arm must be distinguishable on EVERY path, or a
      // report that aggregates traces across capabilities cannot assert the
      // control held outside multi-session.
      const { traces, system: s } = scoped(['Answer: UNANSWERABLE', 'Answer: my parents'], {
        enableAbstentionRetry: false,
      });
      expect(await s.answerTemporal(TR_QUESTION, TR_CONTEXT, TR_DATE)).toBeNull();
      expect(traces[0]!.retryArmed).toBeUndefined();
      expect(traces[0]!.retryFired).toBeUndefined();
    });

    it('keeps the abstention when the re-ask declines too', async () => {
      // Bounded at one on every path, not just the one it was written for: a
      // model that declines twice has made a stable decision.
      const { calls, system: s } = scoped(['Answer: UNANSWERABLE', 'Answer: UNANSWERABLE']);
      expect(await s.answerTemporal(TR_QUESTION, TR_CONTEXT, TR_DATE)).toBeNull();
      expect(calls()).toBe(2);
    });
  });
});

/**
 * The retry's re-ask is byte-identical, so at temperature 0 it cannot recover.
 *
 * Measured, not asserted from theory: on two full runs (35004814319 and
 * 35019792901) the retry fired 23 times on the single-session path and recovered
 * 0. `respondWith` passes the same `prompt` to the cache-bypassing call, so a
 * deterministic provider -- which is what `temperature: 0` buys and what every
 * paired statistic in the harness depends on -- returns the same text, making
 * P(recovered) = 0 rather than merely small.
 *
 * The earlier "the retry is inert" reading in P21/P23 came from the MR ablation,
 * whose 121 questions are disjoint from the population where it fires. That is
 * why the flag's fire state is asserted here on the path that actually reaches it.
 */
describe('bare-abstention retry determinism', () => {
  const EVIDENCE = ['[2023/01/01] user: I left the spare key in the kitchen drawer.'];
  const QUESTION = 'Where did I put the spare key?';

  it('re-asks the SAME prompt, because a different one was measured to yield nothing', async () => {
    // This test has been through both states and the history is the point.
    //
    // The retry originally re-asked the byte-identical prompt, which at
    // temperature 0 reproduces the abstention with probability 1: a guaranteed
    // no-op that still spent a request (run 35097952715: 12 fires, 0
    // recoveries). That was read as a defect and rewritten to ask something
    // else (run 35162802298: 14 fires, 0 recoveries -- see
    // analysis/verdicts/p28-retry-redesign-verdict.md).
    //
    // The rewrite was falsified on its own target population. Ten of the 14
    // fires have their evidence in the context, five of them at top1Score
    // 1.000, and the model declined anyway even when told outright that a
    // non-empty context is itself evidence. So the differing instruction is
    // not the lever, and the honest configuration is the one that does not
    // pay for a second request to learn nothing.
    //
    // Reverting that ONE change is not a revert of the commit that made it:
    // the fire-count fix and the cache-first call are both correct and stay.
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'Answer: UNANSWERABLE';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: new HashEmbedding(64),
      llm,
      enableAbstentionRetry: true,
    });
    expect(await system.answer(QUESTION, EVIDENCE)).toBeNull();
    // Call 0 is the query-expansion pass; calls 1 and 2 are the QA pass and its
    // re-ask. Asserting on the pair rather than the total keeps this test about
    // the retry, so adding an expansion call later does not break it.
    expect(prompts).toHaveLength(3);
    const [expansion, first, second] = prompts as [string, string, string];
    expect(expansion).toContain('retrieve evidence');
    expect(first).toBe(second);
  });

  it('keeps the evidence identical between the two attempts', async () => {
    // Only the INSTRUCTION may differ. Changing the context too would make the
    // retry a second experiment rather than a second attempt at the same one,
    // and its gain could no longer be attributed to re-asking.
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'Answer: UNANSWERABLE';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: new HashEmbedding(64),
      llm,
      enableAbstentionRetry: true,
    });
    await system.answer(QUESTION, EVIDENCE);
    const [, first, second] = prompts as [string, string, string];
    // The evidence span is everything from the context marker to the end, so
    // this compares the rendered evidence rather than one line that happens to
    // carry the phrase. The marker is matched the way the implementation splits
    // on it, which is what makes "identical evidence" a real invariant here.
    const evidenceOf = (p: string): string => p.slice(p.indexOf('\nContext'));
    expect(evidenceOf(first)).toContain('spare key');
    expect(evidenceOf(first)).toBe(evidenceOf(second));
    expect(evidenceOf(first).length).toBeGreaterThan(0);
  });

  it('cannot recover a question when the second attempt is the same prompt', async () => {
    // The mechanism's ceiling, pinned rather than argued. A retry that re-asks
    // the identical prompt is deterministic at temperature 0, so a stub that
    // declines the first time declines the second time and the answer stays
    // null. This is the cost the configuration accepts: it keeps the mechanism
    // measured and wired without paying for a second request that cannot
    // change the outcome.
    //
    // The stub is built to answer whenever the prompt is NOT the QA prompt, so
    // it would answer a reworded retry. That makes this test fail the moment
    // the implementation starts varying the prompt again -- which is exactly
    // the change that was falsified.
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (/^Specific \w[^\n]*:$/m.test(prompt)) return 'spare key';
        // The QA prompts are the ones carrying the abstention instruction; any
        // other prompt is treated as a reworded retry and gets a real answer.
        return /Respond with exactly "UNANSWERABLE"/.test(prompt)
          ? 'Answer: UNANSWERABLE'
          : 'Answer: the kitchen drawer';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: new HashEmbedding(64),
      llm,
      enableAbstentionRetry: true,
    });
    expect(await system.answer(QUESTION, EVIDENCE)).toBeNull();
    // Both QA attempts are byte-identical, so the stub declined twice.
    const qaPrompts = prompts.filter((p) => /Respond with exactly "UNANSWERABLE"/.test(p));
    expect(qaPrompts).toHaveLength(2);
    expect(qaPrompts[0]).toBe(qaPrompts[1]);
  });

  it('records the fire even though no recovery is possible', async () => {
    // The fire state must stay independent of the gain count, or a structural
    // zero reads as "never ran" and the ablation's 0/0 looks like a clean null.
    const traces: DecisionTrace[] = [];
    const llm: LLM = {
      complete: async () => 'Answer: UNANSWERABLE',
      completeStructured: async <T>() => ({}) as T,
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: new HashEmbedding(64),
      llm,
      enableAbstentionRetry: true,
      onDecision: (trace) => traces.push(trace),
    });
    expect(await system.answer(QUESTION, EVIDENCE)).toBeNull();
    expect(traces[0]!.retryArmed).toBe(true);
    expect(traces[0]!.retryFired).toBe(true);
    expect(traces[0]!.abstained).toBe(true);
  });
});

/**
 * Session-coherent admission, end to end through the real system.
 *
 * The unit tests in retrieval.test.ts pin the primitive and the benchmark tests
 * pin delivery. This closes the loop: with a session boundary supplied, the
 * context actually injected into the prompt must change, and it must change by
 * admitting the remaining turns of the hit's own session.
 *
 * The defect being pinned is measured, not hypothetical: on run 34915402976,
 * correct answers admit 52.4% of their evidence session and failures admit
 * 40.0%, with the gap holding inside fixed session-size bands. Neighbour
 * expansion cannot express the preference -- it spends the budget on turns
 * AROUND a hit regardless of which session those turns belong to.
 */
describe('session-coherent admission', () => {
  it('injects the hit session siblings that neighbour expansion would drop', async () => {
    // The hit is the first session, and the assertion is that this session is
    // COMPLETED: its second turn must be admitted even though `contextRadius: 0`
    // admits no neighbour at all. That is the behaviour measured on run
    // 34915402976, where a session retrieval already judged relevant was read
    // through `radius` neighbours and abandoned with its remaining turns unread.
    const sessions = [
      [
        '[d] user: I got a crystal chandelier from my aunt.',
        '[d] user: It is hanging in the hallway now.',
      ],
      ['[d] user: I repainted the kitchen cabinets.', '[d] user: The paint was sage green.'],
    ];
    const context = sessions.flat();

    const captured: string[] = [];
    const llm = scriptedLlm((prompt) => {
      captured.push(prompt);
      return 'my aunt';
    });
    // Every turn embeds identically, so ranking is insertion-ordered and the hit
    // is deterministic. That isolates admission from retrieval quality, which is
    // what this test is about.
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array([1, 0, 0, 0])),
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      enableQueryExpansion: false,
      topK: 1,
      contextRadius: 0,
      admissionBudget: 4,
    });

    await system.answer('Who gave me the chandelier?', context, sessions);
    const injected = captured[0] ?? '';
    expect(injected).toContain('It is hanging in the hallway now.');
    expect(injected).toContain('I got a crystal chandelier from my aunt.');
  });

  it('leaves the flat path byte-identical when no sessions are supplied', async () => {
    const context = ['[d] user: alpha', '[d] user: beta', '[d] user: gamma'];
    const captured: string[] = [];
    const llm = scriptedLlm((prompt) => {
      captured.push(prompt);
      return 'x';
    });
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array([1, 0, 0, 0])),
    };
    const make = () =>
      new NaturalLanguageMemorySystem('s', {
        embedding,
        llm,
        enableQueryExpansion: false,
        topK: 1,
        contextRadius: 1,
      });

    clearEmbeddingCache();
    await make().answer('q', context);
    const withoutSessions = captured[0]!;

    captured.length = 0;
    clearEmbeddingCache();
    // An empty group list is equivalent to no boundary: the session path must
    // collapse to plain neighbour expansion, so the two prompts match exactly.
    await make().answer('q', context, []);
    expect(captured[0]).toBe(withoutSessions);
  });

  it('bounds the injected context by admissionBudget', async () => {
    const sessions = Array.from({ length: 6 }, (_, s) => [
      `[d] user: s${s} turn 0`,
      `[d] user: s${s} turn 1`,
      `[d] user: s${s} turn 2`,
      `[d] user: s${s} turn 3`,
    ]);
    const context = sessions.flat();
    const captured: string[] = [];
    const llm = scriptedLlm((prompt) => {
      captured.push(prompt);
      return 'x';
    });
    const embedding: EmbeddingModel = {
      dimension: () => 4,
      embed: async (texts) => texts.map(() => new Float64Array([1, 0, 0, 0])),
    };
    const system = new NaturalLanguageMemorySystem('s', {
      embedding,
      llm,
      enableQueryExpansion: false,
      topK: 4,
      contextRadius: 1,
      admissionBudget: 6,
    });
    await system.answer('q', context, sessions);
    // Six turns of the corpus may be admitted; the prompt is the only observable,
    // so it is counted from the injected block rather than from internals.
    const admitted = context.filter((turn) => (captured[0] ?? '').includes(turn)).length;
    expect(admitted).toBeLessThanOrEqual(6);
    expect(admitted).toBeGreaterThan(0);
  });
});

/**
 * The reranking stage's reachability (roadmap measure B1).
 *
 * These tests exist because "implemented but never constructed" is the specific
 * defect the code-vs-docs audit found in the cognitive layer: a module with zero
 * call sites is indistinguishable from a module that does not exist. So the
 * assertions here are about the pipeline, not about the reranker in isolation
 * (which `cortex-core/src/__tests__/rerank.test.ts` already covers exhaustively).
 *
 * The observable is the prompt: it is the only thing the retrieval ordering
 * affects, and asserting on it tests the real path rather than an internal.
 */
describe('reranking stage reachability', () => {
  /**
   * Extract only the injected context from a built prompt.
   *
   * Asserting against the whole prompt is a trap this suite fell into first: the
   * prompt embeds the question verbatim, so a check like
   * `expect(prompt).toContain('Momo')` passes whether or not Momo was ever
   * retrieved. Every retrieval-ordering assertion here therefore reads the
   * context block, which is the only part retrieval controls.
   */
  function injectedContext(prompt: string): string {
    const match = /Context \(a JSON array of turns[^\n]*\):\n(.*)\n\nQuestion:/.exec(prompt);
    return match?.[1] ?? '';
  }

  /** Three clearly separated sessions, so cosine ordering is unambiguous. */
  const context = [
    'I adopted a cat named Momo in March.',
    'My sister is a veterinarian in Osaka.',
    'I bought a bicycle for commuting last week.',
  ];
  const sessions = [[context[0]!], [context[1]!], [context[2]!]];

  function capturingLlm(captured: string[]): LLM {
    return {
      complete: async (prompt) => {
        captured.push(prompt);
        return 'Momo';
      },
      completeStructured: async <T>() => ({}) as T,
    };
  }

  /** Embedding where session 1 matches the question best, then 2, then 3. */
  function rankedEmbedding(): EmbeddingModel {
    const table: Record<string, number[]> = {
      'The cat Momo': [1, 0, 0],
      'I adopted a cat named Momo in March.': [0.9, 0.1, 0],
      'My sister is a veterinarian in Osaka.': [0.1, 1, 0],
      'I bought a bicycle for commuting last week.': [0, 0.1, 1],
    };
    return {
      dimension: () => 3,
      embed: async (texts) =>
        texts.map((text) => {
          const base = table[text] ?? [0, 0, 0.5];
          const norm = Math.hypot(...base) || 1;
          return new Float64Array(base.map((value) => value / norm));
        }),
    };
  }

  it('does not construct or call a reranker when none is configured', async () => {
    const captured: string[] = [];
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: rankedEmbedding(),
      llm: capturingLlm(captured),
      enableQueryExpansion: false,
      turnRecallSessions: 0,
      topK: 3,
      contextRadius: 0,
    });

    await system.answer('The cat Momo', context, sessions);

    // Default path is unchanged: with no reranker the prompt still contains the
    // evidence, and nothing threw while walking the new code path.
    expect(injectedContext(captured[0]!)).toContain('Momo');
  });

  it('calls the configured reranker exactly once per retrieval', async () => {
    const captured: string[] = [];
    const questions: string[] = [];
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: rankedEmbedding(),
      llm: capturingLlm(captured),
      enableQueryExpansion: false,
      turnRecallSessions: 0,
      topK: 3,
      contextRadius: 0,
      reranker: async (pairs) => {
        for (const pair of pairs) {
          questions.push(pair.question);
        }
        return pairs.map(() => 0);
      },
    });

    await system.answer('The cat Momo', context, sessions);

    // The reranker was reached on the real path, and it received the question.
    expect(questions.length).toBeGreaterThan(0);
    expect(questions[0]).toBe('The cat Momo');
  });

  it('promotes a session the embedding ranked below the cut, given a wide pool', async () => {
    const captured: string[] = [];
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: rankedEmbedding(),
      llm: capturingLlm(captured),
      enableQueryExpansion: false,
      turnRecallSessions: 0,
      topK: 1,
      contextRadius: 0,
      // Without a wide pool the reranker only sees the bi-encoder's top-1 and
      // this assertion is impossible: `retrieveTopKByQueries` truncates
      // internally, so the bicycle turn would never reach the scorer. The pool
      // width is what makes reranking able to change the outcome at all.
      rerankCandidatePool: 3,
      // Inverts the embedding ranking: the bicycle turn, which cosine ranked
      // last, must become the admitted hit.
      reranker: async (pairs) => pairs.map((pair) => (pair.text.includes('bicycle') ? 1 : 0)),
    });

    await system.answer('The cat Momo', context, sessions);

    // Assert on the injected context, not the whole prompt: the prompt also
    // contains the question itself, so a substring check against the full text
    // would match the question's own words regardless of what was retrieved.
    expect(injectedContext(captured[0]!)).toContain('bicycle');
    expect(injectedContext(captured[0]!)).not.toContain('Momo');
  });

  it('cannot promote beyond the pool when the pool is left at topK', async () => {
    // Pins the limitation the wide-pool option exists to remove. This is a
    // deliberate assertion on a real constraint, not a bug: with the default
    // pool the reranker can only permute the bi-encoder's survivors.
    const captured: string[] = [];
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: rankedEmbedding(),
      llm: capturingLlm(captured),
      enableQueryExpansion: false,
      turnRecallSessions: 0,
      topK: 1,
      contextRadius: 0,
      reranker: async (pairs) => pairs.map((pair) => (pair.text.includes('bicycle') ? 1 : 0)),
    });

    await system.answer('The cat Momo', context, sessions);

    expect(injectedContext(captured[0]!)).toContain('Momo');
    expect(injectedContext(captured[0]!)).not.toContain('bicycle');
  });

  it('honours rerankProtectedHead by leaving the top hit in place', async () => {
    const captured: string[] = [];
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: rankedEmbedding(),
      llm: capturingLlm(captured),
      enableQueryExpansion: false,
      turnRecallSessions: 0,
      topK: 3,
      contextRadius: 0,
      rerankProtectedHead: 1,
      // Same inverting scorer as above, but now the first hit is pinned.
      reranker: async (pairs) => pairs.map((pair) => (pair.text.includes('bicycle') ? 1 : 0)),
    });

    await system.answer('The cat Momo', context, sessions);

    // The cosine winner survives the protected head, so the abstention-facing
    // evidence cannot be displaced by the reranker.
    expect(injectedContext(captured[0]!)).toContain('Momo');
  });

  it('degrades to the unreranked ordering when the reranker throws', async () => {
    const captured: string[] = [];
    const system = new NaturalLanguageMemorySystem('s', {
      embedding: rankedEmbedding(),
      llm: capturingLlm(captured),
      enableQueryExpansion: false,
      turnRecallSessions: 0,
      topK: 1,
      contextRadius: 0,
      reranker: async () => {
        throw new Error('provider down');
      },
    });

    // A failed reranker must not fail the run: the pipeline falls back to the
    // bi-encoder ordering, so the cosine winner is still the admitted evidence.
    await system.answer('The cat Momo', context, sessions);

    expect(injectedContext(captured[0]!)).toContain('Momo');
  });
});
