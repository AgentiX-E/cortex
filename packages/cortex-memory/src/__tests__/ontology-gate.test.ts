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

import {
  EMPTY_LEDGER,
  admitRecords,
  activate,
  applyPatch,
  assertedView,
  createOntologyGate,
  createProposal,
  createShapesGate,
  decide,
  governedRead,
  normaliseLoose,
  openZone,
  ontologySupport,
  propose,
  recordAttempt,
  signEvidence,
  verifyEvidence,
  verifyLedger,
  type Schema,
} from '../ontology.js';
import type { OntologyDocument, Quad, ValidationReport } from '@agentix-e/cortex-core/ontology';
import type { UnreadFamily } from '../ontology.js';
import {
  RDF,
  XSD,
  compileOntology,
  iri,
  literal,
  parseNTriples,
  serializeNTriples,
  termKey,
} from '@agentix-e/cortex-core/ontology';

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
    expect(support.capabilities).toBe(124);
    expect(support.census.total).toBe(support.capabilities);
    expect(support.rules.declared).toBe(78);
    expect(support.rules.implemented).toBe(78);
    expect(support.rules.falseHeadedDeclared).toBe(17);
    expect(support.rules.falseHeadedImplemented).toBe(17);
    // The 78 is a sum of six counts, and a total whose split is unavailable cannot be audited.
    expect(Object.values(support.rules.tables)).toEqual([9, 20, 19, 5, 5, 20]);
    expect(support.datatypes).toContain(`${'http://www.w3.org/2001/XMLSchema#'}integer`);
  });

  it('lists every implemented component by its specification name', () => {
    const support = ontologySupport();
    // Forty-two, and the number is asserted rather than described: a component list that shrank
    // would make the validator smaller than its claim without failing anything else. The
    // forty-second is `sh:JSConstraintComponent`, read over the injected JavaScript port since
    // round 254.
    expect(support.components).toHaveLength(42);
    expect(support.components).toContain('sh:ClassConstraintComponent');
    expect(support.components).toContain('sh:MinLengthConstraintComponent');
    expect(support.components).toContain('sh:UniqueValuesForConstraintComponent');
    expect(support.components).toContain('sh:SPARQLConstraintComponent');
    expect(support.components).toContain('sh:ExpressionConstraintComponent');
    expect(support.components).toContain('sh:NodeByExpressionConstraintComponent');
    expect(support.components).toContain('sh:JSConstraintComponent');
    // The three disjunctions count as one component each, not as three.
    expect(new Set(support.components).size).toBe(42);
  });

  it('declares the datatypes it declines to check lexically', () => {
    const support = ontologySupport();
    // `sh:datatype` over one of these catches the wrong datatype and accepts a malformed literal of
    // the right one, so the list is published: `"zz"^^xsd:hexBinary` conforms here and a user reading
    // only the passing report would not know that.
    expect(support.declinedDatatypes.length).toBeGreaterThan(10);
    expect(support.declinedDatatypes).toContain(`${XSD}hexBinary`);
    // The two lists answer different questions — the RL datatype map versus "matched but unspelled" —
    // so overlap is expected and neither contains the other. What must hold is that the datatypes
    // whose forms ARE checked are not in this list.
    expect(support.declinedDatatypes).not.toContain(`${XSD}integer`);
    expect(support.declinedDatatypes).not.toContain(`${XSD}dateTime`);
    expect(support.datatypes).toContain(`${XSD}integer`);
  });

  it('names the severities it renders by local name, and only those', () => {
    const support = ontologySupport();
    // A custom severity IRI is carried verbatim rather than coerced to one of these three; the list
    // is the closed part of an open set, which is the only form the specification allows.
    expect(support.severities).toEqual(['Violation', 'Warning', 'Info', 'Debug', 'Trace']);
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

/**
 * The received direction: a shapes graph a caller already has, checked against its own data.
 *
 * The distinction this block exists to make is between *our* projection and *their* file. The
 * tests above exercise a document compiled here; the ones below never construct a document, so
 * they fail if the reviewed direction is only reachable from the code that produced the shapes.
 */
describe('createShapesGate', () => {
  const SH = 'http://www.w3.org/ns/shacl#';
  const XSD_INTEGER = `${XSD}integer`;

  /** A shapes graph written by hand, in the syntax a customer would hand us. */
  const RECEIVED = [
    `_:node <${RDF}type> <${SH}NodeShape> .`,
    `_:node <${SH}targetClass> <${EX}Person> .`,
    `_:node <${SH}property> _:prop .`,
    `_:prop <${SH}path> <${EX}name> .`,
    `_:prop <${SH}minCount> "1"^^<${XSD_INTEGER}> .`,
    `_:prop <${SH}datatype> <${XSD}string> .`,
  ].join('\n');

  it('reads a graph that arrived as text and validates against it', () => {
    const gate = createShapesGate(RECEIVED);
    // Two shapes: the target-bearing node shape and the property shape it points at. Both are
    // shapes in the graph, and only the first has a target — which is why the node shape is the one
    // a validator applies and the property shape is applied through it.
    expect(gate.shapes.shapes).toHaveLength(2);
    expect(gate.shapes.shapes[0]?.targets).toEqual([{ kind: 'class', classIri: `${EX}Person` }]);
    expect(gate.shapes.shapes[0]?.properties).toHaveLength(1);
    expect(gate.shapes.shapes[1]?.targets).toEqual([]);
    expect(gate.ignored).toEqual([]);
    expect(gate.validate(conforming).conforms).toBe(true);
    expect(gate.validate(violating).results[0]?.sourceConstraintComponent).toBe(
      'sh:DatatypeConstraintComponent',
    );
  });

  it('reports what it did not interpret instead of answering as though it had', () => {
    // `sh:flags "x"` is not a flag this build implements. Dropping the pattern silently would make
    // the four characters below the model of a validator that answers a narrower question.
    const gate = createShapesGate(
      [
        `_:node <${RDF}type> <${SH}NodeShape> .`,
        `_:node <${SH}targetClass> <${EX}Person> .`,
        `_:node <${SH}property> _:prop .`,
        `_:prop <${SH}path> <${EX}name> .`,
        `_:prop <${SH}minCount> "1"^^<${XSD_INTEGER}> .`,
        `_:prop <${SH}pattern> "^A" .`,
        `_:prop <${SH}flags> "x" .`,
      ].join('\n'),
    );
    expect(gate.ignored).toEqual(['sh:pattern flags "x" are not supported']);
    // The interpreted constraint still answers: partial is not the same as useless.
    const report = gate.validate([{ s: alice, p: TYPE, o: person }]);
    expect(report.conforms).toBe(false);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.sourceConstraintComponent).toBe('sh:MinCountConstraintComponent');
  });

  it("round-trips the gate's own SHACL projection through text, losing nothing", () => {
    const gate = createOntologyGate(DOCUMENT);
    const reread = createShapesGate(gate.shaclText);
    // The text is a canonical form: parsing and re-serialising it changes no byte. That is what makes
    // it safe to write to a file, commit, diff and hand to another engine.
    expect(serializeNTriples(parseNTriples(gate.shaclText))).toBe(gate.shaclText);
    expect(gate.shapes.ignored).toEqual([]);
    expect(reread.ignored).toEqual([]);
    // Equivalence is claimed on the obligation a report states, not on shape identity: the export
    // names its node shapes in the SHACL namespace and leaves its property shapes blank, so the two
    // graphs differ in naming and must not differ in what they require.
    expect(obligations(reread.validate(violating))).toEqual(obligations(gate.validate(violating)));
    expect(obligations(reread.validate(conforming))).toEqual([]);
    // The number of shapes is larger on the way back, and that is the difference being documented:
    // a compiled model nests property shapes inside their class's shape, while a read graph lists
    // every shape flat, because a shape written by a human may be pointed at from several places.
    expect(reread.shapes.shapes.length).toBeGreaterThan(gate.shapes.shapes.length);
  });

  it('accepts quads directly, so a caller holding a graph need not serialise it', () => {
    const gate = createOntologyGate(DOCUMENT);
    const direct = createShapesGate(gate.shapes);
    expect(direct.ignored).toEqual([]);
    expect(direct.validate(conforming).conforms).toBe(true);
  });

  it('refuses text that is not N-Triples rather than reading a prefix of it', () => {
    // A Turtle document is the near miss: it looks like the real thing and would parse as zero
    // quads, which is a validator over nothing reporting that everything conforms.
    expect(() => createShapesGate('@prefix sh: <http://www.w3.org/ns/shacl#> .')).toThrow();
  });
});

/**
 * What a report *obliges*, independent of which graph stated the obligation.
 *
 * Focus, path, component and value — everything the suite compares except `sh:sourceShape`, which
 * names the shape that spoke rather than the requirement it stated. Two graphs can name the same
 * requirement differently; they cannot require different things and be the same graph.
 */
function obligations(report: ValidationReport): readonly string[] {
  return report.results
    .map((result) =>
      [
        termKey(result.focusNode),
        result.resultPath ?? '',
        result.sourceConstraintComponent,
        result.value === undefined ? '' : termKey(result.value),
      ].join('|'),
    )
    .sort();
}

describe('the families this build does not read, published before the file arrives', () => {
  const SH = 'http://www.w3.org/ns/shacl#';

  it('names each one, and names it the way a shapes graph would', () => {
    const support = ontologySupport();
    // Typed through the package's own export, so the row shape a caller writes is the one shipped.
    const families: readonly UnreadFamily[] = support.unreadFamilies;
    // The published list is what a caller deciding whether a shapes graph is in scope reads. It is
    // the same table `createShapesGate` formats its `ignored` lines from, so the two cannot drift.
    // Every family has left this list: `sh:expression` in round 219 with the SHACL 1.2 node-expression
    // library, `sh:target` in round 252 with SPARQL custom targets, and `sh:js` in round 254 with
    // SHACL-JS constraints over the injected JavaScript port. An empty list is the claim itself.
    expect(families.map((family) => family.predicate)).toEqual([]);
    for (const family of families) {
      expect(family.requirement.length).toBeGreaterThan(10);
    }
  });

  it('prints a predicate outside the table as not interpreted, not as a named gap', () => {
    const gate = createShapesGate(
      [
        `_:node <${RDF}type> <${SH}NodeShape> .`,
        `_:node <${SH}targetNode> <${EX}alice> .`,
        `_:node <${SH}futureComponent> _:constraint .`,
      ].join('\n'),
    );
    // The census still fires for a predicate nothing read: the empty family table removed the name,
    // not the channel. A one-rendering rule means a caller sees the same sentence and the same shape.
    expect(gate.ignored).toEqual(['sh:futureComponent (not interpreted) on B_:node']);
  });
});

describe('a gate over a reviewed proposal', () => {
  const DOC: OntologyDocument = {
    id: 'https://example.test/reviewed',
    classes: [{ id: 'https://example.test/Service', label: 'Service' }],
    properties: [
      {
        id: 'https://example.test/owner',
        kind: 'datatype',
        domain: 'https://example.test/Service',
        range: 'http://www.w3.org/2001/XMLSchema#string',
        required: true,
      },
    ],
  };
  const AT = '2026-12-13T10:00:00+08:00';

  function published(id = 'p-review'): ReturnType<typeof createProposal> {
    let proposal = createProposal({ id, document: DOC, fingerprint: 'sha256:review' });
    for (const action of ['submit', 'approve', 'conclude', 'publish'] as const) {
      const outcome = decide(proposal, { action, actor: 'lambertyan', at: AT });
      if (!outcome.accepted) throw new Error(`${action} refused: ${outcome.decision.reason ?? ''}`);
      proposal = outcome.proposal;
    }
    return proposal;
  }

  it('compiles the published document, and the fingerprint is the document fingerprint', () => {
    // The reviewed path and the direct path must reach the same contract, or a caller choosing
    // between them would be choosing between two answers.
    const fromProposal = createOntologyGate(published());
    const fromDocument = createOntologyGate(DOC);
    expect(fromProposal.fingerprint).toBe(fromDocument.fingerprint);
    expect(fromProposal.stable).toBe(true);
  });

  it('refuses a proposal that has not published, naming the state it is in', () => {
    const draft = createProposal({ id: 'p-draft', document: DOC, fingerprint: 'sha256:review' });
    expect(() => createOntologyGate(draft)).toThrow(/is draft and publishes nothing/);
  });

  it('refuses a withdrawn proposal rather than falling back to its own document', () => {
    // A withdrawn TBox is not a weaker truth. Compiling it anyway would validate new facts against
    // a contract the review took back, which is the failure the approval process exists to prevent.
    const proposal = published();
    const withdrawn = decide(proposal, { action: 'withdraw', actor: 'lambertyan', at: AT });
    expect(withdrawn.accepted).toBe(true);
    expect(() => createOntologyGate(withdrawn.proposal)).toThrow(
      /is withdrawn and publishes nothing/,
    );
  });
});

/**
 * The published path from a candidate to an asserted model, and the read that refuses instead of
 * probing — both reached through `../ontology.js`, which is what the package entry re-exports.
 *
 * These are not duplicates of the layer's own tests. They fail when the *re-export* is missing, which
 * is the failure that makes a capability exist and be unusable: `AUDIT-CODE-VS-DOCS.md` §6.1 records
 * four gates that shipped this way.
 */
describe('the published evolution path', () => {
  const candidate: OntologyDocument = {
    id: `${EX}kernel`,
    classes: [
      { id: `${EX}Service`, label: 'Service' },
      { id: `${EX}Tenant`, label: 'Tenant' },
    ],
    properties: [],
  };

  it('carries a proposal from candidate to asserted model with one import', () => {
    const zone = openZone({ id: `${EX}kernel`, classes: [{ id: `${EX}Service` }], properties: [] });
    const withCandidate = propose(zone, 'c-1', candidate);
    const proposed = withCandidate.candidates[0]!;
    let proposal = createProposal({
      id: 'p-1',
      document: proposed.document,
      fingerprint: proposed.fingerprint,
    });
    for (const action of ['submit', 'approve', 'conclude', 'publish'] as const) {
      const outcome = decide(proposal, {
        action,
        actor: 'reviewer',
        at: '2026-12-13T10:00:00+08:00',
      });
      expect(outcome.accepted, action).toBe(true);
      proposal = outcome.proposal;
    }
    const activated = activate(withCandidate, 'c-1', proposal);
    expect(activated.ok).toBe(true);
    if (!activated.ok) return;
    expect(activated.document.classes.map((entry) => entry.id)).toEqual([
      `${EX}Service`,
      `${EX}Tenant`,
    ]);
    // The zone itself never changed: activation returned a document, it did not edit the zone.
    expect(assertedView(withCandidate).classes.map((entry) => entry.id)).toEqual([`${EX}Service`]);
  });

  it('refuses an unbound read and reports a zero census, so a customer sees the refusal', () => {
    expect(governedRead({ decide: () => null }, 'how many hosts')).toEqual({
      served: 'refused',
      reason: 'unbound-port',
      missing: ['verify', 'sign'],
      census: { runnerCalls: 0, probes: 0, timers: 0 },
    });
  });

  it('signs and verifies evidence through the same entry', () => {
    const signature = signEvidence({ answer: '3' }, 'k-1');
    expect(verifyEvidence({ answer: '3' }, 'k-1', signature)).toBe(true);
    expect(verifyEvidence({ answer: '4' }, 'k-1', signature)).toBe(false);
  });

  it('applies a patch only against the base it names', () => {
    const base = compileOntology(candidate).fingerprint;
    const applied = applyPatch(
      candidate,
      {
        id: 'patch-1',
        base,
        ops: [{ kind: 'class-relabelled', id: `${EX}Tenant`, label: 'Tenant (renamed)' }],
      },
      { confirmed: true },
    );
    expect(applied.ok).toBe(true);
    const stale = applyPatch(
      candidate,
      {
        id: 'patch-2',
        base: 'sha256:stale',
        ops: [{ kind: 'class-removed', id: `${EX}Tenant` }],
      },
      { confirmed: true },
    );
    expect(stale).toMatchObject({ ok: false, reason: 'base-mismatch' });
  });
});

/**
 * What a model actually sends, read end to end through the one import a customer has.
 *
 * The three functions are one path -- `normaliseLoose` records the liberties, `validateRecords` says
 * what stands, `admitRecords` keeps the ones that do and holds the rest -- and the reason this test
 * lives here rather than in the layer is that a path whose third step is not re-exported is a path a
 * customer cannot walk, however green the layer's own tests are.
 */
describe('the proposal a model wrote', () => {
  const schema: Schema = {
    name: 'ComponentProposal',
    prefixes: ['https://example.test/'],
    slots: [
      { name: 'id', range: 'iri', required: true, identifier: true },
      { name: 'label', range: 'string', required: true },
      { name: 'criticality', range: 'integer', min: 1, max: 5 },
    ],
  };

  it('records the wrapper, then admits what stands and holds the fabricated identifier', () => {
    const reading = normaliseLoose(
      {
        components: [
          { id: ' https://example.test/A ', label: 'A', criticality: '3' },
          { id: 'https://invented.example/B', label: 'B' },
        ],
      },
      schema,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.repairs.map((repair) => repair.rule)).toEqual([
      'unwrap-single-key',
      'trim',
      'numeric-string',
    ]);
    const split = admitRecords(schema, reading.records);
    expect(split.ok).toBe(true);
    if (!split.ok) return;
    expect(split.accepted.map((entry) => entry.index)).toEqual([0]);
    expect(split.held[0]?.violations[0]).toMatchObject({
      path: '$[1].id',
      rule: 'prefix-not-allowed',
    });
  });

  it('refuses a value that is not a proposal at all, without pretending the batch was empty', () => {
    const reading = normaliseLoose('components: none', schema);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.reason).toBe('not-proposable');
    expect(reading.externalProposal).toBe(true);
  });

  it('logs the refused attempt next to the accepted one, and the chain verifies', () => {
    const first = recordAttempt(EMPTY_LEDGER, {
      action: 'remember',
      payload: { text: 'A is critical', observedAt: '2026-12-13T10:00:00+08:00' },
      actor: 'writer',
      at: '2026-12-13T10:00:00+08:00',
    });
    const second = recordAttempt(first.ledger, {
      action: 'answer',
      payload: { question: 'how critical is A', evidence: [] },
      actor: 'reader',
      at: '2026-12-13T10:01:00+08:00',
    });
    expect(first.verdict.ok).toBe(true);
    expect(second.verdict.ok).toBe(false);
    expect(second.ledger.records).toHaveLength(2);
    expect(second.ledger.records[1]?.violations[0]).toMatchObject({
      reason: 'empty-field',
      path: 'evidence',
    });
    expect(verifyLedger(second.ledger)).toEqual({ ok: true });
  });
});
