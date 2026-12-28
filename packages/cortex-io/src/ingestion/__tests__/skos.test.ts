/**
 * The SKOS adapter and reader: probing, concept/scheme/collection chunks with code-point spans,
 * SKOS entailments, SKOS-XL labels, member lists, refusals and format selection in `ingest`.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { skosAdapter } from '../adapters/structured/skos.js';
import { readSkos } from '../rdf/skos.js';
import { readTurtle } from '../rdf/turtle.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const SKOS_NS = 'http://www.w3.org/2004/02/skos/core#';
const SKOSXL_NS = 'http://www.w3.org/2008/05/skos-xl#';
const EX = 'http://example.org/';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string, uri = 'http://example.org/vocab.ttl'): SourceBlob => ({
  ref: { uri, tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (skosAdapter.detector === undefined || skosAdapter.decoder === undefined) {
    throw new Error('skos adapter fixture is incomplete');
  }
  return { detector: skosAdapter.detector, decoder: skosAdapter.decoder };
}

const { detector, decoder } = entry();

const PREFIXES =
  '@prefix ex: <http://example.org/> .\n' +
  '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .\n' +
  '@prefix skosxl: <http://www.w3.org/2008/05/skos-xl#> .\n' +
  '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n' +
  '@prefix owl: <http://www.w3.org/2002/07/owl#> .\n';

const decodeSkos = (text: string, uri = 'http://example.org/vocab.ttl') =>
  decoder.decode(blobOf(text, uri), ctx);

const vocabularyOf = (text: string) => readSkos(readTurtle(text, undefined).triples);

describe('skos probe', () => {
  it('recognises hints, extensions and content, and refuses empty or unrelated text', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'SKOS' })).toMatchObject({
      ok: true,
      formatId: 'skos',
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf('x'), { fileName: 'taxonomy.SKOS.TTL' })).toMatchObject({
      ok: true,
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf('x'), { uri: 'lake/terms.skos' })).toMatchObject({
      ok: true,
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf(PREFIXES + 'ex:c a skos:Concept .'), {})).toMatchObject({
      ok: true,
      formatId: 'skos',
      confidence: 0.96,
    });
    expect(detector.probe(bytesOf('plain words'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
  });

  it('needs the namespace bound with a term used in syntax, not in comments or literals', () => {
    const binding = '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .\n';
    expect(detector.probe(bytesOf(binding + 'ex:a ex:b ex:c .'), {})).toMatchObject({
      ok: false,
    });
    expect(
      detector.probe(bytesOf(binding + '# skos:Concept in a comment\nex:a ex:b ex:c .'), {}),
    ).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf(binding + 'ex:a ex:b "skos:Concept" .'), {})).toMatchObject({
      ok: false,
    });
    expect(
      detector.probe(bytesOf(binding + 'ex:a ex:b <http://example.org/Concept> .'), {}),
    ).toMatchObject({ ok: false });
    expect(
      detector.probe(bytesOf('@prefix skos: <http://example.org/> .\nex:a skos:Concept .'), {}),
    ).toMatchObject({ ok: false });
    expect(
      detector.probe(
        bytesOf('<http://example.org/s> <http://www.w3.org/2004/02/skos/core#prefLabel> "x" .'),
        {},
      ),
    ).toMatchObject({ ok: true });
    expect(
      detector.probe(
        bytesOf('PREFIX skos: <http://www.w3.org/2004/02/skos/core#>\nex:a skos:Concept .'),
        {},
      ),
    ).toMatchObject({ ok: true });
    expect(
      detector.probe(
        bytesOf('@prefix : <http://www.w3.org/2004/02/skos/core#> .\n:a :Concept .'),
        {},
      ),
    ).toMatchObject({ ok: true });
  });

  it('declines TriG graph blocks and text the Turtle tokenizer cannot read', () => {
    const binding = '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .\n';
    expect(detector.probe(bytesOf(binding + 'ex:g { ex:a a skos:Concept . }'), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(bytesOf(binding + 'ex:a ex:b "unterminated .'), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(bytesOf(binding + 'ex:a ex:b skos:Conceptual .'), {})).toMatchObject({
      ok: false,
    });
  });
});

const VOCAB_DOC =
  PREFIXES +
  'ex:scheme a skos:ConceptScheme ;\n' +
  '  skos:prefLabel "The Scheme"@en, "Plain scheme" ;\n' +
  '  rdfs:comment "A description"@en ;\n' +
  '  skos:hasTopConcept ex:c1 .\n' +
  '\n' +
  'ex:bareScheme a skos:ConceptScheme .\n' +
  '\n' +
  'ex:c1 a skos:Concept ;\n' +
  '  skos:prefLabel "Alpha"@en, "Alpha plain" ;\n' +
  '  skos:altLabel "Alt"@de ;\n' +
  '  skos:hiddenLabel "Hidden" ;\n' +
  '  skos:definition "Def"@en ;\n' +
  '  skos:scopeNote "Scope"@en ;\n' +
  '  skos:notation "A1" ;\n' +
  '  skos:broader ex:parent ;\n' +
  '  skos:related ex:c2 ;\n' +
  '  skos:exactMatch <http://other/exact> ;\n' +
  '  skos:closeMatch <http://other/close> ;\n' +
  '  skos:broadMatch <http://other/broad> ;\n' +
  '  skos:narrowMatch <http://other/narrow> ;\n' +
  '  skos:relatedMatch <http://other/related> ;\n' +
  '  skos:inScheme ex:scheme ;\n' +
  '  skos:topConceptOf ex:scheme ;\n' +
  '  skos:memberList ( ex:c2 ) ;\n' +
  '  owl:deprecated true .\n' +
  '\n' +
  'ex:c2 a skos:Concept ;\n' +
  '  skos:narrower ex:c1 .\n' +
  '\n' +
  'ex:bare a skos:Concept .\n' +
  '\n' +
  'ex:coll a skos:Collection ;\n' +
  '  skos:prefLabel "Group"@en ;\n' +
  '  skos:member ex:c1 .\n' +
  '\n' +
  'ex:bareColl a skos:OrderedCollection ;\n' +
  '  skos:member ex:c2 .\n' +
  '\n' +
  'ex:emptyColl a skos:Collection .\n';

describe('skos decode', () => {
  it('emits scheme blocks, collection symbols and concept symbols in document order', () => {
    const outcome = decodeSkos(VOCAB_DOC);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'scheme-1',
      'scheme-2',
      'concept-1',
      'concept-2',
      'concept-3',
      'collection-1',
      'collection-2',
      'collection-3',
    ]);
    expect(outcome.chunks.map((chunk) => chunk.kind)).toEqual([
      'block',
      'block',
      'symbol',
      'symbol',
      'symbol',
      'symbol',
      'symbol',
      'symbol',
    ]);
    for (const chunk of outcome.chunks) {
      expect(sliceCodePoints(VOCAB_DOC, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
    const [scheme, bareScheme, c1, c2, bare, coll, bareColl, emptyColl] = outcome.chunks;
    expect(scheme?.labels).toEqual({
      skosElement: 'scheme',
      schemeIri: `${EX}scheme`,
      title: 'Plain scheme, The Scheme@en',
      description: 'A description@en',
      topConcept: `${EX}c1`,
      conceptCount: '1',
    });
    expect(bareScheme?.labels).toEqual({
      skosElement: 'scheme',
      schemeIri: `${EX}bareScheme`,
      conceptCount: '0',
    });
    expect(c1?.labels).toMatchObject({
      skosElement: 'concept',
      conceptIri: `${EX}c1`,
      prefLabel: 'Alpha plain, Alpha@en',
      altLabel: 'Alt@de',
      hiddenLabel: 'Hidden',
      definition: 'Def@en',
      scopeNote: 'Scope@en',
      notation: 'A1',
      broader: `${EX}c2, ${EX}parent`,
      related: `${EX}c2`,
      exactMatch: 'http://other/exact',
      closeMatch: 'http://other/close',
      broadMatch: 'http://other/broad',
      narrowMatch: 'http://other/narrow',
      relatedMatch: 'http://other/related',
      inScheme: `${EX}scheme`,
      topConceptOf: `${EX}scheme`,
      memberOf: `${EX}coll`,
      deprecated: 'true',
    });
    expect(c2?.labels).toEqual({
      skosElement: 'concept',
      conceptIri: `${EX}c2`,
      narrower: `${EX}c1`,
      related: `${EX}c1`,
      memberOf: `${EX}bareColl`,
    });
    expect(bare?.labels).toEqual({ skosElement: 'concept', conceptIri: `${EX}bare` });
    expect(coll?.labels).toEqual({
      skosElement: 'collection',
      collectionIri: `${EX}coll`,
      prefLabel: 'Group@en',
      member: `${EX}c1`,
    });
    expect(bareColl?.labels).toEqual({
      skosElement: 'collection',
      collectionIri: `${EX}bareColl`,
      member: `${EX}c2`,
      ordered: 'true',
    });
    expect(emptyColl?.labels).toEqual({
      skosElement: 'collection',
      collectionIri: `${EX}emptyColl`,
    });
  });

  it('resolves relative IRIs against an absolute source URI and keeps relative sources baseless', () => {
    const text = PREFIXES + '<#concept> a skos:Concept ; skos:prefLabel "C" .\n';
    const absolute = decodeSkos(text, 'http://example.org/dir/vocab.ttl');
    expect(absolute.chunks[0]?.labels?.['conceptIri']).toBe(
      'http://example.org/dir/vocab.ttl#concept',
    );
    const relative = decodeSkos(text, 'in/vocab.ttl');
    expect(relative.chunks).toEqual([]);
    expect(relative.refusals[0]).toMatchObject({ reason: 'decode-failed' });
    expect(relative.refusals[0]?.detail).toMatch(/relative IRI/);
  });

  it('refuses empty sources, comment-only sources, token failures and statement failures', () => {
    expect(decodeSkos('   \n\t').refusals[0]).toMatchObject({
      reason: 'empty',
      detail: 'skos source has no content',
    });
    expect(decodeSkos('# only a comment\n').refusals[0]).toMatchObject({
      reason: 'empty',
      detail: 'skos source has no triples',
    });
    const prefixOnly = decodeSkos('@prefix skos: <http://www.w3.org/2004/02/skos/core#> .\n');
    expect(prefixOnly.chunks).toEqual([]);
    expect(prefixOnly.refusals[0]).toMatchObject({
      reason: 'empty',
      detail: 'skos source has no concept schemes, concepts or collections',
    });
    const tokenFailure = decodeSkos(
      '@prefix ex: <http://example.org/> .\nex:a ex:b "unterminated .\n',
    );
    expect(tokenFailure.chunks).toEqual([]);
    expect(tokenFailure.refusals[0]).toMatchObject({ reason: 'decode-failed' });
    expect(tokenFailure.refusals[0]?.detail).toMatch(/^skos: /);

    const statementFailure = decodeSkos(
      PREFIXES + 'ex:a ex:b .\nex:c a skos:Concept ; skos:prefLabel "OK" .\n',
    );
    expect(statementFailure.chunks.map((chunk) => chunk.labels?.['conceptIri'])).toEqual([
      `${EX}c`,
    ]);
    expect(statementFailure.refusals).toHaveLength(1);
    expect(statementFailure.refusals[0]?.detail).toMatch(/^skos: /);

    const onlyFailure = decodeSkos(PREFIXES + 'ex:a ex:b .\n');
    expect(onlyFailure.chunks).toEqual([]);
    expect(onlyFailure.refusals).toHaveLength(1);
  });

  it('declares the shared capabilities', () => {
    expect(decoder.capabilities).toEqual(['span-addressable', 'streaming']);
  });
});

describe('skos reader', () => {
  it('applies SKOS entailments, scheme counts and collection membership', () => {
    const text =
      PREFIXES +
      'ex:s a skos:ConceptScheme ; skos:prefLabel "S"@en ; rdfs:label "S label" ;\n' +
      '  rdfs:comment "desc"@en ; skos:note "a note" ; skos:hasTopConcept ex:a .\n' +
      'ex:a skos:prefLabel "A"@en ; skos:broader ex:b ; skos:inScheme ex:s .\n' +
      'ex:b skos:topConceptOf ex:s ; skos:related ex:a ; skos:exactMatch ex:match ;\n' +
      '  skos:closeMatch ex:close ; skos:broadMatch ex:broad ; skos:narrowMatch ex:narrow ;\n' +
      '  skos:relatedMatch ex:related .\n' +
      'ex:match skos:broaderTransitive ex:x .\n' +
      'ex:coll skos:memberList ( ex:a ex:b ) .\n' +
      'ex:memberColl skos:member ex:a .\n' +
      'ex:badList skos:memberList ex:notAList .\n' +
      'ex:cycle skos:memberList _:cycleHead .\n' +
      '_:cycleHead <http://www.w3.org/1999/02/22-rdf-syntax-ns#first> ex:z ;\n' +
      '  <http://www.w3.org/1999/02/22-rdf-syntax-ns#rest> _:cycleHead .\n' +
      'ex:missingRest skos:memberList _:restless .\n' +
      '_:restless <http://www.w3.org/1999/02/22-rdf-syntax-ns#first> ex:z .\n' +
      'ex:noCell skos:memberList _:noCellHead .\n' +
      '_:noCellHead <http://www.w3.org/1999/02/22-rdf-syntax-ns#first> ex:z ;\n' +
      '  <http://www.w3.org/1999/02/22-rdf-syntax-ns#rest> ex:noCellTail .\n' +
      'ex:noCellTail <http://example.org/other> ex:o .\n' +
      'ex:missingNode skos:memberList _:orphanHead .\n' +
      '_:orphanHead <http://www.w3.org/1999/02/22-rdf-syntax-ns#first> ex:z ;\n' +
      '  <http://www.w3.org/1999/02/22-rdf-syntax-ns#rest> _:untracked .\n';

    const vocabulary = vocabularyOf(text);
    const schemes = new Map(vocabulary.schemes.map((scheme) => [scheme.iri, scheme]));
    const concepts = new Map(vocabulary.concepts.map((concept) => [concept.iri, concept]));
    const collections = new Map(
      vocabulary.collections.map((collection) => [collection.iri, collection]),
    );
    expect([...schemes.keys()]).toEqual([`${EX}s`]);
    const scheme = schemes.get(`${EX}s`);
    expect(scheme?.titles).toEqual([{ text: 'S label' }, { text: 'S', language: 'en' }]);
    expect(scheme?.descriptions).toEqual([{ text: 'desc', language: 'en' }]);
    expect(scheme?.topConcepts).toEqual([`${EX}a`, `${EX}b`]);
    expect(scheme?.conceptCount).toBe(2);

    const a = concepts.get(`${EX}a`);
    expect(a?.prefLabels).toEqual([{ text: 'A', language: 'en' }]);
    expect(a?.broader).toEqual([`${EX}b`]);
    expect(a?.inScheme).toEqual([`${EX}s`]);
    expect(a?.memberOf).toEqual([`${EX}coll`, `${EX}memberColl`]);

    const b = concepts.get(`${EX}b`);
    expect(b?.inScheme).toEqual([`${EX}s`]);
    expect(b?.topConceptOf).toEqual([`${EX}s`]);
    expect(b?.related).toEqual([`${EX}a`]);
    expect(b?.exactMatch).toEqual([`${EX}match`]);
    expect(b?.closeMatch).toEqual([`${EX}close`]);
    expect(b?.broadMatch).toEqual([`${EX}broad`]);
    expect(b?.narrowMatch).toEqual([`${EX}narrow`]);
    expect(b?.relatedMatch).toEqual([`${EX}related`]);
    expect(concepts.get(`${EX}match`)?.exactMatch).toEqual([`${EX}b`]);
    expect(concepts.has(`${EX}x`)).toBe(false);

    const coll = collections.get(`${EX}coll`);
    expect(coll).toMatchObject({
      ordered: true,
      members: [`${EX}a`, `${EX}b`],
      prefLabels: [],
    });
    expect(collections.get(`${EX}memberColl`)?.members).toEqual([`${EX}a`]);
    expect(collections.get(`${EX}badList`)?.members).toEqual([]);
    expect(collections.get(`${EX}cycle`)?.members).toEqual([`${EX}z`]);
    expect(collections.get(`${EX}missingRest`)?.members).toEqual([`${EX}z`]);
    expect(collections.get(`${EX}noCell`)?.members).toEqual([`${EX}z`]);
    expect(collections.get(`${EX}missingNode`)?.members).toEqual([`${EX}z`]);
    expect(a?.memberOf).toContain(`${EX}memberColl`);
  });

  it('reads SKOS-XL labels, ignores malformed label forms and checks deprecation literally', () => {
    const text =
      PREFIXES +
      'ex:c skos:prefLabel "Plain" ; owl:deprecated "true" ;\n' +
      '  skosxl:prefLabel ex:l1 ; skosxl:altLabel ex:missing ; skosxl:hiddenLabel ex:l2 ;\n' +
      '  skos:changeNote "note" .\n' +
      'ex:l1 a skosxl:Label ; skosxl:literalForm "Long"@en .\n' +
      'ex:l2 a skosxl:Label ; skosxl:literalForm ex:notLiteral .\n' +
      'ex:c2 skos:prefLabel "No" ; owl:deprecated "false" .\n' +
      'ex:c3 skos:prefLabel "IRI deprecated" ; owl:deprecated ex:no .\n' +
      'ex:c4 skos:notation "N" ; skos:prefLabel "A"@en, "A"@en ;\n' +
      '  skos:broader ex:b1, ex:b2 .\n';
    const vocabulary = vocabularyOf(text);
    const concepts = new Map(vocabulary.concepts.map((concept) => [concept.iri, concept]));
    const c = concepts.get(`${EX}c`);
    expect(c?.prefLabels).toEqual([{ text: 'Long', language: 'en' }, { text: 'Plain' }]);
    expect(c?.altLabels).toEqual([]);
    expect(c?.hiddenLabels).toEqual([]);
    expect(c?.deprecated).toBe(true);
    expect(concepts.has(`${EX}l1`)).toBe(false);
    expect(concepts.has(`${EX}notLiteral`)).toBe(false);
    expect(concepts.get(`${EX}c2`)?.deprecated).toBe(false);
    expect(concepts.get(`${EX}c3`)?.deprecated).toBe(false);
    expect(concepts.get(`${EX}c4`)?.prefLabels).toEqual([{ text: 'A', language: 'en' }]);
    expect(concepts.get(`${EX}c4`)?.notations).toEqual([{ text: 'N' }]);
    expect(concepts.get(`${EX}c4`)?.broader).toEqual([`${EX}b1`, `${EX}b2`]);
  });

  it('classifies schemes, collections and concepts by type first and by predicates after', () => {
    const text =
      PREFIXES +
      'ex:s a skos:ConceptScheme ; skos:prefLabel "S" .\n' +
      'ex:typedColl a skos:Collection ; skos:prefLabel "C" ; rdfs:label ex:nonLiteral .\n' +
      'ex:ordered a skos:OrderedCollection .\n' +
      'ex:untypedConcept skos:prefLabel "U" .\n' +
      'ex:collectionByMember skos:member ex:untypedConcept .\n' +
      'ex:objectOnly ex:p ex:target .\n' +
      'ex:target skos:narrower ex:untypedConcept .\n' +
      'ex:noteOnly skos:changeNote "note" .\n' +
      'ex:exampleOnly skos:example "example" .\n' +
      'ex:nlOnly skos:note "n" .\n' +
      'ex:historyOnly skos:historyNote "h" .\n' +
      'ex:editorialOnly skos:editorialNote "e" .\n' +
      'ex:scopeOnly skos:scopeNote "s" .\n' +
      'ex:defOnly skos:definition "d" .\n' +
      'ex:altOnly skos:altLabel "a" .\n' +
      'ex:hiddenOnly skos:hiddenLabel "h" .\n' +
      'ex:notationOnly skos:notation "n" .\n' +
      'ex:relatedTransitive skos:relatedTransitive ex:untypedConcept .\n' +
      'ex:narrowerTransitive skos:narrowerTransitive ex:untypedConcept .\n' +
      'ex:inSchemeOnly skos:inScheme ex:s .\n' +
      'ex:topConceptOnly skos:topConceptOf ex:s .\n' +
      'ex:relatedMatchOnly skos:relatedMatch ex:untypedConcept .\n' +
      'ex:broadMatchOnly skos:broadMatch ex:untypedConcept .\n' +
      'ex:narrowMatchOnly skos:narrowMatch ex:untypedConcept .\n' +
      'ex:closeMatchOnly skos:closeMatch ex:untypedConcept .\n' +
      'ex:exactMatchOnly skos:exactMatch ex:untypedConcept .\n' +
      'ex:relatedOnly skos:related ex:untypedConcept .\n' +
      'ex:memberOnly skos:member ex:untypedConcept .\n' +
      'ex:xlOnly skosxl:prefLabel ex:lbl .\n' +
      'ex:lbl a skosxl:Label .\n';
    const vocabulary = vocabularyOf(text);
    const schemeIris = vocabulary.schemes.map((scheme) => scheme.iri);
    const collectionIris = vocabulary.collections.map((collection) => collection.iri);
    const conceptIris = new Set(vocabulary.concepts.map((concept) => concept.iri));
    expect(schemeIris).toEqual([`${EX}s`]);
    expect(schemeIris).not.toContain(`${EX}inSchemeOnly`);
    expect(collectionIris).toEqual(
      expect.arrayContaining([`${EX}typedColl`, `${EX}ordered`, `${EX}collectionByMember`]),
    );
    expect(conceptIris.has(`${EX}untypedConcept`)).toBe(true);
    expect(conceptIris.has(`${EX}noteOnly`)).toBe(true);
    expect(conceptIris.has(`${EX}exampleOnly`)).toBe(true);
    expect(conceptIris.has(`${EX}xlOnly`)).toBe(true);
    expect(conceptIris.has(`${EX}lbl`)).toBe(false);
    expect(conceptIris.has(`${EX}objectOnly`)).toBe(false);
    expect(conceptIris.has(`${EX}memberOnly`)).toBe(false);
    expect(vocabulary.collections.find((c) => c.iri === `${EX}ordered`)?.ordered).toBe(true);
  });

  it('returns empty lists for an empty triple list and covers single-statement spans', () => {
    expect(readSkos([])).toEqual({ schemes: [], concepts: [], collections: [] });
    const one = vocabularyOf(PREFIXES + 'ex:s a skos:ConceptScheme .\n');
    expect(one.schemes).toHaveLength(1);
    const scheme = one.schemes[0]!;
    expect(scheme.start).toBeGreaterThanOrEqual(0);
    expect(scheme.end).toBeGreaterThan(scheme.start);
    expect(scheme.titles).toEqual([]);
    expect(scheme.descriptions).toEqual([]);
    expect(scheme.topConcepts).toEqual([]);
    expect(scheme.conceptCount).toBe(0);
  });

  it('computes the same concept span and labels when triples arrive reversed', () => {
    const text = PREFIXES + 'ex:c a skos:Concept ; skos:prefLabel "C" ; skos:altLabel "A" .\n';
    const read = readTurtle(text, undefined);
    const forward = readSkos(read.triples);
    const reversed = readSkos([...read.triples].reverse());
    expect(reversed.concepts[0]?.prefLabels).toEqual(forward.concepts[0]?.prefLabels);
    expect(reversed.concepts[0]?.altLabels).toEqual(forward.concepts[0]?.altLabels);
    expect(reversed.concepts[0]?.start).toBe(forward.concepts[0]?.start);
    expect(reversed.concepts[0]?.end).toBe(forward.concepts[0]?.end);
  });

  it('keeps full prefixes in the reader constants and documented namespaces', () => {
    expect(SKOS_NS).toBe('http://www.w3.org/2004/02/skos/core#');
    expect(SKOSXL_NS).toBe('http://www.w3.org/2008/05/skos-xl#');
  });
});

describe('skos registry and ingest', () => {
  it('registers the format, its capabilities and its detector', () => {
    const registry = createBuiltinRegistry();
    expect(registry.resolve('skos', '1')).toMatchObject({ ok: true });
    expect(registry.capabilities().find((row) => row.formatId === 'skos')).toEqual({
      formatId: 'skos',
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(registry.detectors().map((entry) => entry.id)).toContain('skos-detector');
  });

  it('selects skos over turtle by content confidence and keeps plain turtle as turtle', async () => {
    const skosOutcome = await ingest(
      { uri: 'http://example.org/taxonomy.ttl', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(PREFIXES + 'ex:c a skos:Concept .') },
    );
    expect(skosOutcome.ok).toBe(true);
    if (skosOutcome.ok) {
      expect(skosOutcome.bundle.formatId).toBe('skos');
      expect(skosOutcome.bundle.chunks).toHaveLength(1);
    }

    const turtleOutcome = await ingest(
      { uri: 'http://example.org/plain.ttl', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('@prefix ex: <http://example.org/> .\nex:a ex:b ex:c .') },
    );
    expect(turtleOutcome.ok).toBe(true);
    if (turtleOutcome.ok) expect(turtleOutcome.bundle.formatId).toBe('turtle');
  });

  it('lets a shacl shapes graph naming skos:Concept stay shacl at equal confidence', async () => {
    const shapes =
      '@prefix ex: <http://example.org/> .\n' +
      '@prefix sh: <http://www.w3.org/ns/shacl#> .\n' +
      '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .\n' +
      'ex:Shape a sh:NodeShape ; sh:targetClass skos:Concept ; sh:name "x" .\n';
    const outcome = await ingest(
      { uri: 'http://example.org/shapes.ttl', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(shapes) },
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.bundle.formatId).toBe('shacl');
  });
});
