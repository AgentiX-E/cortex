import { describe, expect, it } from 'vitest';

import {
  blankFrom,
  callJsFunction,
  executeRules,
  iri,
  literal,
  readShapesGraph,
  validateShapes,
} from '../index.js';
import type { JsPort, JsRequest, JsResult, Quad, QueryPort, ShapesGraph, Term } from '../index.js';

const EX = 'https://example.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';

const ex = (name: string): Term => iri(`${EX}${name}`);
const sh = (name: string): Term => iri(`${SH}${name}`);
const q = (s: Term, p: Term, o: Term): Quad => ({ s, p, o });
const SHAPE = `I<${EX}S>`;
const LIBRARY_URL = 'https://example.test/validate.js';

/** A SHACL-JS term object as a JavaScript validator function reads it. */
type Facade = { readonly lex: string; readonly term: Term; readonly isURI: () => boolean };

function lexOf(term: Term): string {
  if (term.kind === 'iri' || term.kind === 'literal') return term.value;
  if (term.kind === 'blank') return `_:${term.label}`;
  return `<<${lexOf(term.subject)} ${term.predicate.value} ${lexOf(term.object)}>>`;
}

function facadeOf(term: Term): Facade {
  return { lex: lexOf(term), term, isURI: () => term.kind === 'iri' };
}

/** Convert the JavaScript return value into the port's closed result tree. */
function toResult(value: unknown): JsResult {
  if (typeof value === 'boolean') return { kind: 'boolean', value };
  if (typeof value === 'string') return { kind: 'string', value };
  if (Array.isArray(value)) return { kind: 'array', items: value.map((item) => toResult(item)) };
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const part = (input: unknown): Term | undefined =>
      input !== null && typeof input === 'object' && 'term' in input
        ? (input as { readonly term: Term }).term
        : undefined;
    const message = typeof record['message'] === 'string' ? record['message'] : undefined;
    const termValue = part(record['value']);
    const path = part(record['path']);
    return {
      kind: 'object',
      ...(message === undefined ? {} : { message }),
      ...(termValue === undefined ? {} : { value: termValue }),
      ...(path === undefined ? {} : { path }),
    };
  }
  return { kind: 'other' };
}

/**
 * A real JavaScript evaluator over `new Function`: library sources are concatenated and executed in
 * one scope, the named function is called with the bindings wrapped as SHACL-JS term objects, and
 * the return value is converted by `toResult`. No mocking: the test functions below are actual
 * JavaScript the engine runs, and the port is the same seam a browser or Node host binds.
 */
function scriptedPort(sources: Readonly<Record<string, string>>): {
  readonly port: JsPort;
  readonly calls: JsRequest[];
} {
  const calls: JsRequest[] = [];
  const port: JsPort = (request) => {
    calls.push(request);
    const missing = request.libraries.find((url) => !(url in sources));
    if (missing !== undefined) {
      return { ok: false, code: 'library', detail: `no source for ${missing}` };
    }
    const name = request.functionName;
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) {
      return { ok: false, code: 'function', detail: `${name} is not a JavaScript identifier` };
    }
    const factory = {
      namedNode: (uri: string) => facadeOf(iri(uri)),
      literal: (lex: string) => facadeOf(literal(lex)),
    };
    try {
      const source = request.libraries.map((url) => sources[url] ?? '').join('\n');
      const produce = new Function(
        'TermFactory',
        `${source}\nreturn typeof ${name} === 'function' ? ${name} : undefined;`,
      );
      const fn = produce(factory) as ((...args: unknown[]) => unknown) | undefined;
      if (fn === undefined) {
        return { ok: false, code: 'function', detail: `no function ${name} was defined` };
      }
      // SHACL-JS §5: a JavaScript parameter matches a variable name when its name is `$` plus that
      // variable name; a parameter the mapping does not bind is passed as `undefined`.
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
      if (request.purpose === 'target' && Array.isArray(raw)) {
        const nodes: Term[] = [];
        for (const item of raw) {
          if (item === null || typeof item !== 'object' || !('term' in item)) {
            return { ok: true, value: { kind: 'other' } };
          }
          nodes.push((item as Facade).term);
        }
        return { ok: true, value: { kind: 'nodes', nodes } };
      }
      if (request.purpose === 'rule' && Array.isArray(raw)) {
        const triples: [Term, Term, Term][] = [];
        for (const item of raw) {
          const parts: unknown[] | undefined = Array.isArray(item)
            ? item
            : item !== null && typeof item === 'object'
              ? [
                  (item as Record<string, unknown>)['subject'],
                  (item as Record<string, unknown>)['predicate'],
                  (item as Record<string, unknown>)['object'],
                ]
              : undefined;
          if (parts === undefined || parts.length !== 3) {
            return { ok: true, value: { kind: 'other' } };
          }
          const terms: Term[] = [];
          for (const part of parts) {
            if (part === null || typeof part !== 'object' || !('term' in part)) {
              return { ok: true, value: { kind: 'other' } };
            }
            terms.push((part as Facade).term);
          }
          triples.push(terms as [Term, Term, Term]);
        }
        return { ok: true, value: { kind: 'triples', triples } };
      }
      if (request.purpose === 'function') {
        // SHACL-JS §8.2: the JavaScript value a function returns, as the port's closed tree — a
        // Number, an RDF node object, a String or a Boolean; anything else is `other`.
        if (typeof raw === 'number') return { ok: true, value: { kind: 'number', value: raw } };
        if (raw !== null && typeof raw === 'object' && 'term' in raw) {
          return { ok: true, value: { kind: 'term', term: (raw as Facade).term } };
        }
      }
      return { ok: true, value: toResult(raw) };
    } catch (error) {
      return { ok: false, code: 'exception', detail: String(error) };
    }
  };
  return { port, calls };
}

function jsShape(
  options: {
    readonly functionName?: string | Term;
    readonly urls?: readonly string[];
    readonly message?: string;
    readonly deactivated?: boolean;
  } = {},
): Quad[] {
  const js = ex('js');
  const lines: Quad[] = [
    q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
    q(ex('S'), sh('targetNode'), ex('alice')),
    q(ex('S'), sh('js'), js),
  ];
  if (options.functionName === undefined) {
    lines.push(q(js, sh('jsFunctionName'), literal('validate')));
  } else if (typeof options.functionName === 'string') {
    lines.push(q(js, sh('jsFunctionName'), literal(options.functionName)));
  } else {
    lines.push(q(js, sh('jsFunctionName'), options.functionName));
  }
  const urls = options.urls ?? [LIBRARY_URL];
  for (let index = 0; index < urls.length; index += 1) {
    const library = ex(`library${index}`);
    lines.push(q(js, sh('jsLibrary'), library));
    lines.push(q(library, sh('jsLibraryURL'), literal(urls[index] as string, `${XSD}anyURI`)));
  }
  if (options.message !== undefined) lines.push(q(js, sh('message'), literal(options.message)));
  if (options.deactivated === true) {
    lines.push(q(js, sh('deactivated'), literal('true', `${XSD}boolean`)));
  }
  return lines;
}

function shapeOf(lines: readonly Quad[]): ShapesGraph {
  return readShapesGraph(lines);
}

