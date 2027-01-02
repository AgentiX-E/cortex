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
      expressionCount: 0,
      individuals: [],
      individualContradictions: [],
      equalityClashes: [],
      propertyClashes: [],
      propertyViolations: [],
      literalViolations: [],
      cardinalityClashes: [],
      negativeAssertions: [],
      negativeLiteralAssertions: [],
      inferredEqualities: [],
      restrictionCount: 0,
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

describe('reasonOntology class expressions', () => {
  it('derives intersection subsumption in both directions and renders the definition', () => {
    const reasoning = reasonOntology({
      id: 'intersection',
      classes: [
        { id: 'Agent' },
        { id: 'Named', subClassOf: ['Agent', 'Order'] },
        { id: 'Order' },
        { id: 'Pet' },
        { id: 'WorkingPet', subClassOf: ['Named'] },
      ],
      properties: [{ id: 'name', kind: 'datatype', domain: 'Agent', range: 'xsd:string' }],
      expressions: [
        {
          id: 'expr:intersection(Agent, Order)',
          kind: 'intersection',
          of: ['Order', 'Agent'],
          equivalentClass: ['Pet'],
        },
      ],
    });
    const byId = new Map(reasoning.classes.map((entry) => [entry.id, entry]));
    expect(reasoning.expressionCount).toBe(1);
    expect(byId.get('Agent')).toEqual({
      id: 'Agent',
      ancestors: [],
      inherited: ['name'],
      equivalents: [],
    });
    expect(byId.get('Pet')).toEqual({
      id: 'Pet',
      ancestors: ['Agent', 'Order'],
      inherited: ['name'],
      equivalents: [],
      definitions: ['(Agent ⊓ Order)'],
    });
    expect(byId.get('Named')).toEqual({
      id: 'Named',
      ancestors: ['Agent', 'Order', 'Pet'],
      inherited: ['name'],
      equivalents: [],
    });
    expect(byId.get('WorkingPet')).toEqual({
      id: 'WorkingPet',
      ancestors: ['Agent', 'Named', 'Order', 'Pet'],
      inherited: ['name'],
      equivalents: [],
    });
    expect(reasoning.links).toBe(9);
    expect(reasoning.undeclared).toEqual([]);
    expect(reasoning.cyclic).toEqual([]);
    expect(reasoning.contradictions).toEqual([]);
  });

  it('derives union subsumption and union elimination and renders the definition', () => {
    const reasoning = reasonOntology({
      id: 'union',
      classes: [
        { id: 'A', subClassOf: ['Above'] },
        { id: 'Above' },
        { id: 'B', subClassOf: ['Above'] },
        { id: 'Mid', subClassOf: ['A'] },
        { id: 'Union', equivalentClass: ['e-u'] },
      ],
      properties: [],
      expressions: [{ id: 'e-u', kind: 'union', of: ['B', 'A'] }],
    });
    const byId = new Map(reasoning.classes.map((entry) => [entry.id, entry]));
    expect(byId.get('A')).toEqual({
      id: 'A',
      ancestors: ['Above', 'Union'],
      inherited: [],
      equivalents: [],
    });
    expect(byId.get('Mid')).toEqual({
      id: 'Mid',
      ancestors: ['A', 'Above', 'Union'],
      inherited: [],
      equivalents: [],
    });
    expect(byId.get('Union')).toEqual({
      id: 'Union',
      ancestors: ['Above'],
      inherited: [],
      equivalents: [],
      definitions: ['(A ⊔ B)'],
    });
    expect(reasoning.links).toBe(8);
  });

  it('reads a complement through disjointness and prints the negated definition', () => {
    const reasoning = reasonOntology({
      id: 'complement',
      classes: [
        { id: 'Animal' },
        { id: 'Hybrid', subClassOf: ['NotPlant', 'Plant'] },
        { id: 'NotPlant', equivalentClass: ['e-not'] },
        { id: 'Plant' },
        { id: 'Stone', subClassOf: ['NotPlant'] },
      ],
      properties: [],
      expressions: [{ id: 'e-not', kind: 'complement', of: ['Plant'] }],
    });
    const byId = new Map(reasoning.classes.map((entry) => [entry.id, entry]));
    expect(byId.get('NotPlant')).toEqual({
      id: 'NotPlant',
      ancestors: [],
      inherited: [],
      equivalents: [],
      definitions: ['¬Plant'],
    });
    expect(byId.get('Hybrid')).toEqual({
      id: 'Hybrid',
      ancestors: ['NotPlant', 'Plant'],
      inherited: [],
      equivalents: [],
    });
    expect(reasoning.contradictions).toEqual([
      { class: 'Hybrid', disjoint: ['Hybrid', 'Plant'] },
      { class: 'Hybrid', disjoint: ['NotPlant', 'Plant'] },
    ]);
    expect(reasoning.links).toBe(3);
  });

  it('keeps a complement of an expression for its definition without inventing a disjoint pair', () => {
    const reasoning = reasonOntology({
      id: 'nested-complement',
      classes: [
        { id: 'A' },
        { id: 'B' },
        { id: 'Neither', equivalentClass: ['e-not-union'], subClassOf: ['A'] },
      ],
      properties: [],
      expressions: [
        { id: 'e-union', kind: 'union', of: ['A', 'B'] },
        { id: 'e-not-union', kind: 'complement', of: ['e-union'] },
      ],
    });
    const neither = reasoning.classes.find((entry) => entry.id === 'Neither');
    expect(neither?.definitions).toEqual(['¬(A ⊔ B)']);
    expect(reasoning.expressionCount).toBe(2);
    expect(reasoning.contradictions).toEqual([]);
  });

  it('renders a nested expression and derives its operands through the outer operator', () => {
    const reasoning = reasonOntology({
      id: 'nested',
      classes: [{ id: 'A' }, { id: 'B' }, { id: 'Both' }, { id: 'C' }],
      properties: [],
      expressions: [
        { id: 'e-u', kind: 'union', of: ['A', 'B'] },
        { id: 'e-i', kind: 'intersection', of: ['C', 'e-u'], equivalentClass: ['Both'] },
      ],
    });
    const byId = new Map(reasoning.classes.map((entry) => [entry.id, entry]));
    expect(byId.get('Both')).toEqual({
      id: 'Both',
      ancestors: ['C'],
      inherited: [],
      equivalents: [],
      definitions: ['(C ⊓ (A ⊔ B))'],
    });
    expect(byId.get('A')?.ancestors).toEqual([]);
  });

  it('derives a named ancestor from an intersection definition without reporting a cycle', () => {
    const reasoning = reasonOntology({
      id: 'definition-cycle',
      classes: [{ id: 'A', equivalentClass: ['e-ab'] }, { id: 'B' }],
      properties: [],
      expressions: [{ id: 'e-ab', kind: 'intersection', of: ['A', 'B'] }],
    });
    const a = reasoning.classes.find((entry) => entry.id === 'A');
    expect(a?.ancestors).toEqual(['B']);
    expect(a?.definitions).toEqual(['(A ⊓ B)']);
    expect(reasoning.cyclic).toEqual([]);
    expect(reasoning.contradictions).toEqual([]);
  });

  it('reports an undeclared expression operand and accepts an unused expression', () => {
    const reasoning = reasonOntology({
      id: 'unused',
      classes: [{ id: 'A' }],
      properties: [],
      expressions: [
        { id: 'e-ghost', kind: 'intersection', of: ['A', 'Ghost'] },
        { id: 'e-unused', kind: 'union', of: ['A'] },
      ],
    });
    expect(reasoning.undeclared).toEqual(['Ghost']);
    expect(reasoning.expressionCount).toBe(2);
    expect(reasoning.classes).toEqual([{ id: 'A', ancestors: [], inherited: [], equivalents: [] }]);
  });

  it('refuses malformed expressions by name', () => {
    const base = { id: 'x', classes: [{ id: 'A' }], properties: [] };
    const withExpressions = (expressions: unknown) => () =>
      reasonOntology({ ...base, expressions });
    expect(errorOf(withExpressions('e'))).toBe('reasonOntology needs expressions as an array');
    expect(errorOf(withExpressions([null]))).toBe(
      'reasonOntology needs every class expression to carry a non-blank id',
    );
    expect(errorOf(withExpressions([{ id: ' ', kind: 'union', of: [] }]))).toBe(
      'reasonOntology needs every class expression to carry a non-blank id',
    );
    expect(errorOf(withExpressions([{ id: 'e', kind: 'negation', of: ['A'] }]))).toBe(
      'reasonOntology needs every class expression kind to be intersection, union or complement',
    );
    expect(errorOf(withExpressions([{ id: 'e', kind: 'intersection', of: [] }]))).toBe(
      'reasonOntology needs every class expression to carry a non-empty operand list',
    );
    expect(errorOf(withExpressions([{ id: 'e', kind: 'complement', of: ['A', 'B'] }]))).toBe(
      'reasonOntology needs a complement expression to carry exactly one operand',
    );
    expect(
      errorOf(
        withExpressions([
          { id: 'e', kind: 'union', of: ['A'] },
          { id: 'e', kind: 'union', of: ['A'] },
        ]),
      ),
    ).toBe('reasonOntology received duplicate class expression id "e"');
    expect(errorOf(withExpressions([{ id: 'e', kind: 'union', of: ['A'], subClassOf: 'B' }]))).toBe(
      'reasonOntology needs subClassOf to be an array of non-blank class ids',
    );
    expect(
      errorOf(() =>
        reasonOntology({
          id: 'x',
          classes: [{ id: 'A' }, { id: 'e', equivalentClass: ['e'] }],
          properties: [],
          expressions: [{ id: 'e', kind: 'union', of: ['A'] }],
        }),
      ),
    ).toBe('reasonOntology received a class expression id "e" that is also a class id');
    expect(
      errorOf(() =>
        reasonOntology({
          id: 'x',
          classes: [{ id: 'A', disjointWith: ['e'] }],
          properties: [],
          expressions: [{ id: 'e', kind: 'union', of: ['A'] }],
        }),
      ),
    ).toBe('reasonOntology needs disjointWith to name classes, not class expressions');
  });
});

describe('reasonOntology expression wiring', () => {
  it('reads class parents, expression parents, expression equivalents and property domains by id', () => {
    const reasoning = reasonOntology({
      id: 'wiring',
      classes: [
        { id: 'A' },
        { id: 'B' },
        { id: 'Pet', equivalentClass: ['e-inter'] },
        { id: 'Special', subClassOf: ['e-union'] },
      ],
      properties: [{ id: 'p', kind: 'datatype', domain: 'e-inter', range: 'xsd:string' }],
      expressions: [
        {
          id: 'e-inter',
          kind: 'intersection',
          of: ['A', 'B'],
          subClassOf: ['GhostParent'],
        },
        { id: 'e-union', kind: 'union', of: ['A', 'B'], subClassOf: ['A'] },
        {
          id: 'e-link',
          kind: 'union',
          of: ['A'],
          subClassOf: ['e-inter'],
          equivalentClass: ['e-union', 'GhostEquiv'],
        },
      ],
    });
    const byId = new Map(reasoning.classes.map((entry) => [entry.id, entry]));
    expect(byId.get('Special')?.ancestors).toEqual(['A', 'B', 'GhostEquiv', 'GhostParent', 'Pet']);
    expect(byId.get('Pet')?.ancestors).toEqual(['A', 'B', 'GhostEquiv', 'GhostParent']);
    expect(byId.get('Pet')?.definitions).toEqual(['(A ⊓ B)']);
    expect(reasoning.undeclared).toEqual(['GhostEquiv', 'GhostParent']);
    expect(reasoning.properties).toEqual([
      { id: 'p', kind: 'datatype', domain: 'e-inter', range: 'xsd:string', superProperties: [] },
    ]);
  });
});

