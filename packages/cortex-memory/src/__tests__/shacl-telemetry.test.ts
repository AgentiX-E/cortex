/**
 * `cortex.shacl.validate` observation: one span per validation, counts and a boolean only, and a
 * `cortex.validation.failures` counter with the closed `shacl` surface when the data does not
 * conform or the run throws.
 */
import { describe, expect, it } from 'vitest';
import type { OntologyDocument, Quad } from '@agentix-e/cortex-core/ontology';
import { RDF, XSD, iri, literal } from '@agentix-e/cortex-core/ontology';
import {
  createCortexTelemetry,
  type LogRecord,
  type MetricRecord,
  type SpanRecord,
} from '@agentix-e/cortex-core/observability';

import { createOntologyGate, createShapesGate } from '../ontology.js';

const EX = 'https://example.test/';
const TYPE = iri(`${RDF}type`);
const alice = iri(`${EX}alice`);
const person = iri(`${EX}Person`);

const DOCUMENT: OntologyDocument = {
  id: 'test:shacl-telemetry',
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

const conforming: readonly Quad[] = [
  { s: alice, p: TYPE, o: person },
  { s: alice, p: iri(`${EX}name`), o: literal('Alice') },
];

const violating: readonly Quad[] = [
  { s: alice, p: TYPE, o: person },
  { s: alice, p: iri(`${EX}name`), o: literal('34', `${XSD}integer`) },
];

const SHAPES_TEXT = [
  `<${EX}PersonShape> <${RDF}type> <http://www.w3.org/ns/shacl#NodeShape> .`,
  `<${EX}PersonShape> <http://www.w3.org/ns/shacl#targetClass> <${EX}Person> .`,
  `<${EX}PersonShape> <http://www.w3.org/ns/shacl#property> _:p1 .`,
  `_:p1 <http://www.w3.org/ns/shacl#path> <${EX}name> .`,
  `_:p1 <http://www.w3.org/ns/shacl#minCount> "1"^^<${XSD}integer> .`,
].join('\n');

function harness() {
  const spans: SpanRecord[] = [];
  const metrics: MetricRecord[] = [];
  const logs: LogRecord[] = [];
  const telemetry = createCortexTelemetry({
    sink: {
      span: (record) => void spans.push(record),
      metric: (record) => void metrics.push(record),
      log: (record) => void logs.push(record),
    },
    clock: (() => {
      let tick = 0;
      return () => ++tick;
    })(),
    random: () => 0.5,
  });
  return { spans, metrics, logs, telemetry };
}

describe('cortex.shacl.validate', () => {
  it('records one span per ontology-gate validation with counts and conformance', () => {
    const { spans, metrics, logs, telemetry } = harness();
    const gate = createOntologyGate(DOCUMENT, { telemetry });

    const report = gate.validate(conforming);

    expect(report.conforms).toBe(true);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      name: 'cortex.shacl.validate',
      status: 'ok',
      attributes: {
        'cortex.shapes': 2,
        'cortex.data': 2,
        'cortex.violations': 0,
        'cortex.conforms': true,
      },
    });
    expect(metrics).toEqual([]);
    expect(logs).toEqual([]);
  });

  it('counts non-conformance on the shacl surface while the validation span stays ok', () => {
    const { spans, metrics, logs, telemetry } = harness();
    const gate = createOntologyGate(DOCUMENT, { telemetry });

    const report = gate.validate(violating);

    expect(report.conforms).toBe(false);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      name: 'cortex.shacl.validate',
      status: 'ok',
      attributes: { 'cortex.violations': 1, 'cortex.conforms': false },
    });
    expect(metrics).toHaveLength(1);
    expect(metrics[0]).toMatchObject({
      name: 'cortex.validation.failures',
      value: 1,
      attributes: {
        'cortex.validation.surface': 'shacl',
        'cortex.validation.reason': 'non-conformant',
      },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.attributes).toMatchObject({
      'cortex.validation.surface': 'shacl',
      'cortex.validation.reason': 'non-conformant',
    });
  });

  it('observes a shapes-gate validation built from N-Triples text', () => {
    const { spans, telemetry } = harness();
    const gate = createShapesGate(SHAPES_TEXT, { telemetry });

    const report = gate.validate([{ s: alice, p: TYPE, o: person }]);

    expect(report.conforms).toBe(false);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      name: 'cortex.shacl.validate',
      attributes: {
        'cortex.shapes': gate.shapes.shapes.length,
        'cortex.data': 1,
        'cortex.violations': report.results.length,
        'cortex.conforms': false,
      },
    });
  });

  it('records the error path when the kernel throws out of a validation', () => {
    const { spans, metrics, telemetry } = harness();
    const gate = createShapesGate(SHAPES_TEXT, { telemetry });
    const hostile = new Proxy([] as Quad[], {
      get(target, property, receiver) {
        if (property === Symbol.iterator) {
          return () => {
            throw new RangeError('hostile data');
          };
        }
        return Reflect.get(target, property, receiver) as unknown;
      },
    });

    expect(() => gate.validate(hostile)).toThrow(RangeError);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      name: 'cortex.shacl.validate',
      status: 'error',
      attributes: { 'cortex.outcome': 'error', 'error.type': 'RangeError' },
    });
    expect(metrics).toHaveLength(1);
    expect(metrics[0]?.attributes).toMatchObject({
      'cortex.validation.surface': 'shacl',
      'cortex.validation.reason': 'validate-failed',
    });
  });

  it('allocates no span when no telemetry is supplied', () => {
    const gate = createOntologyGate(DOCUMENT);
    expect(gate.validate(conforming).conforms).toBe(true);
  });
});
