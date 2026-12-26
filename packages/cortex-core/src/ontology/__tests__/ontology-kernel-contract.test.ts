/**
 * The consumption contract of `@agentix-e/cortex-core/ontology`, pinned from the public subpath only.
 *
 * A downstream consumer loads this subpath as a library and depends on a handful of behaviours that
 * are easy to break silently in a refactor: the guaranteed export set, the return shapes of the
 * compiled-surface functions, and the refusal conditions of grounding, traversal and approval.
 * Tests in the other files cover those modules from the inside; this file covers them the way a
 * consumer sees them — one import from `../index.js`, and the manifest read from the same surface.
 *
 * Two notes where a downstream assumption did not match the code and the test records the code:
 * `exportOWL` treats `label` as optional (a class without one emits no `rdfs:label` rather than
 * throwing), and `CortexRefusal` is the consumer's own error class rather than a Cortex export.
 */

import { describe, expect, it } from 'vitest';

import {
  ONTOLOGY_KERNEL_MANIFEST,
  RDF,
  RDFS,
  canonicalJson,
  canonicalQuads,
  compileMetric,
  compileModel,
  compileOntology,
  createProposal,
  decide,
  declareIds,
  enumerateBridges,
  exportOWL,
  fingerprintQuads,
  groundMentions,
  iri,
  literal,
  materializeRl,
  normaliseSurface,
  planAnswer,
  sha256Hex,
  traverseTyped,
  validateShapes,
  type OntologyDocument,
  type Proposal,
  type ProposalEvent,
} from '../index.js';
import { POLICY, SHOP_VOCABULARY, shop, zoo } from './fixtures/compilation.js';

const EX = 'https://cortex.example/contract#';
const AT = '2026-12-13T10:00:00+08:00';
const SHA256_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

function modelOfFactory(): ReturnType<typeof compileModel> {
  return compileModel(shop(), SHOP_VOCABULARY);
}