describe('reasonOntology individuals and property chains', () => {
  const PEOPLE = {
    id: 'people',
    classes: [{ id: 'Person' }, { id: 'Employee', subClassOf: ['Person'] }, { id: 'Company' }],
  };

  it('composes a property chain over asserted facts and marks the derived fact inferred', () => {
    const reasoning = reasonOntology({
      ...PEOPLE,
      properties: [
        { id: 'parentOf', kind: 'object', domain: 'Person', range: 'Person' },
        {
          id: 'grandparentOf',
          kind: 'object',
          domain: 'Person',
          range: 'Person',
          chain: ['parentOf', 'parentOf'],
        },
      ],
      individuals: [
        { id: 'alice', types: ['Person'], facts: [{ property: 'parentOf', object: 'bob' }] },
        { id: 'bob', types: ['Person'], facts: [{ property: 'parentOf', object: 'carol' }] },
        { id: 'carol', types: ['Person'] },
      ],
    });
    expect(reasoning.individuals.map((entry) => entry.id)).toEqual(['alice', 'bob', 'carol']);
    const alice = reasoning.individuals[0]!;
    expect(alice).toEqual({
      id: 'alice',
      types: ['Person'],
      inferredTypes: [],
      facts: [
        { property: 'grandparentOf', object: 'carol' },
        { property: 'parentOf', object: 'bob' },
      ],
      inferredFacts: [{ property: 'grandparentOf', object: 'carol' }],
    });
    expect(reasoning.individuals[1]!.facts).toEqual([{ property: 'parentOf', object: 'carol' }]);
    expect(reasoning.individuals[2]!.facts).toEqual([]);
    expect(reasoning.properties.map((property) => property.chain)).toEqual([
      ['parentOf', 'parentOf'],
      undefined,
    ]);
  });

  it('closes facts under super-properties and types under domain, range and class closure', () => {
    const reasoning = reasonOntology({
      ...PEOPLE,
      properties: [
        {
          id: 'worksAt',
          kind: 'object',
          domain: 'Employee',
          range: 'Company',
          subPropertyOf: ['employedBy'],
        },
        { id: 'employedBy', kind: 'object', domain: 'Person', range: 'Company' },
      ],
      individuals: [
        { id: 'alice', facts: [{ property: 'worksAt', object: 'acme' }] },
        { id: 'acme' },
      ],
    });
    const alice = reasoning.individuals.find((entry) => entry.id === 'alice')!;
    expect(alice.types).toEqual(['Employee', 'Person']);
    expect(alice.inferredTypes).toEqual(['Employee', 'Person']);
    expect(alice.facts).toEqual([
      { property: 'employedBy', object: 'acme' },
      { property: 'worksAt', object: 'acme' },
    ]);
    expect(alice.inferredFacts).toEqual([{ property: 'employedBy', object: 'acme' }]);
    const acme = reasoning.individuals.find((entry) => entry.id === 'acme')!;
    expect(acme.types).toEqual(['Company']);
    expect(acme.inferredTypes).toEqual(['Company']);
    expect(acme.inferredFacts).toEqual([]);
  });

  it('closes a chain whose step is only present through a super-property and closes types through an expression domain', () => {
    const reasoning = reasonOntology({
      id: 'chain',
      classes: [{ id: 'A' }, { id: 'B' }, { id: 'Creature' }, { id: 'Family' }],
      expressions: [
        {
          id: 'e-both',
          kind: 'intersection',
          of: ['A', 'B'],
          subClassOf: ['Creature'],
        },
      ],
      properties: [
        {
          id: 'hasMother',
          kind: 'object',
          domain: 'Creature',
          range: 'Creature',
          subPropertyOf: ['hasParent'],
        },
        { id: 'hasParent', kind: 'object', domain: 'Creature', range: 'Creature' },
        {
          id: 'grandparent',
          kind: 'object',
          domain: 'Creature',
          range: 'Creature',
          chain: ['hasParent', 'hasParent'],
        },
        { id: 'wards', kind: 'object', domain: 'e-both', range: 'Family' },
      ],
      individuals: [
        { id: 'ann', facts: [{ property: 'hasMother', object: 'bea' }] },
        { id: 'bea', facts: [{ property: 'hasMother', object: 'cat' }] },
        { id: 'cat' },
        { id: 'dee', facts: [{ property: 'wards', object: 'ward1' }] },
        { id: 'ward1' },
      ],
    });
    const ann = reasoning.individuals[0]!;
    expect(ann.facts).toEqual([
      { property: 'grandparent', object: 'cat' },
      { property: 'hasMother', object: 'bea' },
      { property: 'hasParent', object: 'bea' },
    ]);
    expect(ann.inferredFacts).toEqual([
      { property: 'grandparent', object: 'cat' },
      { property: 'hasParent', object: 'bea' },
    ]);
    expect(ann.types).toEqual(['Creature']);
    const dee = reasoning.individuals[3]!;
    expect(dee.types).toEqual(['A', 'B', 'Creature']);
    expect(reasoning.individuals[4]!.types).toEqual(['Family']);
  });

  it('keeps a chain in its stated order so a reversed chain does not fire', () => {
    const reasoning = reasonOntology({
      id: 'order',
      classes: [{ id: 'Thing' }],
      properties: [
        { id: 'a', kind: 'object', domain: 'Thing', range: 'Thing' },
        { id: 'b', kind: 'object', domain: 'Thing', range: 'Thing' },
        { id: 'forward', kind: 'object', domain: 'Thing', range: 'Thing', chain: ['a', 'b'] },
        { id: 'backward', kind: 'object', domain: 'Thing', range: 'Thing', chain: ['b', 'a'] },
      ],
      individuals: [
        { id: 'x', facts: [{ property: 'a', object: 'y' }] },
        { id: 'y', facts: [{ property: 'b', object: 'z' }] },
        { id: 'z', facts: [{ property: 'a', object: 'x' }] },
      ],
    });
    expect(reasoning.individuals[0]!.facts).toEqual([
      { property: 'a', object: 'y' },
      { property: 'forward', object: 'z' },
    ]);
    expect(reasoning.individuals[1]!.facts).toEqual([
      { property: 'b', object: 'z' },
      { property: 'backward', object: 'x' },
    ]);
  });

  it('terminates on a self-referencing chain and derives the transitive closure it states', () => {
    const reasoning = reasonOntology({
      id: 'self-chain',
      classes: [{ id: 'Thing' }],
      properties: [{ id: 'r', kind: 'object', domain: 'Thing', range: 'Thing', chain: ['r', 'r'] }],
      individuals: [
        { id: 'a', facts: [{ property: 'r', object: 'b' }] },
        { id: 'b', facts: [{ property: 'r', object: 'c' }] },
        { id: 'c' },
      ],
    });
    expect(reasoning.individuals[0]!.facts).toEqual([
      { property: 'r', object: 'b' },
      { property: 'r', object: 'c' },
    ]);
    expect(reasoning.individuals[1]!.facts).toEqual([{ property: 'r', object: 'c' }]);
  });

  it('reports an individual that carries both ends of a disjoint pair', () => {
    const reasoning = reasonOntology({
      id: 'clash',
      classes: [{ id: 'A', disjointWith: ['B'] }, { id: 'B' }],
      properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'B' }],
      individuals: [
        { id: 'x', types: ['A'], facts: [{ property: 'p', object: 'y' }] },
        { id: 'y', types: ['A'] },
        { id: 'clean', types: ['A'] },
      ],
    });
    expect(reasoning.individualContradictions).toEqual([{ individual: 'y', disjoint: ['A', 'B'] }]);
    expect(reasoning.contradictions).toEqual([]);
  });

  it('names an undeclared individual type without refusing the document', () => {
    const reasoning = reasonOntology({
      id: 'open',
      classes: [{ id: 'A' }],
      properties: [],
      individuals: [
        { id: 'x', types: ['Ghost'] },
        { id: 'y', types: ['A', 'A'] },
      ],
    });
    expect(reasoning.undeclared).toEqual(['Ghost']);
    expect(reasoning.individuals[0]!).toEqual({
      id: 'x',
      types: ['Ghost'],
      inferredTypes: [],
      facts: [],
      inferredFacts: [],
    });
    expect(reasoning.individuals[1]!.types).toEqual(['A']);
    expect(reasoning.individuals[1]!.inferredTypes).toEqual([]);
  });

  it('accepts an empty chain as no chain and drops duplicate facts', () => {
    const reasoning = reasonOntology({
      id: 'dupes',
      classes: [{ id: 'A' }],
      properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'A', chain: [] }],
      individuals: [
        {
          id: 'x',
          facts: [
            { property: 'p', object: 'y' },
            { property: 'p', object: 'y' },
          ],
        },
        { id: 'y' },
      ],
    });
    expect(reasoning.properties[0]!).toEqual({
      id: 'p',
      kind: 'object',
      domain: 'A',
      range: 'A',
      superProperties: [],
    });
    expect(reasoning.individuals[0]!.facts).toEqual([{ property: 'p', object: 'y' }]);
    expect(reasoning.individuals[0]!.inferredFacts).toEqual([]);
  });

  it('refuses a malformed chain, individual, type and fact by name', () => {
    const base = { id: 'x', classes: [{ id: 'A' }] };
    const withProperties = (properties: unknown) => () => reasonOntology({ ...base, properties });
    expect(
      errorOf(withProperties([{ id: 'p', kind: 'object', domain: 'A', range: 'A', chain: 'q' }])),
    ).toBe('reasonOntology needs chain to be an array of non-blank property ids');
    expect(
      errorOf(withProperties([{ id: 'p', kind: 'object', domain: 'A', range: 'A', chain: ['q'] }])),
    ).toBe('reasonOntology needs a property chain to name at least two properties');
    expect(
      errorOf(
        withProperties([
          { id: 'p', kind: 'datatype', domain: 'A', range: 'xsd:string', chain: ['q', 'r'] },
        ]),
      ),
    ).toBe('reasonOntology needs a property chain to belong to an object property');
    expect(
      errorOf(
        withProperties([
          { id: 'p', kind: 'object', domain: 'A', range: 'A', chain: ['q', 'ghost'] },
          { id: 'q', kind: 'object', domain: 'A', range: 'A' },
        ]),
      ),
    ).toBe(
      'reasonOntology needs the property chain of "p" to name declared object properties, not "ghost"',
    );
    expect(
      errorOf(
        withProperties([
          { id: 'p', kind: 'object', domain: 'A', range: 'A', chain: ['q', 'label'] },
          { id: 'q', kind: 'object', domain: 'A', range: 'A' },
          { id: 'label', kind: 'datatype', domain: 'A', range: 'xsd:string' },
        ]),
      ),
    ).toBe(
      'reasonOntology needs the property chain of "p" to name declared object properties, not "label"',
    );

    const withIndividuals = (individuals: unknown) => () =>
      reasonOntology({
        ...base,
        properties: [
          { id: 'p', kind: 'object', domain: 'A', range: 'A' },
          { id: 'name', kind: 'datatype', domain: 'A', range: 'xsd:string' },
        ],
        expressions: [{ id: 'e', kind: 'union', of: ['A'] }],
        individuals,
      });
    expect(errorOf(withIndividuals('alice'))).toBe('reasonOntology needs individuals as an array');
    expect(errorOf(withIndividuals([null]))).toBe(
      'reasonOntology needs every individual to carry a non-blank id',
    );
    expect(errorOf(withIndividuals([{ id: ' ' }]))).toBe(
      'reasonOntology needs every individual to carry a non-blank id',
    );
    expect(errorOf(withIndividuals([{ id: 'a' }, { id: 'a' }]))).toBe(
      'reasonOntology received duplicate individual id "a"',
    );
    expect(errorOf(withIndividuals([{ id: 'A' }]))).toBe(
      'reasonOntology received an individual id "A" that is also a class id',
    );
    expect(errorOf(withIndividuals([{ id: 'p' }]))).toBe(
      'reasonOntology received an individual id "p" that is also a property id',
    );
    expect(errorOf(withIndividuals([{ id: 'a', types: 'A' }]))).toBe(
      'reasonOntology needs the types of individual "a" to be class ids',
    );
    expect(errorOf(withIndividuals([{ id: 'a', types: ['A', ' '] }]))).toBe(
      'reasonOntology needs the types of individual "a" to be class ids',
    );
    expect(errorOf(withIndividuals([{ id: 'a', types: ['e'] }]))).toBe(
      'reasonOntology needs the types of individual "a" to name classes, not class expressions',
    );
    expect(errorOf(withIndividuals([{ id: 'a', facts: {} }]))).toBe(
      'reasonOntology needs the facts of individual "a" to be an array',
    );
    expect(errorOf(withIndividuals([{ id: 'a', facts: [null] }]))).toBe(
      'reasonOntology needs every fact of individual "a" to carry a non-blank property and object',
    );
    expect(errorOf(withIndividuals([{ id: 'a', facts: [{ property: 'p', object: ' ' }] }]))).toBe(
      'reasonOntology needs every fact of individual "a" to carry a non-blank property and object',
    );
    expect(
      errorOf(withIndividuals([{ id: 'a', facts: [{ property: 'ghost', object: 'b' }] }])),
    ).toBe(
      'reasonOntology needs the facts of individual "a" to name declared object properties, not "ghost"',
    );
    expect(
      errorOf(withIndividuals([{ id: 'a', facts: [{ property: 'name', object: 'b' }] }])),
    ).toBe(
      'reasonOntology needs the facts of individual "a" to name declared object properties, not "name"',
    );
    expect(errorOf(withIndividuals([{ id: 'a', facts: [{ property: 'p', object: 'b' }] }]))).toBe(
      'reasonOntology needs the facts of individual "a" to name a declared individual, not "b"',
    );
  });
});

