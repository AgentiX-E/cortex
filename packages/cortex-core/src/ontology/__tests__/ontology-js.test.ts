import { describe, expect, it } from 'vitest';

import { iri, literal, readShapesGraph, validateShapes } from '../index.js';
import type { JsPort, JsRequest, JsResult, Quad, ShapesGraph, Term } from '../index.js';

const EX = 'https://example.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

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
      return { ok: true, value: toResult(fn(...args)) };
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
