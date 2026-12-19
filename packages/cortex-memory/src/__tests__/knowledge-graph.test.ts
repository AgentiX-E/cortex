/**
 * The knowledge graph channel: one stored sentence read as typed facts and licensed links.
 *
 * ## What this suite pins
 *
 * Every reading the producer makes is a table over the sentence's own words, so each table entry is
 * driven through its sentence: type cues and their fallback, polarity, temporality into modality, the
 * per-token orientation of a connective (both orders of `because`/`so`, `after`, `if`), the
 * leading-connective comma split, the phrasal cues that must not split, and the second connective
 * that stays folded inside its clause. `knowledgeGraphOf` is driven against values that are not rows,
 * rows with no sentence, a blank sentence and a duplicate id; the session test reads a real SQLite
 * boundary from `say()` through `forget()`.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { ERASURE_TOKEN } from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';
import { DisclosureSession } from '../disclosure/session.js';
import { knowledgeGraphOf } from '../knowledge-graph.js';

/** The unit one statement reads as, or `null` when the strict gate refused it. */
function unitOf(statement: {
  id: string;
  text: string;
  at?: number;
}): ReturnType<typeof knowledgeGraphOf>['units'][number] | null {
  const row =
    statement.at === undefined
      ? { id: statement.id, text: statement.text }
      : { id: statement.id, text: statement.text, admittedAt: statement.at };
  return knowledgeGraphOf([row]).units[0] ?? null;
}

const START = 1_700_000_000_000;

function slice(text: string, span: { start: number; end: number }): string {
  return text.slice(span.start, span.end);
}

describe('knowledgeUnitOf: one sentence, one typed fact', () => {
  it('reads a sentence with no connective as one fact, with its span computed and its ledger derived', () => {
    const text = 'I prefer green tea in the morning.';
    const unit = unitOf({ id: 's1', text });
    expect(unit).not.toBeNull();
    if (unit === null) return;
    expect(unit.frame).toEqual({ id: 'kg:s1', text });
    expect(unit.edges).toEqual([]);
    expect(unit.unresolved).toEqual([]);
    expect(unit.facts).toHaveLength(1);
    const [fact] = unit.facts;
    expect(fact).toMatchObject({
      id: 's1:a',
      frameId: 'kg:s1',
      text,
      type: 'preference',
      polarity: 'positive',
      modality: 'actual',
      futurity: 'present',
      certainty: 'factual',
      references: [],
    });
    // `locate` anchors on words of three or more characters, so the pronoun is outside the envelope.
    expect(slice(text, fact!.sourceSpan)).toBe('prefer green tea in the morning');
    expect(fact!.assumptions?.map((entry) => entry.kind)).toEqual(['persistence']);
  });

  it('carries the admission instant onto the frame and opens a time-anchor rather than dating the claim', () => {
    const unit = unitOf({ id: 's2', text: 'I live in Lisbon.', at: START });
    expect(unit?.frame.at).toBe(START);
    const [fact] = unit!.facts;
    expect(fact!.at).toBeUndefined();
    expect(fact!.assumptions).toEqual([
      {
        kind: 'persistence',
        origin: 'no-bounded-interval',
        value: 'true',
        status: 'open',
        support: 0,
        contradict: 0,
        openedAt: START,
      },
      {
        kind: 'time-anchor',
        origin: 'ingestion-time',
        value: String(START),
        status: 'open',
        support: 0,
        contradict: 0,
        openedAt: START,
      },
    ]);
  });

  it('refuses a blank sentence through the unit gate rather than returning an empty fact', () => {
    expect(unitOf({ id: 's3', text: '   ' })).toBeNull();
    expect(unitOf({ id: 's4', text: '' })).toBeNull();
  });

  it('reads future and past temporality into type and modality', () => {
    const future = unitOf({ id: 's5', text: 'I will call the dentist tomorrow.' })!.facts[0]!;
    expect(future).toMatchObject({
      type: 'goal',
      futurity: 'future',
      certainty: 'factual',
      modality: 'planned',
      polarity: 'positive',
    });

    const past = unitOf({ id: 's6', text: 'I visited Paris last year.' })!.facts[0]!;
    expect(past).toMatchObject({
      type: 'event',
      futurity: 'past',
      certainty: 'factual',
      modality: 'actual',
    });
  });

  it('reads decision, preference and constraint cues ahead of temporality, and negation as a count', () => {
    expect(unitOf({ id: 's7', text: 'I decided to take the train.' })!.facts[0]!.type).toBe(
      'decision',
    );
    expect(
      unitOf({ id: 's8', text: 'I must renew my passport before Friday.' })!.facts[0]!.type,
    ).toBe('constraint');
    const negated = unitOf({ id: 's9', text: 'I do not like coffee.' })!.facts[0]!;
    expect(negated.type).toBe('preference');
    expect(negated.polarity).toBe('negated');
    expect(unitOf({ id: 's10', text: "I don't drink coffee." })!.facts[0]!.polarity).toBe(
      'negated',
    );
    expect(unitOf({ id: 's11', text: 'I like tea.' })!.facts[0]!.polarity).toBe('positive');
  });
});

