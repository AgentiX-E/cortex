/**
 * OWL 2 Functional-Style (`owl-functional`) and XML (`owl-xml`) adapters: one `symbol` chunk per
 * mapped triple, anchored to the axiom that stated it and labelled with the resolved subject,
 * predicate and object.
 *
 * ## What an OWL 2 document carries as knowledge
 *
 * An ontology is a set of axioms over classes, properties, individuals and literals. Both syntaxes
 * describe the same structural model, and the W3C "Mapping to RDF Graphs" turns every axiom into
 * triples: declarations become `rdf:type` assertions, subclass and property axioms become
 * `rdfs:subClassOf` / `rdfs:domain` / `rdfs:range` triples, class expressions become `owl:Restriction`
 * and list structures, annotations become annotation triples (or `owl:Axiom` reifications when they
 * annotate an axiom). Each mapped triple is one `symbol` chunk whose `labels` carry the resolved
 * subject, predicate and object; its `span` is the source range of the axiom or the ontology header
 * that stated it.
 *
 * ## How the inputs are told apart
 *
 * `.owl` is shared by RDF/XML, Functional Syntax and XML Serialization, so the two OWL detectors
 * claim only their own extensions (`.ofn`; `.owlxml`/`.owx`) by hint and recognise content shape at
 * a confidence above the `.owl` hint RDF/XML relies on: a Functional document starts with `Prefix(`
 * or `Ontology(` after whitespace and comments, and an XML Serialization document has `Ontology`
 * as its root element in the OWL namespace. Detection never parses the whole document.
 *
 * ## What is refused by name
 *
 * A syntax error is `decode-failed` with a detail prefixed `owl-functional:` or `owl-xml:` naming
 * what was wrong and at which offset; an empty source is `empty`. Semantic OWL conditions (DL
 * profile, declaration-use, datatype well-formedness) are left to `cortex-core`.
 */

import type {
  AdapterEntry,
  Capability,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
} from '../../spi/contracts.js';
import { sliceCodePoints, utf8Text } from '../../text/codepoints.js';
import { isAbsoluteIri } from '../../text/iri.js';
import { codePointIndex } from '../../text/markup.js';
import { parseXml } from '../../text/xml.js';
import { parseFunctional } from '../../owl/functional.js';
import { parseOwlXml } from '../../owl/owlxml.js';
import { OWL_NS, mapDocument } from '../../owl/rdf.js';
import type { OwlTriple } from '../../owl/types.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FUNCTIONAL_FORMAT = 'owl-functional';
const XML_FORMAT = 'owl-xml';
const VERSION = '1';
const FUNCTIONAL_EXTENSIONS = ['.ofn'];
const XML_EXTENSIONS = ['.owlxml', '.owx'];

/** Capability list shared by both OWL 2 syntaxes: spans address the source, output is ordered. */
const CAPABILITIES: readonly Capability[] = ['span-addressable', 'streaming'];

function labelsOf(triple: OwlTriple): Record<string, string> {
  return {
    subject: triple.subject.value,
    predicate: triple.predicate,
    object: triple.object.value,
    objectKind: triple.object.kind,
    ...(triple.object.datatype === undefined ? {} : { objectDatatype: triple.object.datatype }),
    ...(triple.object.language === undefined ? {} : { objectLanguage: triple.object.language }),
  };
}

function chunksFrom(text: string, triples: readonly OwlTriple[]): NormalisedChunk[] {
  const cpAt = codePointIndex(text);
  return triples.map((triple, index) => {
    const start = cpAt[triple.start] as number;
    const end = cpAt[triple.end] as number;
    return {
      id: `triple-${index + 1}`,
      kind: 'symbol',
      span: { start, end },
      text: sliceCodePoints(text, start, end),
      labels: labelsOf(triple),
    };
  });
}

function documentBase(uri: string): string | undefined {
  return isAbsoluteIri(uri) ? uri : undefined;
}

/**
 * Whether the source opens like a Functional-Style document: the first significant token is the
 * `Prefix` or `Ontology` keyword of the header. Leading `#` comment lines are skipped.
 */
