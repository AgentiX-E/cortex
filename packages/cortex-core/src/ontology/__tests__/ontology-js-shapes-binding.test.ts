import { describe, expect, it } from 'vitest';

import {
  callJsFunction,
  executeRules,
  iri,
  literal,
  readShapesGraph,
  termKey,
  validateShapes,
} from '../index.js';
import type { JsOutcome, JsPort, JsRequest, JsResult, Quad, ShapesGraph, Term } from '../index.js';

const EX = 'https://example.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const LIBRARY_URL = 'https://example.test/validate.js';

const ex = (name: string): Term => iri(`${EX}${name}`);
const sh = (name: string): Term => iri(`${SH}${name}`);
const q = (s: Term, p: Term, o: Term): Quad => ({ s, p, o });

/** One SHACL-JS term object as this harness hands it to a script: the core term plus §3 probes. */
type Facade = {
  readonly term: Term;
  readonly uri?: string;
  isURI(): boolean;
  isBlankNode(): boolean;
  isLiteral(): boolean;
  equals(other: unknown): boolean;
};

function facadeOf(term: Term): Facade {
  return {
    term,
    ...(term.kind === 'iri' ? { uri: term.value } : {}),
    isURI: () => term.kind === 'iri',
    isBlankNode: () => term.kind === 'blank',
    isLiteral: () => term.kind === 'literal',
    equals: (other: unknown) =>
      other !== null &&
      typeof other === 'object' &&
      'term' in other &&
      termKey((other as { readonly term: Term }).term) === termKey(term),
  };
}

/** A `Graph` object over quads: `find(s, p, o)` with `null`/absent as wildcards. */
function graphOf(quads: readonly Quad[]): {
  find(s?: unknown, p?: unknown, o?: unknown): { next(): unknown };
} {
  const termOf = (value: unknown): Term | undefined =>
    value === null || value === undefined ? undefined : (value as Facade).term;
  return {
    find(subject?: unknown, predicate?: unknown, object?: unknown) {
      const s = termOf(subject);
      const p = termOf(predicate);
      const o = termOf(object);
      const rows = quads
        .filter(
          (quad) =>
            (s === undefined || termKey(quad.s) === termKey(s)) &&
            (p === undefined || termKey(quad.p) === termKey(p)) &&
            (o === undefined || termKey(quad.o) === termKey(o)),
        )
        .map((quad) => [facadeOf(quad.s), facadeOf(quad.p), facadeOf(quad.o)]);
      let index = 0;
      return {
        next: () => rows[index++] ?? null,
      };
    },
  };
}

function toResult(value: unknown): JsResult {
  if (typeof value === 'boolean') return { kind: 'boolean', value };
  if (typeof value === 'string') return { kind: 'string', value };
  if (typeof value === 'number') return { kind: 'number', value };
  if (Array.isArray(value)) return { kind: 'array', items: value.map((item) => toResult(item)) };
  if (value !== null && typeof value === 'object' && 'term' in value) {
    return { kind: 'term', term: (value as Facade).term };
  }
  return { kind: 'other' };
}

/**
 * A real JavaScript runner over `new Function`: it supplies §3 terms, `$data`, `$shapes` (the
 * shapes graph for a validation-time call, `undefined` for a function call, §8.2) and the `SHACL`
 * object whose §3.4 `nodeConformsToShape` answers through the request's kernel callback. Nothing
 * is mocked; the scripts below are JavaScript this runner executes.
 */
