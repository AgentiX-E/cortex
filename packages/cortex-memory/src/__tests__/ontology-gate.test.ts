/**
 * The gate, exercised the way a customer reaches it: one import, one document, values out.
 *
 * ## What these tests are actually guarding
 *
 * 1. **The import path is the shipped one.** `../ontology.js` — the module the package entry
 *    re-exports. A test that reached into `@agentix-e/cortex-core/ontology` directly would pass
 *    while the package's own surface was broken.
 * 2. **A conforming instance passes and a violating one names its constraint.** The two cases are
 *    the minimum that distinguishes a validator from a function returning `{conforms: true}`.
 * 3. **The document is compiled once and is stable.** `stable` is false only when a projection
 *    depends on declaration order; asserting it true is asserting the round-trip property at the
 *    product boundary rather than in the algorithm's own test.
 * 4. **`ontologySupport` reports the specification's denominator**, so a reader of the support
 *    object cannot mistake eighteen implemented rules for eighteen out of eighteen.
 */

import { describe, expect, it } from 'vitest';

import { createOntologyGate, ontologySupport } from '../ontology.js';
import type { OntologyDocument, Quad } from '@agentix-e/cortex-core/ontology';
import { RDF, XSD, iri, literal } from '@agentix-e/cortex-core/ontology';

const EX = 'https://example.test/';
const TYPE = iri(`${RDF}type`);

const DOCUMENT: OntologyDocument = {
  id: 'test:gate',
  classes: [{ id: `${EX}Person`, label: 'Person' }, { id: `${EX}Company` }],
  properties: [
    {
      id: `${EX}name`,
      kind: 'datatype',
      domain: `${EX}Person`,
      range: `${XSD}string`,
      required: true,
    },
    { id: `${EX}employer`, kind: 'object', domain: `${EX}Person`, range: `${EX}Company` },
  ],
};

const alice = iri(`${EX}alice`);
const person = iri(`${EX}Person`);

const conforming: readonly Quad[] = [
  { s: alice, p: TYPE, o: person },
  { s: alice, p: iri(`${EX}name`), o: literal('Alice') },
];

const violating: readonly Quad[] = [
  { s: alice, p: TYPE, o: person },
  { s: alice, p: iri(`${EX}name`), o: literal('34', `${XSD}integer`) },
];

describe('createOntologyGate', () => {
  it('compiles the document and reports a stable fingerprint', () => {
    const gate = createOntologyGate(DOCUMENT);
    expect(gate.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(gate.stable).toBe(true);
    expect(gate.shapes.shapes).toHaveLength(2);
  });

  it('passes a conforming instance without a single result', () => {
    const report = createOntologyGate(DOCUMENT).validate(conforming);
    expect(report.conforms).toBe(true);
    expect(report.results).toEqual([]);
    expect(report.focusCensus).toEqual({ [`${EX}Person#shape`]: 1, [`${EX}Company#shape`]: 0 });
  });

  it('names the constraint and the value that violated it', () => {
    const report = createOntologyGate(DOCUMENT).validate(violating);
    expect(report.conforms).toBe(false);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      focusNode: alice,
      resultPath: `${EX}name`,
      sourceConstraintComponent: 'sh:DatatypeConstraintComponent',
    });
  });

  it('scores a validation at both compliance levels', () => {
    const gate = createOntologyGate(DOCUMENT);
    const actual = gate.validate(violating);
    const expected = gate.validate(violating);
    expect(gate.score(actual, expected)).toEqual({
      partial: true,
      full: true,
      missing: [],
      unexpected: [],
    });
    const other = gate.validate(conforming);
    expect(gate.score(actual, other).partial).toBe(false);
  });

  it('normalises a report into canonical rows', () => {
    const gate = createOntologyGate(DOCUMENT);
    const rows = gate.normalize(gate.validate(violating)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('sh:DatatypeConstraintComponent');
  });

  it('derives a closure and states its rule coverage', () => {
    const closure = createOntologyGate(DOCUMENT).infer(conforming);
    expect(closure.reachedFixpoint).toBe(true);
    expect(closure.coverage.declared).toBe(78);
    expect(closure.coverage.implemented).toBe(78);
    expect(closure.inconsistencies).toEqual([]);
  });

  it('exports all three projections without a store', () => {
    const gate = createOntologyGate(DOCUMENT);
    expect(gate.owl.length).toBeGreaterThan(0);
    expect(gate.shacl.length).toBeGreaterThan(0);
    expect(gate.jsonld).toHaveLength(2);
    expect(gate.jsonld[1]?.['@id']).toBe(`${EX}Person`);
  });

  it('gives the same fingerprint to two gates over the same document', () => {
    expect(createOntologyGate(DOCUMENT).fingerprint).toBe(createOntologyGate(DOCUMENT).fingerprint);
  });
});

describe('ontologySupport', () => {
  it('reports an intact inventory with the specification’s denominator', () => {
    const support = ontologySupport();
    expect(support.violations).toEqual([]);
    expect(support.capabilities).toBe(90);
    expect(support.census.total).toBe(support.capabilities);
    expect(support.rules.declared).toBe(78);
    expect(support.rules.implemented).toBe(78);
    expect(support.rules.falseHeadedDeclared).toBe(17);
    expect(support.rules.falseHeadedImplemented).toBe(17);
    // The 78 is a sum of six counts, and a total whose split is unavailable cannot be audited.
    expect(Object.values(support.rules.tables)).toEqual([9, 20, 19, 5, 5, 20]);
    expect(support.datatypes).toContain(`${'http://www.w3.org/2001/XMLSchema#'}integer`);
  });

  it('lists the six implemented components by their specification names', () => {
    const support = ontologySupport();
    expect(support.components).toHaveLength(6);
    expect(support.components).toContain('sh:ClassConstraintComponent');
  });

  it('declares every benchmark with a tier, so no score can be reported without one', () => {
    const support = ontologySupport();
    expect(support.benchmarks.length).toBeGreaterThan(10);
    expect(
      support.benchmarks.every(
        (benchmark) => benchmark.tier === 'offline' || benchmark.tier === 'runner',
      ),
    ).toBe(true);
  });
});
