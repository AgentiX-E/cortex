/**
 * Typed multi-hop traversal: the model decides which hops exist.
 *
 * Every test below is either a hop the document licenses or a hop it does not. The second kind is the
 * interesting one, because an untyped walk would take it: a datatype property, an object property whose
 * range the document does not declare, a class the cap withheld and a cycle back to a class already
 * reached are all places where "everything is related" and "nothing more is reachable" look identical
 * unless the result says which one happened.
 */

import { describe, expect, it } from 'vitest';

import { TRAVERSAL_REFUSAL_MEANING, traverseTyped, type TraversalReading } from '../traverse.js';
import { XSD } from '../terms.js';
import type { OntologyDocument } from '../projection.js';

const EX = 'http://ex/shop#';

const shop: OntologyDocument = {
  id: 'http://ex/shop',
  classes: [
    { id: `${EX}Party` },
    { id: `${EX}Customer`, subClassOf: [`${EX}Party`] },
    { id: `${EX}Order` },
    { id: `${EX}Item` },
    { id: `${EX}Group` },
  ],
  properties: [
    { id: `${EX}places`, kind: 'object', domain: `${EX}Customer`, range: `${EX}Order` },
    { id: `${EX}contains`, kind: 'object', domain: `${EX}Order`, range: `${EX}Item` },
    { id: `${EX}memberOf`, kind: 'object', domain: `${EX}Party`, range: `${EX}Group` },
    { id: `${EX}owns`, kind: 'object', domain: `${EX}Party`, range: `${EX}Customer` },
    { id: `${EX}shipsTo`, kind: 'object', domain: `${EX}Order`, range: `${EX}Address` },
    { id: `${EX}label`, kind: 'datatype', domain: `${EX}Customer`, range: `${XSD}string` },
    { id: `${EX}partyName`, kind: 'datatype', domain: `${EX}Party`, range: `${XSD}string` },
  ],
};

type TypedTraversal = Extract<TraversalReading, { readonly ok: true }>['traversal'];

function walks(document: OntologyDocument, start: string, hopCap: number): TypedTraversal {
  const reading = traverseTyped(document, { start, hopCap });
  if (!reading.ok) throw new Error(`expected a traversal, got ${reading.reason}`);
  return reading.traversal;
}

describe('refusals', () => {
  it('refuses a start the document does not declare', () => {
    const reading = traverseTyped(shop, { start: `${EX}Ghost`, hopCap: 2 });
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.reason).toBe('unknown-start');
    expect(reading.detail).toContain(TRAVERSAL_REFUSAL_MEANING['unknown-start']);
  });

  it('refuses a cap that is not a non-negative integer', () => {
    for (const hopCap of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const reading = traverseTyped(shop, { start: `${EX}Customer`, hopCap });
      expect(reading.ok).toBe(false);
      if (reading.ok) continue;
      expect(reading.reason).toBe('bad-hop-cap');
      expect(reading.detail).toContain(TRAVERSAL_REFUSAL_MEANING['bad-hop-cap']);
    }
  });
});

describe('licensed hops', () => {
  it('follows an object property from its own domain', () => {
    const traversal = walks(shop, `${EX}Customer`, 1);
    const order = traversal.paths.find((path) => path.end === `${EX}Order`);
    expect(order?.hops).toEqual([{ property: `${EX}places`, to: `${EX}Order` }]);
    expect(order?.start).toBe(`${EX}Customer`);
  });

  it('follows a property from a subclass, because the domain is inherited', () => {
    const traversal = walks(shop, `${EX}Customer`, 1);
    const group = traversal.paths.find((path) => path.end === `${EX}Group`);
    expect(group?.hops).toEqual([{ property: `${EX}memberOf`, to: `${EX}Group` }]);
  });

  it('chains two hops and names both properties', () => {
    const traversal = walks(shop, `${EX}Customer`, 2);
    const item = traversal.paths.find((path) => path.end === `${EX}Item`);
    expect(item?.hops).toEqual([
      { property: `${EX}places`, to: `${EX}Order` },
      { property: `${EX}contains`, to: `${EX}Item` },
    ]);
    expect(traversal.depth).toBe(2);
  });

  it('orders the hops by property and then by range, not by authoring order', () => {
    const reversed: OntologyDocument = {
      id: shop.id,
      classes: [...shop.classes].reverse(),
      properties: [...shop.properties].reverse(),
    };
    const forward = walks(shop, `${EX}Customer`, 2);
    const backward = walks(reversed, `${EX}Customer`, 2);
    expect(backward.paths).toEqual(forward.paths);
    expect(backward.census).toEqual(forward.census);
    const order = forward.paths.map((path) => path.hops[path.hops.length - 1]?.property);
    expect(order).toEqual([`${EX}memberOf`, `${EX}places`, `${EX}contains`]);
  });
});