describe('JavaScript-based constraints (SHACL-JS §6)', () => {
  it('maps false to one result on the value node and true to no result', () => {
    const graph = shapeOf(jsShape());
    const { port: passingPort } = scriptedPort({
      [LIBRARY_URL]: 'function validate() { return true; }',
    });
    const passing = validateShapes([], graph, { jsPort: passingPort });
    expect(passing.results).toEqual([]);
    expect(passing.failures).toBeUndefined();

    const { port } = scriptedPort({
      [LIBRARY_URL]: 'function validate($this, $value) { return false; }',
    });
    const data: Quad[] = [q(ex('alice'), ex('name'), literal('alice'))];
    const failing = validateShapes(data, graph, { jsPort: port });
    expect(failing.conforms).toBe(false);
    expect(failing.failures).toBeUndefined();
    expect(failing.results).toEqual([
      {
        focusNode: ex('alice'),
        sourceConstraintComponent: 'sh:JSConstraintComponent',
        sourceShape: SHAPE,
        severity: 'Violation',
        value: ex('alice'),
      },
    ]);
  });

  it('maps a string return to a message on the value node', () => {
    const graph = shapeOf(jsShape());
    const { port } = scriptedPort({
      [LIBRARY_URL]: 'function validate($this, $value) { return "not an alice"; }',
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report.results[0]?.message).toBe('not an alice');
    expect(report.results[0]?.value).toEqual(ex('alice'));
  });

  it('reads message, value and path off an object, and only a node shape takes the path', () => {
    const graph = shapeOf(jsShape());
    const { port } = scriptedPort({
      [LIBRARY_URL]:
        'function validate($this, $value) { return { message: "wrong", value: TermFactory.namedNode("https://example.test/other"), path: TermFactory.namedNode("https://example.test/label") }; }',
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report.results[0]).toEqual({
      focusNode: ex('alice'),
      resultPath: `${EX}label`,
      sourceConstraintComponent: 'sh:JSConstraintComponent',
      sourceShape: SHAPE,
      severity: 'Violation',
      value: ex('other'),
      message: 'wrong',
    });

    // The same object on a property shape keeps the shape's own path: §6.3 applies R.path only when
    // S is a node shape.
    const property = shapeOf([...jsShape(), q(ex('S'), sh('path'), ex('name'))]);
    const propertyReport = validateShapes([q(ex('alice'), ex('name'), literal('a'))], property, {
      jsPort: port,
    });
    expect(propertyReport.results[0]?.resultPath).toBe(`${EX}name`);
  });

  it('flattens an array into one result per member, with nested arrays included', () => {
    const graph = shapeOf(jsShape());
    const { port } = scriptedPort({
      [LIBRARY_URL]:
        'function validate($this, $value) { return ["first", ["second", { message: "third", value: $value }]]; }',
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report.results.map((result) => result.message)).toEqual(['first', 'second', 'third']);
    expect(report.results.map((result) => result.value)).toEqual([
      ex('alice'),
      ex('alice'),
      ex('alice'),
    ]);
  });

  it('calls the function once per value node of a property shape with this and value bound', () => {
    const graph = shapeOf([
      ...jsShape({ message: 'shape message' }),
      q(ex('S'), sh('path'), ex('name')),
    ]);
    const { port, calls } = scriptedPort({
      [LIBRARY_URL]:
        'function validate($this, $value) { return $value.lex === "x" ? "bad x" : true; }',
    });
    const data: Quad[] = [
      q(ex('alice'), ex('name'), literal('x')),
      q(ex('alice'), ex('name'), literal('y')),
    ];
    const report = validateShapes(data, graph, { jsPort: port });
    expect(calls.map((call) => call.bindings)).toEqual([
      { this: ex('alice'), value: literal('x') },
      { this: ex('alice'), value: literal('y') },
    ]);
    expect(calls[0]?.functionName).toBe('validate');
    expect(calls[0]?.libraries).toEqual([LIBRARY_URL]);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      focusNode: ex('alice'),
      resultPath: `${EX}name`,
      value: literal('x'),
      message: 'bad x',
      sourceConstraintComponent: 'sh:JSConstraintComponent',
    });
  });

  it('falls back to the constraint message and then the shape message for a false result', () => {
    const withConstraintMessage = shapeOf(jsShape({ message: 'constraint message' }));
    const { port } = scriptedPort({
      [LIBRARY_URL]: 'function validate() { return false; }',
    });
    expect(validateShapes([], withConstraintMessage, { jsPort: port }).results[0]?.message).toBe(
      'constraint message',
    );
    const shapeMessage = shapeOf([
      ...jsShape(),
      q(ex('S'), sh('message'), literal('shape message')),
    ]);
    expect(validateShapes([], shapeMessage, { jsPort: port }).results[0]?.message).toBe(
      'shape message',
    );
  });

  it('names a missing port, a refusal and an exception as failures', () => {
    const graph = shapeOf(jsShape());
    const noPort = validateShapes([], graph);
    expect(noPort.conforms).toBe(false);
    expect(noPort.failures).toEqual([
      `sh:js on ${SHAPE} was not evaluated: no JavaScript port is bound`,
    ]);

    const { port: refusing } = scriptedPort({});
    const refused = validateShapes([], graph, { jsPort: refusing });
    expect(refused.failures).toEqual([
      `sh:js on ${SHAPE} was refused (library): no source for ${LIBRARY_URL}`,
    ]);

    const { port: throwing } = scriptedPort({
      [LIBRARY_URL]: 'function validate($this, $value) { throw new Error("boom"); }',
    });
    const exception = validateShapes([], graph, { jsPort: throwing });
    expect(exception.conforms).toBe(false);
    expect(exception.failures?.[0]).toContain(
      `sh:js on ${SHAPE} was refused (exception): Error: boom`,
    );
  });

  it('refuses a missing function by name rather than treating it as conforming', () => {
    const graph = shapeOf(jsShape({ functionName: 'missing' }));
    const { port } = scriptedPort({ [LIBRARY_URL]: 'function validate() { return false; }' });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report.conforms).toBe(false);
    expect(report.failures).toEqual([
      `sh:js on ${SHAPE} was refused (function): no function missing was defined`,
    ]);
  });

  it('treats a return outside the result model as conforming', () => {
    const graph = shapeOf(jsShape());
    const { port } = scriptedPort({ [LIBRARY_URL]: 'function validate() { return 42; }' });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report).toMatchObject({ conforms: true, results: [] });
  });

  it('refuses malformed declarations with a named problem and no results', () => {
    const cases: readonly (readonly [string, Quad[]])[] = [
      [
        'the JavaScript constraint has no sh:jsFunctionName',
        (() => {
          const js = ex('js');
          return [
            q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
            q(ex('S'), sh('targetNode'), ex('alice')),
            q(ex('S'), sh('js'), js),
            q(js, sh('jsLibrary'), ex('lib')),
            q(ex('lib'), sh('jsLibraryURL'), literal(LIBRARY_URL, `${XSD}anyURI`)),
          ];
        })(),
      ],
      [
        'sh:js has more than one sh:jsFunctionName',
        [...jsShape(), q(ex('js'), sh('jsFunctionName'), literal('other'))],
      ],
      [
        'sh:jsFunctionName is not an xsd:string literal',
        jsShape({ functionName: literal('validate', `${XSD}integer`) }),
      ],
      ['sh:jsFunctionName is empty', jsShape({ functionName: '   ' })],
      [
        'the JavaScript constraint has no sh:jsLibrary',
        [
          q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
          q(ex('S'), sh('targetNode'), ex('alice')),
          q(ex('S'), sh('js'), ex('js')),
          q(ex('js'), sh('jsFunctionName'), literal('validate')),
        ],
      ],
      [
        'a sh:jsLibrary value is not a node',
        [...jsShape(), q(ex('js'), sh('jsLibrary'), literal('not a node'))],
      ],
      [
        'a sh:jsLibraryURL is not a literal',
        [...jsShape(), q(ex('library0'), sh('jsLibraryURL'), ex('url'))],
      ],
      [
        'sh:jsLibraryURL https://example.test/validate.js is not an xsd:anyURI literal',
        [
          ...jsShape(),
          q(ex('library0'), sh('jsLibraryURL'), literal(LIBRARY_URL, `${XSD}integer`)),
        ],
      ],
      [
        'the sh:jsLibrary closure has a cycle',
        [...jsShape(), q(ex('library0'), sh('jsLibrary'), ex('library0'))],
      ],
    ];
    const { port } = scriptedPort({ [LIBRARY_URL]: 'function validate() { return true; }' });
    for (const [problem, lines] of cases) {
      const report = validateShapes([], shapeOf(lines), { jsPort: port });
      expect(report.conforms).toBe(false);
      expect(report.results).toEqual([]);
      expect(report.failures).toEqual([`sh:js on ${SHAPE}: ${problem}`]);
    }
  });

  it('flattens nested libraries dependency-first and keeps each URL once', () => {
    const parent = ex('parent');
    const child = ex('child');
    const shared = 'https://example.test/shared.js';
    const graph = shapeOf([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), sh('js'), ex('js')),
      q(ex('js'), sh('jsFunctionName'), literal('validate')),
      q(ex('js'), sh('jsLibrary'), parent),
      q(parent, sh('jsLibraryURL'), literal('https://example.test/parent.js', `${XSD}anyURI`)),
      q(parent, sh('jsLibrary'), child),
      q(child, sh('jsLibraryURL'), literal(shared, `${XSD}anyURI`)),
      q(ex('js'), sh('jsLibrary'), child),
      q(ex('js'), sh('jsLibrary'), ex('again')),
      q(ex('again'), sh('jsLibraryURL'), literal(shared, `${XSD}anyURI`)),
    ]);
    const { port, calls } = scriptedPort({
      [shared]: 'function validate() { return true; }',
      'https://example.test/parent.js': '/* parent */',
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report.conforms).toBe(true);
    expect(calls[0]?.libraries).toEqual([shared, 'https://example.test/parent.js']);
  });

  it('honours sh:deactivated on a JavaScript constraint', () => {
    const graph = shapeOf(jsShape({ deactivated: true }));
    const { port, calls } = scriptedPort({
      [LIBRARY_URL]: 'function validate() { return false; }',
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report.conforms).toBe(true);
    expect(report.results).toEqual([]);
    expect(calls).toEqual([]);
  });
});

