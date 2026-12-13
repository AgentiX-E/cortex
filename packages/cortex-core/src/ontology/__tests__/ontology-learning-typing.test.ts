/**
 * Typing: a declared space, declared cues, and a refusal for every way an assignment can fail.
 *
 * The space below is deliberately realistic enough to collide: `genease` begins with `gene-` and ends
 * in `-ase`, so two declared types support it at the same score. That collision is the case the tie
 * rule exists for, and it is in the fixture rather than described in a comment.
 */

import { describe, expect, it } from 'vitest';

import {
  TYPE_REFUSALS,
  TYPE_REFUSAL_MEANING,
  assignTypes,
  declareTypeSpace,
  type TypeSpace,
} from '../learning/typing.js';

const TYPES = [
  { id: 'Enzyme', label: 'enzyme', cues: [{ kind: 'suffix', text: 'ase' }] },
  {
    id: 'Protein',
    label: 'protein',
    cues: [
      { kind: 'head', text: 'protein' },
      { kind: 'suffix', text: 'in', weight: 0.5 },
    ],
  },
  {
    id: 'Disease',
    label: 'disease',
    cues: [
      { kind: 'suffix', text: 'itis' },
      { kind: 'contains', text: 'syndrome' },
    ],
  },
  {
    id: 'Gene',
    label: 'gene',
    cues: [
      { kind: 'prefix', text: 'gene' },
      { kind: 'equals', text: 'brca1' },
    ],
  },
];

function declared(input: unknown = TYPES): TypeSpace {
  const reading = declareTypeSpace(input);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.space;
}

function batch(terms: unknown, space: TypeSpace = declared()) {
  const reading = assignTypes(space, terms);
  if (!reading.ok) throw new Error(reading.detail);
  return reading.report;
}

describe('declaring the type space', () => {
  it('refuses a value that is not a list, and names the root', () => {
    const reading = declareTypeSpace({ id: 'Gene' });
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.problems[0]?.problem).toBe('not-a-list');
    expect(reading.problems[0]?.path).toBe('$');
  });

  it('refuses an entry that is not a record, and keeps reading the rest', () => {
    const reading = declareTypeSpace(['Gene', { id: 'Gene', label: 'gene', cues: [] }]);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.problems.map((problem) => problem.problem)).toEqual(['not-a-record']);
  });

  it('refuses an empty identifier, a duplicate one, and an empty label', () => {
    const emptyId = declareTypeSpace([{ id: ' ', label: 'x', cues: [] }]);
    expect(emptyId.ok).toBe(false);
    if (!emptyId.ok) expect(emptyId.problems[0]?.problem).toBe('empty-id');
    const duplicate = declareTypeSpace([...TYPES, TYPES[0]]);
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.problems[0]?.problem).toBe('duplicate-id');
    const emptyLabel = declareTypeSpace([{ id: 'Gene', label: '', cues: [] }]);
    expect(emptyLabel.ok).toBe(false);
    if (!emptyLabel.ok) expect(emptyLabel.problems[0]?.problem).toBe('empty-label');
  });

  it('refuses cues that are not a list, and a cue that is not a record', () => {
    const notList = declareTypeSpace([{ id: 'Gene', label: 'gene', cues: 'ase' }]);
    expect(notList.ok).toBe(false);
    if (!notList.ok) expect(notList.problems[0]?.problem).toBe('not-a-list');
    const notRecord = declareTypeSpace([{ id: 'Gene', label: 'gene', cues: ['ase'] }]);
    expect(notRecord.ok).toBe(false);
    if (!notRecord.ok) expect(notRecord.problems[0]?.problem).toBe('not-a-record');
  });

  it('refuses an unknown cue kind, a blank cue and a weight that is not a number', () => {
    const kinds = declareTypeSpace([
      { id: 'Gene', label: 'gene', cues: [{ kind: 'rhymes-with', text: 'ase' }] },
    ]);
    expect(kinds.ok).toBe(false);
    if (!kinds.ok) {
      expect(kinds.problems[0]?.problem).toBe('unknown-kind');
      expect(kinds.problems[0]?.detail).toContain('suffix');
    }
    const blank = declareTypeSpace([
      { id: 'Gene', label: 'gene', cues: [{ kind: 'suffix', text: ' ' }] },
    ]);
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.problems[0]?.problem).toBe('empty-cue');
    const weight = declareTypeSpace([
      { id: 'Gene', label: 'gene', cues: [{ kind: 'suffix', text: 'ase', weight: '2' }] },
    ]);
    expect(weight.ok).toBe(false);
    if (!weight.ok) expect(weight.problems[0]?.problem).toBe('invalid-weight');
  });

  it('digests the space independently of declaration order', () => {
    expect(declared().fingerprint).toBe(declared([...TYPES].reverse()).fingerprint);
    expect(declared().types.map((one) => one.id)).toEqual(['Disease', 'Enzyme', 'Gene', 'Protein']);
  });

  it('normalises a cue the way it normalises a key', () => {
    const space = declared([
      { id: 'Gene', label: 'gene', cues: [{ kind: 'equals', text: '  BRCA1 ' }] },
    ]);
    expect(space.types[0]?.cues[0]?.text).toBe('brca1');
  });

  it('accepts an empty space, which types nothing and says so', () => {
    const space = declared([]);
    const report = batch([{ key: 'kinase' }], space);
    expect(report.typed).toHaveLength(0);
    expect(report.held[0]?.reason).toBe('no-cue');
  });
});