describe('hops the model does not license', () => {
  it('never hops through a datatype property', () => {
    const traversal = walks(shop, `${EX}Customer`, 2);
    const properties = traversal.paths.flatMap((path) => path.hops.map((hop) => hop.property));
    expect(properties).not.toContain(`${EX}label`);
    expect(properties).not.toContain(`${EX}partyName`);
    // One on `Customer` and one inherited from `Party`: both examined, both refused.
    expect(traversal.census.refused).toBe(2);
  });

  it('does not follow an object property whose range the document does not declare', () => {
    const traversal = walks(shop, `${EX}Customer`, 2);
    expect(traversal.paths.map((path) => path.end)).not.toContain(`${EX}Address`);
    expect(traversal.census.external).toBe(1);
  });

  it('counts a hop back to a class already reached as a revisit', () => {
    const traversal = walks(shop, `${EX}Customer`, 1);
    expect(traversal.census.revisits).toBe(1);
    expect(traversal.paths.map((path) => path.end)).not.toContain(`${EX}Customer`);
  });

  it('tolerates a subclass cycle in the document and still terminates', () => {
    const cyclic: OntologyDocument = {
      id: 'http://ex/cyclic',
      classes: [
        { id: `${EX}A`, subClassOf: [`${EX}B`] },
        { id: `${EX}B`, subClassOf: [`${EX}A`] },
        { id: `${EX}C` },
      ],
      properties: [{ id: `${EX}to`, kind: 'object', domain: `${EX}A`, range: `${EX}C` }],
    };
    const traversal = walks(cyclic, `${EX}B`, 1);
    expect(traversal.paths).toEqual([
      { start: `${EX}B`, hops: [{ property: `${EX}to`, to: `${EX}C` }], end: `${EX}C` },
    ]);
  });

  it('reports a class with no licensed hop as a traversal with nothing in it', () => {
    const traversal = walks(shop, `${EX}Item`, 3);
    expect(traversal.paths).toEqual([]);
    expect(traversal.truncated).toBe(false);
    expect(traversal.depth).toBe(0);
    expect(traversal.census).toEqual({ expanded: 1, refused: 0, external: 0, revisits: 0 });
  });
});

