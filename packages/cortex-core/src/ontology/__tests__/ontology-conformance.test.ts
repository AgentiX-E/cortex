/**
 * The conformance claim, as a test rather than as a transcript.
 *
 * ## What was wrong before this file existed
 *
 * `tools/shacl-conformance.mjs` printed `partial 98/98  full 98/98  blocked 0`, and `pnpm check` ran
 * it. That looked like a guard and was a description: the tool imports `dist/`, so no unit test could
 * reach the reader it exercised, and the reader — `readShapesGraph`, `readPath`, `parseNTriples` — sat
 * at 45% statement coverage while the repository reported a conformance result. Coverage was the
 * symptom; the cause was that the only code able to read the suite lived outside the package whose
 * code it measured.
 *
 * These tests drive the same committed fixture through the same function the tool calls. A change
 * that breaks the reader now breaks a test, and the number the tool prints stops being something a
 * reader has to trust.
 *
 * ## Why the fixture and not a hand-written case
 *
 * The synthetic cases below cover the branches the suite never takes — an entry with no
 * `sht:dataGraph`, a report that cannot be read, a case blocked by an uninterpreted predicate. The
 * suite covers what the branches are *for*. A test that only had the synthetic ones would be a test
 * of the reader's shape rather than of its answers.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { readConformanceSuite, runConformanceSuite, type ConformanceFile } from '../conformance.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, '..', '..', '..', '..', '..', 'tools', 'fixtures', 'shacl-core');

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const SH = 'http://www.w3.org/ns/shacl#';
const MF = 'http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#';
const SHT = 'http://www.w3.org/ns/shacl-test#';

const SUITE_BASE = 'https://example.test/suite/';
const EX = 'https://example.test/';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

/** The committed snapshot, read the way the tool reads it: every converted file, by name. */
function fixture(): { files: readonly ConformanceFile[]; base: string } {
  const manifest = JSON.parse(readFileSync(join(FIXTURE, 'manifest.json'), 'utf8')) as {
    files: Record<string, unknown>;
    source: { base: string };
  };
  const files = Object.keys(manifest.files).map((name) => {
    const relative = name.replace(/\.ttl$/, '');
    return { name: relative, text: readFileSync(join(FIXTURE, 'nt', `${relative}.nt`), 'utf8') };
  });
  return { files, base: manifest.source.base };
}

/** One file of a synthetic suite: a name and the triples it contains, line by line. */
type SyntheticFile = { readonly name: string; readonly lines: readonly string[] };

function suite(...files: readonly SyntheticFile[]): readonly ConformanceFile[] {
  return files.map((file) => ({ name: file.name, text: file.lines.join('\n') }));
}

/** A `sht:Validate` entry with the triples every entry needs, plus whatever the case adds. */
function entry(options: {
  readonly label?: string;
  readonly dataGraph?: string;
  readonly shapesGraph?: string;
  readonly conforms?: string;
  readonly extra?: readonly string[];
}): readonly string[] {
  const lines = [
    `_:case <${RDF}type> <${SHT}Validate> .`,
    `_:case <${MF}action> _:action .`,
    `_:case <${MF}result> _:result .`,
    `_:result <${SH}conforms> "${options.conforms ?? 'true'}"^^<${XSD}boolean> .`,
  ];
  if (options.label !== undefined) lines.push(`_:case <${RDFS}label> ${options.label} .`);
  if (options.dataGraph !== undefined)
    lines.push(`_:action <${SHT}dataGraph> <${options.dataGraph}> .`);
  if (options.shapesGraph !== undefined) {
    lines.push(`_:action <${SHT}shapesGraph> <${options.shapesGraph}> .`);
  }
  lines.push(...(options.extra ?? []));
  return lines;
}