function runtimePort(sources: Readonly<Record<string, string>>): {
  readonly port: JsPort;
  readonly calls: JsRequest[];
} {
  const calls: JsRequest[] = [];
  const port: JsPort = (request): JsOutcome => {
    calls.push(request);
    const source = request.libraries.map((url) => sources[url] ?? '').join('\n');
    try {
      const name = request.functionName;
      const factory = {
        namedNode: (uri: string) => facadeOf(iri(uri)),
        literal: (lex: string) => facadeOf(literal(lex)),
      };
      const shapes = request.purpose === 'function' ? undefined : request.shapes;
      const shacl = {
        nodeConformsToShape(node: Facade, shape: Facade): boolean {
          const answer = request.conformsToShape;
          if (answer === undefined) {
            throw new Error('SHACL.nodeConformsToShape is not available through this port');
          }
          return answer(node.term, shape.term);
        },
      };
      const produce = new Function(
        'TermFactory',
        '$data',
        '$shapes',
        'SHACL',
        `${source}\nreturn typeof ${name} === 'function' ? ${name} : undefined;`,
      ) as (...args: unknown[]) => unknown;
      const fn = produce(
        factory,
        graphOf(request.data),
        shapes === undefined ? undefined : graphOf(shapes),
        shacl,
      ) as ((...args: unknown[]) => unknown) | undefined;
      if (fn === undefined) {
        return { ok: false, code: 'function', detail: `no function ${name} was defined` };
      }
      const signature = /\(([^)]*)\)/.exec(fn.toString());
      const parameters = (signature?.[1] ?? '')
        .split(',')
        .map((parameter) => parameter.trim())
        .filter((parameter) => parameter.length > 0);
      const args = parameters.map((parameter) => {
        const term = request.bindings[parameter.replace(/^\$/, '')];
        return term === undefined ? undefined : facadeOf(term);
      });
      const raw = fn(...args);
      if (Array.isArray(raw)) {
        if (request.purpose === 'target') {
          return {
            ok: true,
            value: { kind: 'nodes', nodes: raw.map((item) => (item as Facade).term) },
          };
        }
        if (request.purpose === 'rule') {
          return {
            ok: true,
            value: {
              kind: 'triples',
              triples: raw.map((item) => {
                const parts = (
                  Array.isArray(item) ? item : [item.subject, item.predicate, item.object]
                ) as Facade[];
                return parts.map((part) => part.term) as [Term, Term, Term];
              }),
            },
          };
        }
      }
      if (request.purpose === 'function' && typeof raw === 'number') {
        return { ok: true, value: { kind: 'number', value: raw } };
      }
      if (
        request.purpose === 'function' &&
        raw !== null &&
        typeof raw === 'object' &&
        'term' in raw
      ) {
        return { ok: true, value: { kind: 'term', term: (raw as Facade).term } };
      }
      return { ok: true, value: toResult(raw) };
    } catch (error) {
      return { ok: false, code: 'exception', detail: String(error) };
    }
  };
  return { port, calls };
}

function shapeGraph(lines: readonly Quad[]): ShapesGraph {
  return readShapesGraph(lines);
}

/** A library declaration node reached from `owner` through `sh:jsLibrary`. */
function library(owner: Term, name = 'lib'): Quad[] {
  const node = ex(name);
  return [
    q(owner, sh('jsLibrary'), node),
    q(node, sh('jsLibraryURL'), literal(LIBRARY_URL, `${XSD}anyURI`)),
  ];
}

/** A node shape `ex:S` on `ex:alice` with a `sh:js` constraint calling function `fn`. */
function jsConstraintShape(fn = 'validate'): Quad[] {
  const js = ex('js');
  return [
    q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
    q(ex('S'), sh('targetNode'), ex('alice')),
    q(ex('S'), sh('targetNode'), ex('bob')),
    q(ex('S'), sh('js'), js),
    q(js, sh('jsFunctionName'), literal(fn)),
    ...library(js),
  ];
}

/** `ex:NameShape`: every focus node needs one `ex:name`. */
function nameShape(): Quad[] {
  return [
    q(ex('NameShape'), iri(`${RDF}type`), sh('NodeShape')),
    q(ex('NameShape'), sh('property'), ex('nameProperty')),
    q(ex('nameProperty'), sh('path'), ex('name')),
    q(ex('nameProperty'), sh('minCount'), literal('1', `${XSD}integer`)),
  ];
}

