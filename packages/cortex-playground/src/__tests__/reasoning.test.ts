/**
 * Ontology reasoning: subclass closure, inherited properties, model warnings and argument checking,
 * all deterministic over the document given.
 */
import { describe, expect, it } from 'vitest';

import { reasonOntology } from '../index.js';
import type { OntologyReasoning } from '../index.js';

const ANIMALS = {
  id: 'animals',
  classes: [
    { id: 'Agent', subClassOf: ['Thing'] },
    { id: 'Customer', subClassOf: ['Agent'] },
    { id: 'Order', subClassOf: ['Thing'] },
    { id: 'UrgentOrder', subClassOf: ['Order', 'Agent'] },
  ],
  properties: [
    { id: 'places', kind: 'object', domain: 'Customer', range: 'Order' },
    { id: 'name', kind: 'datatype', domain: 'Agent', range: 'xsd:string' },
    { id: 'priority', kind: 'datatype', domain: 'Order', range: 'xsd:integer' },
  ],
};

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

describe('reasonOntology', () => {
  it('computes the transitive subclass closure and the inherited properties', () => {
    const reasoning = reasonOntology(ANIMALS);
    expect(reasoning.id).toBe('animals');
    expect(reasoning.classes.map((entry) => entry.id)).toEqual([
      'Agent',
      'Customer',
      'Order',
      'UrgentOrder',
    ]);
    const byId = new Map(reasoning.classes.map((entry) => [entry.id, entry]));
    expect(byId.get('Agent')).toEqual({ id: 'Agent', ancestors: ['Thing'], inherited: ['name'] });
    expect(byId.get('Customer')).toEqual({
      id: 'Customer',
      ancestors: ['Agent', 'Thing'],
      inherited: ['name', 'places'],
    });
    expect(byId.get('UrgentOrder')).toEqual({
      id: 'UrgentOrder',
      ancestors: ['Agent', 'Order', 'Thing'],
      inherited: ['name', 'priority'],
    });
    expect(reasoning.properties.map((property) => property.id)).toEqual([
      'name',
      'places',
      'priority',
    ]);
    expect(reasoning.links).toBe(1 + 2 + 1 + 3);
    expect(reasoning.cyclic).toEqual([]);
    // `Thing` is referenced by subClassOf but never declared: the model is open there.
    expect(reasoning.undeclared).toEqual(['Thing']);
  });

  it('is independent of the order classes, parents and properties were written in', () => {
    const reversed = {
      id: 'animals',
      classes: [...ANIMALS.classes].reverse().map((entry) => ({
        id: entry.id,
        subClassOf: [...entry.subClassOf].reverse(),
      })),
      properties: [...ANIMALS.properties].reverse(),
    };
    expect(reasonOntology(reversed)).toEqual(reasonOntology(ANIMALS));
  });

  it('treats each property as inherited from the class or any of its ancestors', () => {
    const reasoning = reasonOntology({
      id: 'inherit',
      classes: [
        { id: 'Root' },
        { id: 'Mid', subClassOf: ['Root'] },
        { id: 'Leaf', subClassOf: ['Mid'] },
      ],
      properties: [
        { id: 'root', kind: 'object', domain: 'Root', range: 'Mid' },
        { id: 'leaf', kind: 'datatype', domain: 'Leaf', range: 'xsd:string' },
      ],
    });
    expect(Object.fromEntries(reasoning.classes.map((c) => [c.id, c.inherited]))).toEqual({
      Root: ['root'],
      Mid: ['root'],
      Leaf: ['leaf', 'root'],
    });
  });

  it('reports a class that reaches itself through subClassOf, self excluded from ancestors', () => {
    const reasoning = reasonOntology({
      id: 'cycles',
      classes: [
        { id: 'A', subClassOf: ['B'] },
        { id: 'B', subClassOf: ['C'] },
        { id: 'C', subClassOf: ['A'] },
        { id: 'Self', subClassOf: ['Self'] },
        { id: 'Outside', subClassOf: ['A'] },
      ],
      properties: [],
    });
    expect(reasoning.cyclic).toEqual(['A', 'B', 'C', 'Self']);
    const byId = new Map(reasoning.classes.map((entry) => [entry.id, entry.ancestors]));
    expect(byId.get('A')).toEqual(['B', 'C']);
    expect(byId.get('C')).toEqual(['A', 'B']);
    expect(byId.get('Self')).toEqual([]);
    expect(byId.get('Outside')).toEqual(['A', 'B', 'C']);
    expect(reasoning.links).toBe(2 + 2 + 2 + 0 + 3);
  });

  it('visits a shared ancestor once in a diamond hierarchy without inventing a cycle', () => {
    const reasoning = reasonOntology({
      id: 'diamond',
      classes: [
        { id: 'Top' },
        { id: 'Left', subClassOf: ['Top'] },
        { id: 'Right', subClassOf: ['Top'] },
        { id: 'Bottom', subClassOf: ['Left', 'Right'] },
      ],
      properties: [],
    });
    expect(reasoning.cyclic).toEqual([]);
    expect(reasoning.classes.find((entry) => entry.id === 'Bottom')?.ancestors).toEqual([
      'Left',
      'Right',
      'Top',
    ]);
    expect(reasoning.links).toBe(0 + 1 + 1 + 3);
  });

  it('names undeclared classes referenced by subClassOf, domain and object range only', () => {
    const reasoning = reasonOntology({
      id: 'open',
      classes: [{ id: 'Known' }],
      properties: [
        { id: 'other', kind: 'object', domain: 'Known', range: 'MissingRange' },
        { id: 'elsewhere', kind: 'object', domain: 'MissingDomain', range: 'Known' },
        {
          id: 'count',
          kind: 'datatype',
          domain: 'Known',
          range: 'http://www.w3.org/2001/XMLSchema#int',
        },
        { id: 'tag', kind: 'datatype', domain: 'Known', range: 'xsd:string' },
      ],
    });
    expect(reasoning.undeclared).toEqual(['MissingDomain', 'MissingRange']);
    expect(reasoning.classes).toEqual([
      { id: 'Known', ancestors: [], inherited: ['count', 'other', 'tag'] },
    ]);
  });

  it('reasons over an empty document to an empty reading', () => {
    const reasoning: OntologyReasoning = reasonOntology({
      id: 'empty',
      classes: [],
      properties: [],
    });
    expect(reasoning).toEqual({
      id: 'empty',
      classes: [],
      properties: [],
      undeclared: [],
      cyclic: [],
      links: 0,
    });
  });

  it('refuses a malformed document by name', () => {
    expect(errorOf(() => reasonOntology(null))).toBe(
      'reasonOntology needs an ontology document object',
    );
    expect(errorOf(() => reasonOntology(['not', 'a', 'record']))).toBe(
      'reasonOntology needs an ontology document object',
    );
    expect(errorOf(() => reasonOntology({ id: 7, classes: [], properties: [] }))).toBe(
      'reasonOntology needs the ontology id as a non-blank string',
    );
    expect(errorOf(() => reasonOntology({ id: '   ', classes: [], properties: [] }))).toBe(
      'reasonOntology needs the ontology id as a non-blank string',
    );
    expect(errorOf(() => reasonOntology({ id: 'x', classes: 'none', properties: [] }))).toBe(
      'reasonOntology needs classes as an array',
    );
    expect(errorOf(() => reasonOntology({ id: 'x', classes: [], properties: {} }))).toBe(
      'reasonOntology needs properties as an array',
    );
  });

  it('refuses a malformed class by name', () => {
    const withClass = (entry: unknown) => () =>
      reasonOntology({ id: 'x', classes: [entry], properties: [] });
    expect(errorOf(withClass('Customer'))).toBe(
      'reasonOntology needs every class to carry a non-blank id',
    );
    expect(errorOf(withClass({ id: '  ' }))).toBe(
      'reasonOntology needs every class to carry a non-blank id',
    );
    expect(errorOf(withClass({ id: 'A', subClassOf: 'B' }))).toBe(
      'reasonOntology needs subClassOf to be an array of non-blank class ids',
    );
    expect(errorOf(withClass({ id: 'A', subClassOf: [7] }))).toBe(
      'reasonOntology needs subClassOf to be an array of non-blank class ids',
    );
    expect(errorOf(withClass({ id: 'A', subClassOf: ['  '] }))).toBe(
      'reasonOntology needs subClassOf to be an array of non-blank class ids',
    );
    expect(
      errorOf(() =>
        reasonOntology({ id: 'x', classes: [{ id: 'A' }, { id: 'A' }], properties: [] }),
      ),
    ).toBe('reasonOntology received duplicate class id "A"');
  });

  it('refuses a malformed property by name', () => {
    const withProperty = (entry: unknown) => () =>
      reasonOntology({ id: 'x', classes: [{ id: 'A' }], properties: [entry] });
    expect(errorOf(withProperty(3))).toBe(
      'reasonOntology needs every property to carry a non-blank id',
    );
    expect(errorOf(withProperty({ id: '' }))).toBe(
      'reasonOntology needs every property to carry a non-blank id',
    );
    expect(errorOf(withProperty({ id: 'p', kind: 'link', domain: 'A', range: 'A' }))).toBe(
      'reasonOntology needs every property kind to be object or datatype',
    );
    expect(errorOf(withProperty({ id: 'p', kind: 'object', domain: ' ', range: 'A' }))).toBe(
      'reasonOntology needs every property to carry a non-blank domain and range',
    );
    expect(errorOf(withProperty({ id: 'p', kind: 'datatype', domain: 'A', range: 4 }))).toBe(
      'reasonOntology needs every property to carry a non-blank domain and range',
    );
    expect(
      errorOf(() =>
        reasonOntology({
          id: 'x',
          classes: [{ id: 'A' }],
          properties: [
            { id: 'p', kind: 'object', domain: 'A', range: 'A' },
            { id: 'p', kind: 'datatype', domain: 'A', range: 'xsd:string' },
          ],
        }),
      ),
    ).toBe('reasonOntology received duplicate property id "p"');
  });
});
