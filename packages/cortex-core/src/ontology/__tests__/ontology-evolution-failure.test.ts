/**
 * Failure attribution: three classes, no bucket, and a table the enums cannot outgrow.
 *
 * The interesting assertions here are the enumerations. One says the class set has exactly three
 * members and none of them is `other`; another says every code the turn pipeline can refuse with has
 * a class, and the table holds nothing else. Together they are the mechanism that keeps "no catch-all
 * bucket" true after this file is forgotten: add a refusal code to `session.ts` or `allowlist.ts` and
 * this test goes red before anything can route that code into a bucket by default.
 */

import { describe, expect, it } from 'vitest';

import { CITE_MEANING, HELD_REASON_MEANING, TOOL_REFUSAL_MEANING } from '../session.js';
import { GROUND_MEANING } from '../grounding.js';
import { ALLOWLIST_REFUSAL_MEANING } from '../evolution/allowlist.js';
import {
  FAILURE_CLASSES,
  FAILURE_CLASS_MEANING,
  FAILURE_CLASS_OF,
  FAILURE_REPAIR_MEANING,
  attributeFailure,
  attributeFailures,
  repairFor,
  type FailureClass,
} from '../evolution/failure.js';

const TURN_ENUMS = [
  TOOL_REFUSAL_MEANING,
  CITE_MEANING,
  HELD_REASON_MEANING,
  GROUND_MEANING,
  ALLOWLIST_REFUSAL_MEANING,
];

describe('the class set', () => {
  it('is exactly three classes, in declared order, and none of them is a bucket', () => {
    expect([...FAILURE_CLASSES]).toEqual(['content', 'tool', 'schema']);
    expect(Object.keys(FAILURE_CLASS_MEANING).sort()).toEqual(['content', 'schema', 'tool']);
    for (const klass of FAILURE_CLASSES) {
      expect(FAILURE_CLASS_MEANING[klass].length).toBeGreaterThan(0);
    }
  });

  it('gives each class a repair target that names a different layer', () => {
    const layers = FAILURE_CLASSES.map((one) => repairFor(one).layer);
    expect(new Set(layers).size).toBe(3);
    for (const klass of FAILURE_CLASSES) {
      expect(repairFor(klass).action.length).toBeGreaterThan(0);
      expect(repairFor(klass).layer.length).toBeGreaterThan(0);
    }
    expect(Object.keys(FAILURE_REPAIR_MEANING).sort()).toEqual(['content', 'schema', 'tool']);
  });
});

describe('the table covers the vocabulary it claims', () => {
  const codes = TURN_ENUMS.flatMap((one) => Object.keys(one));

  it('classifies every code the turn pipeline can produce', () => {
    const unclassified = codes.filter((one) => FAILURE_CLASS_OF[one] === undefined);
    expect(unclassified).toEqual([]);
  });

  it('holds no code the pipeline cannot produce', () => {
    const declared = new Set(codes);
    const extra = Object.keys(FAILURE_CLASS_OF).filter((one) => !declared.has(one));
    expect(extra).toEqual([]);
  });

  it('has exactly one class per distinct code: `HELD` repeats `CITE`, and the table must not', () => {
    // `HELD_REASON_MEANING` spreads `CITE_MEANING`, so the raw union is longer than the vocabulary.
    // Counting the table against the *distinct* codes is the assertion that matters: a code declared
    // by two enums still gets one class, and no class is entered twice under two spellings.
    const distinct = new Set(codes);
    expect(distinct.size).toBe(Object.keys(FAILURE_CLASS_OF).length);
    expect(distinct.size).toBeLessThan(codes.length);
  });
});

describe('attributing one code', () => {
  it('returns the class the table names', () => {
    expect(attributeFailure('quote-absent')).toEqual({
      ok: true,
      class: 'content',
      code: 'quote-absent',
    });
    expect(attributeFailure('self-reported-completion')).toEqual({
      ok: true,
      class: 'tool',
      code: 'self-reported-completion',
    });
    expect(attributeFailure('empty-quote')).toEqual({
      ok: true,
      class: 'schema',
      code: 'empty-quote',
    });
  });

  it('refuses a code it has never been taught, by name, rather than guessing a class', () => {
    const reading = attributeFailure('invented');
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.reason).toBe('unknown-code');
    expect(reading.detail).toContain('invented');
  });

  it('refuses a value that is not a code at all', () => {
    for (const value of [null, 7, {}, ['x'], undefined]) {
      const reading = attributeFailure(value);
      expect(reading.ok).toBe(false);
      if (!reading.ok) expect(reading.reason).toBe('unknown-code');
    }
  });
});

describe('attributing a batch', () => {
  it('conserves the total, so no failure disappears between the classes and the names', () => {
    const report = attributeFailures([
      'quote-absent',
      'unknown-span',
      'self-reported-completion',
      'unnamed-parameter',
      'empty-quote',
      'not-a-fact',
      'invented',
      'invented-again',
    ]);
    expect(report.total).toBe(8);
    expect(report.byClass.content).toBe(2);
    expect(report.byClass.tool).toBe(2);
    expect(report.byClass.schema).toBe(2);
    const summed = report.byClass.content + report.byClass.tool + report.byClass.schema;
    expect(summed + report.unattributed.length).toBe(report.total);
    expect(report.unattributed).toEqual(['invented', 'invented-again']);
  });

  it('names the dominant class and the repair that follows from it', () => {
    const report = attributeFailures(['quote-absent', 'quote-absent', 'empty-quote']);
    expect(report.dominant).toBe('content');
    expect(report.repair).toEqual(repairFor('content'));
  });

  it('breaks a tie by the declared class order, so the same batch reads the same', () => {
    const first = attributeFailures(['quote-absent', 'empty-quote']);
    const second = attributeFailures(['empty-quote', 'quote-absent']);
    expect(first.dominant).toBe(second.dominant);
    expect(first.dominant).toBe(FAILURE_CLASSES[0]);
    expect(first.dominant as FailureClass).toBe('content');
  });

  it('names a value that is not a code at all, instead of counting it somewhere', () => {
    const report = attributeFailures(['invented', 7, null]);
    expect(report.unattributed).toEqual(['invented', 'number', 'null']);
    expect(report.byClass).toEqual({ content: 0, tool: 0, schema: 0 });
  });

  it('reports nothing to repair when every code was unattributable', () => {
    const report = attributeFailures(['a', 'b']);
    expect(report.dominant).toBe(null);
    expect(report.repair).toBe(null);
    expect(report.byClass).toEqual({ content: 0, tool: 0, schema: 0 });
  });

  it('reads an empty batch as an empty report rather than as a failure', () => {
    const report = attributeFailures([]);
    expect(report.total).toBe(0);
    expect(report.dominant).toBe(null);
    expect(report.unattributed).toEqual([]);
  });
});
