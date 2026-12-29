/**
 * RuleML readings: the block and formula projection over decoder chunks, every malformed label,
 * term, formula and index shape it refuses by name, and the end-to-end reading of a RuleML upload.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { readRuleml, rulemlOf } from '../index.js';
import type { RulemlReading } from '../index.js';

function chunk(labels?: Record<string, unknown>): NormalisedChunk {
  return {
    id: 'c',
    kind: 'symbol',
    span: { start: 0, end: 1 },
    text: 'x',
    ...(labels === undefined ? {} : { labels: labels as Record<string, string> }),
  };
}

function labelsOf(base: Record<string, unknown>): Record<string, unknown> {
  const labels: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return labels;
}

function atom(extra: Record<string, unknown> = {}) {
  return labelsOf({
    rulemlElement: 'formula',
    rulemlIndex: '1',
    rulemlKind: 'atom',
    rulemlPerformative: 'assert',
    rulemlFormula: JSON.stringify({ k: 'atom', rel: 'p', a: [] }),
    ...extra,
  });
}

function formulaChunk(formula: unknown, extra: Record<string, unknown> = {}): NormalisedChunk {
  const kind =
    typeof formula === 'object' && formula !== null && 'k' in formula
      ? (formula as { k?: string }).k
      : 'atom';
  return chunk(
    labelsOf({
      rulemlElement: 'formula',
      rulemlIndex: '1',
      rulemlKind: kind,
      rulemlPerformative: 'assert',
      rulemlFormula: JSON.stringify(formula),
      ...extra,
    }),
  );
}

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

const VAR = { t: 'v', n: 'x' };
const IND = { t: 'i', v: 'c' };
const DATA = { t: 'd', v: '42' };
const ATOM = { k: 'atom', rel: 'p', a: [VAR] };

describe('rulemlOf', () => {
  it('projects blocks and formulas in order with context labels and foreign chunks', () => {
    const projection = rulemlOf([
      chunk(),
      chunk({ rulemlElement: 'act', rulemlActIndex: '1' }),
      chunk({ rulemlElement: 'act' }),
      chunk({
        rulemlElement: 'performative',
        rulemlPerformative: 'assert',
        rulemlMapClosure: 'universal',
        rulemlActIndex: '1',
      }),
      chunk({ rulemlElement: 'performative', rulemlPerformative: 'query' }),
      formulaChunk(ATOM, {
        rulemlIndex: '1',
        rulemlVariables: 'x y',
        rulemlMapClosure: 'universal',
        rulemlActIndex: '1',
        rulemlName: 'rule-one',
      }),
      formulaChunk({ k: 'equal', l: VAR, r: IND }, { rulemlIndex: '2', rulemlKind: 'equal' }),
    ]);
    expect(projection).toEqual({
      otherChunks: 1,
      blocks: [
        { element: 'act', index: '1' },
        { element: 'act' },
        {
          element: 'performative',
          performative: 'assert',
          mapClosure: 'universal',
          actIndex: '1',
        },
        { element: 'performative', performative: 'query' },
      ],
      formulas: [
        {
          ordinal: 1,
          performative: 'assert',
          formula: { k: 'atom', rel: 'p', a: [{ t: 'v', n: 'x' }] },
          variables: ['x', 'y'],
          mapClosure: 'universal',
          actIndex: '1',
          name: 'rule-one',
        },
        {
          ordinal: 2,
          performative: 'assert',
          formula: { k: 'equal', l: VAR, r: IND },
          variables: [],
        },
      ],
    });
    expect(rulemlOf([])).toEqual({ blocks: [], formulas: [], otherChunks: 0 });
  });

  it('projects every term variant and formula constructor', () => {
    const terms = [
      { t: 'v', n: 'x' },
      { t: 'v', n: 'y', ty: 'urn:Person' },
      IND,
      { t: 'i', v: 'c', iri: 'urn:c' },
      DATA,
      { t: 'd', v: '', d: 'xs:int' },
      { t: 'k', v: 's' },
      { t: 'r', k: 'repo', x: { t: 'v', n: 'r' } },
      { t: 'r', k: 'resl', x: { t: 'v', n: 'r' } },
      { t: 'e', f: 'when', a: [] },
      { t: 'e', f: 'add', a: [VAR], s: [{ r: { t: 'i', v: 'a' }, v: DATA }] },
    ];
    const formulas = [
      { k: 'atom', rel: '', a: [VAR] },
      { k: 'atom', rel: '', iri: 'urn:p', a: [] },
      { k: 'atom', rel: 'p', a: terms },
      { k: 'and', a: [] },
      { k: 'and', a: [{ k: 'or', a: [{ k: 'atom', rel: 'p', a: [] }] }] },
      { k: 'implies', if: ATOM, then: { k: 'atom', rel: 'q', a: [] } },
      { k: 'equivalent', a: [ATOM, { k: 'atom', rel: 'q', a: [] }] },
      { k: 'forall', v: [{ n: 'x' }, { n: 'y', ty: 'urn:Person' }], f: ATOM },
      { k: 'exists', v: [{ n: 'z' }], f: ATOM },
      { k: 'neg', f: ATOM },
      { k: 'naf', f: ATOM },
      { k: 'equal', l: VAR, r: { t: 'e', f: 'f', a: [] } },
    ];
    formulas.forEach((formula, index) => {
      const reading = rulemlOf([formulaChunk(formula, { rulemlIndex: String(index + 1) })]);
      expect(reading.formulas[0]?.ordinal).toBe(index + 1);
    });
    const projection = rulemlOf([formulaChunk(formulas[2], { rulemlIndex: '1' })]);
    expect(projection.formulas[0]?.formula).toEqual({
      k: 'atom',
      rel: 'p',
      a: [
        { t: 'v', n: 'x' },
        { t: 'v', n: 'y', ty: 'urn:Person' },
        IND,
        { t: 'i', v: 'c', iri: 'urn:c' },
        DATA,
        { t: 'd', v: '', d: 'xs:int' },
        { t: 'k', v: 's' },
        { t: 'r', k: 'repo', x: { t: 'v', n: 'r' } },
        { t: 'r', k: 'resl', x: { t: 'v', n: 'r' } },
        { t: 'e', f: 'when', a: [] },
        {
          t: 'e',
          f: 'add',
          a: [{ t: 'v', n: 'x' }],
          s: [{ r: { t: 'i', v: 'a' }, v: { t: 'd', v: '42' } }],
        },
      ],
    });
  });

  it('refuses unknown elements and malformed label, context and shape fields', () => {
    expect(errorOf(() => rulemlOf([chunk({ rulemlElement: 'nope' })]))).toBe(
      'rulemlOf received unknown rulemlElement "nope"',
    );
    expect(errorOf(() => rulemlOf([chunk({ rulemlElement: 7 })]))).toBe(
      'rulemlOf received unknown rulemlElement "7"',
    );
    expect(errorOf(() => rulemlOf([chunk({ rulemlElement: 'act', rulemlActIndex: ' ' })]))).toBe(
      'rulemlOf received a malformed rulemlActIndex',
    );
    expect(
      errorOf(() =>
        rulemlOf([
          chunk({
            rulemlElement: 'performative',
            rulemlPerformative: 'assert',
            rulemlMapClosure: ' ',
          }),
        ]),
      ),
    ).toBe('rulemlOf received a malformed rulemlMapClosure');
    expect(
      errorOf(() =>
        rulemlOf([chunk({ rulemlElement: 'performative', rulemlPerformative: 'nope' })]),
      ),
    ).toBe('rulemlOf received a construct with an unknown rulemlPerformative');
    expect(errorOf(() => rulemlOf([chunk({ rulemlElement: 'performative' })]))).toBe(
      'rulemlOf received a construct with an unknown rulemlPerformative',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlIndex: '0' }))]))).toBe(
      'rulemlOf received a formula with an invalid rulemlIndex',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlIndex: '01' }))]))).toBe(
      'rulemlOf received a formula with an invalid rulemlIndex',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlIndex: undefined }))]))).toBe(
      'rulemlOf received a formula with an invalid rulemlIndex',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlKind: 'nope' }))]))).toBe(
      'rulemlOf received a formula with an unknown rulemlKind',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlKind: undefined }))]))).toBe(
      'rulemlOf received a formula with an unknown rulemlKind',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlKind: 'equal' }))]))).toBe(
      'rulemlOf received a rulemlKind that disagrees with rulemlFormula',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlVariables: '' }))]))).toBe(
      'rulemlOf received a blank rulemlVariables label',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlVariables: '  x   x ' }))]))).toBe(
      'rulemlOf received a duplicate variable name "x"',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlMapClosure: ' ' }))]))).toBe(
      'rulemlOf received a malformed rulemlMapClosure',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlActIndex: ' ' }))]))).toBe(
      'rulemlOf received a malformed rulemlActIndex',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlName: ' ' }))]))).toBe(
      'rulemlOf received a malformed rulemlName',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlPerformative: 'nope' }))]))).toBe(
      'rulemlOf received a construct with an unknown rulemlPerformative',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlPerformative: undefined }))]))).toBe(
      'rulemlOf received a construct with an unknown rulemlPerformative',
    );
    expect(() => rulemlOf([chunk(atom({})), chunk(atom({}))])).toThrowError(
      'rulemlOf received duplicate formula index "1"',
    );
  });

  it('refuses malformed formula JSON and formula records', () => {
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlFormula: undefined }))]))).toBe(
      'rulemlOf needs every construct to carry a non-blank rulemlFormula',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlFormula: ' ' }))]))).toBe(
      'rulemlOf needs every construct to carry a non-blank rulemlFormula',
    );
    expect(errorOf(() => rulemlOf([chunk(atom({ rulemlFormula: '{' }))]))).toBe(
      'rulemlOf received a malformed rulemlFormula',
    );
    for (const value of [null, 5, 'x', []]) {
      expect(errorOf(() => rulemlOf([chunk(atom({ rulemlFormula: JSON.stringify(value) }))]))).toBe(
        'rulemlOf received a malformed formula',
      );
    }
    expect(
      errorOf(() => rulemlOf([chunk(atom({ rulemlFormula: JSON.stringify([{ k: 5 }]) }))])),
    ).toBe('rulemlOf received a malformed formula');
    expect(
      errorOf(() => rulemlOf([chunk(atom({ rulemlFormula: JSON.stringify({ k: 5 }) }))])),
    ).toBe('rulemlOf received a malformed formula');
    expect(
      errorOf(() => rulemlOf([chunk(atom({ rulemlFormula: JSON.stringify({ k: 'nope' }) }))])),
    ).toBe('rulemlOf received an unknown formula constructor "nope"');
    expect(
      errorOf(() => rulemlOf([formulaChunk({ k: 'atom', rel: 5, a: [] }, { rulemlKind: 'atom' })])),
    ).toBe('rulemlOf received a malformed formula');
    expect(
      errorOf(() =>
        rulemlOf([formulaChunk({ k: 'atom', rel: 'p', a: [], s: [] }, { rulemlKind: 'atom' })]),
      ),
    ).toBe('rulemlOf received an empty slot list');
    expect(
      errorOf(() =>
        rulemlOf([formulaChunk({ k: 'atom', rel: 'p', a: 'x' }, { rulemlKind: 'atom' })]),
      ),
    ).toBe('rulemlOf received a malformed terms');
    expect(
      errorOf(() => rulemlOf([formulaChunk({ k: 'and', a: 'x' }, { rulemlKind: 'and' })])),
    ).toBe('rulemlOf received a malformed formula');
    expect(
      errorOf(() =>
        rulemlOf([formulaChunk({ k: 'equivalent', a: [ATOM] }, { rulemlKind: 'equivalent' })]),
      ),
    ).toBe('rulemlOf received an equivalence with fewer than two formulas');
    expect(
      errorOf(() =>
        rulemlOf([formulaChunk({ k: 'forall', v: [], f: ATOM }, { rulemlKind: 'forall' })]),
      ),
    ).toBe('rulemlOf received a quantifier with no bindings');
    expect(
      errorOf(() =>
        rulemlOf([formulaChunk({ k: 'exists', v: 'x', f: ATOM }, { rulemlKind: 'exists' })]),
      ),
    ).toBe('rulemlOf received a malformed bindings');
    expect(
      errorOf(() =>
        rulemlOf([formulaChunk({ k: 'equal', l: VAR, r: 5 }, { rulemlKind: 'equal' })]),
      ),
    ).toBe('rulemlOf received a malformed term');
  });

  it('refuses malformed term variants and slots', () => {
    const badTerm = (term: unknown): string =>
      errorOf(() =>
        rulemlOf([formulaChunk({ k: 'atom', rel: 'p', a: [term] }, { rulemlKind: 'atom' })]),
      );
    expect(badTerm(5)).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 5 })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'nope' })).toBe('rulemlOf received an unknown term kind "nope"');
    expect(badTerm({ t: 'v' })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'v', n: 'x', extra: 'y' })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'v', n: ' ' })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'v', n: 5 })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'v', n: 'x', ty: ' ' })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'i', v: ' ' })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'i', v: 5 })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'i', v: 'c', iri: ' ' })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'i' })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'd', v: 5 })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'd' })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'd', v: '1', d: ' ' })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'k', v: ' ' })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'k', v: 's', extra: 1 })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'r', k: 'nope', x: { t: 'v', n: 'x' } })).toBe(
      'rulemlOf received an unknown rest variable kind',
    );
    expect(badTerm({ t: 'r', k: 'repo', x: { t: 'i', v: 'c' } })).toBe(
      'rulemlOf received a rest variable without a variable term',
    );
    expect(badTerm({ t: 'r', k: 'repo', x: 5 })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'r', k: 'repo' })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'e', f: ' ', a: [] })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'e', f: 'f', a: 'x' })).toBe('rulemlOf received a malformed term');
    expect(badTerm({ t: 'e', f: 'f', a: [], s: [5] })).toBe('rulemlOf received a malformed slot');
    expect(badTerm({ t: 'e', f: 'f', a: [], s: [{ r: VAR }] })).toBe(
      'rulemlOf received a malformed slot',
    );
    expect(badTerm({ t: 'e', f: 'f', a: [], s: [{ r: VAR, v: IND, x: 1 }] })).toBe(
      'rulemlOf received a malformed slot',
    );
    expect(badTerm({ t: 'e', f: 'f', a: [], s: [] })).toBe('rulemlOf received an empty slot list');
    expect(badTerm({ t: 'e', f: 'f', a: [5] })).toBe('rulemlOf received a malformed term');
  });

  it('refuses malformed bindings and term lists', () => {
    const badBinding = (binding: unknown): string =>
      errorOf(() =>
        rulemlOf([formulaChunk({ k: 'forall', v: [binding], f: ATOM }, { rulemlKind: 'forall' })]),
      );
    expect(badBinding(5)).toBe('rulemlOf received a malformed binding');
    expect(badBinding({})).toBe('rulemlOf received a malformed binding');
    expect(badBinding({ n: ' ' })).toBe('rulemlOf received a malformed binding');
    expect(badBinding({ n: 5 })).toBe('rulemlOf received a malformed binding');
    expect(badBinding({ n: 'x', ty: ' ' })).toBe('rulemlOf received a malformed binding');
    expect(badBinding({ n: 'x', extra: 1 })).toBe('rulemlOf received a malformed binding');
  });
});

const DOC =
  `<RuleML xmlns="${'http://ruleml.org/spec'}">` +
  '<Assert mapClosure="universal">' +
  '<Implies><if><Atom><op><Rel>parent</Rel></op><Var>x</Var><Ind>alice</Ind></Atom></if>' +
  '<then><Atom><op><Rel>ancestor</Rel></op><Var>x</Var><Ind>alice</Ind></Atom></then>' +
  '</Implies></Assert>' +
  '<Query><Atom><op><Rel>ancestor</Rel></op><Ind>alice</Ind><Ind>bob</Ind></Atom></Query>' +
  '</RuleML>';

describe('readRuleml', () => {
  it('reads a RuleML upload into typed blocks and formulas', async () => {
    const reading = await readRuleml('rules.ruleml', new TextEncoder().encode(DOC));
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect(reading.fileName).toBe('rules.ruleml');
      expect(reading.formatId).toBe('ruleml');
      expect(reading.otherChunks).toBe(0);
      expect(reading.blocks).toEqual([
        { element: 'performative', performative: 'assert', mapClosure: 'universal' },
        { element: 'performative', performative: 'query' },
      ]);
      expect(reading.formulas).toHaveLength(2);
      expect(reading.formulas[0]).toMatchObject({
        ordinal: 1,
        performative: 'assert',
        variables: ['x'],
      });
      expect(reading.formulas[0]?.formula.k).toBe('implies');
      expect(reading.formulas[1]).toMatchObject({ ordinal: 2, performative: 'query' });
      expect(reading.refusals).toEqual([]);
    }
  });

  it('keeps a decoder refusal and reports the failed upload', async () => {
    const reading: RulemlReading = await readRuleml(
      'bad.ruleml',
      new TextEncoder().encode('<RuleML'),
    );
    expect(reading.ok).toBe(false);
    if (!reading.ok) {
      expect(reading.fileName).toBe('bad.ruleml');
      expect(reading.refusals).toHaveLength(1);
      expect(reading.refusals[0]?.reason).toBe('decode-failed');
      expect(reading.refusals[0]?.detail.startsWith('ruleml: ')).toBe(true);
    }
  });

  it('accepts a non-RuleML upload as an empty projection with foreign chunks', async () => {
    const reading = await readRuleml('note.md', new TextEncoder().encode('# Notes\n\nwords\n'));
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect(reading.formatId).toBe('markdown');
      expect(reading.formulas).toEqual([]);
      expect(reading.blocks).toEqual([]);
      expect(reading.otherChunks).toBeGreaterThan(0);
    }
  });
});
