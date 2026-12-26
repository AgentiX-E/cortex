/**
 * Gate 1's remaining two kernel calls through the ingestion seam: compiling a declared ontology
 * document into shapes and a fingerprint, and folding graph quads under a caller's policy.
 *
 * The assertions are the kernel properties a caller depends on — input order does not change the
 * fingerprint, a property with a domain outside the document contributes no shape, a duplicate
 * triple collapses while its provenance survives, and `refuse` names the offending graphs.
 */

import { describe, expect, it } from 'vitest';

import { fingerprintQuads, iri, literal } from '@agentix-e/cortex-core/ontology';
import type { GraphQuad, OntologyDocument } from '@agentix-e/cortex-core/ontology';

import { compileDeclaredOntology, foldDeclaredQuads } from '../assembly/ontology.js';

const XSD = 'http://www.w3.org/2001/XMLSchema#';

const DOCUMENT: OntologyDocument = {
  id: 'urn:onto:enzyme',
  classes: [
    { id: 'urn:onto:Enzyme', label: 'Enzyme', subClassOf: ['urn:onto:Protein'] },
    { id: 'urn:onto:Protein' },
  ],
  properties: [
    {
      id: 'urn:onto:hasSubstrate',
      kind: 'object',
      domain: 'urn:onto:Enzyme',
      range: 'urn:onto:Substrate',
      required: true,
    },
    {
      id: 'urn:onto:mass',
      kind: 'datatype',
      domain: 'urn:onto:Enzyme',
      range: `${XSD}double`,
      maxCount: 1,
    },
    {
      // Its domain names a class the document never declares, so no class shape can carry it.
      id: 'urn:onto:orphan',
      kind: 'datatype',
      domain: 'urn:onto:Elsewhere',
      range: `${XSD}string`,
    },
  ],
};

const QUADS: readonly GraphQuad[] = [
  { s: iri('urn:a'), p: iri('urn:p'), o: literal('1') },
  { s: iri('urn:a'), p: iri('urn:p'), o: literal('1'), g: iri('urn:inferred') },
  { s: iri('urn:b'), p: iri('urn:p'), o: literal('2'), g: iri('urn:inferred') },
];

describe('compileDeclaredOntology', () => {
  it('compiles one class shape per class with property constraints and ignores orphan domains', () => {
    const compiled = compileDeclaredOntology(DOCUMENT);
    expect(compiled.shapes.shapes.map((shape) => shape.id)).toEqual([
      'urn:onto:Enzyme#shape',
      'urn:onto:Protein#shape',
    ]);
    const enzyme = compiled.shapes.shapes[0]!;
    expect(enzyme.targets).toEqual([{ kind: 'class', classIri: 'urn:onto:Enzyme' }]);
    expect(enzyme.properties.map((property) => property.id)).toEqual([
      'urn:onto:Enzyme#urn:onto:hasSubstrate#shape',
      'urn:onto:Enzyme#urn:onto:mass#shape',
    ]);
    expect(enzyme.properties[0]!.constraints).toEqual([
      { component: 'sh:MinCountConstraintComponent', minCount: 1 },
      { component: 'sh:ClassConstraintComponent', classIris: ['urn:onto:Substrate'] },
      { component: 'sh:NodeKindConstraintComponent', nodeKinds: ['iri'] },
    ]);
    expect(enzyme.properties[1]!.constraints).toEqual([
      { component: 'sh:MaxCountConstraintComponent', maxCount: 1 },
      { component: 'sh:DatatypeConstraintComponent', datatypes: [`${XSD}double`] },
      { component: 'sh:NodeKindConstraintComponent', nodeKinds: ['literal'] },
    ]);
    // The Protein shape carries no property: the only other property names a domain outside the doc.
    expect(compiled.shapes.shapes[1]!.properties).toEqual([]);
    expect(compiled.shapes.ignored).toEqual([]);
    expect(compiled.shapes.shapes.flatMap((shape) => shape.properties)).toHaveLength(2);
  });

  it('compiles reordered declarations to the same shapes and fingerprint', () => {
    const reordered: OntologyDocument = {
      id: DOCUMENT.id,
      classes: [
        { id: 'urn:onto:Protein' },
        { id: 'urn:onto:Enzyme', label: 'Enzyme', subClassOf: ['urn:onto:Protein'] },
      ],
      properties: [...DOCUMENT.properties].reverse(),
    };
    const first = compileDeclaredOntology(DOCUMENT);
    const second = compileDeclaredOntology(reordered);
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(second.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(second.document).toEqual(first.document);
    expect(second.document.classes.map((entry) => entry.id)).toEqual([
      'urn:onto:Enzyme',
      'urn:onto:Protein',
    ]);
    expect(second.shapes).toEqual(first.shapes);
  });
});

describe('foldDeclaredQuads', () => {
  it('folds named graphs into one triple set and keeps the per-graph provenance', () => {
    const reading = foldDeclaredQuads(QUADS, 'default-graph');
    expect(reading.refused).toBe(false);
    if (reading.refused) return;
    expect(reading.triples).toHaveLength(2);
    expect(reading.provenance.policy).toBe('default-graph');
    // Graph components are reported by their canonical term key, so an IRI graph reads `I<...>`.
    expect(reading.provenance.graphs).toEqual(['@default', 'I<urn:inferred>']);
    expect(reading.provenance.counts).toEqual({ '@default': 1, 'I<urn:inferred>': 2 });
    expect(reading.provenance.fingerprint).toBe(fingerprintQuads(reading.triples));
  });

  it('fingerprints the same triple set whatever order or provenance the quads arrived in', () => {
    const forward = foldDeclaredQuads(QUADS, 'default-graph');
    const reversed = foldDeclaredQuads(
      QUADS.map((quad) => ({ ...quad, g: iri('urn:other') })).reverse(),
      'default-graph',
    );
    expect(forward.refused || reversed.refused).toBe(false);
    if (forward.refused || reversed.refused) return;
    expect(reversed.provenance.fingerprint).toBe(forward.provenance.fingerprint);
    expect(reversed.triples).toEqual(forward.triples);
    expect(reversed.provenance.graphs).toEqual(['I<urn:other>']);
  });

  it('refuses any non-default graph under the refuse policy and names the graphs it saw', () => {
    const reading = foldDeclaredQuads(QUADS, 'refuse');
    expect(reading).toEqual({
      refused: true,
      reason: 'non-default named graph present',
      graphs: ['@default', 'I<urn:inferred>'],
    });
  });

  it('folds an all-default quad list identically under the refuse policy', () => {
    const reading = foldDeclaredQuads([QUADS[0]!], 'refuse');
    expect(reading.refused).toBe(false);
    if (reading.refused) return;
    expect(reading.triples).toHaveLength(1);
    expect(reading.provenance).toMatchObject({ policy: 'refuse', graphs: ['@default'] });
  });
});