describe('the manifest is the guaranteed surface', () => {
  it('names 73 unique exports, each present on the subpath with its stated typeof and arity', async () => {
    const rows = ONTOLOGY_KERNEL_MANIFEST.exports;
    expect(rows).toHaveLength(73);
    expect(new Set(rows.map((row) => row.name)).size).toBe(73);
    const namespace = (await import('../index.js')) as unknown as Record<string, unknown>;
    for (const row of rows) {
      const value = namespace[row.name];
      expect(typeof value, row.name).toBe('function');
      expect((value as (...args: unknown[]) => unknown).length, row.name).toBe(row.arity);
    }
  });

  it('guarantees the nine host-link port functions with their declared arity', async () => {
    const rows = ONTOLOGY_KERNEL_MANIFEST.exports;
    const namespace = (await import('../index.js')) as unknown as Record<string, unknown>;
    const expected: readonly (readonly [string, number])[] = [
      ['foldNamedGraphs', 1],
      ['shapesCacheKey', 1],
      ['readShapesGraphCached', 2],
      ['partitionByPredicate', 2],
      ['materializeRlGuarded', 2],
      ['declareBenchmarkDomain', 1],
      ['projectReport', 1],
      ['liftReport', 2],
      ['violationRowKey', 1],
    ];
    for (const [name, arity] of expected) {
      expect(rows.find((row) => row.name === name)?.arity, name).toBe(arity);
      expect(typeof namespace[name], name).toBe('function');
      expect((namespace[name] as (...args: unknown[]) => unknown).length, name).toBe(arity);
    }
  });

  it('requires sha256Hex on the subpath and pins the digest vector', () => {
    expect(ONTOLOGY_KERNEL_MANIFEST.exports.some((row) => row.name === 'sha256Hex')).toBe(true);
    expect(sha256Hex('abc')).toBe(SHA256_ABC);
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('states the runtime contract and keeps the metadata in step with the package entry', () => {
    expect(ONTOLOGY_KERNEL_MANIFEST.subpath).toBe('@agentix-e/cortex-core/ontology');
    expect(ONTOLOGY_KERNEL_MANIFEST.entry).toBe('./dist/ontology/index.js');
    expect(ONTOLOGY_KERNEL_MANIFEST.types).toBe('./dist/ontology/index.d.ts');
    expect(ONTOLOGY_KERNEL_MANIFEST.runtime).toEqual({
      browser: true,
      worker: true,
      node: '>=22.0.0',
      io: false,
    });
  });
});

describe('compiled surface return shapes', () => {
  it('returns an Artefact {body, provenance} from enumerateBridges, compileMetric and planAnswer', () => {
    const modelReading = modelOfFactory();
    if (!modelReading.ok) throw new Error(JSON.stringify(modelReading.problems));
    const model = modelReading.model;
    const rendered = enumerateBridges(zoo(), model);
    expect(Object.keys(rendered).sort()).toEqual(['body', 'provenance']);
    expect(rendered.provenance.modelFingerprint).toBe(model.fingerprint);

    const revenue = {
      id: 'revenue',
      iri: 'urn:metric:revenue',
      label: 'revenue',
      synonyms: ['sales'],
      aggregation: 'sum' as const,
      relation: 'orders',
      column: 'total',
    };
    const metric = compileMetric(revenue, shop(), model);
    expect(metric.ok).toBe(true);
    if (!metric.ok) return;
    expect(Object.keys(metric.artefact).sort()).toEqual(['body', 'provenance']);
    expect(metric.artefact.body.modelCalls).toBe(0);

    const plan = planAnswer(
      { metrics: ['revenue'], terms: [] },
      { metrics: [revenue], model },
      shop(),
      POLICY,
      { id: 'ada', roles: ['analyst'] },
    );
    expect(plan.ok).toBe(true);
    if (!plan.ok || plan.tier !== 'metric') return;
    expect(Object.keys(plan.artefact).sort()).toEqual(['body', 'provenance']);
    expect(plan.artefact.provenance.rules).toEqual(['metric.sum']);
  });

  it('returns {conforms, results, focusCensus} from validateShapes and the full closure shape from materializeRl', () => {
    const document: OntologyDocument = {
      id: 'urn:contract:shapes',
      classes: [{ id: `${EX}Person`, label: 'Person' }],
      properties: [
        {
          id: `${EX}name`,
          kind: 'datatype',
          domain: `${EX}Person`,
          range: 'http://www.w3.org/2001/XMLSchema#string',
          required: true,
        },
      ],
    };
    const compiled = compileOntology(document);
    const report = validateShapes([], compiled.shapes);
    expect(Object.keys(report).sort()).toEqual(['conforms', 'focusCensus', 'results']);
    expect(report.conforms).toBe(true);
    expect(report.results).toEqual([]);

    const closure = materializeRl([]);
    expect(Object.keys(closure).sort()).toEqual([
      'coverage',
      'datatypePairs',
      'derived',
      'fingerprint',
      'inconsistencies',
      'iterations',
      'quads',
      'reachedFixpoint',
    ]);
    expect(closure.coverage).toEqual({
      implemented: 78,
      declared: 78,
      falseHeadedImplemented: 17,
      falseHeadedDeclared: 17,
    });
    expect(closure.reachedFixpoint).toBe(true);
  });

  it('reaches a fixpoint over a subclass chain and reports the iterations', () => {
    const a = iri(`${EX}A`);
    const b = iri(`${EX}B`);
    const c = iri(`${EX}C`);
    const subclass = iri(`${RDFS}subClassOf`);
    const closure = materializeRl([
      { s: a, p: subclass, o: b },
      { s: b, p: subclass, o: c },
    ]);
    expect(closure.reachedFixpoint).toBe(true);
    expect(closure.iterations).toBeGreaterThanOrEqual(2);
    expect(closure.derived.length).toBeGreaterThan(0);
    expect(canonicalQuads(closure.quads)).toEqual(closure.quads);
    expect(fingerprintQuads(closure.quads)).toBe(closure.fingerprint);
  });
});

describe('refusal conditions a consumer can rely on', () => {
  it('keeps label optional in compileOntology/exportOWL and pins normaliseSurface misuse', () => {
    const withoutLabel: OntologyDocument = {
      id: 'urn:contract:label',
      classes: [{ id: `${EX}Labeled` }],
      properties: [],
    };
    expect(() => compileOntology(withoutLabel)).not.toThrow();
    const bare = exportOWL(withoutLabel);
    expect(bare).toContainEqual({
      s: iri(`${EX}Labeled`),
      p: iri(`${RDF}type`),
      o: iri('http://www.w3.org/2002/07/owl#Class'),
    });
    expect(bare).not.toContainEqual(expect.objectContaining({ p: iri(`${RDFS}label`) }));

    const labeled = exportOWL({
      ...withoutLabel,
      classes: [{ id: `${EX}Labeled`, label: 'Labeled' }],
    });
    expect(labeled).toContainEqual({
      s: iri(`${EX}Labeled`),
      p: iri(`${RDFS}label`),
      o: literal('Labeled'),
    });
    expect(() => normaliseSurface(undefined as unknown as string)).toThrow();
  });

  it('refuses duplicate targets and an entity carrying an attribute in compileModel', () => {
    const duplicate = compileModel(shop(), {
      ...SHOP_VOCABULARY,
      terms: [
        { iri: 'urn:a', label: 'a', kind: 'attribute', relation: 'orders', attribute: 'total' },
        { iri: 'urn:b', label: 'b', kind: 'attribute', relation: 'orders', attribute: 'total' },
      ],
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.problems.map((one) => one.kind)).toEqual(['duplicate-target']);
    }

    const attributed = compileModel(shop(), {
      ...SHOP_VOCABULARY,
      terms: [{ iri: 'urn:x', label: 'x', kind: 'entity', relation: 'orders', attribute: 'total' }],
    });
    expect(attributed.ok).toBe(false);
    if (!attributed.ok) {
      expect(attributed.problems.map((one) => one.kind)).toEqual(['attribute-forbidden']);
    }
  });

  it('rejects a non-integer or negative hopCap and accepts zero', () => {
    const document: OntologyDocument = {
      id: 'urn:contract:traverse',
      classes: [{ id: `${EX}Customer` }, { id: `${EX}Region`, subClassOf: [] }],
      properties: [
        { id: `${EX}region`, kind: 'object', domain: `${EX}Customer`, range: `${EX}Region` },
      ],
    };
    for (const hopCap of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const reading = traverseTyped(document, { start: `${EX}Customer`, hopCap });
      expect(reading.ok, String(hopCap)).toBe(false);
      if (!reading.ok) expect(reading.reason).toBe('bad-hop-cap');
    }
    const zero = traverseTyped(document, { start: `${EX}Customer`, hopCap: 0 });
    expect(zero.ok).toBe(true);
    if (zero.ok) expect(zero.traversal.depth).toBe(0);
  });

  it('holds an ambiguous label, accepts a proposed id only when its label agrees, and keeps fabricated at 0', () => {
    const declared = declareIds([
      { id: 'GO:0005623', label: 'cell' },
      { id: 'CL:0000000', label: 'cell' },
      { id: 'GO:0003674', label: 'molecular function' },
    ]);
    expect(declared.ok).toBe(true);
    if (!declared.ok) return;
    const reading = groundMentions(declared.set, [
      { surface: 'cell' },
      { surface: 'cell', proposed: 'CL:0000000' },
      { surface: 'molecular function', proposed: 'GO:0003674' },
      { surface: 'cell', proposed: 'GO:0003674' },
      { surface: 'unknown', proposed: 'GO:9999999' },
    ]);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.report.fabricated).toBe(0);
    expect(reading.report.held.map((one) => one.reason).sort()).toEqual([
      'ambiguous-label',
      'label-mismatch',
      'unknown-identifier',
    ]);
    const via = reading.report.grounded.map((one) => `${one.surface}->${one.id}:${one.via}`).sort();
    expect(via).toEqual(['cell->CL:0000000:proposed', 'molecular function->GO:0003674:proposed']);
  });

  it('keeps the approval transition table closed: conclude approves, publish withdraws, rejection is terminal, repeated approval is refused', () => {
    const document: OntologyDocument = {
      id: 'urn:contract:approval',
      classes: [{ id: `${EX}Service`, label: 'Service' }],
      properties: [],
    };
    const fresh = (): Proposal =>
      createProposal({ id: 'p-1', document, fingerprint: 'sha256:abc' });
    const ev = (action: ProposalEvent['action'], actor = 'lambertyan'): ProposalEvent => ({
      action,
      actor,
      at: AT,
    });
    const step = (
      proposal: Proposal,
      action: ProposalEvent['action'],
      actor?: string,
    ): Proposal => {
      const outcome = decide(proposal, ev(action, actor));
      expect(outcome.accepted, action).toBe(true);
      return outcome.proposal;
    };

    const reviewing = step(step(fresh(), 'submit'), 'approve', 'a');
    const repeated = decide(reviewing, ev('approve', 'a'));
    expect(repeated.accepted).toBe(false);
    expect(repeated.decision.reason).toBe('duplicate-approval');

    const approved = step(reviewing, 'conclude');
    expect(approved.state).toBe('approved');
    const published = step(approved, 'publish');
    expect(published.state).toBe('published');
    const withdrawn = step(published, 'withdraw');
    expect(withdrawn.state).toBe('withdrawn');

    const rejected = step(step(fresh(), 'submit'), 'reject');
    for (const action of [
      'submit',
      'approve',
      'reject',
      'conclude',
      'publish',
      'withdraw',
    ] as const) {
      const outcome = decide(rejected, ev(action));
      expect(outcome.accepted, action).toBe(false);
      expect(outcome.decision.reason, action).toBe('terminal-rejection');
    }
  });

  it('round-trips canonicalJson over a value without depending on input order', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });
});