describe('reasonOntology individual equality', () => {
  it('shares types and facts across a sameAs group and reports the group differences', () => {
    const reasoning = reasonOntology({
      id: 'equality',
      classes: [{ id: 'A' }, { id: 'B', subClassOf: ['A'] }],
      properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'A' }],
      individuals: [
        { id: 'alice', types: ['B'], facts: [{ property: 'p', object: 'bob' }] },
        { id: 'alicia', sameAs: ['alice'] },
        { id: 'bob' },
        { id: 'robert', sameAs: ['bob'] },
        { id: 'carol', differentFrom: ['alice'] },
      ],
    });
    expect(reasoning.equalityClashes).toEqual([]);
    const alice = reasoning.individuals.find((entry) => entry.id === 'alice')!;
    expect(alice.types).toEqual(['A', 'B']);
    expect(alice.inferredTypes).toEqual(['A']);
    expect(alice.facts).toEqual([
      { property: 'p', object: 'bob' },
      { property: 'p', object: 'robert' },
    ]);
    expect(alice.inferredFacts).toEqual([{ property: 'p', object: 'robert' }]);
    expect(alice.sameAs).toEqual(['alicia']);
    expect(alice.differentFrom).toEqual(['carol']);
    const alicia = reasoning.individuals.find((entry) => entry.id === 'alicia')!;
    expect(alicia.types).toEqual(['A', 'B']);
    expect(alicia.inferredTypes).toEqual(['A', 'B']);
    expect(alicia.facts).toEqual([
      { property: 'p', object: 'bob' },
      { property: 'p', object: 'robert' },
    ]);
    expect(alicia.inferredFacts).toEqual([
      { property: 'p', object: 'bob' },
      { property: 'p', object: 'robert' },
    ]);
    expect(alicia.sameAs).toEqual(['alice']);
    expect(alicia.differentFrom).toEqual(['carol']);
    const bob = reasoning.individuals.find((entry) => entry.id === 'bob')!;
    expect(bob.types).toEqual(['A']);
    expect(bob.inferredTypes).toEqual(['A']);
    expect(bob.sameAs).toEqual(['robert']);
    expect(bob.differentFrom).toBeUndefined();
    const carol = reasoning.individuals.find((entry) => entry.id === 'carol')!;
    expect(carol.differentFrom).toEqual(['alice', 'alicia']);
    expect(carol.sameAs).toBeUndefined();
  });

  it('reports a differentFrom pair inside one sameAs group and an individual different from itself', () => {
    const reasoning = reasonOntology({
      id: 'clash',
      classes: [{ id: 'A' }],
      properties: [],
      individuals: [
        { id: 'a', sameAs: ['b'], differentFrom: ['b'] },
        { id: 'b' },
        { id: 'c', differentFrom: ['c'] },
        { id: 'd', differentFrom: ['a'] },
      ],
    });
    expect(reasoning.equalityClashes).toEqual([
      { individuals: ['a', 'b'] },
      { individuals: ['c', 'c'] },
    ]);
    expect(reasoning.individuals.find((entry) => entry.id === 'a')!.differentFrom).toEqual(['d']);
    expect(reasoning.individuals.find((entry) => entry.id === 'b')!.differentFrom).toEqual(['d']);
    expect(reasoning.individuals.find((entry) => entry.id === 'c')!.differentFrom).toBeUndefined();
    expect(reasoning.individuals.find((entry) => entry.id === 'd')!.differentFrom).toEqual([
      'a',
      'b',
    ]);
  });

  it('closes sameAs transitively and roots each group at its smallest id', () => {
    const reasoning = reasonOntology({
      id: 'transitive',
      classes: [{ id: 'A' }],
      properties: [],
      individuals: [
        { id: 'm', sameAs: ['z'] },
        { id: 'z', sameAs: ['m'] },
        { id: 'b' },
        { id: 'y', sameAs: ['b', 'y'] },
        { id: 'b2', sameAs: ['b'] },
      ],
    });
    expect(reasoning.individuals.find((entry) => entry.id === 'm')!.sameAs).toEqual(['z']);
    expect(reasoning.individuals.find((entry) => entry.id === 'z')!.sameAs).toEqual(['m']);
    expect(reasoning.individuals.find((entry) => entry.id === 'b')!.sameAs).toEqual(['b2', 'y']);
    expect(reasoning.individuals.find((entry) => entry.id === 'b2')!.sameAs).toEqual(['b', 'y']);
    expect(reasoning.individuals.find((entry) => entry.id === 'y')!.sameAs).toEqual(['b', 'b2']);
    expect(reasoning.equalityClashes).toEqual([]);
  });

  it('runs property chains over the sameAs group roots and expands object groups', () => {
    const reasoning = reasonOntology({
      id: 'eq-chain',
      classes: [{ id: 'T' }],
      properties: [
        { id: 'p', kind: 'object', domain: 'T', range: 'T' },
        { id: 'q', kind: 'object', domain: 'T', range: 'T' },
        { id: 'r', kind: 'object', domain: 'T', range: 'T', chain: ['p', 'q'] },
      ],
      individuals: [
        { id: 'a1', facts: [{ property: 'p', object: 'b' }] },
        { id: 'a2', sameAs: ['a1'] },
        { id: 'b', facts: [{ property: 'q', object: 'c1' }] },
        { id: 'c1' },
        { id: 'c2', sameAs: ['c1'] },
      ],
    });
    const a1 = reasoning.individuals.find((entry) => entry.id === 'a1')!;
    expect(a1.facts).toEqual([
      { property: 'p', object: 'b' },
      { property: 'r', object: 'c1' },
      { property: 'r', object: 'c2' },
    ]);
    expect(a1.inferredFacts).toEqual([
      { property: 'r', object: 'c1' },
      { property: 'r', object: 'c2' },
    ]);
    const a2 = reasoning.individuals.find((entry) => entry.id === 'a2')!;
    expect(a2.inferredFacts).toEqual([
      { property: 'p', object: 'b' },
      { property: 'r', object: 'c1' },
      { property: 'r', object: 'c2' },
    ]);
  });

  it('deduplicates group differences and orders a pair by the group roots', () => {
    const reasoning = reasonOntology({
      id: 'group-differences',
      classes: [{ id: 'A' }],
      properties: [],
      individuals: [
        { id: 'a1', sameAs: ['a2'], differentFrom: ['b'] },
        { id: 'a2', differentFrom: ['b'] },
        { id: 'b', differentFrom: ['m'] },
        { id: 'm', sameAs: ['a0'] },
        { id: 'a0' },
      ],
    });
    expect(reasoning.equalityClashes).toEqual([]);
    expect(reasoning.individuals.find((entry) => entry.id === 'b')!.differentFrom).toEqual([
      'a0',
      'a1',
      'a2',
      'm',
    ]);
    expect(reasoning.individuals.find((entry) => entry.id === 'a0')!.differentFrom).toEqual(['b']);
    expect(reasoning.individuals.find((entry) => entry.id === 'a1')!.differentFrom).toEqual(['b']);
  });

  it('refuses malformed sameAs and differentFrom links by name', () => {
    const withIndividuals = (individuals: unknown) => () =>
      reasonOntology({ id: 'x', classes: [{ id: 'A' }], properties: [], individuals });
    expect(errorOf(withIndividuals([{ id: 'a', sameAs: 'b' }]))).toBe(
      'reasonOntology needs the sameAs of individual "a" to be individual ids',
    );
    expect(errorOf(withIndividuals([{ id: 'a', sameAs: ['b', ' '] }]))).toBe(
      'reasonOntology needs the sameAs of individual "a" to be individual ids',
    );
    expect(errorOf(withIndividuals([{ id: 'a', differentFrom: [7] }]))).toBe(
      'reasonOntology needs the differentFrom of individual "a" to be individual ids',
    );
    expect(errorOf(withIndividuals([{ id: 'a', sameAs: ['ghost'] }]))).toBe(
      'reasonOntology needs the sameAs of individual "a" to name a declared individual, not "ghost"',
    );
    expect(errorOf(withIndividuals([{ id: 'a', differentFrom: ['ghost'] }]))).toBe(
      'reasonOntology needs the differentFrom of individual "a" to name a declared individual, not "ghost"',
    );
  });
});