/** The quads of a `sh:JSTarget` declaration on `ex:S`, with an optional executable body. */
function jsTargetShape(
  options: {
    readonly functionName?: string | Term;
    readonly urls?: readonly string[];
  } = {},
): Quad[] {
  const target = ex('target');
  const lines: Quad[] = [
    q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
    q(ex('S'), sh('target'), target),
    q(target, iri(`${RDF}type`), sh('JSTarget')),
    q(target, sh('jsLibrary'), ex('jsTargetLibrary')),
    q(
      ex('jsTargetLibrary'),
      sh('jsLibraryURL'),
      literal((options.urls ?? [LIBRARY_URL])[0] as string, `${XSD}anyURI`),
    ),
    q(ex('S'), sh('property'), ex('nameProperty')),
    q(ex('nameProperty'), sh('path'), ex('name')),
    q(ex('nameProperty'), sh('minCount'), literal('1', `${XSD}integer`)),
  ];
  if (options.functionName === undefined) {
    lines.push(q(target, sh('jsFunctionName'), literal('target')));
  } else if (typeof options.functionName === 'string') {
    lines.push(q(target, sh('jsFunctionName'), literal(options.functionName)));
  } else {
    lines.push(q(target, sh('jsFunctionName'), options.functionName));
  }
  return lines;
}

/** A `sh:JSTargetType` with one required `country` and one optional `label` parameter. */
function jsTargetTypeShape(): Quad[] {
  const type = ex('ByCountry');
  return [
    q(type, iri(`${RDF}type`), sh('JSTargetType')),
    q(type, sh('jsFunctionName'), literal('byCountry')),
    q(type, sh('jsLibrary'), ex('jsTargetLibrary')),
    q(ex('jsTargetLibrary'), sh('jsLibraryURL'), literal(LIBRARY_URL, `${XSD}anyURI`)),
    q(type, sh('parameter'), ex('countryParam')),
    q(ex('countryParam'), sh('path'), ex('country')),
    q(type, sh('parameter'), ex('labelParam')),
    q(ex('labelParam'), sh('path'), ex('label')),
    q(ex('labelParam'), sh('optional'), literal('true', `${XSD}boolean`)),
    q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
    q(ex('S'), sh('property'), ex('nameProperty')),
    q(ex('nameProperty'), sh('path'), ex('name')),
    q(ex('nameProperty'), sh('minCount'), literal('1', `${XSD}integer`)),
  ];
}

