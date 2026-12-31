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
    expect(byId.get('Agent')).toEqual({
      id: 'Agent',
      ancestors: ['Thing'],
      inherited: ['name'],
      equivalents: [],
    });
    expect(byId.get('Customer')).toEqual({
      id: 'Customer',
      ancestors: ['Agent', 'Thing'],
      inherited: ['name', 'places'],
      equivalents: [],
    });
    expect(byId.get('UrgentOrder')).toEqual({
      id: 'UrgentOrder',
      ancestors: ['Agent', 'Order', 'Thing'],
      inherited: ['name', 'priority'],
      equivalents: [],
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
      { id: 'Known', ancestors: [], inherited: ['count', 'other', 'tag'], equivalents: [] },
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
      contradictions: [],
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

  it('merges equivalent classes into one group for ancestors, inheritance and equivalents', () => {
    const reasoning = reasonOntology({
      id: 'equiv',
      classes: [
        { id: 'Agent', subClassOf: ['Thing'] },
        { id: 'Person', subClassOf: ['Agent'] },
        { id: 'Human', equivalentClass: ['Person'] },
        { id: 'Alien', equivalentClass: ['Person', 'Human'] },
      ],
      properties: [
        { id: 'name', kind: 'datatype', domain: 'Person', range: 'xsd:string' },
        { id: 'home', kind: 'object', domain: 'Agent', range: 'Cave' },
      ],
    });
    const byId = new Map(reasoning.classes.map((entry) => [entry.id, entry]));
    for (const id of ['Alien', 'Human', 'Person']) {
      expect(byId.get(id)).toEqual({
        id,
        ancestors: ['Agent', 'Thing'],
        inherited: ['home', 'name'],
        equivalents: ['Alien', 'Human', 'Person'].filter((other) => other !== id),
      });
    }
    expect(byId.get('Agent')).toEqual({
      id: 'Agent',
      ancestors: ['Thing'],
      inherited: ['home'],
      equivalents: [],
    });
    expect(reasoning.links).toBe(1 + 2 * 3);
    expect(reasoning.cyclic).toEqual([]);
    expect(reasoning.undeclared).toEqual(['Cave', 'Thing']);
    expect(reasoning.contradictions).toEqual([]);
  });

  it('does not report an equivalence merge as a cycle but reports a cycle through its groups', () => {
    const merged = reasonOntology({
      id: 'merged',
      classes: [
        { id: 'A', equivalentClass: ['B'], subClassOf: ['B'] },
        { id: 'B', subClassOf: ['A'] },
      ],
      properties: [],
    });
    expect(merged.cyclic).toEqual([]);
    expect(merged.classes.map((entry) => entry.ancestors)).toEqual([[], []]);

    const throughGroup = reasonOntology({
      id: 'through',
      classes: [
        { id: 'A', equivalentClass: ['B'], subClassOf: ['C'] },
        { id: 'B' },
        { id: 'C', subClassOf: ['B'] },
      ],
      properties: [],
    });
    expect(throughGroup.cyclic).toEqual(['A', 'B', 'C']);
    expect(throughGroup.classes.find((entry) => entry.id === 'A')?.ancestors).toEqual(['C']);
  });

  it('requires every super-property domain to hold before a sub-property is inherited', () => {
    const reasoning = reasonOntology({
      id: 'props',
      classes: [
        { id: 'Thing' },
        { id: 'Agent', subClassOf: ['Thing'] },
        { id: 'Person', subClassOf: ['Agent'] },
      ],
      properties: [
        { id: 'label', kind: 'datatype', domain: 'Thing', range: 'xsd:string' },
        {
          id: 'name',
          kind: 'datatype',
          domain: 'Agent',
          range: 'xsd:string',
          subPropertyOf: ['label'],
        },
        {
          id: 'alias',
          kind: 'datatype',
          domain: 'Thing',
          range: 'xsd:string',
          subPropertyOf: ['name'],
        },
        {
          id: 'nick',
          kind: 'datatype',
          domain: 'Agent',
          range: 'xsd:string',
          subPropertyOf: ['alias'],
        },
      ],
    });
    expect(reasoning.properties.map((property) => [property.id, property.superProperties])).toEqual(
      [
        ['alias', ['label', 'name']],
        ['label', []],
        ['name', ['label']],
        ['nick', ['alias', 'label', 'name']],
      ],
    );
    const inherited = Object.fromEntries(
      reasoning.classes.map((entry) => [entry.id, entry.inherited]),
    );
    expect(inherited).toEqual({
      Agent: ['alias', 'label', 'name', 'nick'],
      Person: ['alias', 'label', 'name', 'nick'],
      Thing: ['label'],
    });
    expect(reasoning.undeclared).toEqual([]);
  });

  it('reports a class as contradicted when its closure holds both ends of a disjoint pair', () => {
    const reasoning = reasonOntology({
      id: 'disjoint',
      classes: [
        { id: 'Animal', disjointWith: ['Plant'] },
        { id: 'Plant' },
        { id: 'Dog', subClassOf: ['Animal'] },
        { id: 'Hybrid', subClassOf: ['Animal', 'Plant'] },
        { id: 'Nowhere', disjointWith: ['Nowhere'] },
      ],
      properties: [],
    });
    expect(reasoning.contradictions).toEqual([
      { class: 'Hybrid', disjoint: ['Animal', 'Plant'] },
      { class: 'Nowhere', disjoint: ['Nowhere', 'Nowhere'] },
    ]);
    expect(reasoning.cyclic).toEqual([]);

    const equivalents = reasonOntology({
      id: 'equiv-disjoint',
      classes: [{ id: 'A', equivalentClass: ['B'], disjointWith: ['B'] }, { id: 'B' }],
      properties: [],
    });
    expect(equivalents.contradictions).toEqual([
      { class: 'A', disjoint: ['A', 'B'] },
      { class: 'B', disjoint: ['A', 'B'] },
    ]);
  });

  it('settles duplicate, reversed, undeclared and self axiom statements deterministically', () => {
    const reasoning = reasonOntology({
      id: 'edges',
      classes: [
        { id: 'Zeta', equivalentClass: ['Alpha'] },
        {
          id: 'Alpha',
          equivalentClass: ['Zeta', 'Zeta', 'Ghost'],
          disjointWith: ['Mule', 'Ghost'],
        },
        { id: 'Mule', disjointWith: ['Alpha'] },
      ],
      properties: [
        {
          id: 'leaf',
          kind: 'datatype',
          domain: 'Alpha',
          range: 'xsd:string',
          subPropertyOf: ['mid', 'top'],
        },
        {
          id: 'mid',
          kind: 'datatype',
          domain: 'Alpha',
          range: 'xsd:string',
          subPropertyOf: ['top'],
        },
        { id: 'top', kind: 'datatype', domain: 'Alpha', range: 'xsd:string' },
        {
          id: 'orphan',
          kind: 'datatype',
          domain: 'Alpha',
          range: 'xsd:string',
          subPropertyOf: ['ghost'],
        },
      ],
    });
    const byId = new Map(reasoning.classes.map((entry) => [entry.id, entry]));
    expect(byId.get('Alpha')?.equivalents).toEqual(['Ghost', 'Zeta']);
    expect(byId.get('Zeta')?.equivalents).toEqual(['Alpha', 'Ghost']);
    expect(reasoning.undeclared).toEqual(['Ghost']);
    expect(reasoning.properties.map((property) => [property.id, property.superProperties])).toEqual(
      [
        ['leaf', ['mid', 'top']],
        ['mid', ['top']],
        ['orphan', ['ghost']],
        ['top', []],
      ],
    );
    expect(reasoning.cyclic).toEqual([]);
    expect(reasoning.contradictions).toEqual([
      { class: 'Alpha', disjoint: ['Alpha', 'Ghost'] },
      { class: 'Zeta', disjoint: ['Alpha', 'Ghost'] },
    ]);
  });

  it('refuses malformed optional class and property axiom lists by name', () => {
    const withClass = (entry: unknown) => () =>
      reasonOntology({ id: 'x', classes: [entry], properties: [] });
    expect(errorOf(withClass({ id: 'A', equivalentClass: 'B' }))).toBe(
      'reasonOntology needs equivalentClass to be an array of non-blank class ids',
    );
    expect(errorOf(withClass({ id: 'A', equivalentClass: [7] }))).toBe(
      'reasonOntology needs equivalentClass to be an array of non-blank class ids',
    );
    expect(errorOf(withClass({ id: 'A', disjointWith: ['  '] }))).toBe(
      'reasonOntology needs disjointWith to be an array of non-blank class ids',
    );
    const withProperty = (entry: unknown) => () =>
      reasonOntology({ id: 'x', classes: [{ id: 'A' }], properties: [entry] });
    expect(
      errorOf(
        withProperty({ id: 'p', kind: 'object', domain: 'A', range: 'A', subPropertyOf: 'q' }),
      ),
    ).toBe('reasonOntology needs subPropertyOf to be an array of non-blank property ids');
    expect(
      errorOf(
        withProperty({ id: 'p', kind: 'object', domain: 'A', range: 'A', subPropertyOf: [''] }),
      ),
    ).toBe('reasonOntology needs subPropertyOf to be an array of non-blank property ids');
  });
});