describe('knowledgeUnitOf: a connective joins two facts and one licensed edge', () => {
  it('reads because as the introduced cause and so as the introduced effect', () => {
    const because = 'I was tired because I was late.';
    const unit = unitOf({ id: 'c1', text: because })!;
    expect(unit.facts.map((fact) => fact.text)).toEqual(['I was tired', 'I was late.']);
    expect(unit.edges).toHaveLength(1);
    expect(unit.edges[0]).toMatchObject({
      id: 'causes:c1:b>c1:a',
      from: 'c1:b',
      to: 'c1:a',
      type: 'causes',
      origin: 'extracted',
      marker: 'because',
    });
    expect(slice(because, unit.edges[0]!.evidenceSpan!)).toBe('was tired because I was late');
    expect(unit.facts.every((fact) => fact.type === 'event')).toBe(true);

    const so = unitOf({ id: 'c2', text: 'The road was closed so we took the ferry.' })!;
    expect(so.facts.map((fact) => fact.text)).toEqual([
      'The road was closed',
      'we took the ferry.',
    ]);
    expect(so.edges[0]).toMatchObject({
      id: 'causes:c2:a>c2:b',
      from: 'c2:a',
      to: 'c2:b',
      type: 'causes',
      marker: 'so',
    });
  });

  it('reads so that as enables, keeping reading order, and reads the modal it introduces', () => {
    const unit = unitOf({
      id: 'c3',
      text: 'I left early so that I could catch the train.',
    })!;
    expect(unit.facts.map((fact) => fact.text)).toEqual([
      'I left early',
      'I could catch the train.',
    ]);
    expect(unit.edges[0]).toMatchObject({
      id: 'enables:c3:a>c3:b',
      type: 'enables',
      marker: 'so that',
    });
    expect(unit.facts[1]).toMatchObject({ certainty: 'possible', modality: 'hypothetical' });
  });

  it('reads before and while as ordering and overlap', () => {
    const before = unitOf({
      id: 'c4',
      text: 'I lived in Paris before I moved to Rome.',
    })!;
    expect(before.facts.map((fact) => fact.text)).toEqual(['I lived in Paris', 'I moved to Rome.']);
    expect(before.edges[0]).toMatchObject({
      type: 'before',
      from: 'c4:a',
      to: 'c4:b',
      marker: 'before',
    });

    const during = unitOf({
      id: 'c5',
      text: 'I listen to podcasts while I cook dinner.',
    })!;
    expect(during.edges[0]).toMatchObject({
      id: 'during:c5:a>c5:b',
      type: 'during',
      from: 'c5:a',
      to: 'c5:b',
      marker: 'while',
    });
  });

  it('reads a leading after as the other clause being the later one', () => {
    const unit = unitOf({
      id: 'c6',
      text: 'After I finished the report yesterday, I left the office last night.',
    })!;
    expect(unit.facts.map((fact) => fact.text)).toEqual([
      'I finished the report yesterday',
      'I left the office last night.',
    ]);
    expect(unit.facts.map((fact) => fact.type)).toEqual(['event', 'event']);
    expect(unit.edges).toHaveLength(1);
    expect(unit.edges[0]).toMatchObject({
      id: 'after:c6:b>c6:a',
      from: 'c6:b',
      to: 'c6:a',
      type: 'after',
      marker: 'after',
    });
  });

  it('reads a conditional either way round as the condition on the from end', () => {
    const leading = unitOf({
      id: 'c7',
      text: 'If it rains tomorrow, we will stay home.',
    })!;
    expect(leading.facts.map((fact) => fact.text)).toEqual([
      'it rains tomorrow',
      'we will stay home.',
    ]);
    expect(leading.edges[0]).toMatchObject({
      id: 'condition:c7:a>c7:b',
      from: 'c7:a',
      to: 'c7:b',
      type: 'condition',
      marker: 'if',
    });
    expect(leading.facts.map((fact) => fact.type)).toEqual(['goal', 'goal']);

    const inline = unitOf({
      id: 'c8',
      text: 'We will stay home if it rains tomorrow.',
    })!;
    expect(inline.facts.map((fact) => fact.text)).toEqual([
      'We will stay home',
      'it rains tomorrow.',
    ]);
    expect(inline.edges[0]).toMatchObject({
      id: 'condition:c8:b>c8:a',
      from: 'c8:b',
      to: 'c8:a',
      type: 'condition',
      marker: 'if',
    });
  });

  it('keeps a sentence whose marker is phrasal or leaves one short side as one fact', () => {
    for (const text of [
      'I used to live in Paris.',
      'Because I said so.',
      'If it rains, no.',
      'So, I left.',
    ]) {
      const unit = unitOf({ id: 'c9', text });
      expect(unit, text).not.toBeNull();
      expect(unit!.facts, text).toHaveLength(1);
      expect(unit!.facts[0]!.text, text).toBe(text);
      expect(unit!.edges, text).toEqual([]);
      expect(unit!.unresolved, text).toEqual([]);
    }
  });

  it('folds a second connective into its clause and licenses only the first', () => {
    const unit = unitOf({
      id: 'c10',
      text: 'I studied hard so I passed but my friend failed.',
    })!;
    expect(unit.facts.map((fact) => fact.text)).toEqual([
      'I studied hard',
      'I passed but my friend failed.',
    ]);
    expect(unit.edges.map((edge) => edge.marker)).toEqual(['so']);
    expect(unit.unresolved).toEqual([]);
  });

  it('reads negation per clause and contrast as contrast', () => {
    const unit = unitOf({
      id: 'c11',
      text: 'I like tea but I do not like coffee.',
    })!;
    expect(unit.facts.map((fact) => fact.polarity)).toEqual(['positive', 'negated']);
    expect(unit.facts.map((fact) => fact.type)).toEqual(['preference', 'preference']);
    expect(unit.edges[0]).toMatchObject({
      id: 'contrast:c11:a>c11:b',
      type: 'contrast',
      marker: 'but',
    });
  });
});