describe('reasonOntology functional properties, inverse functional properties and keys', () => {
  it('merges the two values of a functional property into one sameAs group', () => {
    const reasoning = reasonOntology({
      id: 'functional',
      classes: [{ id: 'Person' }, { id: 'Car' }],
      properties: [
        { id: 'owns', kind: 'object', domain: 'Person', range: 'Car', functional: true },
      ],
      individuals: [
        {
          id: 'alice',
          types: ['Person'],
          facts: [
            { property: 'owns', object: 'c1' },
            { property: 'owns', object: 'c2' },
          ],
        },
        { id: 'c1' },
        { id: 'c2' },
      ],
    });
    expect(reasoning.inferredEqualities).toEqual([
      { rule: 'prp-fp', via: 'owns', individuals: ['c1', 'c2'] },
    ]);
    expect(reasoning.properties[0]).toEqual({
      id: 'owns',
      kind: 'object',
      domain: 'Person',
      range: 'Car',
      superProperties: [],
      functional: true,
    });
    const c1 = reasoning.individuals.find((entry) => entry.id === 'c1')!;
    const c2 = reasoning.individuals.find((entry) => entry.id === 'c2')!;
    expect(c1.sameAs).toEqual(['c2']);
    expect(c2.sameAs).toEqual(['c1']);
    expect(c1.types).toEqual(['Car']);
    expect(c1.inferredTypes).toEqual(['Car']);
    const alice = reasoning.individuals.find((entry) => entry.id === 'alice')!;
    expect(alice.facts).toEqual([
      { property: 'owns', object: 'c1' },
      { property: 'owns', object: 'c2' },
    ]);
    expect(alice.inferredFacts).toEqual([]);
  });

  it('merges the two subjects of an inverse functional property', () => {
    const reasoning = reasonOntology({
      id: 'inverse-functional',
      classes: [{ id: 'Person' }, { id: 'Mail' }],
      properties: [
        { id: 'email', kind: 'object', domain: 'Person', range: 'Mail', inverseFunctional: true },
      ],
      individuals: [
        { id: 'alice', facts: [{ property: 'email', object: 'm' }] },
        { id: 'bob', facts: [{ property: 'email', object: 'm' }] },
        { id: 'm' },
      ],
    });
    expect(reasoning.inferredEqualities).toEqual([
      { rule: 'prp-ifp', via: 'email', individuals: ['alice', 'bob'] },
    ]);
    expect(reasoning.properties[0]!.inverseFunctional).toBe(true);
    const alice = reasoning.individuals.find((entry) => entry.id === 'alice')!;
    const bob = reasoning.individuals.find((entry) => entry.id === 'bob')!;
    expect(alice.sameAs).toEqual(['bob']);
    expect(bob.sameAs).toEqual(['alice']);
    expect(bob.facts).toEqual([{ property: 'email', object: 'm' }]);
    expect(bob.inferredFacts).toEqual([]);
    expect(reasoning.individuals.find((entry) => entry.id === 'm')!.types).toEqual(['Mail']);
  });

  it('merges two members of a class that share every key value and skips members missing a key', () => {
    const reasoning = reasonOntology({
      id: 'key',
      classes: [
        { id: 'Person', hasKey: ['email', 'org'] },
        { id: 'Solo', hasKey: ['ticket'] },
      ],
      properties: [
        { id: 'email', kind: 'object', domain: 'Person', range: 'Mail' },
        { id: 'org', kind: 'object', domain: 'Person', range: 'Org' },
        { id: 'ticket', kind: 'object', domain: 'Solo', range: 'Ticket' },
      ],
      individuals: [
        {
          id: 'a',
          types: ['Person'],
          facts: [
            { property: 'email', object: 'e1' },
            { property: 'org', object: 'o1' },
          ],
        },
        {
          id: 'b',
          types: ['Person'],
          facts: [
            { property: 'email', object: 'e1' },
            { property: 'org', object: 'o1' },
          ],
        },
        {
          id: 'c',
          types: ['Person'],
          facts: [
            { property: 'email', object: 'e1' },
            { property: 'org', object: 'o2' },
          ],
        },
        { id: 'd', types: ['Person'], facts: [{ property: 'email', object: 'e1' }] },
        { id: 'e1' },
        { id: 'o1' },
        { id: 'o2' },
        { id: 'solo', types: ['Solo'] },
      ],
    });
    expect(reasoning.inferredEqualities).toEqual([
      { rule: 'prp-key', via: 'Person', individuals: ['a', 'b'] },
    ]);
    expect(reasoning.classes.find((entry) => entry.id === 'Person')!.hasKey).toEqual([
      'email',
      'org',
    ]);
    const a = reasoning.individuals.find((entry) => entry.id === 'a')!;
    const c = reasoning.individuals.find((entry) => entry.id === 'c')!;
    const d = reasoning.individuals.find((entry) => entry.id === 'd')!;
    expect(a.sameAs).toEqual(['b']);
    expect(c.sameAs).toBeUndefined();
    expect(d.sameAs).toBeUndefined();
  });

  it('iterates until a derived merge lets another rule fire and reports the clash it causes', () => {
    const reasoning = reasonOntology({
      id: 'iterate',
      classes: [{ id: 'Person' }, { id: 'Account' }],
      properties: [
        {
          id: 'owns',
          kind: 'object',
          domain: 'Person',
          range: 'Account',
          functional: true,
          inverseFunctional: true,
        },
      ],
      individuals: [
        {
          id: 'alice',
          types: ['Person'],
          facts: [
            { property: 'owns', object: 'a1' },
            { property: 'owns', object: 'a2' },
          ],
        },
        { id: 'bob', types: ['Person'], facts: [{ property: 'owns', object: 'a2' }] },
        { id: 'a1', differentFrom: ['a2'] },
        { id: 'a2' },
      ],
    });
    expect(reasoning.inferredEqualities).toEqual([
      { rule: 'prp-fp', via: 'owns', individuals: ['a1', 'a2'] },
      { rule: 'prp-ifp', via: 'owns', individuals: ['alice', 'bob'] },
    ]);
    expect(reasoning.equalityClashes).toEqual([{ individuals: ['a1', 'a2'] }]);
    const alice = reasoning.individuals.find((entry) => entry.id === 'alice')!;
    const bob = reasoning.individuals.find((entry) => entry.id === 'bob')!;
    expect(alice.sameAs).toEqual(['bob']);
    expect(bob.sameAs).toEqual(['alice']);
    expect(bob.facts).toEqual([
      { property: 'owns', object: 'a1' },
      { property: 'owns', object: 'a2' },
    ]);
    expect(bob.inferredFacts).toEqual([{ property: 'owns', object: 'a1' }]);
  });

  it('accepts false flags, an empty key and single values without merging anything', () => {
    const reasoning = reasonOntology({
      id: 'no-merge',
      classes: [{ id: 'A', hasKey: [] }],
      properties: [
        {
          id: 'p',
          kind: 'object',
          domain: 'A',
          range: 'A',
          functional: false,
          inverseFunctional: false,
        },
        { id: 'd', kind: 'datatype', domain: 'A', range: 'xsd:string' },
      ],
      individuals: [{ id: 'a', facts: [{ property: 'p', object: 'b' }] }, { id: 'b' }],
    });
    expect(reasoning.inferredEqualities).toEqual([]);
    expect(reasoning.properties[0]!.functional).toBeUndefined();
    expect(reasoning.properties[0]!.inverseFunctional).toBeUndefined();
    expect(reasoning.classes[0]!.hasKey).toBeUndefined();
    expect(reasoning.individuals[0]!.sameAs).toBeUndefined();
  });

  it('refuses malformed flags, flags on datatype properties and bad key members by name', () => {
    const withProperty = (property: Record<string, unknown>) => () =>
      reasonOntology({
        id: 'x',
        classes: [{ id: 'A' }],
        properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'A', ...property }],
      });
    expect(withProperty({ functional: 'yes' })).toThrow(
      'reasonOntology needs the functional flag of property "p" to be true or false',
    );
    expect(withProperty({ inverseFunctional: 1 })).toThrow(
      'reasonOntology needs the inverseFunctional flag of property "p" to be true or false',
    );
    expect(withProperty({ kind: 'datatype', functional: true })).toThrow(
      'reasonOntology needs a functional property to be an object property',
    );
    expect(withProperty({ kind: 'datatype', inverseFunctional: true })).toThrow(
      'reasonOntology needs an inverse functional property to be an object property',
    );
    const withKey = (classes: unknown, properties: unknown) => () =>
      reasonOntology({ id: 'x', classes, properties });
    expect(withKey([{ id: 'A', hasKey: ['ghost'] }], [])).toThrow(
      'reasonOntology needs the hasKey of class "A" to name declared object properties, not "ghost"',
    );
    expect(
      withKey(
        [{ id: 'A', hasKey: ['p'] }],
        [{ id: 'p', kind: 'datatype', domain: 'A', range: 'xsd:string' }],
      ),
    ).toThrow(
      'reasonOntology needs the hasKey of class "A" to name declared object properties, not "p"',
    );
    expect(withKey([{ id: 'A', hasKey: 'p' }], [])).toThrow(
      'reasonOntology needs hasKey to be an array of non-blank property ids',
    );
  });

  it('records one pair when two subjects state the same functional values', () => {
    const reasoning = reasonOntology({
      id: 'shared-functional',
      classes: [{ id: 'A' }, { id: 'B' }],
      properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'B', functional: true }],
      individuals: [
        {
          id: 's1',
          facts: [
            { property: 'p', object: 'a' },
            { property: 'p', object: 'b' },
          ],
        },
        {
          id: 's2',
          facts: [
            { property: 'p', object: 'a' },
            { property: 'p', object: 'b' },
          ],
        },
        { id: 'a' },
        { id: 'b' },
      ],
    });
    expect(reasoning.inferredEqualities).toEqual([
      { rule: 'prp-fp', via: 'p', individuals: ['a', 'b'] },
    ]);
  });

  it('records one pair when two subjects state the same inverse functional values', () => {
    const reasoning = reasonOntology({
      id: 'shared-inverse-functional',
      classes: [{ id: 'Person' }, { id: 'Mail' }],
      properties: [
        { id: 'email', kind: 'object', domain: 'Person', range: 'Mail', inverseFunctional: true },
      ],
      individuals: [
        {
          id: 'a',
          facts: [
            { property: 'email', object: 'm1' },
            { property: 'email', object: 'm2' },
          ],
        },
        {
          id: 'b',
          facts: [
            { property: 'email', object: 'm1' },
            { property: 'email', object: 'm2' },
          ],
        },
        { id: 'm1' },
        { id: 'm2' },
      ],
    });
    expect(reasoning.inferredEqualities).toEqual([
      { rule: 'prp-ifp', via: 'email', individuals: ['a', 'b'] },
    ]);
  });

  it('records one pair when two keyed members share more than one key tuple', () => {
    const reasoning = reasonOntology({
      id: 'shared-key-tuple',
      classes: [{ id: 'Person', hasKey: ['email'] }],
      properties: [{ id: 'email', kind: 'object', domain: 'Person', range: 'Mail' }],
      individuals: [
        {
          id: 'a',
          types: ['Person'],
          facts: [
            { property: 'email', object: 'm1' },
            { property: 'email', object: 'm2' },
          ],
        },
        {
          id: 'b',
          types: ['Person'],
          facts: [
            { property: 'email', object: 'm1' },
            { property: 'email', object: 'm2' },
          ],
        },
        { id: 'm1' },
        { id: 'm2' },
      ],
    });
    expect(reasoning.inferredEqualities).toEqual([
      { rule: 'prp-key', via: 'Person', individuals: ['a', 'b'] },
    ]);
  });

  it('sorts derived equalities by rule, source and both individuals', () => {
    const reasoning = reasonOntology({
      id: 'sorted-equalities',
      classes: [{ id: 'A' }, { id: 'B' }],
      properties: [
        { id: 'p', kind: 'object', domain: 'A', range: 'B', functional: true },
        { id: 'q', kind: 'object', domain: 'A', range: 'B', functional: true },
      ],
      individuals: [
        {
          id: 's',
          facts: [
            { property: 'p', object: 'a' },
            { property: 'p', object: 'b' },
            { property: 'p', object: 'c' },
          ],
        },
        {
          id: 't',
          facts: [
            { property: 'p', object: 'd' },
            { property: 'p', object: 'e' },
          ],
        },
        {
          id: 'u',
          facts: [
            { property: 'q', object: 'x' },
            { property: 'q', object: 'y' },
          ],
        },
        { id: 'a' },
        { id: 'b' },
        { id: 'c' },
        { id: 'd' },
        { id: 'e' },
        { id: 'x' },
        { id: 'y' },
      ],
    });
    expect(reasoning.inferredEqualities).toEqual([
      { rule: 'prp-fp', via: 'p', individuals: ['a', 'b'] },
      { rule: 'prp-fp', via: 'p', individuals: ['a', 'c'] },
      { rule: 'prp-fp', via: 'p', individuals: ['d', 'e'] },
      { rule: 'prp-fp', via: 'q', individuals: ['x', 'y'] },
    ]);
  });
});

describe('reasonOntology inverse properties and disjoint properties', () => {
  it('reverses assertions through a stated inverse link and lists the link on both ends', () => {
    const reasoning = reasonOntology({
      id: 'inverse',
      classes: [{ id: 'A' }, { id: 'B' }],
      properties: [
        { id: 'p', kind: 'object', domain: 'A', range: 'B', inverseOf: ['q'] },
        { id: 'q', kind: 'object', domain: 'B', range: 'A' },
      ],
      individuals: [
        { id: 'a', facts: [{ property: 'p', object: 'b' }] },
        { id: 'b' },
        { id: 'c', facts: [{ property: 'q', object: 'd' }] },
        { id: 'd' },
      ],
    });
    expect(reasoning.properties).toEqual([
      { id: 'p', kind: 'object', domain: 'A', range: 'B', superProperties: [], inverseOf: ['q'] },
      { id: 'q', kind: 'object', domain: 'B', range: 'A', superProperties: [], inverseOf: ['p'] },
    ]);
    const b = reasoning.individuals.find((entry) => entry.id === 'b')!;
    const d = reasoning.individuals.find((entry) => entry.id === 'd')!;
    expect(b.facts).toEqual([{ property: 'q', object: 'a' }]);
    expect(b.inferredFacts).toEqual([{ property: 'q', object: 'a' }]);
    expect(b.types).toEqual(['B']);
    expect(b.inferredTypes).toEqual(['B']);
    expect(d.facts).toEqual([{ property: 'p', object: 'c' }]);
    expect(d.inferredFacts).toEqual([{ property: 'p', object: 'c' }]);
    expect(d.types).toEqual(['A']);
    expect(d.inferredTypes).toEqual(['A']);
  });

  it('closes an inverse-derived fact through a property chain', () => {
    const reasoning = reasonOntology({
      id: 'inverse-chain',
      classes: [{ id: 'A' }, { id: 'B' }, { id: 'C' }],
      properties: [
        { id: 'arc', kind: 'object', domain: 'B', range: 'C', chain: ['q', 'p2'] },
        { id: 'p', kind: 'object', domain: 'A', range: 'B', inverseOf: ['q'] },
        { id: 'p2', kind: 'object', domain: 'A', range: 'C' },
        { id: 'q', kind: 'object', domain: 'B', range: 'A' },
      ],
      individuals: [
        {
          id: 'a',
          facts: [
            { property: 'p', object: 'b' },
            { property: 'p2', object: 'c' },
          ],
        },
        { id: 'b' },
        { id: 'c' },
      ],
    });
    const b = reasoning.individuals.find((entry) => entry.id === 'b')!;
    expect(b.facts).toEqual([
      { property: 'arc', object: 'c' },
      { property: 'q', object: 'a' },
    ]);
    expect(b.inferredFacts).toEqual([
      { property: 'arc', object: 'c' },
      { property: 'q', object: 'a' },
    ]);
    expect(reasoning.properties.find((entry) => entry.id === 'arc')!.chain).toEqual(['q', 'p2']);
  });

  it('reads a self-inverse property as reversing its own assertions', () => {
    const reasoning = reasonOntology({
      id: 'self-inverse',
      classes: [{ id: 'A' }],
      properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'A', inverseOf: ['p', 'p'] }],
      individuals: [{ id: 'a', facts: [{ property: 'p', object: 'b' }] }, { id: 'b' }],
    });
    expect(reasoning.properties[0]!.inverseOf).toEqual(['p']);
    expect(reasoning.individuals.find((entry) => entry.id === 'b')!.facts).toEqual([
      { property: 'p', object: 'a' },
    ]);
  });

  it('reports a clash when two disjoint properties relate one ordered pair and leaves the reverse alone', () => {
    const reasoning = reasonOntology({
      id: 'disjoint-properties',
      classes: [{ id: 'A' }, { id: 'B' }],
      properties: [
        { id: 'p', kind: 'object', domain: 'A', range: 'B', disjointWith: ['q'] },
        { id: 'q', kind: 'object', domain: 'A', range: 'B' },
      ],
      individuals: [
        {
          id: 'a',
          facts: [
            { property: 'p', object: 'b' },
            { property: 'q', object: 'b' },
          ],
        },
        { id: 'b' },
        { id: 'c', facts: [{ property: 'p', object: 'd' }] },
        { id: 'd', facts: [{ property: 'q', object: 'c' }] },
      ],
    });
    expect(reasoning.propertyClashes).toEqual([
      { properties: ['p', 'q'], individuals: ['a', 'b'] },
    ]);
    expect(reasoning.properties).toEqual([
      {
        id: 'p',
        kind: 'object',
        domain: 'A',
        range: 'B',
        superProperties: [],
        disjointWith: ['q'],
      },
      {
        id: 'q',
        kind: 'object',
        domain: 'A',
        range: 'B',
        superProperties: [],
        disjointWith: ['p'],
      },
    ]);
  });

  it('reports every assertion of a self-disjoint property', () => {
    const reasoning = reasonOntology({
      id: 'self-disjoint',
      classes: [{ id: 'A' }],
      properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'A', disjointWith: ['p'] }],
      individuals: [
        { id: 'a', facts: [{ property: 'p', object: 'b' }] },
        { id: 'b' },
        { id: 'c', facts: [{ property: 'p', object: 'd' }] },
        { id: 'd' },
      ],
    });
    expect(reasoning.propertyClashes).toEqual([
      { properties: ['p', 'p'], individuals: ['a', 'b'] },
      { properties: ['p', 'p'], individuals: ['c', 'd'] },
    ]);
  });

  it('detects a clash across merged groups on the group roots', () => {
    const reasoning = reasonOntology({
      id: 'group-clash',
      classes: [{ id: 'A' }, { id: 'B' }],
      properties: [
        { id: 'p', kind: 'object', domain: 'A', range: 'B', disjointWith: ['q'] },
        { id: 'q', kind: 'object', domain: 'A', range: 'B' },
      ],
      individuals: [
        { id: 'a', sameAs: ['a2'] },
        {
          id: 'a2',
          facts: [
            { property: 'p', object: 'y' },
            { property: 'q', object: 'y' },
          ],
        },
        { id: 'y' },
      ],
    });
    expect(reasoning.propertyClashes).toEqual([
      { properties: ['p', 'q'], individuals: ['a', 'y'] },
    ]);
  });

  it('reports no clash when a disjoint pair has no fact or one side has no fact', () => {
    const reasoning = reasonOntology({
      id: 'no-clash',
      classes: [{ id: 'A' }],
      properties: [
        { id: 'p', kind: 'object', domain: 'A', range: 'A', disjointWith: ['q'] },
        { id: 'q', kind: 'object', domain: 'A', range: 'A' },
        { id: 'r', kind: 'object', domain: 'A', range: 'A', disjointWith: ['s'] },
        { id: 's', kind: 'object', domain: 'A', range: 'A' },
        { id: 't', kind: 'object', domain: 'A', range: 'A', disjointWith: ['u'] },
        { id: 'u', kind: 'object', domain: 'A', range: 'A' },
      ],
      individuals: [
        {
          id: 'a',
          facts: [
            { property: 'p', object: 'b' },
            { property: 'q', object: 'c' },
          ],
        },
        { id: 'b' },
        { id: 'c' },
        { id: 'e', facts: [{ property: 'q', object: 'f' }] },
        { id: 'f' },
        { id: 'z', facts: [{ property: 't', object: 'w' }] },
        { id: 'w' },
      ],
    });
    expect(reasoning.propertyClashes).toEqual([]);
  });

  it('sorts property clashes by both properties and then the subject and object', () => {
    const reasoning = reasonOntology({
      id: 'sorted-clashes',
      classes: [{ id: 'A' }],
      properties: [
        { id: 'o', kind: 'object', domain: 'A', range: 'A', disjointWith: ['q'] },
        { id: 'p', kind: 'object', domain: 'A', range: 'A', disjointWith: ['q', 'r'] },
        { id: 'q', kind: 'object', domain: 'A', range: 'A' },
        { id: 'r', kind: 'object', domain: 'A', range: 'A' },
      ],
      individuals: [
        {
          id: 'a',
          facts: [
            { property: 'p', object: 'b' },
            { property: 'p', object: 'c' },
            { property: 'q', object: 'b' },
            { property: 'q', object: 'c' },
            { property: 'r', object: 'b' },
            { property: 'r', object: 'c' },
          ],
        },
        {
          id: 'b',
          facts: [
            { property: 'p', object: 'd' },
            { property: 'q', object: 'd' },
          ],
        },
        { id: 'c' },
        { id: 'd' },
        {
          id: 'z',
          facts: [
            { property: 'o', object: 'b' },
            { property: 'q', object: 'b' },
          ],
        },
      ],
    });
    expect(reasoning.propertyClashes).toEqual([
      { properties: ['o', 'q'], individuals: ['z', 'b'] },
      { properties: ['p', 'q'], individuals: ['a', 'b'] },
      { properties: ['p', 'q'], individuals: ['a', 'c'] },
      { properties: ['p', 'q'], individuals: ['b', 'd'] },
      { properties: ['p', 'r'], individuals: ['a', 'b'] },
      { properties: ['p', 'r'], individuals: ['a', 'c'] },
    ]);
  });

  it('refuses malformed inverse and disjoint lists and non-object members by name', () => {
    const objectProperty = { id: 'p', kind: 'object', domain: 'A', range: 'A' };
    const other = { id: 'q', kind: 'object', domain: 'A', range: 'A' };
    const data = { id: 'd', kind: 'datatype', domain: 'A', range: 'xsd:string' };
    const withProperties = (properties: unknown) => () =>
      reasonOntology({ id: 'x', classes: [{ id: 'A' }], properties });
    expect(withProperties([{ ...objectProperty, inverseOf: 'q' }, other])).toThrow(
      'reasonOntology needs inverseOf to be an array of non-blank property ids',
    );
    expect(withProperties([{ ...objectProperty, disjointWith: [1] }, other])).toThrow(
      'reasonOntology needs disjointWith to be an array of non-blank property ids',
    );
    expect(
      withProperties([{ ...objectProperty, kind: 'datatype', inverseOf: ['q'] }, other]),
    ).toThrow('reasonOntology needs a property with an inverseOf to be an object property');
    expect(
      withProperties([{ ...objectProperty, kind: 'datatype', disjointWith: ['q'] }, other]),
    ).toThrow('reasonOntology needs a disjoint property to be an object property');
    expect(withProperties([{ ...objectProperty, inverseOf: ['ghost'] }])).toThrow(
      'reasonOntology needs the inverseOf of property "p" to name declared object properties, not "ghost"',
    );
    expect(withProperties([{ ...objectProperty, inverseOf: ['d'] }, data])).toThrow(
      'reasonOntology needs the inverseOf of property "p" to name declared object properties, not "d"',
    );
    expect(withProperties([{ ...objectProperty, disjointWith: ['ghost'] }])).toThrow(
      'reasonOntology needs the disjointWith of property "p" to name declared object properties, not "ghost"',
    );
    expect(withProperties([{ ...objectProperty, disjointWith: ['d'] }, data])).toThrow(
      'reasonOntology needs the disjointWith of property "p" to name declared object properties, not "d"',
    );
  });
});