describe('the committed suite', () => {
  const { files, base } = fixture();

  // The first case in this block reads 98 fixture files from disk, and the default five-second
  // ceiling is a wall clock rather than an assertion: measured at 326 ms alone and 1.9 s under a
  // single-file coverage run, it timed out twice inside the full `pnpm test` of ninety-four files
  // with four workers, where this worker is descheduled by the census gate shelling out to `node`.
  // The ceiling is raised the way `export-census-gate.test.ts` raises its own, and the count below is
  // what actually fails if the suite or its reader is wrong.
  it('declares 98 cases, each named once by its file', { timeout: 30_000 }, () => {
    const { cases } = readConformanceSuite(files, { base });
    expect(cases).toHaveLength(98);
    expect(new Set(cases.map((testCase) => testCase.id)).size).toBe(98);
    // Every case resolves both graphs to a file in the suite, and its expected report is readable:
    // anything else would be blocked for a reason about the fixture rather than about the validator.
    expect(cases.every((testCase) => testCase.data !== '' && testCase.shapes !== '')).toBe(true);
    expect(cases.every((testCase) => testCase.expected !== null)).toBe(true);
  });

  it('runs every case the suite declares and agrees at both levels', { timeout: 30_000 }, () => {
    const reading = runConformanceSuite(files, { base });
    // The same four numbers the tool prints. `runnable === cases` is the load-bearing one: a
    // validator that skipped a case it could not read would show the same partial/full ratio over a
    // smaller denominator, and that ratio is what a conformance claim is usually made of.
    expect(reading.cases).toBe(98);
    expect(reading.runnable).toBe(98);
    expect(reading.partial).toBe(98);
    expect(reading.full).toBe(98);
    expect(reading.blocked).toBe(0);
    // Named rather than counted: the first failure is a test ID, which is the only form of this
    // assertion that tells the next reader where to look.
    const failed = reading.outcomes.filter(
      (outcome) => outcome.kind === 'ran' && (!outcome.verdict.partial || !outcome.verdict.full),
    );
    expect(failed.map((outcome) => outcome.id)).toEqual([]);
  });

  it('reads the suite report faithfully, not just the boolean', () => {
    const { cases } = readConformanceSuite(files, { base });
    const withResults = cases.filter(
      (testCase) => testCase.expected !== null && testCase.expected.results.length > 0,
    );
    // If this fell to zero the 98/98 above could be produced by two empty result lists agreeing.
    expect(withResults.length).toBeGreaterThan(60);
    // And the fields the strict level compares are populated, not defaulted away.
    const first = withResults[0]?.expected?.results[0];
    expect(first?.sourceConstraintComponent).toMatch(/^sh:/);
    expect(first?.sourceShape).toBeTruthy();
    expect(['Violation', 'Warning', 'Info']).toContain(first?.severity);
  });
});