describe('knowledgeGraphOf: rows in, units and edges out', () => {
  it('reads rows, skips values that are not rows, drops a blank sentence and keeps one copy of a duplicate id', () => {
    const graph = knowledgeGraphOf([
      null,
      42,
      {},
      { id: 1, text: 'x' },
      { id: 'x', text: 7 },
      { id: 'blank', text: '   ' },
      { id: 's1', text: 'I prefer green tea.', admittedAt: START },
      { id: 's1', text: 'I prefer coffee.', admittedAt: START },
      { id: 's2', text: 'I was tired because I worked late.', admittedAt: START },
      { id: 's3', text: 'I hate waiting.', admittedAt: Number.NaN },
    ]);

    expect(graph.units.map((unit) => unit.frame.id)).toEqual(['kg:s1', 'kg:s2', 'kg:s3']);
    expect(graph.units[0]!.frame.text).toBe('I prefer green tea.');
    expect(graph.units[0]!.frame.at).toBe(START);
    expect(graph.units[2]!.frame.at).toBeUndefined();
    expect(graph.units[2]!.facts[0]!.assumptions?.map((entry) => entry.kind)).toEqual([
      'persistence',
    ]);
    expect(graph.edges.map((edge) => edge.id)).toEqual(['causes:s2:b>s2:a']);
  });

  it('returns no units for an empty store', () => {
    expect(knowledgeGraphOf([])).toEqual({ units: [], edges: [] });
  });
});

const open: { storage: SqliteStorage; dir: string }[] = [];

function tempStores(): { private: SqliteStorage; shared: SqliteStorage; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-knowledge-graph-'));
  const priv = new SqliteStorage({ filename: join(dir, 'private.db') });
  const shrd = new SqliteStorage({ filename: join(dir, 'shared.db') });
  open.push({ storage: priv, dir }, { storage: shrd, dir });
  return { private: priv, shared: shrd, dir };
}

afterEach(async () => {
  for (const entry of open.splice(0)) {
    await entry.storage.close().catch(() => undefined);
    rmSync(entry.dir, { recursive: true, force: true });
  }
});

describe('the session knowledge surface', () => {
  it("reads the boundary's stored sentences as units and edges, once per record", async () => {
    const stores = tempStores();
    const disclosure = new DisclosureSession({
      private: stores.private,
      shared: stores.shared,
      now: () => START,
      owner: 'alice',
    });
    await disclosure.say('I moved to Berlin in March because now I work at Acme.', { id: 'k1' });
    await disclosure.say('We decided the roadmap moves to Q3 at the review.', { id: 'k2' });

    const graph = await disclosure.knowledge();
    expect(graph.units.map((unit) => unit.frame.id)).toEqual(['kg:k1', 'kg:k2']);
    expect(graph.units.every((unit) => unit.frame.at === START)).toBe(true);
    expect(graph.units[0]!.facts.map((fact) => fact.text)).toEqual([
      'I moved to Berlin in March',
      'now I work at Acme.',
    ]);
    expect(graph.edges.map((edge) => edge.id)).toEqual(['causes:k1:b>k1:a']);
    expect(graph.units[1]!.facts[0]!.type).toBe('decision');
    expect(graph.units[1]!.edges).toEqual([]);

    // A confirmation moves the same record to the shared store; the id still appears once, and the
    // link it carries is still read off its sentence.
    await disclosure.accept('k1');
    const promoted = await disclosure.knowledge();
    expect(promoted.units.map((unit) => unit.frame.id).sort()).toEqual(['kg:k1', 'kg:k2']);
    expect(promoted.edges.map((edge) => edge.id)).toEqual(['causes:k1:b>k1:a']);
  });

  it('drops an erased id from the graph, because an erased row is not a record', async () => {
    const stores = tempStores();
    const disclosure = new DisclosureSession({
      private: stores.private,
      shared: stores.shared,
      now: () => START,
    });
    await disclosure.say('I moved to Berlin in March and now I work at Acme.', { id: 'k3' });
    expect((await disclosure.knowledge()).units).toHaveLength(1);

    await disclosure.accept('k3');
    await disclosure.forget('k3', { acknowledge: ERASURE_TOKEN, reason: 'user-request' });
    expect(await disclosure.knowledge()).toEqual({ units: [], edges: [] });
  });
});
