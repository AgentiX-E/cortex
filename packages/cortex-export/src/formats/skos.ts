/**
 * SKOS concept schemes, as Turtle.
 *
 * The input is the concept-scheme shape a host already has (a scheme with concepts, labels and
 * broader/related edges), and the output is the standard SKOS RDF: every concept typed
 * `skos:Concept`, linked `skos:inScheme`, labelled `skos:prefLabel`, and linked with `skos:broader`
 * and `skos:related`; concepts with no broader concept are made the scheme's top concepts via
 * `skos:hasTopConcept`, which is how a reader discovers an entry point.
 *
 * A language tag is applied to every textual field when the input carries one; without one the
 * literals stay plain (`xsd:string`). SKOS labels are language-tagged strings in practice, so a
 * caller serving several languages passes the tag rather than packing two spellings into one.
 */

import { RDF, literal } from '@agentix-e/cortex-core/ontology';
import type { Quad, Term } from '@agentix-e/cortex-core/ontology';
import type { Exporter, SkosInput } from '../model.js';
import { asSkos } from '../guards.js';
import { mergePrefixes } from '../prefixes.js';
import { turtleDocument } from './turtle.js';

const SKOS = 'http://www.w3.org/2004/02/skos/core#';

function text(value: string, language: string | undefined): Term {
  if (language === undefined) return literal(value);
  return { kind: 'literal', value, datatype: `${RDF}langString`, language: language.toLowerCase() };
}

/** The quads a SKOS input describes, in the form the Turtle writer consumes. */
export function skosQuads(input: SkosInput): Quad[] {
  const quads: Quad[] = [];
  const scheme = input.scheme;
  const schemeIri = { kind: 'iri' as const, value: scheme.iri };
  quads.push({
    s: schemeIri,
    p: { kind: 'iri', value: `${RDF}type` },
    o: { kind: 'iri', value: `${SKOS}ConceptScheme` },
  });
  if (scheme.title !== undefined) {
    quads.push({
      s: schemeIri,
      p: { kind: 'iri', value: `${SKOS}prefLabel` },
      o: text(scheme.title, input.language),
    });
  }
  if (scheme.description !== undefined) {
    quads.push({
      s: schemeIri,
      p: { kind: 'iri', value: `${SKOS}definition` },
      o: text(scheme.description, input.language),
    });
  }
  for (const concept of input.concepts) {
    const s = { kind: 'iri' as const, value: concept.iri };
    quads.push({
      s,
      p: { kind: 'iri', value: `${RDF}type` },
      o: { kind: 'iri', value: `${SKOS}Concept` },
    });
    quads.push({ s, p: { kind: 'iri', value: `${SKOS}inScheme` }, o: schemeIri });
    quads.push({
      s,
      p: { kind: 'iri', value: `${SKOS}prefLabel` },
      o: text(concept.prefLabel, input.language),
    });
    for (const alt of concept.altLabels ?? []) {
      quads.push({ s, p: { kind: 'iri', value: `${SKOS}altLabel` }, o: text(alt, input.language) });
    }
    if (concept.notation !== undefined) {
      quads.push({ s, p: { kind: 'iri', value: `${SKOS}notation` }, o: literal(concept.notation) });
    }
    if (concept.definition !== undefined) {
      quads.push({
        s,
        p: { kind: 'iri', value: `${SKOS}definition` },
        o: text(concept.definition, input.language),
      });
    }
    for (const broader of concept.broader ?? []) {
      quads.push({
        s,
        p: { kind: 'iri', value: `${SKOS}broader` },
        o: { kind: 'iri', value: broader },
      });
    }
    for (const related of concept.related ?? []) {
      quads.push({
        s,
        p: { kind: 'iri', value: `${SKOS}related` },
        o: { kind: 'iri', value: related },
      });
    }
    if ((concept.broader ?? []).length === 0) {
      quads.push({ s: schemeIri, p: { kind: 'iri', value: `${SKOS}hasTopConcept` }, o: s });
    }
  }
  return quads;
}

/** The Turtle document for a SKOS input. */
export function skosDocument(input: SkosInput): string {
  const prefixes = mergePrefixes(undefined);
  return turtleDocument(skosQuads(input), { prefixes, compact: true }, 'skos');
}

export const skosExporter: Exporter = {
  format: 'skos',
  render(input) {
    const text = skosDocument(asSkos(input, 'skos'));
    return { files: { 'output.ttl': text }, entry: 'output.ttl', text };
  },
};