describe('assigning a type from the cues', () => {
  it('matches a suffix, a prefix, a contained word, a head word and an exact key', () => {
    const report = batch([
      { key: 'kinase' },
      { key: 'gene x' },
      { key: 'metabolic syndrome' },
      { key: 'tau protein' },
      { key: 'brca1' },
    ]);
    const types = report.typed.map((one) => [one.key, one.type]);
    expect(types).toEqual([
      ['kinase', 'Enzyme'],
      ['gene x', 'Gene'],
      ['metabolic syndrome', 'Disease'],
      ['tau protein', 'Protein'],
      ['brca1', 'Gene'],
    ]);
    expect(report.typed.every((one) => one.via === 'cues')).toBe(true);
    expect(report.total).toBe(5);
  });

  it('adds the weight of every cue that matches, and names each one as evidence', () => {
    const report = batch([{ key: 'protein' }]);
    const typed = report.typed[0];
    // head `protein` (1) and suffix `in` (0.5) both support Protein.
    expect(typed?.type).toBe('Protein');
    expect(typed?.score).toBe(1.5);
    expect(typed?.evidence.map((one) => one.cue.kind)).toEqual(['head', 'suffix']);
  });

  it('holds a term two types support equally, rather than ordering the space', () => {
    const report = batch([{ key: 'genease' }]);
    expect(report.typed).toHaveLength(0);
    const held = report.held[0];
    // `gene-` says Gene and `-ase` says Enzyme, at the same score, so the space does not decide.
    expect(held?.reason).toBe('ambiguous-cues');
    expect(held?.candidates).toEqual(['Enzyme', 'Gene']);
  });

  it('prefers a later type when it scores higher, whichever order the space is in', () => {
    // `gene protein` reads as a head `protein` (1.5) and a prefix `gene` (1); Gene sorts first.
    const report = batch([{ key: 'gene protein' }]);
    expect(report.typed[0]?.type).toBe('Protein');
    expect(report.typed[0]?.score).toBe(1.5);
  });

  it('prefers the higher-scoring type when the scores differ', () => {
    const report = batch([{ key: 'proteinase' }]);
    // `-ase` supports Enzyme at 1; `protein` is a head only for a key ending in that word, so it does
    // not fire here, and the enzyme reading is unique.
    expect(report.typed[0]?.type).toBe('Enzyme');
  });

  it('holds a term no cue supports, which is a gap in the space', () => {
    const report = batch([{ key: 'inflammation' }]);
    expect(report.held[0]?.reason).toBe('no-cue');
    expect(report.held[0]?.detail).toContain('no declared cue');
  });

  it('lets a proposed type decide, and records that a proposer decided', () => {
    const report = batch([{ key: 'inflammation', proposed: 'Disease' }]);
    const typed = report.typed[0];
    expect(typed?.type).toBe('Disease');
    expect(typed?.label).toBe('disease');
    expect(typed?.via).toBe('proposed');
    expect(typed?.evidence).toEqual([]);
  });

  it('refuses a proposed type outside the space instead of choosing the nearest', () => {
    const report = batch([{ key: 'kinase', proposed: 'Kinase' }]);
    expect(report.typed).toHaveLength(0);
    expect(report.held[0]?.reason).toBe('unknown-type');
    expect(report.held[0]?.candidates).toEqual(['Kinase']);
    expect(report.held[0]?.detail).toContain('4 declared types');
  });
});

describe('refusing a claim that is not a term', () => {
  it('refuses a value that is not a record, and one whose key is not a string', () => {
    const notRecord = batch([null]);
    expect(notRecord.held[0]?.reason).toBe('not-a-term');
    expect(notRecord.held[0]?.detail).toContain('null');
    const notString = batch([{ key: 4 }]);
    expect(notString.held[0]?.reason).toBe('not-a-term');
    expect(notString.held[0]?.detail).toContain('number');
  });

  it('refuses a blank key', () => {
    const report = batch([{ key: '   ' }]);
    expect(report.held[0]?.reason).toBe('empty-key');
  });

  it('refuses a proposal that is not a string', () => {
    const report = batch([{ key: 'kinase', proposed: 7 }]);
    expect(report.held[0]?.reason).toBe('not-a-term');
    expect(report.held[0]?.detail).toContain('identifier');
  });

  it('says what a claim that is a list is, rather than printing it', () => {
    const report = batch([[]]);
    expect(report.held[0]?.reason).toBe('not-a-term');
    expect(report.held[0]?.detail).toContain('a list');
  });

  it('refuses a batch that is not a list at all', () => {
    const reading = assignTypes(declared(), { key: 'kinase' });
    expect(reading.ok).toBe(false);
    if (!reading.ok) {
      expect(reading.reason).toBe('not-a-list');
      expect(reading.detail).toContain('a list of term claims');
    }
  });

  it('accounts for every claim: typed plus held equals the input', () => {
    const report = batch([{ key: 'kinase' }, null, { key: 'inflammation' }, { key: 'disease' }]);
    expect(report.typed.length + report.held.length).toBe(report.total);
    expect(report.total).toBe(4);
  });
});

describe('the refusal vocabulary', () => {
  it('has one sentence per reason, and the list is derived from the map', () => {
    expect(TYPE_REFUSALS).toHaveLength(Object.keys(TYPE_REFUSAL_MEANING).length);
    for (const reason of TYPE_REFUSALS) {
      expect(TYPE_REFUSAL_MEANING[reason].length).toBeGreaterThan(20);
    }
  });
});
