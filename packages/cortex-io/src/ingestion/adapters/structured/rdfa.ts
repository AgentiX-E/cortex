/**
 * RDFa 1.1 adapter: one `symbol` chunk per triple, anchored to the element whose attributes
 * stated it and labelled with the resolved subject, predicate and object.
 *
 * ## What an RDFa document carries as knowledge
 *
 * RDFa embeds RDF in any host markup language through attributes: `@about` names a subject,
 * `@property`, `@rel` and `@rev` name predicates, `@resource`, `@href`, `@src` and `@typeof` name
 * resource objects, and element text, `@content` and `@datetime` supply literals. The knowledge
 * unit is the triple; each one becomes a `symbol` chunk whose `labels` carry the resolved subject,
 * predicate and object (plus `objectDatatype`/`objectLanguage` for literals) and whose `span` is
 * the source range of the element that stated it.
 *
 * ## What the decoder covers
 *
 * The processing sequence of RDFa Core 1.1 §7.5 over the strict positioned XML tree reader, with
 * the host-language rules the W3C test suite exercises: the core and XHTML initial contexts,
 * `@prefix` and deprecated `@xmlns:` mappings, `@vocab`, `@inlist` list generation, incomplete
 * triple chaining, XML literals with namespace preservation, HTML `@datetime` datatype inference,
 * `rdf:HTML`, `<base>` and `xml:base`, `@lang`/`@xml:lang`, and the WAI-ARIA `@role` mapping.
 *
 * ## What is refused
 *
 * Only input that is not well-formed XML is refused (`decode-failed`, detail prefixed `rdfa:`) and
 * a document that yields no triples is `empty`. Unresolvable prefixes, terms and relative
 * references are skipped inside the evaluator, as the specification requires of a conforming
 * processor.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
} from '../../spi/contracts.js';
import { sliceCodePoints, utf8Text } from '../../text/codepoints.js';
import { isAbsoluteIri } from '../../text/iri.js';
import { codePointIndex } from '../../text/markup.js';
import { parseXml, type XmlElement, type XmlFailure } from '../../text/xml.js';
import { evaluateRdfa } from '../../rdfa/evaluate.js';
import type { HostLanguage, RdfaTriple } from '../../rdfa/types.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'rdfa';
const VERSION = '1';
const EXTENSIONS = ['.xhtml', '.xht', '.svg'];
const STRONG_ATTR = /\s(?:about|property|typeof|vocab|prefix|inlist)\s*=/;

function extensionOf(uri: string): string {
  const clean = uri.split(/[?#]/, 1)[0] as string;
  const slash = clean.lastIndexOf('/');
  const name = slash === -1 ? clean : clean.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

function looksLikeRdfa(text: string): boolean {
  return text.includes('<') && STRONG_ATTR.test(text);
}

const detector: FormatDetector = {
  id: 'rdfa-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeRdfa(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.9);
    return mismatch(FORMAT_ID);
  },
};

/**
 * Whether the document carries an XHTML+RDFa 1.1 doctype declaration.
 *
 * A linear scan over `<!DOCTYPE ... >` declarations, not `/<!DOCTYPE[^>]*XHTML\+RDFa
 * 1\.1/i`: that regexp was reported by code scanning as polynomial ReDoS because every
 * `<!DOCTYPE` restarts the match.
 */
function hasXhtml1Doctype(text: string): boolean {
  const lower = text.toLowerCase();
  let from = 0;
  for (;;) {
    const at = lower.indexOf('<!doctype', from);
    if (at === -1) return false;
    const end = lower.indexOf('>', at + '<!doctype'.length);
    const declaration = end === -1 ? lower.slice(at) : lower.slice(at, end);
    if (declaration.includes('xhtml+rdfa 1.1')) return true;
    if (end === -1) return false;
    from = end + 1;
  }
}

function isXhtml1(text: string, root: XmlElement): boolean {
  if (hasXhtml1Doctype(text)) return true;
  const version = root.attrs.find((attr) => attr.name === 'version');
  return version !== undefined && /XHTML\+RDFa 1\.1/i.test(version.value);
}

/** Choose the host-language processing rules from the extension, falling back to the root tag. */
export function detectHost(text: string, root: XmlElement, uri: string): HostLanguage {
  const extension = extensionOf(uri);
  if (extension === '.xhtml' || extension === '.xht')
    return isXhtml1(text, root) ? 'xhtml1' : 'xhtml5';
  if (extension === '.svg') return 'svg';
  if (extension === '.xml') return 'xml';
  if (extension === '.html' || extension === '.htm') {
    return /<!DOCTYPE\s+HTML\s+PUBLIC\s+"-\/\/W3C\/\/DTD HTML 4\.01/i.test(text)
      ? 'html4'
      : 'html5';
  }
  const name = root.name.toLowerCase();
  if (name === 'html') {
    const xmlns = root.attrs.find((attr) => attr.name === 'xmlns');
    if (xmlns !== undefined && xmlns.value === 'http://www.w3.org/1999/xhtml') {
      return isXhtml1(text, root) ? 'xhtml1' : 'xhtml5';
    }
    return 'html5';
  }
  if (name === 'svg') return 'svg';
  return 'xml';
}

function labelsOf(triple: RdfaTriple): Record<string, string> {
  return {
    subject: triple.subject.value,
    predicate: triple.predicate,
    object: triple.object.value,
    objectKind: triple.object.kind,
    ...(triple.object.datatype === undefined ? {} : { objectDatatype: triple.object.datatype }),
    ...(triple.object.language === undefined ? {} : { objectLanguage: triple.object.language }),
  };
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'rdfa source has no content')] };
    }
    let root: XmlElement;
    try {
      root = parseXml(text);
    } catch (error) {
      return {
        chunks: [],
        refusals: [refuse('decode-failed', `rdfa: ${(error as XmlFailure).message}`)],
      };
    }
    const host = detectHost(text, root, blob.ref.uri);
    const uri = isAbsoluteIri(blob.ref.uri) ? blob.ref.uri : undefined;
    const triples = evaluateRdfa(root, host, uri);
    if (triples.length === 0) {
      return { chunks: [], refusals: [refuse('empty', 'rdfa source has no triples')] };
    }
    const cpAt = codePointIndex(text);
    const chunks: NormalisedChunk[] = triples.map((triple, index) => {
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
    return { chunks, refusals: [] };
  },
};

/** The rdfa adapter's entry, as registered in the built-in table. */
export const rdfaAdapter: AdapterEntry = { detector, decoder };