describe('reasonOntology symmetric, transitive, asymmetric and irreflexive properties', () => {
  it('reverses a symmetric assertion and closes a transitive chain to a fixpoint', () => {
    const reasoning = reasonOntology({
      id: 'symmetric-transitive',
      classes: [{ id: 'A' }],
      properties: [
        { id: 'before', kind: 'object', domain: 'A', range: 'A', transitive: true },
        { id: 'near', kind: 'object', domain: 'A', range: 'A', symmetric: true },
      ],
      individuals: [
        {
          id: 'a',
          facts: [
            { property: 'before', object: 'b' },
            { property: 'near', object: 'b' },
          ],
        },
        { id: 'b', facts: [{ property: 'before', object: 'c' }] },
        { id: 'c', facts: [{ property: 'before', object: 'd' }] },
        { id: 'd', facts: [{ property: 'before', object: 'e' }] },
        { id: 'e' },
      ],
    });
    expect(reasoning.properties).toEqual([
      {
        id: 'before',
        kind: 'object',
        domain: 'A',
        range: 'A',
        superProperties: [],
        transitive: true,
      },
      {
        id: 'near',
        kind: 'object',
        domain: 'A',
        range: 'A',
        superProperties: [],
        symmetric: true,
      },
    ]);
    const a = reasoning.individuals.find((entry) => entry.id === 'a')!;
    const b = reasoning.individuals.find((entry) => entry.id === 'b')!;
    const c = reasoning.individuals.find((entry) => entry.id === 'c')!;
    const d = reasoning.individuals.find((entry) => entry.id === 'd')!;
    expect(a.facts).toEqual([
      { property: 'before', object: 'b' },
      { property: 'before', object: 'c' },
      { property: 'before', object: 'd' },
      { property: 'before', object: 'e' },
      { property: 'near', object: 'b' },
    ]);
    expect(a.inferredFacts).toEqual([
      { property: 'before', object: 'c' },
      { property: 'before', object: 'd' },
      { property: 'before', object: 'e' },
    ]);
    expect(b.facts).toEqual([
      { property: 'before', object: 'c' },
      { property: 'before', object: 'd' },
      { property: 'before', object: 'e' },
      { property: 'near', object: 'a' },
    ]);
    expect(b.inferredFacts).toEqual([
      { property: 'before', object: 'd' },
      { property: 'before', object: 'e' },
      { property: 'near', object: 'a' },
    ]);
    expect(c.facts).toEqual([
      { property: 'before', object: 'd' },
      { property: 'before', object: 'e' },
    ]);
    expect(d.facts).toEqual([{ property: 'before', object: 'e' }]);
  });

  it('propagates inferred facts to super-properties and closes related transitively', () => {
    const reasoning = reasonOntology({
      id: 'propagate',
      classes: [{ id: 'A' }, { id: 'B' }],
      properties: [
        {
          id: 'knows',
          kind: 'object',
          domain: 'A',
          range: 'B',
          symmetric: true,
          subPropertyOf: ['related'],
        },
        { id: 'related', kind: 'object', domain: 'B', range: 'A', transitive: true },
        {
          id: 'parent',
          kind: 'object',
          domain: 'A',
          range: 'A',
          transitive: true,
          subPropertyOf: ['ancestor'],
        },
        { id: 'ancestor', kind: 'object', domain: 'A', range: 'A' },
      ],
      individuals: [
        {
          id: 'a',
          facts: [
            { property: 'knows', object: 'b' },
            { property: 'parent', object: 'b' },
          ],
        },
        { id: 'b', facts: [{ property: 'parent', object: 'c' }] },
        { id: 'c' },
      ],
    });
    const a = reasoning.individuals.find((entry) => entry.id === 'a')!;
    const b = reasoning.individuals.find((entry) => entry.id === 'b')!;
    const c = reasoning.individuals.find((entry) => entry.id === 'c')!;
    expect(a.facts).toEqual([
      { property: 'ancestor', object: 'b' },
      { property: 'ancestor', object: 'c' },
      { property: 'knows', object: 'b' },
      { property: 'parent', object: 'b' },
      { property: 'parent', object: 'c' },
      { property: 'related', object: 'a' },
      { property: 'related', object: 'b' },
    ]);
    expect(b.facts).toEqual([
      { property: 'ancestor', object: 'c' },
      { property: 'knows', object: 'a' },
      { property: 'parent', object: 'c' },
      { property: 'related', object: 'a' },
      { property: 'related', object: 'b' },
    ]);
    expect(a.types).toEqual(['A', 'B']);
    expect(b.types).toEqual(['A', 'B']);
    expect(c.types).toEqual(['A']);
  });

  it('reports an asymmetric property asserted in both directions once and on a self-loop', () => {
    const reasoning = reasonOntology({
      id: 'asymmetric',
      classes: [{ id: 'A' }],
      properties: [
        { id: 'beats', kind: 'object', domain: 'A', range: 'A', asymmetric: true },
        { id: 'idle', kind: 'object', domain: 'A', range: 'A', asymmetric: true },
        { id: 'plain', kind: 'object', domain: 'A', range: 'A' },
      ],
      individuals: [
        {
          id: 'a',
          facts: [
            { property: 'beats', object: 'b' },
            { property: 'beats', object: 'f' },
          ],
        },
        { id: 'b', facts: [{ property: 'beats', object: 'a' }] },
        { id: 'c', facts: [{ property: 'beats', object: 'c' }] },
        { id: 'd', facts: [{ property: 'beats', object: 'e' }] },
        { id: 'e' },
        { id: 'f', facts: [{ property: 'beats', object: 'a' }] },
      ],
    });
    expect(reasoning.propertyViolations).toEqual([
      { property: 'beats', rule: 'prp-asyp', individuals: ['a', 'b'] },
      { property: 'beats', rule: 'prp-asyp', individuals: ['a', 'f'] },
      { property: 'beats', rule: 'prp-asyp', individuals: ['c', 'c'] },
    ]);
  });

  it('reports every self-loop of an irreflexive property and nothing else', () => {
    const reasoning = reasonOntology({
      id: 'irreflexive',
      classes: [{ id: 'A' }],
      properties: [
        { id: 'irr', kind: 'object', domain: 'A', range: 'A', irreflexive: true },
        { id: 'plain', kind: 'object', domain: 'A', range: 'A' },
      ],
      individuals: [
        { id: 'a', facts: [{ property: 'irr', object: 'a' }] },
        { id: 'b', facts: [{ property: 'irr', object: 'c' }] },
        { id: 'c' },
      ],
    });
    expect(reasoning.propertyViolations).toEqual([
      { property: 'irr', rule: 'prp-irp', individuals: ['a', 'a'] },
    ]);
  });

  it('reports both rules for a self-loop of a property that is asymmetric and irreflexive', () => {
    const reasoning = reasonOntology({
      id: 'both-rules',
      classes: [{ id: 'A' }],
      properties: [
        {
          id: 'p',
          kind: 'object',
          domain: 'A',
          range: 'A',
          asymmetric: true,
          irreflexive: true,
        },
      ],
      individuals: [
        { id: 'a', facts: [{ property: 'p', object: 'a' }] },
        { id: 'b', facts: [{ property: 'p', object: 'c' }] },
        { id: 'c', facts: [{ property: 'p', object: 'b' }] },
      ],
    });
    expect(reasoning.properties).toEqual([
      {
        id: 'p',
        kind: 'object',
        domain: 'A',
        range: 'A',
        superProperties: [],
        asymmetric: true,
        irreflexive: true,
      },
    ]);
    expect(reasoning.propertyViolations).toEqual([
      { property: 'p', rule: 'prp-asyp', individuals: ['a', 'a'] },
      { property: 'p', rule: 'prp-asyp', individuals: ['b', 'c'] },
      { property: 'p', rule: 'prp-irp', individuals: ['a', 'a'] },
    ]);
  });

  it('reads a symmetric assertion as both directions for an asymmetric property', () => {
    const reasoning = reasonOntology({
      id: 'symmetric-asymmetric',
      classes: [{ id: 'A' }],
      properties: [
        {
          id: 'ties',
          kind: 'object',
          domain: 'A',
          range: 'A',
          symmetric: true,
          asymmetric: true,
        },
      ],
      individuals: [{ id: 'a', facts: [{ property: 'ties', object: 'b' }] }, { id: 'b' }],
    });
    expect(reasoning.propertyViolations).toEqual([
      { property: 'ties', rule: 'prp-asyp', individuals: ['a', 'b'] },
    ]);
  });

  it('reports no property violation for an asymmetric single direction and reads false flags as absent', () => {
    const reasoning = reasonOntology({
      id: 'quiet',
      classes: [{ id: 'A' }],
      properties: [
        {
          id: 'beats',
          kind: 'object',
          domain: 'A',
          range: 'A',
          asymmetric: true,
          symmetric: false,
          transitive: false,
          irreflexive: false,
        },
      ],
      individuals: [{ id: 'a', facts: [{ property: 'beats', object: 'b' }] }, { id: 'b' }],
    });
    expect(reasoning.properties).toEqual([
      {
        id: 'beats',
        kind: 'object',
        domain: 'A',
        range: 'A',
        superProperties: [],
        asymmetric: true,
      },
    ]);
    expect(reasoning.propertyViolations).toEqual([]);
  });

  it('refuses a non-boolean or datatype characteristic flag by name', () => {
    const objectProperty = { id: 'p', kind: 'object', domain: 'A', range: 'A' };
    const dataProperty = { id: 'd', kind: 'datatype', domain: 'A', range: 'xsd:string' };
    const withProperties = (properties: unknown) => () =>
      reasonOntology({ id: 'x', classes: [{ id: 'A' }], properties });
    expect(withProperties([{ ...objectProperty, symmetric: 'yes' }])).toThrow(
      'reasonOntology needs the symmetric flag of property "p" to be true or false',
    );
    expect(withProperties([{ ...objectProperty, transitive: 1 }])).toThrow(
      'reasonOntology needs the transitive flag of property "p" to be true or false',
    );
    expect(withProperties([{ ...objectProperty, asymmetric: null }])).toThrow(
      'reasonOntology needs the asymmetric flag of property "p" to be true or false',
    );
    expect(withProperties([{ ...objectProperty, irreflexive: [] }])).toThrow(
      'reasonOntology needs the irreflexive flag of property "p" to be true or false',
    );
    expect(withProperties([{ ...dataProperty, symmetric: true }])).toThrow(
      'reasonOntology needs a symmetric property to be an object property',
    );
    expect(withProperties([{ ...dataProperty, transitive: true }])).toThrow(
      'reasonOntology needs a transitive property to be an object property',
    );
    expect(withProperties([{ ...dataProperty, asymmetric: true }])).toThrow(
      'reasonOntology needs an asymmetric property to be an object property',
    );
    expect(withProperties([{ ...dataProperty, irreflexive: true }])).toThrow(
      'reasonOntology needs an irreflexive property to be an object property',
    );
  });
});

