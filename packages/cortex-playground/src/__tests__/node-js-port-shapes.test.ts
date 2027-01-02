/**
 * The shapes graph a validation hands SHACL-JS: `$shapes` (§3.3.2) and the §3.4
 * `SHACL.nodeConformsToShape(node, shape)` entry point, over the Node `vm` runtime and the portal
 * readings that thread the shapes quads to the kernel.
 *
 * Every script here runs in the sandbox as written; the portal half decodes the same Turtle a user
 * uploads and checks the report the page shows.
 */
import { describe, expect, it } from 'vitest';

import type { JsRequest, Quad, Term } from '@agentix-e/cortex-core/ontology';
import { iri } from '@agentix-e/cortex-core/ontology';

import { createNodeJsPort } from '../node/js-port.js';
import { readValidation } from '../validation.js';
import { readInference } from '../inference.js';

const EX = 'https://example.test/';
const LIB = `${EX}shapes.js`;

const ex = (name: string): Term => iri(`${EX}${name}`);

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function request(overrides: Partial<JsRequest> & Pick<JsRequest, 'purpose'>): JsRequest {
  return {
    functionName: 'probe',
    libraries: [LIB],
    bindings: {},
    data: [],
    ...overrides,
  };
}

const SHAPES_QUADS: readonly Quad[] = [{ s: ex('Marker'), p: ex('flag'), o: ex('yes') }];

const SHAPES_LIBRARY = {
  [LIB]: `
function probe() {
  var hit = $shapes.find(null, TermFactory.namedNode('${EX}flag'), null);
  return hit.next() !== null;
}
function kind() { return typeof $shapes; }
`,
};

describe('the shapes graph over the Node sandbox (§3.3.2, §3.4)', () => {
  it('binds $shapes for a validation call and keeps it undefined for a function call', () => {
    const port = createNodeJsPort({ libraries: SHAPES_LIBRARY });
    const constraint = port(
      request({ purpose: 'constraint', functionName: 'probe', shapes: SHAPES_QUADS }),
    );
    expect(constraint).toEqual({ ok: true, value: { kind: 'boolean', value: true } });

    // §8.2: a JavaScript-based function has no `$shapes`, even when the request carries the quads.
    const fn = port(request({ purpose: 'function', functionName: 'kind', shapes: SHAPES_QUADS }));
    expect(fn).toEqual({ ok: true, value: { kind: 'string', value: 'undefined' } });

    // A constraint whose request carries no shapes quads sees `$shapes` as undefined too.
    const unbound = port(request({ purpose: 'constraint', functionName: 'probe' }));
    expect(unbound.ok).toBe(false);
    if (unbound.ok) throw new Error('expected a refusal');
    expect(unbound.code).toBe('exception');
  });

  it('answers nodeConformsToShape through the kernel and refuses when no callback is bound', () => {
    const port = createNodeJsPort({
      libraries: {
        [LIB]: `function probe($this) {
          return SHACL.nodeConformsToShape($this, TermFactory.namedNode('${EX}Shape'));
        }`,
      },
    });
    const answers: [Term, Term][] = [];
    const conformsToShape = (node: Term, shape: Term): boolean => {
      answers.push([node, shape]);
      return node.kind === 'iri' && node.value === `${EX}alice`;
    };
    const answered = port(
      request({
        purpose: 'constraint',
        functionName: 'probe',
        bindings: { this: ex('alice') },
        conformsToShape,
      }),
    );
    expect(answered).toEqual({ ok: true, value: { kind: 'boolean', value: true } });
    expect(answers).toEqual([[ex('alice'), ex('Shape')]]);

    const missing = port(
      request({ purpose: 'function', functionName: 'probe', bindings: { this: ex('alice') } }),
    );
    expect(missing).toEqual({
      ok: false,
      code: 'exception',
      detail: 'Error: SHACL.nodeConformsToShape is not available through this port',
    });
  });

  it('requires term objects for both nodeConformsToShape arguments', () => {
    const port = createNodeJsPort({
      libraries: {
        [LIB]: `
function bareNode() { return SHACL.nodeConformsToShape('${EX}alice', TermFactory.namedNode('${EX}Shape')); }
function bareShape() { return SHACL.nodeConformsToShape(TermFactory.namedNode('${EX}alice'), '${EX}Shape'); }
`,
      },
    });
    const conformsToShape = (): boolean => true;
    const node = port(
      request({ purpose: 'constraint', functionName: 'bareNode', conformsToShape }),
    );
    expect(node.ok).toBe(false);
    expect((node as { detail: string }).detail).toContain(
      'SHACL.nodeConformsToShape needs a term object as its node',
    );
    const shape = port(
      request({ purpose: 'constraint', functionName: 'bareShape', conformsToShape }),
    );
    expect(shape.ok).toBe(false);
    expect((shape as { detail: string }).detail).toContain(
      'SHACL.nodeConformsToShape needs a term object as its shape',
    );
  });
});

