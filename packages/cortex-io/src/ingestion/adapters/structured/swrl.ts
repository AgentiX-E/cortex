/**
 * SWRL adapter: one `symbol` chunk per accepted SWRL rule, anchored to the statement that wrote
 * it.
 *
 * ## What a SWRL document carries as knowledge
 *
 * A SWRL document is a set of Horn-like rules over OWL: each rule is an implication from a body
 * conjunction of atoms to a head conjunction of atoms, over variables, individuals and literals
 * (`Class(?x)`, `property(?x, ?y)`, `sameAs`, `differentFrom`, `swrlb:add`, …). The concrete
 * syntax can be the XML Concrete Syntax (`swrlx:Ontology`), an RDF graph of `swrl:Imp` nodes in
 * RDF/XML or Turtle, or the human-readable `a1 ^ a2 -> c` form. Each accepted rule becomes one
 * chunk whose labels carry the syntax, the rule ordinal, its variables and the canonical head and
 * body atom lists as compact JSON (`SwrlAtom` in `rules/swrl.ts`), so the rule can be rebuilt
 * without re-reading the source text. A rule the reader refuses (an unsafe head variable, an
 * unsupported class description) is reported as a refusal and the other rules still decode.
 *
 * ## How the format is told apart
 *
 * `.swrl` and `.swrlx` by hint (0.97), or by content (0.96): the XML syntax has the `swrlx`
 * namespace and an `Ontology` root, the RDF syntax has the SWRL namespace and an `Imp` node, and
 * the human-readable syntax has an implication arrow and an atom written with arguments (a
 * parenthesised variable, an IRI atom call or a `swrlb:` built-in).
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  Refusal,
} from '../../spi/contracts.js';
import { sliceCodePoints, utf8Text } from '../../text/codepoints.js';
import { isAbsoluteIri } from '../../text/iri.js';
import {
  looksLikeSwrlRdf,
  readSwrl,
  startsSwrlPresentation,
  startsSwrlXml,
  type SwrlRule,
} from '../../rules/swrl.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'swrl';
const VERSION = '1';
const EXTENSIONS = ['.swrl', '.swrlx'];

const detector: FormatDetector = {
  id: 'swrl-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.97);
    const text = utf8Text(bytes);
    if (startsSwrlXml(text) || looksLikeSwrlRdf(text) || startsSwrlPresentation(text)) {
      return accept(FORMAT_ID, VERSION, 0.96);
    }
    return mismatch(FORMAT_ID);
  },
};

function ruleLabels(rule: SwrlRule, syntax: string): Record<string, string> {
  const labels: Record<string, string> = {
    swrlElement: 'rule',
    swrlIndex: String(rule.ordinal),
    swrlSyntax: syntax,
    swrlHead: JSON.stringify(rule.head),
    swrlBody: JSON.stringify(rule.body),
  };
  if (rule.variables.length > 0) labels['swrlVariables'] = rule.variables.join(' ');
  if (rule.name !== undefined) labels['swrlName'] = rule.name;
  return labels;
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const base = isAbsoluteIri(blob.ref.uri) ? blob.ref.uri : undefined;
    const read = readSwrl(text, base);
    if (read.failure !== undefined) {
      return { chunks: [], refusals: [refuse('decode-failed', `swrl: ${read.failure}`)] };
    }
    if (read.syntax === undefined) {
      return { chunks: [], refusals: [refuse('empty', 'swrl source has no content')] };
    }
    const syntax = read.syntax;
    const chunks: NormalisedChunk[] = read.rules.map((rule) => ({
      id: `rule-${rule.ordinal}`,
      kind: 'symbol',
      span: rule.span,
      text: sliceCodePoints(text, rule.span.start, rule.span.end),
      labels: ruleLabels(rule, syntax),
    }));
    const refusals: Refusal[] = read.failures.map((message) =>
      refuse('decode-failed', `swrl: ${message}`),
    );
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'swrl source declares no rules'));
    }
    return { chunks, refusals };
  },
};

/** The SWRL adapter's entry, as registered in the built-in table. */
export const swrlAdapter: AdapterEntry = { detector, decoder };