describe('equivalent properties and negative assertions', () => {
  const BASE = {
    id: 'equivalents',
    classes: [{ id: 'A' }, { id: 'B' }],
    properties: [
      {
        id: 'p',
        kind: 'object',
        domain: 'A',
        range: 'B',
        equivalentProperty: ['q'],
        subPropertyOf: ['broad'],
      },
      { id: 'q', kind: 'object', domain: 'A', range: 'B' },
      { id: 'broad', kind: 'object', domain: 'A', range: 'B' },
    ],
    individuals: [],
  };

  it('copies facts across equivalent properties in both directions and feeds super-properties', () => {
    const reasoning = reasonOntology({
      ...BASE,
      individuals: [
        { id: 'a', facts: [{ property: 'p', object: 'b' }] },
        { id: 'b' },
        { id: 'c', facts: [{ property: 'q', object: 'd' }] },
        { id: 'd' },
      ],
    });
    expect(reasoning.properties.map((property) => property.equivalentProperty)).toEqual([
      undefined,
      ['q'],
      ['p'],
    ]);
    const a = reasoning.individuals.find((entry) => entry.id === 'a');
    const c = reasoning.individuals.find((entry) => entry.id === 'c');
    expect(a?.facts).toEqual([
      { property: 'broad', object: 'b' },
      { property: 'p', object: 'b' },
      { property: 'q', object: 'b' },
    ]);
    expect(a?.inferredFacts).toEqual([
      { property: 'broad', object: 'b' },
      { property: 'q', object: 'b' },
    ]);
    expect(c?.facts).toEqual([
      { property: 'broad', object: 'd' },
      { property: 'p', object: 'd' },
      { property: 'q', object: 'd' },
    ]);
    expect(c?.inferredFacts).toEqual([
      { property: 'broad', object: 'd' },
      { property: 'p', object: 'd' },
    ]);
  });

  it('keeps a self-equivalent property legal and reports no facts beyond its own', () => {
    const reasoning = reasonOntology({
      id: 'self-equivalent',
      classes: [{ id: 'A' }],
      properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'A', equivalentProperty: ['p'] }],
      individuals: [{ id: 'a', facts: [{ property: 'p', object: 'b' }] }, { id: 'b' }],
    });
    expect(reasoning.properties[0]?.equivalentProperty).toEqual(['p']);
    expect(reasoning.individuals[0]?.inferredFacts).toEqual([]);
  });

  it('refuses an equivalent property on a datatype property or naming no declared object property', () => {
    const withProperties = (properties: unknown) => () =>
      reasonOntology({ id: 'x', classes: [{ id: 'A' }], properties });
    expect(
      withProperties([
        { id: 'd', kind: 'datatype', domain: 'A', range: 'xsd:string', equivalentProperty: ['q'] },
      ]),
    ).toThrow(
      'reasonOntology needs a property with an equivalentProperty to be an object property',
    );
    expect(
      withProperties([
        { id: 'p', kind: 'object', domain: 'A', range: 'A', equivalentProperty: ['missing'] },
      ]),
    ).toThrow(
      'reasonOntology needs the equivalentProperty of property "p" to name declared object properties, not "missing"',
    );
    expect(
      withProperties([
        { id: 'p', kind: 'object', domain: 'A', range: 'A', equivalentProperty: ['d'] },
        { id: 'd', kind: 'datatype', domain: 'A', range: 'xsd:string' },
      ]),
    ).toThrow(
      'reasonOntology needs the equivalentProperty of property "p" to name declared object properties, not "d"',
    );
  });

  it('reports a negative assertion contradicted by a stated fact', () => {
    const reasoning = reasonOntology({
      id: 'denied',
      classes: [{ id: 'A' }],
      properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'A' }],
      individuals: [{ id: 'a', facts: [{ property: 'p', object: 'b' }] }, { id: 'b' }],
      negativeAssertions: [
        { source: 'a', property: 'p', target: 'b' },
        { source: 'a', property: 'p', target: 'b' },
      ],
    });
    expect(reasoning.negativeAssertions).toEqual([{ source: 'a', property: 'p', target: 'b' }]);
    expect(reasoning.propertyViolations).toEqual([
      { property: 'p', rule: 'prp-npa1', individuals: ['a', 'b'] },
    ]);
  });

  it('reports a negative assertion contradicted through an equivalent property', () => {
    const reasoning = reasonOntology({
      id: 'denied-equivalent',
      classes: [{ id: 'A' }],
      properties: [
        { id: 'p', kind: 'object', domain: 'A', range: 'A', equivalentProperty: ['q'] },
        { id: 'q', kind: 'object', domain: 'A', range: 'A' },
      ],
      individuals: [{ id: 'a', facts: [{ property: 'q', object: 'b' }] }, { id: 'b' }],
      negativeAssertions: [{ source: 'a', property: 'p', target: 'b' }],
    });
    expect(reasoning.propertyViolations).toEqual([
      { property: 'p', rule: 'prp-npa1', individuals: ['a', 'b'] },
    ]);
  });

  it('reports a negative assertion on sameAs group roots and stays quiet when the pair is absent', () => {
    const reasoning = reasonOntology({
      id: 'denied-groups',
      classes: [{ id: 'A' }],
      properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'A' }],
      individuals: [
        { id: 'a', facts: [{ property: 'p', object: 'c' }] },
        { id: 'b' },
        { id: 'c', sameAs: ['b'] },
        { id: 'z' },
      ],
      negativeAssertions: [
        { source: 'a', property: 'p', target: 'b' },
        { source: 'z', property: 'p', target: 'a' },
      ],
    });
    expect(reasoning.negativeAssertions).toEqual([
      { source: 'a', property: 'p', target: 'b' },
      { source: 'z', property: 'p', target: 'a' },
    ]);
    expect(reasoning.propertyViolations).toEqual([
      { property: 'p', rule: 'prp-npa1', individuals: ['a', 'b'] },
    ]);
  });

  it('refuses a malformed negative assertion by name', () => {
    const withNegatives = (negativeAssertions: unknown) => () =>
      reasonOntology({
        id: 'x',
        classes: [{ id: 'A' }],
        properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'A' }],
        individuals: [{ id: 'a' }, { id: 'b' }],
        negativeAssertions,
      });
    expect(withNegatives('no')).toThrow('reasonOntology needs negativeAssertions as an array');
    expect(withNegatives([null])).toThrow(
      'reasonOntology needs every negative assertion to carry a non-blank source, property and target',
    );
    expect(withNegatives([{ source: 'a', property: 'p', target: ' ' }])).toThrow(
      'reasonOntology needs every negative assertion to carry a non-blank source, property and target',
    );
    expect(withNegatives([{ source: 'a', property: 'd', target: 'b' }])).toThrow(
      'reasonOntology needs the negative assertion on "d" to name a declared object property',
    );
    expect(withNegatives([{ source: 'a', property: 'p', target: 'z' }])).toThrow(
      'reasonOntology needs the negative assertion to name declared individuals, not "z"',
    );
  });

  it('closes literal facts under subPropertyOf, sameAs and the domain of the datatype property', () => {
    const reasoning = reasonOntology({
      id: 'literals',
      classes: [{ id: 'Agent' }, { id: 'Person' }],
      properties: [
        { id: 'label', kind: 'datatype', domain: 'Agent', range: 'xsd:string' },
        {
          id: 'name',
          kind: 'datatype',
          domain: 'Person',
          range: 'xsd:string',
          subPropertyOf: ['label'],
        },
        {
          id: 'note',
          kind: 'datatype',
          domain: 'Person',
          range: 'xsd:string',
          subPropertyOf: ['ghost'],
        },
      ],
      individuals: [
        {
          id: 'a',
          literalFacts: [
            { property: 'name', value: 'Alice' },
            { property: 'name', value: 'Alice' },
            { property: 'name', value: 'Alicia', language: 'EN' },
            { property: 'note', value: '15', datatype: 'http://www.w3.org/2001/XMLSchema#integer' },
            { property: 'note', value: '15', datatype: 'http://www.w3.org/2001/XMLSchema#string' },
          ],
        },
        { id: 'b', sameAs: ['a'] },
      ],
    });
    const a = reasoning.individuals.find((entry) => entry.id === 'a');
    const b = reasoning.individuals.find((entry) => entry.id === 'b');
    expect(a?.types).toEqual(['Agent', 'Person']);
    expect(a?.literalFacts).toEqual([
      { property: 'label', value: 'Alice' },
      { property: 'label', value: 'Alicia', language: 'en' },
      { property: 'name', value: 'Alice' },
      { property: 'name', value: 'Alicia', language: 'en' },
      { property: 'note', value: '15' },
      { property: 'note', value: '15', datatype: 'http://www.w3.org/2001/XMLSchema#integer' },
    ]);
    expect(a?.inferredLiteralFacts).toEqual([
      { property: 'label', value: 'Alice' },
      { property: 'label', value: 'Alicia', language: 'en' },
    ]);
    expect(b?.literalFacts).toEqual(a?.literalFacts);
    expect(b?.inferredLiteralFacts).toHaveLength(6);
    expect(reasoning.literalViolations).toEqual([]);
    expect(reasoning.negativeLiteralAssertions).toEqual([]);
  });

  it('reports literal denials contradicted through stated, merged and inherited literal facts', () => {
    const reasoning = reasonOntology({
      id: 'denied-literals',
      classes: [{ id: 'A' }],
      properties: [
        { id: 'age', kind: 'datatype', domain: 'A', range: 'xsd:integer' },
        {
          id: 'years',
          kind: 'datatype',
          domain: 'A',
          range: 'xsd:integer',
          subPropertyOf: ['age'],
        },
        { id: 'name', kind: 'datatype', domain: 'A', range: 'xsd:string' },
        { id: 'tricky', kind: 'datatype', domain: 'A', range: 'xsd:string' },
      ],
      individuals: [
        {
          id: 'a',
          literalFacts: [
            { property: 'age', value: '15', datatype: 'http://www.w3.org/2001/XMLSchema#integer' },
            { property: 'years', value: '7', datatype: 'http://www.w3.org/2001/XMLSchema#integer' },
            { property: 'name', value: 'Bob', language: 'EN' },
            { property: 'tricky', value: 'a"b\\c\nd\re\tf' },
          ],
        },
        { id: 'b', sameAs: ['a'] },
        { id: 'z' },
      ],
      negativeLiteralAssertions: [
        {
          source: 'a',
          property: 'age',
          value: '15',
          datatype: 'http://www.w3.org/2001/XMLSchema#integer',
        },
        {
          source: 'b',
          property: 'age',
          value: '7',
          datatype: 'http://www.w3.org/2001/XMLSchema#integer',
        },
        { source: 'a', property: 'name', value: 'Bob', language: 'en' },
        { source: 'a', property: 'name', value: 'Bob', language: 'en' },
        { source: 'a', property: 'tricky', value: 'a"b\\c\nd\re\tf' },
        { source: 'a', property: 'age', value: '15' },
        { source: 'a', property: 'name', value: 'bob' },
        { source: 'z', property: 'age', value: '15' },
      ],
    });
    expect(reasoning.literalViolations).toEqual([
      {
        source: 'a',
        property: 'age',
        literal: '"15"^^<http://www.w3.org/2001/XMLSchema#integer>',
      },
      {
        source: 'a',
        property: 'age',
        literal: '"7"^^<http://www.w3.org/2001/XMLSchema#integer>',
      },
      { source: 'a', property: 'name', literal: '"Bob"@en' },
      { source: 'a', property: 'tricky', literal: '"a\\"b\\\\c\\nd\\re\\tf"' },
    ]);
    expect(reasoning.negativeLiteralAssertions).toEqual([
      {
        source: 'a',
        property: 'age',
        literal: '"15"',
      },
      {
        source: 'a',
        property: 'age',
        literal: '"15"^^<http://www.w3.org/2001/XMLSchema#integer>',
      },
      { source: 'a', property: 'name', literal: '"Bob"@en' },
      { source: 'a', property: 'name', literal: '"bob"' },
      { source: 'a', property: 'tricky', literal: '"a\\"b\\\\c\\nd\\re\\tf"' },
      {
        source: 'b',
        property: 'age',
        literal: '"7"^^<http://www.w3.org/2001/XMLSchema#integer>',
      },
      { source: 'z', property: 'age', literal: '"15"' },
    ]);
  });

  it('refuses malformed literal facts and negative literal assertions by name', () => {
    const withLiteralFacts = (literalFacts: unknown) => () =>
      reasonOntology({
        id: 'x',
        classes: [{ id: 'A' }],
        properties: [
          { id: 'd', kind: 'datatype', domain: 'A', range: 'xsd:string' },
          { id: 'p', kind: 'object', domain: 'A', range: 'A' },
        ],
        individuals: [{ id: 'a', literalFacts }],
      });
    expect(withLiteralFacts('no')).toThrow(
      'reasonOntology needs the literalFacts of individual "a" to be an array',
    );
    expect(withLiteralFacts([null])).toThrow(
      'reasonOntology needs every literal fact of individual "a" to carry a non-blank property and a string value',
    );
    expect(withLiteralFacts([{ property: ' ', value: 'x' }])).toThrow(
      'reasonOntology needs every literal fact of individual "a" to carry a non-blank property and a string value',
    );
    expect(withLiteralFacts([{ property: 'd', value: 7 }])).toThrow(
      'reasonOntology needs the literal fact of individual "a" to carry a string value',
    );
    expect(withLiteralFacts([{ property: 'd', value: 'x', datatype: ' ' }])).toThrow(
      'reasonOntology needs the literal fact of individual "a" to carry a non-blank datatype when it has one',
    );
    expect(withLiteralFacts([{ property: 'd', value: 'x', language: ' ' }])).toThrow(
      'reasonOntology needs the literal fact of individual "a" to carry a non-blank language tag when it has one',
    );
    expect(
      withLiteralFacts([{ property: 'd', value: 'x', datatype: 'dt', language: 'en' }]),
    ).toThrow(
      'reasonOntology needs the literal fact of individual "a" to carry a datatype or a language, not both',
    );
    expect(withLiteralFacts([{ property: 'p', value: 'x' }])).toThrow(
      'reasonOntology needs the literalFacts of individual "a" to name declared datatype properties, not "p"',
    );
    expect(withLiteralFacts([{ property: 'missing', value: 'x' }])).toThrow(
      'reasonOntology needs the literalFacts of individual "a" to name declared datatype properties, not "missing"',
    );

    const withNegatives = (negativeLiteralAssertions: unknown) => () =>
      reasonOntology({
        id: 'x',
        classes: [{ id: 'A' }],
        properties: [
          { id: 'd', kind: 'datatype', domain: 'A', range: 'xsd:string' },
          { id: 'p', kind: 'object', domain: 'A', range: 'A' },
        ],
        individuals: [{ id: 'a' }],
        negativeLiteralAssertions,
      });
    expect(withNegatives('no')).toThrow(
      'reasonOntology needs negativeLiteralAssertions as an array',
    );
    expect(withNegatives([null])).toThrow(
      'reasonOntology needs every negative literal assertion to carry a non-blank source, property and literal value',
    );
    expect(withNegatives([{ source: 'a', property: ' ', value: 'x' }])).toThrow(
      'reasonOntology needs every negative literal assertion to carry a non-blank source, property and literal value',
    );
    expect(withNegatives([{ source: 'a', property: 'd' }])).toThrow(
      'reasonOntology needs the literal of a negative literal assertion to carry a string value',
    );
    expect(withNegatives([{ source: 'a', property: 'p', value: 'x' }])).toThrow(
      'reasonOntology needs the negative literal assertion on "p" to name a declared datatype property',
    );
    expect(withNegatives([{ source: 'a', property: 'missing', value: 'x' }])).toThrow(
      'reasonOntology needs the negative literal assertion on "missing" to name a declared datatype property',
    );
    expect(withNegatives([{ source: 'z', property: 'd', value: 'x' }])).toThrow(
      'reasonOntology needs the negative literal assertion to name a declared individual source, not "z"',
    );
  });
});