describe('the hop cap', () => {
  it('returns nothing at cap zero and says that the cap withheld something', () => {
    const traversal = walks(shop, `${EX}Customer`, 0);
    expect(traversal.paths).toEqual([]);
    expect(traversal.depth).toBe(0);
    expect(traversal.truncated).toBe(true);
    expect(traversal.census).toEqual({ expanded: 0, refused: 0, external: 0, revisits: 0 });
  });

  it('says the walk was cut when a class at the cap still had somewhere to go', () => {
    const traversal = walks(shop, `${EX}Customer`, 1);
    expect(traversal.truncated).toBe(true);
    expect(traversal.paths.map((path) => path.end)).toEqual([`${EX}Group`, `${EX}Order`]);
  });

  it('says the walk was complete when the model ended before the cap', () => {
    const traversal = walks(shop, `${EX}Customer`, 2);
    expect(traversal.truncated).toBe(false);
    expect(traversal.depth).toBe(2);
    expect(traversal.paths.map((path) => path.end)).toEqual([
      `${EX}Group`,
      `${EX}Order`,
      `${EX}Item`,
    ]);
  });

  it('gives the same paths at a cap beyond the model as at the model\u2019s own depth', () => {
    const deep = walks(shop, `${EX}Customer`, 9);
    const exact = walks(shop, `${EX}Customer`, 2);
    expect(deep.paths).toEqual(exact.paths);
    expect(deep.truncated).toBe(false);
    // `expanded` is not equal, and the difference is the point rather than a defect: a cap of nine
    // takes the leaf at depth three off the frontier and looks at it, while a cap of two stops before
    // there is a frontier to look at. Only a walk can discover that a class is a leaf, so the count
    // that reports "I looked" has to depend on how far the caller allowed it to look.
    expect(deep.census.expanded).toBeGreaterThan(exact.census.expanded);
    expect(deep.census.refused).toBe(exact.census.refused);
    expect(deep.census.external).toBe(exact.census.external);
    expect(deep.census.revisits).toBe(exact.census.revisits);
    expect(deep.hopCap).toBe(9);
  });
});

describe('models that are open at the edge', () => {
  it('stops at a superclass the document does not declare', () => {
    const open: OntologyDocument = {
      id: 'http://ex/open',
      classes: [
        { id: `${EX}Late`, subClassOf: ['http://other.example/base#Thing'] },
        { id: `${EX}Target` },
      ],
      properties: [{ id: `${EX}to`, kind: 'object', domain: `${EX}Late`, range: `${EX}Target` }],
    };
    const traversal = walks(open, `${EX}Late`, 1);
    expect(traversal.paths.map((path) => path.end)).toEqual([`${EX}Target`]);
  });

  it('stays deterministic when one identifier names two properties', () => {
    // A duplicate identifier is a defect in the document, not in the walk. The walk still has to
    // decide an order, and the order has to be a function of the value rather than of authoring
    // order, so the tie is broken on the range.
    const duplicated: OntologyDocument = {
      id: 'http://ex/duplicate',
      classes: [{ id: `${EX}Start` }, { id: `${EX}Left` }, { id: `${EX}Right` }],
      properties: [
        { id: `${EX}to`, kind: 'object', domain: `${EX}Start`, range: `${EX}Right` },
        { id: `${EX}to`, kind: 'object', domain: `${EX}Start`, range: `${EX}Left` },
      ],
    };
    const traversal = walks(duplicated, `${EX}Start`, 1);
    expect(traversal.paths.map((path) => path.end)).toEqual([`${EX}Left`, `${EX}Right`]);
  });
});

describe('one reason per reached class', () => {
  it('returns the shortest chain when a class is reachable in one hop and in two', () => {
    const diamond: OntologyDocument = {
      id: 'http://ex/diamond',
      classes: [{ id: `${EX}Start` }, { id: `${EX}Mid` }, { id: `${EX}End` }],
      properties: [
        { id: `${EX}aToEnd`, kind: 'object', domain: `${EX}Start`, range: `${EX}End` },
        { id: `${EX}aToMid`, kind: 'object', domain: `${EX}Start`, range: `${EX}Mid` },
        { id: `${EX}midToEnd`, kind: 'object', domain: `${EX}Mid`, range: `${EX}End` },
      ],
    };
    const traversal = walks(diamond, `${EX}Start`, 2);
    const ends = traversal.paths.filter((path) => path.end === `${EX}End`);
    expect(ends).toHaveLength(1);
    expect(ends[0]?.hops).toEqual([{ property: `${EX}aToEnd`, to: `${EX}End` }]);
    expect(traversal.census.revisits).toBe(1);
  });

  it('freezes the paths it returns', () => {
    const traversal = walks(shop, `${EX}Customer`, 2);
    expect(Object.isFrozen(traversal.paths)).toBe(true);
    expect(Object.isFrozen(traversal.paths[0]?.hops)).toBe(true);
  });
});
