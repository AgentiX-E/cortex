import { describe, expect, it } from 'vitest';

import {
  blankFrom,
  executeRules,
  iri,
  literal,
  readShapesGraph,
  validateShapes,
} from '../index.js';
import type { JsPort, JsRequest, JsResult, Quad, ShapesGraph, Term } from '../index.js';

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
      const args = Object.values(request.bindings).map((term) => facadeOf(term));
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