describe('property restrictions', () => {
  const TOP = 'http://www.w3.org/2002/07/owl#Thing';

  it('derives facts for hasValue members and types for matching facts', () => {
    const reasoning = reasonOntology({
      id: 'has-value',
      classes: [
        { id: 'Holder', subClassOf: ['R'] },
        { id: 'Chosen', equivalentClass: ['R'] },
        { id: 'Found' },
        { id: 'Marked' },
      ],
      properties: [
        { id: 'p', kind: 'object', domain: 'Holder', range: 'Marked' },
        { id: 'q', kind: 'object', domain: 'Other', range: 'Other' },
        { id: 'unused', kind: 'object', domain: 'Holder', range: 'Marked' },
      ],
      individuals: [
        { id: 'x', types: ['Holder'] },
        { id: 'y', facts: [{ property: 'p', object: 'bob' }] },
        { id: 'z', facts: [{ property: 'p', object: 'eve' }] },
        { id: 'w', facts: [{ property: 'q', object: 'bob' }] },
        { id: 'bob' },
        { id: 'eve' },
      ],
      restrictions: [
        { id: 'R', kind: 'hasValue', onProperty: 'p', value: 'bob', subClassOf: ['Marked'] },
        { id: 'Rquiet', kind: 'hasValue', onProperty: 'unused', value: 'bob' },
        { id: 'Rq', kind: 'hasValue', onProperty: 'q', value: 'bob', subClassOf: ['Found'] },
      ],
    });
    expect(reasoning.restrictionCount).toBe(3);
    expect(reasoning.expressionCount).toBe(0);
    const byId = (id: string) => reasoning.individuals.find((entry) => entry.id === id);
    expect(reasoning.classes.find((entry) => entry.id === 'Chosen')?.definitions).toEqual([
      '∃p.{bob}',
    ]);
    expect(byId('x')?.types).toEqual(['Chosen', 'Holder', 'Marked']);
    expect(byId('x')?.facts).toEqual([{ property: 'p', object: 'bob' }]);
    expect(byId('x')?.inferredFacts).toEqual([{ property: 'p', object: 'bob' }]);
    expect(byId('y')?.types).toEqual(['Chosen', 'Holder', 'Marked']);
    expect(byId('y')?.inferredTypes).toEqual(['Chosen', 'Holder', 'Marked']);
    expect(byId('z')?.types).toEqual(['Chosen', 'Holder', 'Marked']);
    expect(byId('z')?.facts).toEqual([
      { property: 'p', object: 'bob' },
      { property: 'p', object: 'eve' },
    ]);
    expect(byId('z')?.inferredFacts).toEqual([{ property: 'p', object: 'bob' }]);
    expect(byId('bob')?.types).toEqual(['Marked', 'Other']);
    expect(byId('eve')?.types).toEqual(['Marked']);
    expect(byId('w')?.types).toEqual(['Found', 'Other']);
    expect(byId('w')?.inferredTypes).toEqual(['Found', 'Other']);
  });

  it('types members through someValuesFrom and allValuesFrom and renders definitions', () => {
    const reasoning = reasonOntology({
      id: 'quantified',
      classes: [
        { id: 'A' },
        { id: 'B' },
        { id: 'Connected' },
        { id: 'Guarded', equivalentClass: ['Rall'] },
        { id: 'Nested', equivalentClass: ['Rnest'] },
        { id: 'Open', equivalentClass: ['Rtop'] },
        { id: 'Parent', equivalentClass: ['Rsome'] },
        { id: 'Person' },
        { id: 'Safe', subClassOf: ['Rall'] },
        { id: 'Target' },
      ],
      expressions: [{ id: 'E', kind: 'union', of: ['A', 'B'] }],
      properties: [
        { id: 'hasChild', kind: 'object', domain: 'Parent', range: 'Person' },
        { id: 'label', kind: 'datatype', domain: 'Person', range: 'xsd:string' },
        { id: 'lonely', kind: 'object', domain: 'Person', range: 'Person' },
        { id: 'related', kind: 'object', domain: 'Person', range: 'Person' },
      ],
      individuals: [
        { id: 'ann', types: ['Person'], facts: [{ property: 'related', object: 'bob' }] },
        { id: 'bob', types: ['Target'] },
        { id: 'cat', types: ['Safe'], facts: [{ property: 'hasChild', object: 'kid' }] },
        { id: 'kid' },
        { id: 'open', types: ['Open'], facts: [{ property: 'hasChild', object: 'kid' }] },
        { id: 'quietG', types: ['Guarded'] },
        { id: 'some', facts: [{ property: 'related', object: 'to' }] },
        { id: 'to' },
      ],
      restrictions: [
        { id: 'Rall', kind: 'allValuesFrom', onProperty: 'hasChild', onClass: 'Target' },
        { id: 'Rlonely', kind: 'allValuesFrom', onProperty: 'lonely', onClass: 'Target' },
        { id: 'Rnest', kind: 'someValuesFrom', onProperty: 'related', onClass: 'E' },
        { id: 'Rsome', kind: 'someValuesFrom', onProperty: 'hasChild', onClass: 'Person' },
        { id: 'Rtop', kind: 'allValuesFrom', onProperty: 'hasChild', onClass: TOP },
        {
          id: 'Rthing',
          kind: 'someValuesFrom',
          onProperty: 'related',
          onClass: TOP,
          subClassOf: ['Connected'],
        },
      ],
    });
    expect(reasoning.restrictionCount).toBe(6);
    const byId = (id: string) => reasoning.individuals.find((entry) => entry.id === id);
    expect(reasoning.classes.find((entry) => entry.id === 'Parent')?.definitions).toEqual([
      '∃hasChild.Person',
    ]);
    expect(reasoning.classes.find((entry) => entry.id === 'Guarded')?.definitions).toEqual([
      '∀hasChild.Target',
    ]);
    expect(reasoning.classes.find((entry) => entry.id === 'Nested')?.definitions).toEqual([
      '∃related.(A ⊔ B)',
    ]);
    expect(byId('kid')?.types).toEqual(['Person', 'Target']);
    expect(byId('kid')?.types).not.toContain(TOP);
    expect(byId('cat')?.types).toEqual(['Guarded', 'Parent', 'Safe']);
    expect(byId('cat')?.inferredTypes).toEqual(['Guarded', 'Parent']);
    expect(byId('ann')?.types).toEqual(['Connected', 'Person']);
    expect(byId('ann')?.inferredTypes).toEqual(['Connected']);
    expect(byId('to')?.types).toEqual(['Person']);
    expect(byId('some')?.types).toEqual(['Connected', 'Person']);
    expect(byId('quietG')?.types).toEqual(['Guarded']);
    expect(byId('quietG')?.inferredTypes).toEqual([]);
  });

  it('closes a restriction cycle in a definition and refuses malformed restrictions', () => {
    const reasoning = reasonOntology({
      id: 'loop',
      classes: [{ id: 'Loop', equivalentClass: ['R1'] }],
      properties: [{ id: 'p', kind: 'object', domain: 'Loop', range: 'Loop' }],
      individuals: [{ id: 'a' }],
      restrictions: [
        { id: 'R1', kind: 'someValuesFrom', onProperty: 'p', onClass: 'R2' },
        { id: 'R2', kind: 'someValuesFrom', onProperty: 'p', onClass: 'R1' },
      ],
    });
    expect(reasoning.classes[0]?.definitions).toEqual(['∃p.∃p.R1']);

    const base = {
      id: 'x',
      classes: [{ id: 'A' }],
      properties: [
        { id: 'p', kind: 'object', domain: 'A', range: 'A' },
        { id: 'd', kind: 'datatype', domain: 'A', range: 'xsd:string' },
      ],
      individuals: [{ id: 'a' }],
    };
    const withRestrictions = (extra: Record<string, unknown>, restrictions: unknown) => () =>
      reasonOntology({ ...base, ...extra, restrictions });
    expect(withRestrictions({}, 'no')).toThrow('reasonOntology needs restrictions as an array');
    expect(withRestrictions({}, [null])).toThrow(
      'reasonOntology needs every restriction to carry a non-blank id',
    );
    expect(
      withRestrictions({}, [
        { id: 'R', kind: 'hasValue', onProperty: 'p', value: 'a' },
        { id: 'R', kind: 'hasValue', onProperty: 'p', value: 'a' },
      ]),
    ).toThrow('reasonOntology received duplicate restriction id "R"');
    expect(
      withRestrictions({ expressions: [{ id: 'E', kind: 'complement', of: ['A'] }] }, [
        { id: 'E', kind: 'hasValue', onProperty: 'p', value: 'a' },
      ]),
    ).toThrow('reasonOntology received a restriction id "E" that is also a class expression id');
    expect(
      withRestrictions({}, [{ id: 'A', kind: 'hasValue', onProperty: 'p', value: 'a' }]),
    ).toThrow('reasonOntology received a restriction id "A" that is also a class id');
    expect(withRestrictions({}, [{ id: 'R', kind: 'exactlyOne', onProperty: 'p' }])).toThrow(
      'reasonOntology needs every restriction kind to be hasValue, someValuesFrom, allValuesFrom, maxCardinality or maxQualifiedCardinality',
    );
    expect(withRestrictions({}, [{ id: 'R', kind: 'hasValue', value: 'a' }])).toThrow(
      'reasonOntology needs every restriction to carry a non-blank onProperty',
    );
    expect(
      withRestrictions({}, [{ id: 'R', kind: 'hasValue', onProperty: 'd', value: 'a' }]),
    ).toThrow('reasonOntology needs the restriction on "d" to name a declared object property');
    expect(withRestrictions({}, [{ id: 'R', kind: 'hasValue', onProperty: 'p' }])).toThrow(
      'reasonOntology needs a hasValue restriction to carry a non-blank value',
    );
    expect(withRestrictions({}, [{ id: 'R', kind: 'someValuesFrom', onProperty: 'p' }])).toThrow(
      'reasonOntology needs a someValuesFrom or allValuesFrom restriction to carry a non-blank onClass',
    );
    expect(
      withRestrictions({}, [{ id: 'R', kind: 'hasValue', onProperty: 'p', value: 'missing' }]),
    ).toThrow(
      'reasonOntology needs the hasValue restriction to name a declared individual, not "missing"',
    );
  });
});