function looksLikeFunctional(text: string): boolean {
  const length = text.length;
  let index = 0;
  for (;;) {
    while (index < length) {
      const ch = text.charAt(index);
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') index += 1;
      else break;
    }
    if (text.charAt(index) === '#') {
      const newline = text.indexOf('\n', index);
      if (newline === -1) return false;
      index = newline + 1;
      continue;
    }
    break;
  }
  for (const keyword of ['Prefix', 'Ontology']) {
    if (!text.startsWith(keyword, index)) continue;
    const after = text.charAt(index + keyword.length);
    if (after === '(' || after === ' ' || after === '\t' || after === '\n' || after === '\r') {
      return true;
    }
  }
  return false;
}

/**
 * Whether the source is an XML document whose root element is `Ontology` in the OWL namespace.
 * Processing instructions, comments and a doctype before the root are skipped; the elements are
 * not otherwise parsed here.
 */
function looksLikeOwlXml(text: string): boolean {
  const length = text.length;
  let index = 0;
  for (;;) {
    const lt = text.indexOf('<', index);
    if (lt === -1) return false;
    if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2);
      if (end === -1) return false;
      index = end + 2;
      continue;
    }
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end === -1) return false;
      index = end + 3;
      continue;
    }
    if (text.startsWith('<!', lt)) {
      const end = text.indexOf('>', lt + 2);
      if (end === -1) return false;
      index = end + 1;
      continue;
    }
    let nameEnd = lt + 1;
    while (nameEnd < length) {
      const ch = text.charAt(nameEnd);
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '>' || ch === '/')
        break;
      nameEnd += 1;
    }
    const name = text.slice(lt + 1, nameEnd);
    const colon = name.indexOf(':');
    const local = colon === -1 ? name : name.slice(colon + 1);
    return local === 'Ontology' && text.includes(OWL_NS);
  }
}

const functionalDetector: FormatDetector = {
  id: `${FUNCTIONAL_FORMAT}-detector`,
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FUNCTIONAL_FORMAT, FUNCTIONAL_EXTENSIONS)) {
      return accept(FUNCTIONAL_FORMAT, VERSION, 0.95);
    }
    if (looksLikeFunctional(utf8Text(bytes))) return accept(FUNCTIONAL_FORMAT, VERSION, 0.97);
    return mismatch(FUNCTIONAL_FORMAT);
  },
};

const functionalDecoder: Decoder = {
  formatId: FUNCTIONAL_FORMAT,
  version: VERSION,
  capabilities: CAPABILITIES,
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'owl-functional source has no content')] };
    }
    try {
      const document = parseFunctional(text, documentBase(blob.ref.uri));
      return { chunks: chunksFrom(text, mapDocument(document)), refusals: [] };
    } catch (error) {
      return {
        chunks: [],
        refusals: [refuse('decode-failed', `owl-functional: ${(error as Error).message}`)],
      };
    }
  },
};

const xmlDetector: FormatDetector = {
  id: `${XML_FORMAT}-detector`,
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, XML_FORMAT, XML_EXTENSIONS)) return accept(XML_FORMAT, VERSION, 0.95);
    if (looksLikeOwlXml(utf8Text(bytes))) return accept(XML_FORMAT, VERSION, 0.97);
    return mismatch(XML_FORMAT);
  },
};

const xmlDecoder: Decoder = {
  formatId: XML_FORMAT,
  version: VERSION,
  capabilities: CAPABILITIES,
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'owl-xml source has no content')] };
    }
    try {
      const root = parseXml(text);
      const document = parseOwlXml(root, documentBase(blob.ref.uri));
      return { chunks: chunksFrom(text, mapDocument(document)), refusals: [] };
    } catch (error) {
      return {
        chunks: [],
        refusals: [refuse('decode-failed', `owl-xml: ${(error as Error).message}`)],
      };
    }
  },
};

/** The OWL 2 Functional-Style adapter, as registered in the built-in table. */
export const owlFunctionalAdapter: AdapterEntry = {
  detector: functionalDetector,
  decoder: functionalDecoder,
};

/** The OWL 2 XML Serialization adapter, as registered in the built-in table. */
export const owlXmlAdapter: AdapterEntry = {
  detector: xmlDetector,
  decoder: xmlDecoder,
};