describe('reading a suite, on the cases a suite can contain but this one does not', () => {
  it("defaults the data graph to the entry's own file, and shapes to the data graph", () => {
    const files = suite({
      name: 'core/default-001',
      lines: [
        ...entry({ label: '"no graphs named"' }),
        `<${EX}alice> <${RDF}type> <${EX}Person> .`,
        `_:shape <${RDF}type> <${SH}NodeShape> .`,
        `_:shape <${SH}targetClass> <${EX}Person> .`,
      ],
    });
    const { cases } = readConformanceSuite(files, { base: SUITE_BASE });
    expect(cases).toHaveLength(1);
    expect(cases[0]?.data).toBe('core/default-001');
    // shapes defaults to the data graph, not to nothing: a shapes graph that silently became empty
    // would make every case conform.
    expect(cases[0]?.shapes).toBe('core/default-001');
    expect(cases[0]?.label).toBe('no graphs named');
    expect(runConformanceSuite(files, { base: SUITE_BASE }).partial).toBe(1);
  });

  it('resolves a graph reference in another file back to that file', () => {
    const files = suite(
      { name: 'core/cross-001', lines: entry({ dataGraph: `${SUITE_BASE}core/data-001.ttl` }) },
      {
        name: 'core/data-001',
        lines: [
          `<${EX}alice> <${RDF}type> <${EX}Person> .`,
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetClass> <${EX}Person> .`,
          `_:shape <${SH}property> _:property .`,
          `_:property <${SH}path> <${EX}name> .`,
          `_:property <${SH}minCount> "1"^^<${XSD}integer> .`,
        ],
      },
    );
    const { cases } = readConformanceSuite(files, { base: SUITE_BASE });
    expect(cases).toHaveLength(1);
    expect(cases[0]?.data).toBe('core/data-001');
    // Shapes default to the data graph *after* resolution, so the cross-file case still has shapes.
    expect(cases[0]?.shapes).toBe('core/data-001');
    // The expected report says `conforms true` and the data has no name: the case must fail, which is
    // the proof that resolution produced a real graph rather than an empty one.
    expect(runConformanceSuite(files, { base: SUITE_BASE }).partial).toBe(0);
  });

  it('blocks a case whose graphs are not in the suite, instead of passing it', () => {
    const files = suite({
      name: 'core/outside-001',
      lines: entry({
        dataGraph: 'https://elsewhere.test/other.ttl',
        shapesGraph: `${SUITE_BASE}core/outside-001.ttl`,
      }),
    });
    const reading = runConformanceSuite(files, { base: SUITE_BASE });
    expect(reading.cases).toBe(1);
    expect(reading.runnable).toBe(0);
    expect(reading.blocked).toBe(1);
    expect(reading.outcomes[0]).toMatchObject({ kind: 'blocked' });
  });

  it('blocks a case whose shapes graph names a predicate this build did not interpret', () => {
    const files = suite({
      name: 'core/flags-001',
      lines: [
        ...entry({}),
        `<${EX}alice> <${RDF}type> <${EX}Person> .`,
        `_:shape <${RDF}type> <${SH}NodeShape> .`,
        `_:shape <${SH}targetClass> <${EX}Person> .`,
        `_:shape <${SH}property> _:property .`,
        `_:property <${SH}path> <${EX}name> .`,
        `_:property <${SH}pattern> "^A" .`,
        `_:property <${SH}flags> "x" .`,
      ],
    });
    const reading = runConformanceSuite(files, { base: SUITE_BASE });
    // Blocked, not failed and not passed: the validator was handed a smaller problem than the suite
    // asked, and the reason names which part shrank.
    expect(reading.runnable).toBe(0);
    expect(reading.outcomes).toEqual([
      { id: 'core/flags-001', kind: 'blocked', reason: 'sh:pattern flags "x" are not supported' },
    ]);
  });

  it('blocks a case whose expected report cannot be read, rather than comparing half of it', () => {
    const files = suite({
      name: 'core/no-conforms-001',
      lines: [
        `_:case <${RDF}type> <${SHT}Validate> .`,
        `_:case <${MF}action> _:action .`,
        `_:case <${MF}result> _:result .`,
        `_:result <${RDFS}label> "no sh:conforms" .`,
      ],
    });
    expect(runConformanceSuite(files, { base: SUITE_BASE }).outcomes).toEqual([
      {
        id: 'core/no-conforms-001',
        kind: 'blocked',
        reason: 'the expected report could not be read',
      },
    ]);
  });

  it('blocks a case whose expected report names a component this build does not implement', () => {
    // The distinction that matters: an unimplemented component is a missing capability, so the case
    // is not runnable. Reading the IRI and comparing would report a wrong answer instead.
    const files = suite({
      name: 'core/expression-001',
      lines: [
        ...entry({ conforms: 'false', extra: [`_:result <${SH}result> _:row .`] }),
        `_:row <${SH}focusNode> <${EX}alice> .`,
        `_:row <${SH}resultSeverity> <${SH}Violation> .`,
        `_:row <${SH}sourceConstraintComponent> <${SH}ExpressionConstraintComponent> .`,
        `_:row <${SH}sourceShape> <${EX}shape> .`,
      ],
    });
    expect(runConformanceSuite(files, { base: SUITE_BASE }).outcomes[0]).toMatchObject({
      kind: 'blocked',
      reason: 'the expected report could not be read',
    });
  });

  it('blocks a report whose conformanceDisallows value is not a severity IRI', () => {
    const files = suite({
      name: 'core/disallows-literal-001',
      lines: [
        ...entry({
          conforms: 'true',
          extra: [`_:result <${SH}conformanceDisallows> "not an IRI" .`],
        }),
      ],
    });
    expect(runConformanceSuite(files, { base: SUITE_BASE }).outcomes[0]).toMatchObject({
      kind: 'blocked',
      reason: 'the expected report could not be read',
    });
  });

  it('runs a case under the expected report conformanceDisallows set', () => {
    // The expected report narrows conformance to violations: a warning row is allowed to exist while
    // sh:conforms stays true, and the framework must pass that set into the validator rather than
    // comparing against a default rule.
    const files = suite({
      name: 'core/disallows-001',
      lines: [
        `_:shape <${RDF}type> <${SH}NodeShape> .`,
        `_:shape <${SH}targetNode> "Hello" .`,
        `_:shape <${SH}datatype> <${XSD}integer> .`,
        `_:shape <${SH}severity> <${SH}Warning> .`,
        ...entry({
          conforms: 'true',
          extra: [
            `_:result <${SH}conformanceDisallows> <${SH}Violation> .`,
            `_:result <${SH}result> _:row .`,
          ],
        }),
        `_:row <${SH}focusNode> "Hello" .`,
        `_:row <${SH}resultSeverity> <${SH}Warning> .`,
        `_:row <${SH}sourceConstraintComponent> <${SH}DatatypeConstraintComponent> .`,
        `_:row <${SH}sourceShape> _:shape .`,
        `_:row <${SH}value> "Hello" .`,
      ],
    });
    const outcome = runConformanceSuite(files, { base: SUITE_BASE }).outcomes[0];
    expect(outcome).toMatchObject({ kind: 'ran', verdict: { partial: true, full: true } });
  });

  it('blocks a report whose sh:conforms is not a boolean literal', () => {
    const files = suite({
      name: 'core/conforms-001',
      lines: [
        `_:case <${RDF}type> <${SHT}Validate> .`,
        `_:case <${MF}action> _:action .`,
        `_:case <${MF}result> _:result .`,
        `_:result <${SH}conforms> "1"^^<${XSD}boolean> .`,
      ],
    });
    expect(runConformanceSuite(files, { base: SUITE_BASE }).outcomes[0]).toMatchObject({
      kind: 'blocked',
      reason: 'the expected report could not be read',
    });
  });

  it('blocks a report row that states no severity', () => {
    const files = suite({
      name: 'core/no-severity-001',
      lines: [
        ...entry({ conforms: 'false', extra: [`_:result <${SH}result> _:row .`] }),
        `_:row <${SH}focusNode> <${EX}alice> .`,
        `_:row <${SH}sourceConstraintComponent> <${SH}MinCountConstraintComponent> .`,
        `_:row <${SH}sourceShape> <${EX}shape> .`,
      ],
    });
    expect(runConformanceSuite(files, { base: SUITE_BASE }).outcomes[0]).toMatchObject({
      kind: 'blocked',
    });
  });

  it('blocks a report row whose result path cannot be read', () => {
    const files = suite({
      name: 'core/bad-path-001',
      lines: [
        ...entry({ conforms: 'false', extra: [`_:result <${SH}result> _:row .`] }),
        `_:row <${SH}focusNode> <${EX}alice> .`,
        `_:row <${SH}resultPath> "name" .`,
        `_:row <${SH}resultSeverity> <${SH}Violation> .`,
        `_:row <${SH}sourceConstraintComponent> <${SH}MinCountConstraintComponent> .`,
        `_:row <${SH}sourceShape> <${EX}shape> .`,
      ],
    });
    expect(runConformanceSuite(files, { base: SUITE_BASE }).outcomes[0]).toMatchObject({
      kind: 'blocked',
      reason: 'the expected report could not be read',
    });
  });

  it('counts nothing for a node that claims to be a test but has no action', () => {
    const files = suite({
      name: 'core/incomplete-001',
      lines: [`_:case <${RDF}type> <${SHT}Validate> .`, `_:case <${RDFS}label> "no action" .`],
    });
    const reading = runConformanceSuite(files, { base: SUITE_BASE });
    // Not blocked and not failed: it is not a case. A reader that counted it would report a
    // denominator the suite never asked about.
    expect(reading.cases).toBe(0);
    expect(reading.blocked).toBe(0);
  });

  it('blocks a case whose shapes graph points outside the suite', () => {
    const files = suite({
      name: 'core/outside-shapes-001',
      lines: entry({ shapesGraph: 'https://elsewhere.test/shapes.ttl' }),
    });
    const reading = runConformanceSuite(files, { base: SUITE_BASE });
    expect(reading.cases).toBe(1);
    expect(reading.blocked).toBe(1);
  });

  it('reads a result path through the same renderer the validator uses', () => {
    const files = suite({
      name: 'core/path-001',
      lines: [
        ...entry({ conforms: 'false', extra: [`_:result <${SH}result> _:row .`] }),
        `<${EX}alice> <${EX}name> "Alice" .`,
        `_:shape <${RDF}type> <${SH}NodeShape> .`,
        `_:shape <${SH}targetNode> <${EX}alice> .`,
        `_:shape <${SH}property> _:property .`,
        `_:property <${SH}path> <${EX}name> .`,
        `_:property <${SH}minCount> "2"^^<${XSD}integer> .`,
        `_:row <${SH}focusNode> <${EX}alice> .`,
        `_:row <${SH}resultPath> <${EX}name> .`,
        `_:row <${SH}resultSeverity> <${SH}Violation> .`,
        `_:row <${SH}sourceConstraintComponent> <${SH}MinCountConstraintComponent> .`,
        `_:row <${SH}sourceShape> _:property .`,
      ],
    });
    const reading = runConformanceSuite(files, { base: SUITE_BASE });
    // `sh:minCount 2` against one value: exactly one row, on the path the expected report states.
    expect(reading.blocked).toBe(0);
    expect(reading.partial).toBe(1);
    expect(reading.full).toBe(1);
  });
});

describe('failure expectations and suites that need a query port', () => {
  const failureFile = (select: string): readonly ConformanceFile[] =>
    suite({
      name: 'sparql/failure-001',
      lines: [
        `_:case <${RDF}type> <${SHT}Validate> .`,
        `_:case <${MF}action> _:action .`,
        `_:case <${MF}result> <${SHT}Failure> .`,
        `_:shape <${RDF}type> <${SH}NodeShape> .`,
        `_:shape <${SH}targetNode> <${EX}alice> .`,
        `_:shape <${SH}sparql> _:c .`,
        `_:c <${SH}select> ${JSON.stringify(select)} .`,
      ],
    });

  it('reads mf:result sht:Failure as an expectation of a failure and counts it runnable', () => {
    const files = failureFile('SELECT $this WHERE { ?this ?p ?o MINUS { ?this ?q ?o } }');
    const { cases } = readConformanceSuite(files, { base: SUITE_BASE });
    expect(cases).toHaveLength(1);
    expect(cases[0]?.expectsFailure).toBe(true);
    expect(cases[0]?.expected).toBeNull();
    // The query is a MINUS one, which the reader refuses at read time: the report carries a failure
    // and the `sht:Failure` expectation is met.
    expect(runConformanceSuite(files, { base: SUITE_BASE })).toMatchObject({
      cases: 1,
      runnable: 1,
      partial: 1,
      full: 1,
      blocked: 0,
    });
  });

  it('does not credit a failure expectation to a validator that returned a report', () => {
    const files = failureFile('SELECT $this WHERE { ?this ?p ?o }');
    const queryPort = () => ({
      ok: true as const,
      kind: 'select' as const,
      variables: [],
      rows: [],
    });
    const reading = runConformanceSuite(files, { base: SUITE_BASE, queryPort });
    expect(reading.runnable).toBe(1);
    expect(reading.partial).toBe(0);
    expect(reading.outcomes[0]).toMatchObject({
      kind: 'ran',
      verdict: { partial: false, full: false, missing: ['the validator did not signal a failure'] },
    });
  });

  it('passes the query port through to the validator and pre-binds the focus node', () => {
    const files = suite({
      name: 'sparql/port-001',
      lines: [
        ...entry({ conforms: 'true' }),
        `_:shape <${RDF}type> <${SH}NodeShape> .`,
        `_:shape <${SH}targetNode> <${EX}alice> .`,
        `_:shape <${SH}sparql> _:c .`,
        `_:c <${SH}select> "SELECT $this WHERE { ?this ?p ?o }" .`,
      ],
    });
    const seen: unknown[] = [];
    const queryPort = (request: { readonly bindings?: Readonly<Record<string, unknown>> }) => {
      seen.push(request.bindings);
      return { ok: true as const, kind: 'select' as const, variables: [], rows: [] };
    };
    const reading = runConformanceSuite(files, { base: SUITE_BASE, queryPort });
    expect(reading).toMatchObject({ runnable: 1, partial: 1, full: 1 });
    expect(seen).toEqual([{ this: { kind: 'iri', value: `${EX}alice` } }]);
    // The same case without a port reports a failure instead of passing: the check was declared and
    // could not execute.
    expect(runConformanceSuite(files, { base: SUITE_BASE }).partial).toBe(0);
  });

  it('counts a blocked case once however many unread predicates it names', () => {
    const files = suite({
      name: 'core/two-flags-001',
      lines: [
        ...entry({}),
        `_:shape <${RDF}type> <${SH}NodeShape> .`,
        `_:shape <${SH}targetNode> <${EX}alice> .`,
        `_:shape <${SH}js> _:x .`,
        `_:shape <${SH}expression> _:y .`,
      ],
    });
    const reading = runConformanceSuite(files, { base: SUITE_BASE });
    expect(reading).toMatchObject({ cases: 1, runnable: 0, blocked: 1 });
    expect(reading.outcomes).toHaveLength(1);
    const outcome = reading.outcomes[0];
    expect(outcome?.kind).toBe('blocked');
    if (outcome?.kind !== 'blocked') return;
    expect(outcome.reason).toContain('sh:js (');
    expect(outcome.reason).toContain('sh:expression (');
  });
});