describe('JavaScript-based custom targets (SHACL-JS §10)', () => {
  it('runs a sh:JSTarget against the data graph and validates the returned nodes as focus', () => {
    const graph = shapeOf(jsTargetShape());
    const data: Quad[] = [q(ex('alice'), ex('name'), literal('alice'))];
    const { port, calls } = scriptedPort({
      [LIBRARY_URL]:
        'function target() { return [TermFactory.namedNode("https://example.test/bob")]; }',
    });
    const report = validateShapes(data, graph, { jsPort: port });
    expect(report.conforms).toBe(false);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      focusNode: ex('bob'),
      sourceShape: `I<${EX}nameProperty>`,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      purpose: 'target',
      functionName: 'target',
      libraries: [LIBRARY_URL],
      bindings: {},
    });
    expect(calls[0]?.data).toEqual(data);
  });

  it('binds sh:JSTargetType parameters by local name and keeps their order deterministic', () => {
    const graph = shapeOf([
      ...jsTargetTypeShape(),
      q(ex('S'), sh('target'), ex('target')),
      q(ex('target'), iri(`${RDF}type`), ex('ByCountry')),
      q(ex('target'), ex('country'), ex('germany')),
      q(ex('target'), ex('label'), literal('german')),
    ]);
    const { port, calls } = scriptedPort({
      [LIBRARY_URL]:
        'function byCountry($country, $label) { return $country.lex === "https://example.test/germany" && $label.lex === "german" ? [TermFactory.namedNode("https://example.test/bob")] : []; }',
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(calls[0]?.bindings).toEqual({ country: ex('germany'), label: literal('german') });
    expect(calls[0]?.purpose).toBe('target');
    expect(report.results.map((result) => result.focusNode)).toEqual([ex('bob')]);
  });

  it('inherits a target type through rdfs:subClassOf', () => {
    const graph = shapeOf([
      ...jsTargetTypeShape(),
      q(ex('SubCountry'), iri(`${RDFS}subClassOf`), ex('ByCountry')),
      q(ex('S'), sh('target'), ex('target')),
      q(ex('target'), iri(`${RDF}type`), ex('SubCountry')),
      q(ex('target'), ex('country'), ex('germany')),
    ]);
    const { port, calls } = scriptedPort({
      [LIBRARY_URL]:
        'function byCountry($country) { return [TermFactory.namedNode("https://example.test/bob")]; }',
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(calls[0]?.bindings).toEqual({ country: ex('germany') });
    expect(report.results.map((result) => result.focusNode)).toEqual([ex('bob')]);
  });

  it('skips a target type instance that omits a required parameter', () => {
    const graph = shapeOf([
      ...jsTargetTypeShape(),
      q(ex('S'), sh('target'), ex('target')),
      q(ex('target'), iri(`${RDF}type`), ex('ByCountry')),
    ]);
    const { port, calls } = scriptedPort({
      [LIBRARY_URL]: 'function byCountry() { return []; }',
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report).toMatchObject({ conforms: true, results: [] });
    expect(report.failures).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('omits an absent optional parameter and passes a blank-node parameter value through', () => {
    const graph = shapeOf([
      ...jsTargetTypeShape(),
      q(ex('S'), sh('target'), ex('target')),
      q(ex('target'), iri(`${RDF}type`), ex('ByCountry')),
      q(ex('target'), ex('country'), blankFrom('country')),
    ]);
    const { port, calls } = scriptedPort({
      [LIBRARY_URL]:
        'function byCountry($country) { return $country.isURI() ? [] : [TermFactory.namedNode("https://example.test/bob")]; }',
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(calls[0]?.bindings).toEqual({ country: blankFrom('country') });
    expect(report.results.map((result) => result.focusNode)).toEqual([ex('bob')]);
  });

  it('reports a repeated target parameter as a named failure', () => {
    const graph = shapeOf([
      ...jsTargetTypeShape(),
      q(ex('S'), sh('target'), ex('target')),
      q(ex('target'), iri(`${RDF}type`), ex('ByCountry')),
      q(ex('target'), ex('country'), ex('germany')),
      q(ex('target'), ex('country'), ex('france')),
    ]);
    const { port } = scriptedPort({ [LIBRARY_URL]: 'function byCountry() { return []; }' });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report.conforms).toBe(false);
    expect(report.failures).toEqual([
      `sh:target on ${SHAPE}: the target sets more than one value for country`,
    ]);
  });

  it('reports malformed sh:JSTarget and sh:JSTargetType declarations by name', () => {
    const jsFunctionName = `${SH}jsFunctionName`;
    const withoutFunctionName = (lines: readonly Quad[]): Quad[] =>
      lines.filter((quad) => !(quad.p.kind === 'iri' && quad.p.value === jsFunctionName));
    const noName = shapeOf(withoutFunctionName(jsTargetShape()));
    const { port } = scriptedPort({ [LIBRARY_URL]: 'function target() { return []; }' });
    expect(validateShapes([], noName, { jsPort: port }).failures).toEqual([
      `sh:target on ${SHAPE}: the JavaScript target has no sh:jsFunctionName`,
    ]);

    const duplicate = shapeOf([
      ...jsTargetShape(),
      q(ex('target'), sh('jsFunctionName'), literal('other')),
    ]);
    expect(validateShapes([], duplicate, { jsPort: port }).failures).toEqual([
      `sh:target on ${SHAPE}: sh:JSTarget has more than one sh:jsFunctionName`,
    ]);

    const badType = shapeOf([
      ...withoutFunctionName(jsTargetTypeShape()),
      q(ex('S'), sh('target'), ex('target')),
      q(ex('target'), iri(`${RDF}type`), ex('ByCountry')),
      q(ex('target'), ex('country'), ex('germany')),
    ]);
    expect(validateShapes([], badType, { jsPort: port }).failures).toEqual([
      `sh:target on ${SHAPE}: the JavaScript target type ${EX}ByCountry has no sh:jsFunctionName`,
    ]);
  });

  it('names a missing port, a refusal and a non-node-list result as failures', () => {
    const graph = shapeOf(jsTargetShape());
    const noPort = validateShapes([], graph);
    expect(noPort.conforms).toBe(false);
    expect(noPort.failures).toEqual([
      `sh:target on ${SHAPE} was not evaluated: no JavaScript port is bound`,
    ]);

    const { port: refusing } = scriptedPort({});
    expect(validateShapes([], graph, { jsPort: refusing }).failures).toEqual([
      `sh:target on ${SHAPE} was refused (library): no source for ${LIBRARY_URL}`,
    ]);

    const { port: booleanPort } = scriptedPort({
      [LIBRARY_URL]: 'function target() { return true; }',
    });
    expect(validateShapes([], graph, { jsPort: booleanPort }).failures).toEqual([
      `sh:target on ${SHAPE} returned a boolean JavaScript result rather than a node list`,
    ]);
  });

  it('reports a node list returned to a constraint call as a failure', () => {
    const graph = shapeOf(jsShape());
    const port: JsPort = () => ({ ok: true, value: { kind: 'nodes', nodes: [ex('alice')] } });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report.conforms).toBe(false);
    expect(report.failures).toEqual([
      `sh:js on ${SHAPE} returned a node list for a constraint call`,
    ]);
  });
});

/** The quads of a `sh:JSRule` linked from `ex:S`, with an optional executable body. */
function jsRuleShape(
  options: {
    readonly functionName?: string | Term;
    readonly urls?: readonly string[];
    readonly global?: boolean;
    readonly extraTypes?: readonly Term[];
  } = {},
): Quad[] {
  const rule = ex('rule');
  const lines: Quad[] = [
    q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
    q(ex('S'), sh('targetNode'), ex('alice')),
    q(rule, iri(`${RDF}type`), sh('JSRule')),
    ...(options.extraTypes ?? []).map((type) => q(rule, iri(`${RDF}type`), type)),
  ];
  if (options.global !== true) lines.push(q(ex('S'), sh('rule'), rule));
  if (options.functionName === undefined) {
    lines.push(q(rule, sh('jsFunctionName'), literal('computeArea')));
  } else if (typeof options.functionName === 'string') {
    lines.push(q(rule, sh('jsFunctionName'), literal(options.functionName)));
  } else {
    lines.push(q(rule, sh('jsFunctionName'), options.functionName));
  }
  const urls = options.urls ?? [LIBRARY_URL];
  for (let index = 0; index < urls.length; index += 1) {
    const library = ex(`ruleLibrary${index}`);
    lines.push(q(rule, sh('jsLibrary'), library));
    lines.push(q(library, sh('jsLibraryURL'), literal(urls[index] as string, `${XSD}anyURI`)));
  }
  return lines;
}

describe('JavaScript rules (SHACL-JS §9)', () => {
  const AREA = `${EX}area`;

  it('infers the returned triples and calls the port with this bound to the focus node', () => {
    const graph = shapeOf(jsRuleShape());
    const data: Quad[] = [q(ex('alice'), ex('width'), literal('7'))];
    const { port, calls } = scriptedPort({
      [LIBRARY_URL]: `function computeArea($this) {
        return [[$this, TermFactory.namedNode('${AREA}'), TermFactory.literal('56')]];
      }`,
    });
    const execution = executeRules(data, graph, { jsPort: port, trace: true });
    expect(execution.failures).toEqual([]);
    expect(execution.inferred).toEqual([q(ex('alice'), ex('area'), literal('56'))]);
    expect(calls[0]).toEqual({
      purpose: 'rule',
      functionName: 'computeArea',
      libraries: [LIBRARY_URL],
      bindings: { this: ex('alice') },
      data,
      // §3.4: every validation-time call carries the nodeConformsToShape entry point.
      conformsToShape: expect.any(Function),
    });
    expect(execution.trace?.applications[0]).toMatchObject({
      rule: `I<${EX}rule>`,
      kind: 'js',
      focus: ex('alice'),
    });
    expect(execution.trace?.applications.every((entry) => entry.kind === 'js')).toBe(true);
  });

  it('accepts an object member beside a triple array member', () => {
    const graph = shapeOf(jsRuleShape());
    const { port } = scriptedPort({
      [LIBRARY_URL]: `function computeArea($this) {
        return [
          [$this, TermFactory.namedNode('${AREA}'), TermFactory.literal('56')],
          { subject: $this, predicate: TermFactory.namedNode('${EX}unit'), object: TermFactory.literal('cm2') },
        ];
      }`,
    });
    const execution = executeRules([], graph, { jsPort: port });
    expect(execution.failures).toEqual([]);
    expect(execution.inferred).toEqual([
      q(ex('alice'), ex('area'), literal('56')),
      q(ex('alice'), ex('unit'), literal('cm2')),
    ]);
  });

  it('infers nothing and fails nothing when a rule returns an empty array', () => {
    const graph = shapeOf(jsRuleShape());
    const { port } = scriptedPort({ [LIBRARY_URL]: 'function computeArea() { return []; }' });
    const execution = executeRules([], graph, { jsPort: port });
    expect(execution.inferred).toEqual([]);
    expect(execution.failures).toEqual([]);
  });

  it('runs a global sh:JSRule once with no focus binding', () => {
    const graph = shapeOf(jsRuleShape({ global: true }));
    const { port, calls } = scriptedPort({
      [LIBRARY_URL]: `function computeArea() {
        return [[TermFactory.namedNode('${EX}summary'), TermFactory.namedNode('${EX}count'), TermFactory.literal('1')]];
      }`,
    });
    const execution = executeRules([], graph, { jsPort: port });
    expect(execution.failures).toEqual([]);
    expect(execution.inferred).toEqual([q(ex('summary'), ex('count'), literal('1'))]);
    expect(calls[0]).toMatchObject({ purpose: 'rule', bindings: {} });
  });

  it('names malformed JavaScript rule declarations', () => {
    const { port } = scriptedPort({ [LIBRARY_URL]: 'function computeArea() { return []; }' });
    const noName = shapeOf(
      jsRuleShape().filter(
        (quad) => !(quad.p.kind === 'iri' && quad.p.value === `${SH}jsFunctionName`),
      ),
    );
    expect(executeRules([], noName, { jsPort: port }).failures).toEqual([
      `sh:rule on ${SHAPE}: the JavaScript rule has no sh:jsFunctionName`,
    ]);
    const noLibrary = shapeOf(
      jsRuleShape().filter((quad) => !(quad.p.kind === 'iri' && quad.p.value === `${SH}jsLibrary`)),
    );
    expect(executeRules([], noLibrary, { jsPort: port }).failures).toEqual([
      `sh:rule on ${SHAPE}: the JavaScript rule has no sh:jsLibrary`,
    ]);
  });

  it('refuses a rule typed as both a JavaScript rule and another rule type', () => {
    const graph = shapeOf(jsRuleShape({ extraTypes: [sh('TripleRule')] }));
    const { port } = scriptedPort({ [LIBRARY_URL]: 'function computeArea() { return []; }' });
    expect(executeRules([], graph, { jsPort: port }).failures).toEqual([
      `sh:rule on ${SHAPE}: the rule has more than one rule type`,
    ]);
  });

  it('names a missing port, a refusal and a non-triple result', () => {
    const graph = shapeOf(jsRuleShape());
    expect(executeRules([], graph).failures).toEqual([
      `sh:rule on ${SHAPE} was not executed: no JavaScript port is bound`,
    ]);
    const { port: refusing } = scriptedPort({});
    expect(executeRules([], graph, { jsPort: refusing }).failures).toEqual([
      `sh:rule on ${SHAPE} was refused (library): no source for ${LIBRARY_URL}`,
    ]);
    const { port: booleanPort } = scriptedPort({
      [LIBRARY_URL]: 'function computeArea() { return true; }',
    });
    expect(executeRules([], graph, { jsPort: booleanPort }).failures).toEqual([
      `sh:rule on ${SHAPE} returned a boolean JavaScript result rather than a triple list`,
    ]);
    const nodePort: JsPort = () => ({ ok: true, value: { kind: 'nodes', nodes: [ex('alice')] } });
    expect(executeRules([], graph, { jsPort: nodePort }).failures).toEqual([
      `sh:rule on ${SHAPE} returned a nodes JavaScript result rather than a triple list`,
    ]);
  });

  it('refuses a returned triple with an invalid subject or predicate and infers nothing', () => {
    const graph = shapeOf(jsRuleShape());
    const literalSubject: JsPort = () => ({
      ok: true,
      value: {
        kind: 'triples',
        triples: [
          [ex('alice'), ex('area'), literal('56')],
          [literal('alice'), ex('area'), literal('56')],
        ],
      },
    });
    const first = executeRules([], graph, { jsPort: literalSubject });
    expect(first.inferred).toEqual([]);
    expect(first.failures).toEqual([
      `sh:rule on ${SHAPE} returned a triple whose subject is not an IRI or blank node`,
    ]);
    const literalPredicate: JsPort = () => ({
      ok: true,
      value: { kind: 'triples', triples: [[ex('alice'), literal('area'), literal('56')]] },
    });
    const second = executeRules([], graph, { jsPort: literalPredicate });
    expect(second.inferred).toEqual([]);
    expect(second.failures).toEqual([
      `sh:rule on ${SHAPE} returned a triple whose predicate is not an IRI`,
    ]);
  });

  it('runs a sh:JSRule under sh:entailment sh:Rules when validation is given a port', () => {
    const graph = shapeOf([
      ...jsRuleShape(),
      q(ex('sg'), sh('entailment'), sh('Rules')),
      q(ex('M'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('M'), sh('targetNode'), ex('alice')),
      q(ex('M'), sh('property'), ex('areaShape')),
      q(ex('areaShape'), sh('path'), ex('area')),
      q(ex('areaShape'), sh('minCount'), literal('1', `${XSD}integer`)),
    ]);
    const { port } = scriptedPort({
      [LIBRARY_URL]: `function computeArea($this) {
        return [[$this, TermFactory.namedNode('${AREA}'), TermFactory.literal('56')]];
      }`,
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report.failures).toBeUndefined();
    expect(report.conforms).toBe(true);
    const withoutPort = validateShapes([], graph);
    expect(withoutPort.conforms).toBe(false);
    expect(withoutPort.failures).toEqual([
      `sh:rule on ${SHAPE} was not executed: no JavaScript port is bound`,
    ]);
  });

  it('reports a triple list returned to a constraint call as a failure', () => {
    const graph = shapeOf(jsShape());
    const port: JsPort = () => ({
      ok: true,
      value: { kind: 'triples', triples: [[ex('alice'), ex('area'), literal('56')]] },
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report.conforms).toBe(false);
    expect(report.failures).toEqual([
      `sh:js on ${SHAPE} returned a triple list for a constraint call`,
    ]);
  });
});

/**
 * A component `ex:Comp` with one mandatory parameter `ex:maxLength` and a `sh:JSValidator` in the
 * chosen slot. `propertyShape` turns `ex:S` into a property shape on `ex:label`; the validator
 * names the function `hasMaxLength` and carries one library.
 */
function jsComponentShape(
  options: {
    readonly slot?: 'validator' | 'nodeValidator' | 'propertyValidator';
    readonly propertyShape?: boolean;
    readonly validatorMessage?: string;
    readonly shapeMessage?: string;
  } = {},
): Quad[] {
  const lines: Quad[] = [
    q(
      ex('S'),
      iri(`${RDF}type`),
      options.propertyShape === true ? sh('PropertyShape') : sh('NodeShape'),
    ),
    q(ex('S'), sh('targetNode'), ex('alice')),
    q(ex('S'), ex('maxLength'), literal('5', `${XSD}integer`)),
    q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
    q(ex('Comp'), sh('parameter'), ex('p1')),
    q(ex('p1'), sh('path'), ex('maxLength')),
    q(ex('Comp'), sh(options.slot ?? 'validator'), ex('v')),
    q(ex('v'), iri(`${RDF}type`), sh('JSValidator')),
    q(ex('v'), sh('jsFunctionName'), literal('hasMaxLength')),
    q(ex('v'), sh('jsLibrary'), ex('validatorLibrary')),
    q(ex('validatorLibrary'), sh('jsLibraryURL'), literal(LIBRARY_URL, `${XSD}anyURI`)),
  ];
  if (options.propertyShape === true) lines.push(q(ex('S'), sh('path'), ex('label')));
  if (options.validatorMessage !== undefined) {
    lines.push(q(ex('v'), sh('message'), literal(options.validatorMessage)));
  }
  if (options.shapeMessage !== undefined) {
    lines.push(q(ex('S'), sh('message'), literal(options.shapeMessage)));
  }
  return lines;
}

describe('JavaScript constraint components (SHACL-JS §7)', () => {
  const COMPONENT = `${EX}Comp`;

  it('runs a sh:JSValidator over a node shape with the component parameter bound', () => {
    const graph = shapeOf(
      jsComponentShape({ validatorMessage: 'Value has more than {$maxLength} characters' }),
    );
    expect(graph.ignored).toEqual([]);
    expect(graph.shapes.map((shape) => shape.id)).toEqual([SHAPE]);
    const { port, calls } = scriptedPort({
      [LIBRARY_URL]:
        'function hasMaxLength($value, $maxLength) { return $value.lex.length <= $maxLength.lex; }',
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report.conforms).toBe(false);
    expect(report.failures).toBeUndefined();
    expect(report.results).toEqual([
      {
        focusNode: ex('alice'),
        sourceConstraintComponent: COMPONENT,
        sourceShape: SHAPE,
        severity: 'Violation',
        value: ex('alice'),
        message: 'Value has more than 5 characters',
      },
    ]);
    expect(calls[0]).toEqual({
      purpose: 'constraint',
      functionName: 'hasMaxLength',
      libraries: [LIBRARY_URL],
      bindings: {
        this: ex('alice'),
        value: ex('alice'),
        maxLength: literal('5', `${XSD}integer`),
      },
      data: [],
      conformsToShape: expect.any(Function),
    });
  });

  it('runs a sh:validator JavaScript validator over every value node of a property shape', () => {
    const graph = shapeOf(jsComponentShape({ propertyShape: true }));
    const { port, calls } = scriptedPort({
      [LIBRARY_URL]:
        'function hasMaxLength($value, $maxLength) { return $value.lex.length <= $maxLength.lex ? true : "too long: " + $value.lex; }',
    });
    const data: Quad[] = [
      q(ex('alice'), ex('label'), literal('ok')),
      q(ex('alice'), ex('label'), literal('too long a label')),
    ];
    const report = validateShapes(data, graph, { jsPort: port });
    expect(report.failures).toBeUndefined();
    expect(report.conforms).toBe(false);
    expect(report.results).toEqual([
      {
        focusNode: ex('alice'),
        resultPath: `${EX}label`,
        sourceConstraintComponent: COMPONENT,
        sourceShape: SHAPE,
        severity: 'Violation',
        value: literal('too long a label'),
        message: 'too long: too long a label',
      },
    ]);
    expect(calls.map((call) => call.bindings)).toEqual([
      { this: ex('alice'), value: literal('ok'), maxLength: literal('5', `${XSD}integer`) },
      {
        this: ex('alice'),
        value: literal('too long a label'),
        maxLength: literal('5', `${XSD}integer`),
      },
    ]);
  });

  it('runs a sh:propertyValidator once per focus node with the path term bound', () => {
    const graph = shapeOf(jsComponentShape({ slot: 'propertyValidator', propertyShape: true }));
    const { port, calls } = scriptedPort({
      [LIBRARY_URL]:
        'function hasMaxLength($this, $path) { return $path.lex === "https://example.test/label" ? false : true; }',
    });
    const data: Quad[] = [
      q(ex('alice'), ex('label'), literal('ok')),
      q(ex('alice'), ex('label'), literal('a second value')),
    ];
    const report = validateShapes(data, graph, { jsPort: port });
    expect(report.failures).toBeUndefined();
    expect(report.conforms).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      purpose: 'constraint',
      functionName: 'hasMaxLength',
      libraries: [LIBRARY_URL],
      bindings: {
        this: ex('alice'),
        maxLength: literal('5', `${XSD}integer`),
        path: ex('label'),
      },
    });
    expect(calls[0]?.data).toEqual(expect.arrayContaining(data));
    expect(report.results).toEqual([
      {
        focusNode: ex('alice'),
        resultPath: `${EX}label`,
        sourceConstraintComponent: COMPONENT,
        sourceShape: SHAPE,
        severity: 'Violation',
      },
    ]);
  });

  it('reads objects and arrays from a sh:nodeValidator and lets an object path override a node shape', () => {
    const graph = shapeOf(jsComponentShape({ slot: 'nodeValidator' }));
    const { port } = scriptedPort({
      [LIBRARY_URL]: `function hasMaxLength($this) {
        return [
          { message: "first", value: TermFactory.namedNode("${EX}other"), path: TermFactory.namedNode("${EX}p") },
          "second",
        ];
      }`,
    });
    const report = validateShapes([], graph, { jsPort: port });
    expect(report.failures).toBeUndefined();
    expect(report.results).toEqual([
      {
        focusNode: ex('alice'),
        sourceConstraintComponent: COMPONENT,
        sourceShape: SHAPE,
        severity: 'Violation',
        value: ex('alice'),
        message: 'second',
      },
      {
        focusNode: ex('alice'),
        resultPath: `${EX}p`,
        sourceConstraintComponent: COMPONENT,
        sourceShape: SHAPE,
        severity: 'Violation',
        value: ex('other'),
        message: 'first',
      },
    ]);
  });

  it('falls back to the shape message and lets a returned message override the template', () => {
    const fallback = shapeOf(jsComponentShape({ shapeMessage: 'shape says' }));
    const { port: falsePort } = scriptedPort({
      [LIBRARY_URL]: 'function hasMaxLength() { return false; }',
    });
    expect(validateShapes([], fallback, { jsPort: falsePort }).results[0]?.message).toBe(
      'shape says',
    );

    const templated = shapeOf(
      jsComponentShape({ validatorMessage: 'too long: {$value}', shapeMessage: 'shape says' }),
    );
    const { port: objectPort } = scriptedPort({
      [LIBRARY_URL]: 'function hasMaxLength() { return { message: "object says" }; }',
    });
    const report = validateShapes([], templated, { jsPort: objectPort });
    expect(report.results[0]?.message).toBe('object says');
  });

  it('names malformed JavaScript validator declarations', () => {
    const { port } = scriptedPort({
      [LIBRARY_URL]: 'function hasMaxLength() { return true; }',
    });
    const noName = shapeOf(
      jsComponentShape().filter(
        (quad) => !(quad.p.kind === 'iri' && quad.p.value === `${SH}jsFunctionName`),
      ),
    );
    expect(validateShapes([], noName, { jsPort: port }).failures).toEqual([
      `sh:custom constraint ${COMPONENT} on ${SHAPE}: the JavaScript validator has no sh:jsFunctionName`,
    ]);
    const noLibrary = shapeOf(
      jsComponentShape().filter(
        (quad) => !(quad.p.kind === 'iri' && quad.p.value === `${SH}jsLibrary`),
      ),
    );
    expect(validateShapes([], noLibrary, { jsPort: port }).failures).toEqual([
      `sh:custom constraint ${COMPONENT} on ${SHAPE}: the JavaScript validator has no sh:jsLibrary`,
    ]);
  });

  it('names a missing port and a port refusal', () => {
    const graph = shapeOf(jsComponentShape());
    expect(validateShapes([], graph).failures).toEqual([
      `sh:custom constraint ${COMPONENT} on ${SHAPE} was not evaluated: no JavaScript port is bound`,
    ]);
    const { port } = scriptedPort({});
    expect(validateShapes([], graph, { jsPort: port }).failures).toEqual([
      `sh:custom constraint ${COMPONENT} on ${SHAPE} was refused (library): no source for ${LIBRARY_URL}`,
    ]);
  });

  it('refuses a node list or triple list returned to a JavaScript validator call', () => {
    const graph = shapeOf(jsComponentShape());
    const nodePort: JsPort = () => ({
      ok: true,
      value: { kind: 'nodes', nodes: [ex('alice')] },
    });
    expect(validateShapes([], graph, { jsPort: nodePort }).failures).toEqual([
      `sh:custom constraint ${COMPONENT} on ${SHAPE} returned a node list for a constraint call`,
    ]);
    const triplePort: JsPort = () => ({
      ok: true,
      value: { kind: 'triples', triples: [[ex('alice'), ex('area'), literal('56')]] },
    });
    expect(validateShapes([], graph, { jsPort: triplePort }).failures).toEqual([
      `sh:custom constraint ${COMPONENT} on ${SHAPE} returned a triple list for a constraint call`,
    ]);
  });

  it('serves SPARQL and JavaScript validators of one component side by side', () => {
    const graph = shapeOf([
      ...jsComponentShape({ validatorMessage: 'too long' }),
      q(ex('P'), iri(`${RDF}type`), sh('PropertyShape')),
      q(ex('P'), sh('targetNode'), ex('alice')),
      q(ex('P'), sh('path'), ex('label')),
      q(ex('P'), ex('maxLength'), literal('5', `${XSD}integer`)),
      q(ex('Comp'), sh('propertyValidator'), ex('vSql')),
      q(ex('vSql'), iri(`${RDF}type`), sh('SPARQLSelectValidator')),
      q(ex('vSql'), sh('select'), literal('SELECT $this WHERE { $this ?p ?o }')),
    ]);
    const { port: jsPort, calls } = scriptedPort({
      [LIBRARY_URL]: 'function hasMaxLength() { return false; }',
    });
    const queries: string[] = [];
    const queryPort: QueryPort = (request) => {
      queries.push(request.query);
      return { ok: true, kind: 'select', variables: [], rows: [] };
    };
    const report = validateShapes([], graph, { jsPort, queryPort });
    expect(report.failures).toBeUndefined();
    expect(report.conforms).toBe(false);
    expect(calls.map((call) => call.functionName)).toEqual(['hasMaxLength']);
    expect(queries).toEqual(['SELECT $this WHERE { $this ?p ?o }']);
    expect(report.results.map((result) => result.sourceShape)).toEqual([SHAPE]);
  });
});

const SQUARE = `${EX}square`;
const SQUARE_LIBRARY = 'https://example.test/square.js';

/**
 * The SHACL-JS §8.1 function declaration: `ex:square` over `ex:number`, returning `xsd:integer`.
 *
 * `returnType` default is `xsd:integer`; `null` states none; `functionName: null` and
 * `library: false` omit the pieces a malformed declaration is missing.
 */
function jsFunctionShape(
  options: {
    readonly returnType?: Term | null;
    readonly returnTypes?: readonly Term[];
    readonly parameters?: readonly {
      readonly name: string;
      readonly id?: string;
      readonly optional?: boolean;
      readonly order?: string;
    }[];
    readonly functionName?: string | null;
    readonly library?: boolean;
  } = {},
): Quad[] {
  const fn = ex('square');
  const lines: Quad[] = [q(fn, iri(`${RDF}type`), sh('JSFunction'))];
  for (const parameter of options.parameters ?? [{ name: 'number' }]) {
    const node = blankFrom('square', parameter.id ?? parameter.name);
    lines.push(q(fn, sh('parameter'), node));
    lines.push(q(node, sh('path'), ex(parameter.name)));
    if (parameter.optional === true) {
      lines.push(q(node, sh('optional'), literal('true', `${XSD}boolean`)));
    }
    if (parameter.order !== undefined) {
      lines.push(q(node, sh('order'), literal(parameter.order, `${XSD}integer`)));
    }
  }
  if (options.returnTypes !== undefined) {
    for (const returnType of options.returnTypes) {
      lines.push(q(fn, sh('returnType'), returnType));
    }
  } else if (options.returnType === undefined) {
    lines.push(q(fn, sh('returnType'), iri(`${XSD}integer`)));
  } else if (options.returnType !== null) {
    lines.push(q(fn, sh('returnType'), options.returnType));
  }
  if (options.functionName !== null) {
    lines.push(q(fn, sh('jsFunctionName'), literal(options.functionName ?? 'square')));
  }
  if (options.library !== false) {
    lines.push(q(fn, sh('jsLibrary'), ex('squareLibrary')));
    lines.push(q(ex('squareLibrary'), sh('jsLibraryURL'), literal(SQUARE_LIBRARY, `${XSD}anyURI`)));
  }
  return lines;
}

describe('JavaScript functions (SHACL-JS §8)', () => {
  it('reads the §8.1 declaration and keeps its parameter node out of the shapes', () => {
    const graph = shapeOf(jsFunctionShape());
    expect(graph.shapes).toEqual([]);
    expect(graph.ignored).toEqual([]);
    expect(graph.jsFunctions).toEqual([
      {
        id: SQUARE,
        functionName: 'square',
        libraries: [SQUARE_LIBRARY],
        parameters: [{ name: 'number', path: `${EX}number`, optional: false }],
        returnType: `${XSD}integer`,
      },
    ]);
  });

  it('orders parameters by local name, and by sh:order with a zero default once one states it', () => {
    const named = shapeOf(jsFunctionShape({ parameters: [{ name: 'y' }, { name: 'x' }] }));
    expect(named.jsFunctions?.[0]?.parameters.map((parameter) => parameter.name)).toEqual([
      'x',
      'y',
    ]);
    const ordered = shapeOf(
      jsFunctionShape({
        parameters: [
          { name: 'a', order: '2' },
          { name: 'b' },
          { name: 'c', order: '-1' },
          { name: 'd', order: '2' },
        ],
      }),
    );
    // SHACL-AF §5.2: a parameter without sh:order is 0 once any parameter states one; the tie
    // between `a` and `d` breaks on the local name so the order is total.
    expect(ordered.jsFunctions?.[0]?.parameters.map((parameter) => parameter.name)).toEqual([
      'c',
      'b',
      'a',
      'd',
    ]);
  });

  it('lists two declarations in IRI order and keeps both parameter lists out of the shapes', () => {
    const second = ex('alpha');
    const secondParameter = blankFrom('alpha', 'x');
    const graph = shapeOf([
      ...jsFunctionShape({ parameters: [] }),
      q(second, iri(`${RDF}type`), sh('JSFunction')),
      q(second, sh('parameter'), secondParameter),
      q(secondParameter, sh('path'), ex('x')),
      q(second, sh('jsFunctionName'), literal('alpha')),
      q(second, sh('jsLibrary'), ex('alphaLibrary')),
      q(
        ex('alphaLibrary'),
        sh('jsLibraryURL'),
        literal('https://example.test/alpha.js', `${XSD}anyURI`),
      ),
    ]);
    expect(graph.jsFunctions?.map((fn) => fn.id)).toEqual([`${EX}alpha`, SQUARE]);
    expect(graph.shapes).toEqual([]);
  });

  it('calls the function with its parameters bound and casts a Number to the return type', () => {
    const graph = shapeOf(jsFunctionShape());
    const data: Quad[] = [q(ex('alice'), ex('age'), literal('7', `${XSD}integer`))];
    const { port, calls } = scriptedPort({
      [SQUARE_LIBRARY]: 'function square($number) { return $number.lex * $number.lex; }',
    });
    const outcome = callJsFunction(
      graph.jsFunctions ?? [],
      SQUARE,
      [literal('4', `${XSD}integer`)],
      { jsPort: port, data },
    );
    expect(outcome).toEqual({
      ok: true,
      kind: 'term',
      term: literal('16', `${XSD}integer`),
    });
    expect(calls).toEqual([
      {
        purpose: 'function',
        functionName: 'square',
        libraries: [SQUARE_LIBRARY],
        bindings: { number: literal('4', `${XSD}integer`) },
        data,
      },
    ]);
  });

  it('falls back to xsd:decimal when the return type does not accept the Number', () => {
    const { port } = scriptedPort({
      [SQUARE_LIBRARY]: 'function square($number) { return $number.lex / 2; }',
    });
    const call = (lines: readonly Quad[]): Term | undefined => {
      const graph = shapeOf(lines);
      const outcome = callJsFunction(graph.jsFunctions ?? [], SQUARE, [literal('9')], {
        jsPort: port,
        data: [],
      });
      return outcome.ok && outcome.kind === 'term' ? outcome.term : undefined;
    };
    // 9 / 2 is 4.5: not an integer, so the xsd:integer return type declines it.
    expect(call(jsFunctionShape())).toEqual(literal('4.5', `${XSD}decimal`));
    // No return type at all: rule 4 is the xsd:decimal literal.
    expect(call(jsFunctionShape({ returnType: null }))).toEqual(literal('4.5', `${XSD}decimal`));
    // A return type outside the numeric family is not a Number cast either.
    expect(call(jsFunctionShape({ returnType: iri(`${XSD}string`) }))).toEqual(
      literal('4.5', `${XSD}decimal`),
    );
    // Out of the datatype's bounds: `xsd:byte` does not accept 300, so the decimal stands.
    const bytePort = scriptedPort({
      [SQUARE_LIBRARY]: 'function square() { return 300; }',
    });
    const byteGraph = shapeOf(jsFunctionShape({ returnType: iri(`${XSD}byte`) }));
    expect(
      callJsFunction(byteGraph.jsFunctions ?? [], SQUARE, [literal('1')], {
        jsPort: bytePort.port,
        data: [],
      }),
    ).toEqual({ ok: true, kind: 'term', term: literal('300', `${XSD}decimal`) });
    // A return type outside the XSD namespace is no XSD numeric cast either.
    expect(call(jsFunctionShape({ returnType: ex('Widget') }))).toEqual(
      literal('4.5', `${XSD}decimal`),
    );
  });

  it('spells a non-finite Number with XSD INF and NaN, which only float and double accept', () => {
    const { port } = scriptedPort({
      [SQUARE_LIBRARY]:
        'function square($number) { return $number.lex === "nan" ? NaN : Infinity; }',
    });
    const double = shapeOf(jsFunctionShape({ returnType: iri(`${XSD}double`) }));
    const infinite = callJsFunction(double.jsFunctions ?? [], SQUARE, [literal('go')], {
      jsPort: port,
      data: [],
    });
    expect(infinite).toEqual({ ok: true, kind: 'term', term: literal('INF', `${XSD}double`) });
    const nan = callJsFunction(double.jsFunctions ?? [], SQUARE, [literal('nan')], {
      jsPort: port,
      data: [],
    });
    expect(nan).toEqual({ ok: true, kind: 'term', term: literal('NaN', `${XSD}double`) });
    const decimal = shapeOf(jsFunctionShape({ returnType: null }));
    expect(
      callJsFunction(decimal.jsFunctions ?? [], SQUARE, [literal('go')], {
        jsPort: port,
        data: [],
      }),
    ).toEqual({ ok: true, kind: 'none' });
  });

  it('converts a String, a Boolean and an RDF node object by the §8.2 rules', () => {
    const graph = shapeOf(jsFunctionShape({ parameters: [] }));
    const stringPort = scriptedPort({
      [SQUARE_LIBRARY]: 'function square() { return "sixteen"; }',
    }).port;
    expect(
      callJsFunction(graph.jsFunctions ?? [], SQUARE, [], { jsPort: stringPort, data: [] }),
    ).toEqual({ ok: true, kind: 'term', term: literal('sixteen') });
    const booleanPort = scriptedPort({
      [SQUARE_LIBRARY]: 'function square() { return true; }',
    }).port;
    expect(
      callJsFunction(graph.jsFunctions ?? [], SQUARE, [], { jsPort: booleanPort, data: [] }),
    ).toEqual({ ok: true, kind: 'term', term: literal('true', `${XSD}boolean`) });
    const nodePort = scriptedPort({
      [SQUARE_LIBRARY]:
        'function square() { return TermFactory.namedNode("https://example.test/alice"); }',
    }).port;
    expect(
      callJsFunction(graph.jsFunctions ?? [], SQUARE, [], { jsPort: nodePort, data: [] }),
    ).toEqual({ ok: true, kind: 'term', term: ex('alice') });
  });

  it('returns no result for a value the §8.2 conversion does not cast', () => {
    const graph = shapeOf(jsFunctionShape({ parameters: [] }));
    const none = (source: string): unknown =>
      callJsFunction(graph.jsFunctions ?? [], SQUARE, [], {
        jsPort: scriptedPort({ [SQUARE_LIBRARY]: source }).port,
        data: [],
      });
    expect(none('function square() { return [1, 2]; }')).toEqual({ ok: true, kind: 'none' });
    expect(none('function square() { return { message: "not a node" }; }')).toEqual({
      ok: true,
      kind: 'none',
    });
    expect(none('function square() { return null; }')).toEqual({ ok: true, kind: 'none' });
  });

  it('answers no result when a mandatory parameter is missing and binds only the supplied ones', () => {
    const graph = shapeOf(
      jsFunctionShape({
        parameters: [{ name: 'number' }, { name: 'scale', optional: true }],
      }),
    );
    const { port, calls } = scriptedPort({
      [SQUARE_LIBRARY]: 'function square($number, $scale) { return $number.lex; }',
    });
    expect(callJsFunction(graph.jsFunctions ?? [], SQUARE, [], { jsPort: port, data: [] })).toEqual(
      { ok: true, kind: 'none' },
    );
    expect(calls).toEqual([]);
    const outcome = callJsFunction(graph.jsFunctions ?? [], SQUARE, [literal('4')], {
      jsPort: port,
      data: [],
    });
    expect(outcome).toEqual({ ok: true, kind: 'term', term: literal('4') });
    expect(calls[0]?.bindings).toEqual({ number: literal('4') });
    expect(
      callJsFunction(graph.jsFunctions ?? [], SQUARE, [literal('4'), literal('2'), literal('1')], {
        jsPort: port,
        data: [],
      }),
    ).toEqual({
      ok: false,
      detail: `the JavaScript function ${SQUARE} was called with 3 arguments but declares 2`,
    });
  });

  it('names an undeclared function, a missing port and a refusal', () => {
    const graph = shapeOf(jsFunctionShape());
    expect(callJsFunction(graph.jsFunctions ?? [], `${EX}nope`, [], { data: [] })).toEqual({
      ok: false,
      detail: `the JavaScript function ${EX}nope is not declared in the shapes graph`,
    });
    expect(callJsFunction(graph.jsFunctions ?? [], SQUARE, [literal('4')], { data: [] })).toEqual({
      ok: false,
      detail: `the JavaScript function ${SQUARE} was not called: no JavaScript port is bound`,
    });
    const refusing: JsPort = () => ({
      ok: false,
      code: 'function',
      detail: 'no function square was defined',
    });
    expect(
      callJsFunction(graph.jsFunctions ?? [], SQUARE, [literal('4')], {
        jsPort: refusing,
        data: [],
      }),
    ).toEqual({
      ok: false,
      detail: `the JavaScript function ${SQUARE} was refused (function): no function square was defined`,
    });
  });

  it('reports a malformed declaration as a problem rather than dropping the function', () => {
    const problemOf = (lines: readonly Quad[]): string | undefined =>
      shapeOf(lines).jsFunctions?.[0]?.problem;
    expect(problemOf(jsFunctionShape({ functionName: null }))).toBe(
      `the JavaScript function ${SQUARE} has no sh:jsFunctionName`,
    );
    expect(problemOf(jsFunctionShape({ library: false }))).toBe(
      `the JavaScript function ${SQUARE} has no sh:jsLibrary`,
    );
    expect(
      problemOf(
        jsFunctionShape({
          returnTypes: [iri(`${XSD}integer`), iri(`${XSD}string`)],
        }),
      ),
    ).toBe(`the JavaScript function ${SQUARE} has more than one sh:returnType`);
    expect(problemOf(jsFunctionShape({ returnType: literal('integer') }))).toBe(
      `the sh:returnType of the JavaScript function ${SQUARE} is not an IRI`,
    );
    expect(
      problemOf(
        jsFunctionShape({
          parameters: [
            { name: 'number', id: 'first' },
            { name: 'number', id: 'second' },
          ],
        }),
      ),
    ).toBe(`two parameters of the JavaScript function ${SQUARE} use the name number`);
    expect(problemOf(jsFunctionShape({ parameters: [{ name: 'number', order: 'fast' }] }))).toBe(
      `sh:order of a parameter of the JavaScript function ${SQUARE} is not a number`,
    );
    // The remaining malformed parameter shapes: not a node, no IRI sh:path, a reserved name and a
    // repeated sh:order.
    const fn = ex('square');
    const extra = (lines: readonly Quad[]): string | undefined =>
      problemOf([
        q(fn, iri(`${RDF}type`), sh('JSFunction')),
        q(fn, sh('jsFunctionName'), literal('square')),
        q(fn, sh('jsLibrary'), ex('squareLibrary')),
        q(ex('squareLibrary'), sh('jsLibraryURL'), literal(SQUARE_LIBRARY, `${XSD}anyURI`)),
        ...lines,
      ]);
    expect(extra([q(fn, sh('parameter'), literal('not a node'))])).toBe(
      `a parameter of the JavaScript function ${SQUARE} is not a node`,
    );
    expect(extra([q(fn, sh('parameter'), blankFrom('noPath'))])).toBe(
      `a parameter of the JavaScript function ${SQUARE} has no single IRI sh:path`,
    );
    expect(
      extra([
        q(fn, sh('parameter'), blankFrom('reserved')),
        q(blankFrom('reserved'), sh('path'), ex('value')),
      ]),
    ).toBe(
      `the parameter ${EX}value of the JavaScript function ${SQUARE} is not a valid variable name`,
    );
    const twiceOrdered = blankFrom('twiceOrdered');
    expect(
      extra([
        q(fn, sh('parameter'), twiceOrdered),
        q(twiceOrdered, sh('path'), ex('number')),
        q(twiceOrdered, sh('order'), literal('1', `${XSD}integer`)),
        q(twiceOrdered, sh('order'), literal('2', `${XSD}integer`)),
      ]),
    ).toBe(`a parameter of the JavaScript function ${SQUARE} has more than one sh:order`);
    const malformed = shapeOf(jsFunctionShape({ functionName: null }));
    expect(callJsFunction(malformed.jsFunctions ?? [], SQUARE, [], { data: [] })).toEqual({
      ok: false,
      detail: `the JavaScript function ${SQUARE} was not called: the JavaScript function ${SQUARE} has no sh:jsFunctionName`,
    });
  });

  it('leaves a blank node sh:JSFunction out of the table and says so in ignored', () => {
    const node = blankFrom('blankFunction');
    const parameter = blankFrom('blankParameter');
    const graph = shapeOf([
      q(node, iri(`${RDF}type`), sh('JSFunction')),
      q(node, sh('parameter'), parameter),
      q(parameter, sh('path'), ex('number')),
      q(node, sh('jsFunctionName'), literal('square')),
      q(node, sh('jsLibrary'), ex('blankLibrary')),
      q(ex('blankLibrary'), sh('jsLibraryURL'), literal(SQUARE_LIBRARY, `${XSD}anyURI`)),
    ]);
    expect(graph.jsFunctions).toBeUndefined();
    expect(graph.shapes).toEqual([]);
    expect(graph.ignored).toEqual(['sh:JSFunction (a blank node declares no function)']);
  });

  it('refuses a bare node and a number handed to a constraint call by name', () => {
    const graph = shapeOf(jsShape());
    for (const [value, sentence] of [
      [{ kind: 'term', term: ex('alice') }, 'returned a node for a constraint call'],
      [{ kind: 'number', value: 1 }, 'returned a number for a constraint call'],
    ] as const) {
      const port: JsPort = () => ({ ok: true, value });
      const report = validateShapes([], graph, { jsPort: port });
      expect(report.conforms).toBe(false);
      expect(report.failures).toEqual([`sh:js on ${SHAPE} ${sentence}`]);
    }
  });
});