describe('the shapes graph and nodeConformsToShape a validation hands SHACL-JS (§3.3.2, §3.4)', () => {
  it('binds $shapes to the shapes quads only when the caller passes them', () => {
    const shapes = [...jsConstraintShape(), q(ex('S'), ex('marker'), ex('yes'))];
    const graph = shapeGraph(shapes);
    const source = `function validate() {
      var found = $shapes.find(null, TermFactory.namedNode('${EX}marker'), null);
      return found.next() !== null;
    }`;
    const withQuads = runtimePort({ [LIBRARY_URL]: source });
    const bound = validateShapes([], graph, { jsPort: withQuads.port, shapesQuads: shapes });
    expect(bound.conforms).toBe(true);
    expect(bound.failures).toBeUndefined();
    expect(withQuads.calls[0]?.shapes).toBe(shapes);

    // Without the quads the `ShapesGraph` value has no triples to show, so `$shapes` is unbound
    // and a script that reads it fails by name instead of seeing an empty graph.
    const withoutQuads = runtimePort({ [LIBRARY_URL]: source });
    const unbound = validateShapes([], graph, { jsPort: withoutQuads.port });
    expect(withoutQuads.calls[0]).not.toHaveProperty('shapes');
    expect(unbound.conforms).toBe(false);
    expect(unbound.failures).toEqual([
      expect.stringContaining('sh:js on I<https://example.test/S> was refused (exception)'),
    ]);
  });

  it('leaves $shapes undefined for a sh:JSFunction and still carries the §3.4 entry point', () => {
    const graph = shapeGraph([
      q(ex('Probe'), iri(`${RDF}type`), sh('JSFunction')),
      q(ex('Probe'), sh('jsFunctionName'), literal('probe')),
      ...library(ex('Probe')),
      q(ex('Probe'), sh('returnType'), iri(`${XSD}string`)),
    ]);
    const { port, calls } = runtimePort({
      [LIBRARY_URL]: 'function probe() { return typeof $shapes; }',
    });
    const outcome = callJsFunction(graph.jsFunctions ?? [], `${EX}Probe`, [], {
      jsPort: port,
      data: [],
    });
    expect(outcome).toEqual({ ok: true, kind: 'term', term: literal('undefined') });
    expect(calls[0]?.purpose).toBe('function');
    expect(calls[0]).not.toHaveProperty('shapes');
    expect(calls[0]).not.toHaveProperty('conformsToShape');
  });

  it('answers SHACL.nodeConformsToShape against the same shapes and data graphs', () => {
    const shapes = [...jsConstraintShape('hasName'), ...nameShape()];
    const graph = shapeGraph(shapes);
    const { port, calls } = runtimePort({
      [LIBRARY_URL]: `function hasName($this) {
        return SHACL.nodeConformsToShape($this, TermFactory.namedNode('${EX}NameShape'));
      }`,
    });
    const data: Quad[] = [
      q(ex('alice'), ex('name'), literal('Alice')),
      q(ex('bob'), ex('age'), literal('7', `${XSD}integer`)),
    ];
    const report = validateShapes(data, graph, { jsPort: port, shapesQuads: shapes });
    expect(report.failures).toBeUndefined();
    expect(report.conforms).toBe(false);
    expect(report.results).toEqual([
      {
        focusNode: ex('bob'),
        sourceConstraintComponent: 'sh:JSConstraintComponent',
        sourceShape: `I<${EX}S>`,
        severity: 'Violation',
        value: ex('bob'),
      },
    ]);
    expect(typeof calls[0]?.conformsToShape).toBe('function');
  });

  it('throws when asked about a shape the graph does not contain', () => {
    const graph = shapeGraph(jsConstraintShape());
    const { port, calls } = runtimePort({
      [LIBRARY_URL]: 'function validate($this) { return true; }',
    });
    validateShapes([], graph, { jsPort: port });
    const answer = calls[0]?.conformsToShape;
    expect(answer).toBeTypeOf('function');
    expect(() => answer?.(ex('alice'), ex('Missing'))).toThrow(
      `SHACL.nodeConformsToShape: I<${EX}Missing> is not a shape in this shapes graph`,
    );
  });

  it('joins a failure recorded by the nested validation to the outer report', () => {
    const shapes = [
      ...jsConstraintShape('usesOther'),
      q(ex('OtherShape'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('OtherShape'), sh('sparql'), ex('query')),
      q(
        ex('query'),
        sh('select'),
        literal('SELECT ?this WHERE { ?this ?p ?o }', 'http://www.w3.org/2001/XMLSchema#string'),
      ),
    ];
    const graph = shapeGraph(shapes);
    const { port } = runtimePort({
      [LIBRARY_URL]: `function usesOther($this) {
        return SHACL.nodeConformsToShape($this, TermFactory.namedNode('${EX}OtherShape'));
      }`,
    });
    const report = validateShapes([], graph, { jsPort: port, shapesQuads: shapes });
    expect(report.failures).toEqual([
      `sh:sparql on I<${EX}OtherShape> was not evaluated: no query port is bound`,
    ]);
    expect(report.conforms).toBe(false);
  });

  it('refuses nesting past the bound instead of recursing without end', () => {
    const shapes = jsConstraintShape('again');
    const graph = shapeGraph(shapes);
    const calls: JsRequest[] = [];
    const port: JsPort = (request) => {
      calls.push(request);
      const answer = request.conformsToShape;
      if (answer === undefined) {
        return { ok: false, code: 'unsupported', detail: 'no entry point' };
      }
      return { ok: true, value: { kind: 'boolean', value: answer(ex('alice'), ex('S')) } };
    };
    expect(() => validateShapes([], graph, { jsPort: port, shapesQuads: shapes })).toThrow(
      'SHACL.nodeConformsToShape was nested more than 32 deep',
    );
    // The failure surfaces from the innermost level outward: every frame of the chain was entered.
    expect(calls.length).toBe(33);
  });

  it('carries the shapes quads and the entry point into a custom target call', () => {
    const target = ex('target');
    const shapes = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('target'), target),
      q(target, iri(`${RDF}type`), sh('JSTarget')),
      q(target, sh('jsFunctionName'), literal('pick')),
      ...library(target, 'targetLibrary'),
      q(ex('S'), sh('property'), ex('nameProperty')),
      q(ex('nameProperty'), sh('path'), ex('name')),
      q(ex('nameProperty'), sh('minCount'), literal('1', `${XSD}integer`)),
    ];
    const graph = shapeGraph(shapes);
    const { port, calls } = runtimePort({
      [LIBRARY_URL]: 'function pick() { return []; }',
    });
    const report = validateShapes([], graph, { jsPort: port, shapesQuads: shapes });
    expect(report.failures).toBeUndefined();
    expect(calls[0]?.purpose).toBe('target');
    expect(calls[0]?.shapes).toBe(shapes);
    expect(typeof calls[0]?.conformsToShape).toBe('function');
  });

  it('carries the shapes quads and the entry point into a sh:JSValidator call', () => {
    const shapes = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), ex('tag'), literal('x')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('Comp'), sh('validator'), ex('v')),
      q(ex('v'), iri(`${RDF}type`), sh('JSValidator')),
      q(ex('v'), sh('jsFunctionName'), literal('checkTag')),
      ...library(ex('v'), 'validatorLibrary'),
    ];
    const graph = shapeGraph(shapes);
    const { port, calls } = runtimePort({
      [LIBRARY_URL]: 'function checkTag($this, $tag) { return true; }',
    });
    const report = validateShapes([], graph, { jsPort: port, shapesQuads: shapes });
    expect(report.failures).toBeUndefined();
    expect(report.conforms).toBe(true);
    expect(calls[0]?.purpose).toBe('constraint');
    expect(calls[0]?.shapes).toBe(shapes);
    expect(typeof calls[0]?.conformsToShape).toBe('function');
  });

  it('carries the shapes quads and the entry point into a sh:JSRule call', () => {
    const rule = ex('rule');
    const shapes = [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), sh('rule'), rule),
      q(rule, iri(`${RDF}type`), sh('JSRule')),
      q(rule, sh('jsFunctionName'), literal('derive')),
      ...library(rule, 'ruleLibrary'),
    ];
    const graph = shapeGraph(shapes);
    const { port, calls } = runtimePort({
      [LIBRARY_URL]: `function derive($this) {
        // The rule reads both globals: $shapes finds the rule's own focus target, and the §3.4
        // entry point confirms the focus node against the shape that owns the rule.
        var hasTarget = $shapes.find(null, TermFactory.namedNode('${SH}targetNode'), null).next() !== null;
        var conforms = SHACL.nodeConformsToShape($this, TermFactory.namedNode('${EX}S'));
        return hasTarget && conforms ? [[$this, TermFactory.namedNode('${EX}derived'), TermFactory.literal('yes')]] : [];
      }`,
    });
    const execution = executeRules([], graph, { jsPort: port, shapesQuads: shapes, trace: true });
    expect(execution.failures).toEqual([]);
    expect(execution.inferred).toEqual([q(ex('alice'), ex('derived'), literal('yes'))]);
    expect(calls[0]?.purpose).toBe('rule');
    expect(calls[0]?.shapes).toBe(shapes);
    expect(typeof calls[0]?.conformsToShape).toBe('function');
  });
});