describe('property restriction wiring', () => {
  it('wires restriction parents and equivalents through the closure and referenced classes', () => {
    const reasoning = reasonOntology({
      id: 'wired',
      classes: [{ id: 'A' }, { id: 'Subject', subClassOf: ['R1'] }],
      properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'A' }],
      individuals: [
        {
          id: 'a',
          types: ['Subject'],
          facts: [{ property: 'p', object: 'a' }],
          differentFrom: ['a', 'a'],
        },
      ],
      restrictions: [
        {
          id: 'R1',
          kind: 'someValuesFrom',
          onProperty: 'p',
          onClass: 'A',
          equivalentClass: ['A', 'Phantom', 'R2'],
          subClassOf: ['R2', 'Ghost'],
        },
        { id: 'R2', kind: 'hasValue', onProperty: 'p', value: 'a' },
      ],
    });
    expect(reasoning.restrictionCount).toBe(2);
    expect(reasoning.undeclared).toEqual(['Ghost', 'Phantom']);
    expect(reasoning.classes.find((entry) => entry.id === 'A')?.definitions).toEqual(['∃p.A']);
    expect(reasoning.individuals[0]?.types).toEqual(['A', 'Ghost', 'Phantom', 'Subject']);
    expect(reasoning.individuals[0]?.inferredTypes).toEqual(['A', 'Ghost', 'Phantom']);
    expect(reasoning.equalityClashes).toEqual([{ individuals: ['a', 'a'] }]);
  });
});

describe('cardinality restrictions and class enumerations', () => {
  it('merges values of a one-cardinality restriction (cls-maxc2, cls-maxqc3, cls-maxqc4)', () => {
    const reasoning = reasonOntology({
      id: 'cardinality-one',
      classes: [
        { id: 'Top' },
        { id: 'Tgt' },
        { id: 'Holder', equivalentClass: ['R'] },
        { id: 'Holder2', equivalentClass: ['R2'] },
        { id: 'Narrow', equivalentClass: ['RQ'] },
        { id: 'Wide', equivalentClass: ['RT'] },
      ],
      properties: [
        { id: 'p', kind: 'object', domain: 'Top', range: 'Top' },
        { id: 'other', kind: 'object', domain: 'Top', range: 'Top' },
      ],
      individuals: [
        { id: 'a', types: ['Tgt'] },
        { id: 'b' },
        { id: 'c' },
        { id: 'm' },
        { id: 'n2' },
        { id: 'z', types: ['Tgt'] },
        {
          id: 'h',
          types: ['Holder', 'Holder2'],
          facts: [
            { property: 'p', object: 'a' },
            { property: 'p', object: 'b' },
          ],
        },
        { id: 'h1', types: ['Holder'], facts: [{ property: 'p', object: 'c' }] },
        { id: 'hq', types: ['Holder'] },
        {
          id: 'n',
          types: ['Narrow'],
          facts: [
            { property: 'p', object: 'a' },
            { property: 'p', object: 'c' },
            { property: 'p', object: 'z' },
          ],
        },
        {
          id: 'w',
          types: ['Wide'],
          facts: [
            { property: 'p', object: 'm' },
            { property: 'p', object: 'n2' },
          ],
        },
      ],
      restrictions: [
        { id: 'R', kind: 'maxCardinality', onProperty: 'p', cardinality: 1 },
        { id: 'R2', kind: 'maxCardinality', onProperty: 'p', cardinality: 1 },
        {
          id: 'RQ',
          kind: 'maxQualifiedCardinality',
          onProperty: 'p',
          onClass: 'Tgt',
          cardinality: 1,
        },
        {
          id: 'RT',
          kind: 'maxQualifiedCardinality',
          onProperty: 'p',
          onClass: 'http://www.w3.org/2002/07/owl#Thing',
          cardinality: 1,
        },
        { id: 'Rempty', kind: 'maxCardinality', onProperty: 'other', cardinality: 1 },
      ],
    });
    expect(reasoning.restrictionCount).toBe(5);
    expect(reasoning.inferredEqualities).toEqual([
      { rule: 'cls-maxc2', via: 'R', individuals: ['a', 'b'] },
      { rule: 'cls-maxqc3', via: 'RQ', individuals: ['a', 'z'] },
      { rule: 'cls-maxqc4', via: 'RT', individuals: ['m', 'n2'] },
    ]);
    const byId = (id: string) => reasoning.individuals.find((entry) => entry.id === id);
    expect(byId('a')?.sameAs).toEqual(['b', 'z']);
    expect(byId('m')?.sameAs).toEqual(['n2']);
    expect(byId('z')?.types).toEqual(['Tgt', 'Top']);
    expect(byId('a')?.types).toEqual(['Tgt', 'Top']);
    expect(byId('b')?.types).toEqual(['Tgt', 'Top']);
    expect(reasoning.classes.find((entry) => entry.id === 'Holder')?.definitions).toEqual(['≤1 p']);
    expect(reasoning.classes.find((entry) => entry.id === 'Narrow')?.definitions).toEqual([
      '≤1 p.Tgt',
    ]);
    expect(reasoning.classes.find((entry) => entry.id === 'Wide')?.definitions).toEqual([
      '≤1 p.owl:Thing',
    ]);
    expect(reasoning.cardinalityClashes).toEqual([]);
  });

  it('reports values a zero-cardinality restriction refuses (cls-maxc1, cls-maxqc1, cls-maxqc2)', () => {
    const reasoning = reasonOntology({
      id: 'cardinality-zero',
      classes: [
        { id: 'Top' },
        { id: 'Tgt' },
        { id: 'None', equivalentClass: ['R0'] },
        { id: 'NoTgt', equivalentClass: ['RQ0'] },
        { id: 'NoAny', equivalentClass: ['RT0'] },
        { id: 'Quiet', equivalentClass: ['RQn'] },
      ],
      properties: [
        { id: 'p', kind: 'object', domain: 'Top', range: 'Top' },
        { id: 'ghost', kind: 'object', domain: 'Top', range: 'Top' },
      ],
      individuals: [
        {
          id: 'u',
          types: ['None'],
          facts: [
            { property: 'p', object: 'v' },
            { property: 'p', object: 'w' },
          ],
        },
        {
          id: 'u2',
          types: ['NoTgt'],
          facts: [
            { property: 'p', object: 'v' },
            { property: 'p', object: 'w' },
          ],
        },
        { id: 'u3', types: ['NoAny'], facts: [{ property: 'p', object: 'v' }] },
        { id: 'u4', types: ['Quiet'] },
        { id: 'u5', types: ['None'] },
        { id: 'v', types: ['Tgt'] },
        { id: 'w' },
      ],
      restrictions: [
        { id: 'R0', kind: 'maxCardinality', onProperty: 'p', cardinality: 0 },
        {
          id: 'RQ0',
          kind: 'maxQualifiedCardinality',
          onProperty: 'p',
          onClass: 'Tgt',
          cardinality: 0,
        },
        {
          id: 'RT0',
          kind: 'maxQualifiedCardinality',
          onProperty: 'p',
          onClass: 'http://www.w3.org/2002/07/owl#Thing',
          cardinality: 0,
        },
        { id: 'RQn', kind: 'maxCardinality', onProperty: 'ghost', cardinality: 0 },
        { id: 'Rs', kind: 'someValuesFrom', onProperty: 'p', onClass: 'Tgt' },
      ],
    });
    expect(reasoning.cardinalityClashes).toEqual([
      { restriction: 'R0', rule: 'cls-maxc1', property: 'p', individual: 'u', value: 'v' },
      { restriction: 'R0', rule: 'cls-maxc1', property: 'p', individual: 'u', value: 'w' },
      { restriction: 'RQ0', rule: 'cls-maxqc1', property: 'p', individual: 'u2', value: 'v' },
      { restriction: 'RT0', rule: 'cls-maxqc2', property: 'p', individual: 'u3', value: 'v' },
    ]);
    expect(reasoning.inferredEqualities).toEqual([]);
  });

  it('types every enumerated member with the class (cls-oo) and renders the enumeration', () => {
    const reasoning = reasonOntology({
      id: 'enumerated',
      classes: [
        { id: 'Color', oneOf: ['red', 'green'], disjointWith: ['Shape'] },
        { id: 'Shape' },
        { id: 'Warm', oneOf: ['red', 'red'] },
        { id: 'Stated', oneOf: ['blue'] },
      ],
      properties: [{ id: 'p', kind: 'object', domain: 'Color', range: 'Color' }],
      individuals: [
        { id: 'red', types: ['Shape'], facts: [{ property: 'p', object: 'green' }] },
        { id: 'green' },
        { id: 'blue', types: ['Stated'] },
      ],
    });
    const byId = (id: string) => reasoning.individuals.find((entry) => entry.id === id);
    expect(byId('red')?.types).toEqual(['Color', 'Shape', 'Warm']);
    expect(byId('red')?.inferredTypes).toEqual(['Color', 'Warm']);
    expect(byId('green')?.types).toEqual(['Color']);
    expect(byId('blue')?.types).toEqual(['Stated']);
    expect(reasoning.individualContradictions).toEqual([
      { individual: 'red', disjoint: ['Color', 'Shape'] },
    ]);
    const color = reasoning.classes.find((entry) => entry.id === 'Color');
    expect(color?.oneOf).toEqual(['green', 'red']);
    expect(color?.definitions).toEqual(['{green, red}']);
    expect(reasoning.classes.find((entry) => entry.id === 'Warm')?.definitions).toEqual(['{red}']);
    expect(reasoning.classes.find((entry) => entry.id === 'Shape')?.oneOf).toBeUndefined();
  });

  it('reaches a cardinality restriction through a nested class operand', () => {
    const reasoning = reasonOntology({
      id: 'nested-cardinality',
      classes: [{ id: 'A' }, { id: 'Box', equivalentClass: ['RN'] }],
      properties: [
        { id: 'p', kind: 'object', domain: 'A', range: 'A' },
        { id: 'q', kind: 'object', domain: 'A', range: 'A' },
      ],
      restrictions: [
        {
          id: 'RN',
          kind: 'maxQualifiedCardinality',
          onProperty: 'p',
          onClass: 'R2',
          cardinality: 1,
        },
        { id: 'R2', kind: 'someValuesFrom', onProperty: 'q', onClass: 'A' },
      ],
    });
    expect(reasoning.restrictionCount).toBe(2);
    expect(reasoning.undeclared).toEqual([]);
    expect(reasoning.classes.find((entry) => entry.id === 'Box')?.definitions).toEqual([
      '≤1 p.∃q.A',
    ]);
  });

  it('refuses malformed cardinality restrictions and enumerations by name', () => {
    const base = {
      id: 'refusals',
      classes: [{ id: 'A' }],
      properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'A' }],
      individuals: [{ id: 'a' }],
    };
    const withExtra = (extra: Record<string, unknown>) => () =>
      reasonOntology({ ...base, ...extra });
    expect(
      withExtra({
        restrictions: [{ id: 'R', kind: 'maxCardinality', onProperty: 'p', cardinality: 2 }],
      }),
    ).toThrow(
      'reasonOntology needs a maxCardinality or maxQualifiedCardinality restriction to carry a cardinality of 0 or 1',
    );
    expect(
      withExtra({
        restrictions: [
          { id: 'R', kind: 'maxQualifiedCardinality', onProperty: 'p', cardinality: 1 },
        ],
      }),
    ).toThrow(
      'reasonOntology needs a maxQualifiedCardinality restriction to carry a non-blank onClass',
    );
    expect(withExtra({ classes: [{ id: 'A', oneOf: ['a', 'ghost'] }] })).toThrow(
      'reasonOntology needs the oneOf of class "A" to name declared individuals, not "ghost"',
    );
    expect(withExtra({ classes: [{ id: 'A', oneOf: 'a' }] })).toThrow(
      'reasonOntology needs oneOf to be an array of non-blank individual ids',
    );
  });
});