const NESTED_SHAPES = `@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <https://example.test/> .
ex:PersonShape a sh:NodeShape ;
  sh:targetClass ex:Person ;
  sh:js [
    sh:jsFunctionName "hasName" ;
    sh:jsLibrary [ sh:jsLibraryURL "${LIB}" ] ;
  ] ;
  sh:message "every person needs a name" .
ex:NameShape a sh:NodeShape ;
  sh:property [
    sh:path ex:name ;
    sh:minCount 1 ;
  ] .
`;

const NESTED_LIBRARY = {
  [LIB]: `function hasName($this) {
    return SHACL.nodeConformsToShape($this, TermFactory.namedNode('${EX}NameShape'));
  }`,
};

const NESTED_DATA = `@prefix ex: <https://example.test/> .
ex:alice a ex:Person ;
  ex:name "Alice" .
ex:bob a ex:Person .
`;

describe('the portal validation over the shapes graph and the §3.4 entry point', () => {
  it('reports the nested validation result per focus node', async () => {
    const reading = await readValidation(
      { fileName: 'shapes.ttl', bytes: bytes(NESTED_SHAPES) },
      { fileName: 'data.ttl', bytes: bytes(NESTED_DATA) },
      'acme',
      undefined,
      createNodeJsPort({ libraries: NESTED_LIBRARY }),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.failures).toBeUndefined();
    expect(reading.conforms).toBe(false);
    expect(reading.results).toEqual([
      {
        focus: `${EX}bob`,
        value: `${EX}bob`,
        component: 'sh:JSConstraintComponent',
        severity: 'Violation',
        sourceShape: 'I<https://example.test/PersonShape>',
        message: 'every person needs a name',
      },
    ]);
  });

  it('passes a graph whose persons all conform to the nested shape', async () => {
    const data = `@prefix ex: <https://example.test/> .
ex:alice a ex:Person ;
  ex:name "Alice" .
`;
    const reading = await readValidation(
      { fileName: 'shapes.ttl', bytes: bytes(NESTED_SHAPES) },
      { fileName: 'data.ttl', bytes: bytes(data) },
      'acme',
      undefined,
      createNodeJsPort({ libraries: NESTED_LIBRARY }),
    );
    expect(reading.ok && reading.conforms).toBe(true);
  });

  it('refuses a nodeConformsToShape chain past the bound as a named exception', async () => {
    const shapes = `@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <https://example.test/> .
ex:S a sh:NodeShape ;
  sh:targetNode ex:alice ;
  sh:js [
    sh:jsFunctionName "loop" ;
    sh:jsLibrary [ sh:jsLibraryURL "${LIB}" ] ;
  ] .
`;
    const reading = await readValidation(
      { fileName: 'shapes.ttl', bytes: bytes(shapes) },
      {
        fileName: 'data.ttl',
        bytes: bytes('@prefix ex: <https://example.test/> .\nex:alice ex:age 1 .\n'),
      },
      'acme',
      undefined,
      createNodeJsPort({
        libraries: {
          [LIB]: `function loop($this) {
            return SHACL.nodeConformsToShape($this, TermFactory.namedNode('${EX}S'));
          }`,
        },
      }),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.conforms).toBe(false);
    expect(reading.failures).toEqual([
      expect.stringContaining(
        'sh:js on I<https://example.test/S> was refused (exception): Error: SHACL.nodeConformsToShape was nested more than 32 deep',
      ),
    ]);
    expect(reading.results).toEqual([]);
  });

  it('lets a JavaScript rule read $shapes over the uploaded shapes graph', async () => {
    const shapes = `@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <https://example.test/> .
ex:Marker ex:flag ex:yes .
ex:AreaShape a sh:NodeShape ;
  sh:targetNode ex:alice ;
  sh:rule ex:areaRule .
ex:areaRule a sh:JSRule ;
  sh:jsFunctionName "computeArea" ;
  sh:jsLibrary [ sh:jsLibraryURL "${LIB}" ] .
`;
    const library = {
      [LIB]: `function computeArea($this) {
        var marked = $shapes.find(null, TermFactory.namedNode('${EX}flag'), null).next() !== null;
        return marked
          ? [[$this, TermFactory.namedNode('${EX}area'), TermFactory.literal('56')]]
          : [];
      }`,
    };
    const reading = await readInference(
      { fileName: 'shapes.ttl', bytes: bytes(shapes) },
      {
        fileName: 'data.ttl',
        bytes: bytes('@prefix ex: <https://example.test/> .\nex:alice ex:age 1 .\n'),
      },
      'acme',
      undefined,
      createNodeJsPort({ libraries: library }),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) throw new Error('expected an inference reading');
    expect(reading.failures).toEqual([]);
    expect(reading.inferred).toEqual([`${EX}alice ${EX}area "56" .`]);
  });
});
