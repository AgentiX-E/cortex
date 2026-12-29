/**
 * RuleML adapter: one `block` chunk per `act` edge and performative wrapper, and one `symbol`
 * chunk per accepted top-level formula, each anchored to the XML that stated it.
 *
 * ## What a RuleML document carries as knowledge
 *
 * A Deliberation RuleML 1.0-family document has a `RuleML` root in the namespace
 * `http://ruleml.org/spec`, performatives (`Assert`, `Retract`, `Query`, `Rulebase`, optionally
 * wrapped in `act`) and formulas (`Implies`, `Equivalent`, `And`, `Or`, `Forall`, `Exists`,
 * `Neg`, `Naf`, `Equal`, `Atom`) over terms (`Var`, `Ind`, `Data`, `Skolem`, `Expr`/`Fun`,
 * `repo`, `resl`). Each top-level formula becomes one chunk whose labels carry its kind, the
 * canonical formula tree (`RulemlFormula` in `rules/ruleml.ts`) as compact JSON, its variables
 * in first-occurrence order, and the performative context. A formula the reader refuses is a
 * named refusal and the other formulas still decode.
 *
 * ## How the format is told apart
 *
 * `.ruleml` by hint (0.97), or by content (0.96): the document is well-formed XML whose root is
 * `RuleML` in the RuleML 1.0 namespace `http://ruleml.org/spec`. A legacy 0.91 document, a SWRL
 * XML document (whose `ruleml:imp` uses the 0.91 namespace), OWL/XML, RDF/XML and generic XML
 * are not claimed.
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
import {
  readRuleml,
  looksLikeRuleml,
  type RulemlBlock,
  type RulemlRecord,
} from '../../rules/ruleml.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'ruleml';
const VERSION = '1';
const EXTENSIONS = ['.ruleml'];

const detector: FormatDetector = {
  id: 'ruleml-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.97);
    if (looksLikeRuleml(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.96);
    return mismatch(FORMAT_ID);
  },
};

function blockLabels(block: RulemlBlock): Record<string, string> {
  const labels: Record<string, string> = { rulemlElement: block.element };
  if (block.performative !== undefined) labels['rulemlPerformative'] = block.performative;
  if (block.mapClosure !== undefined) labels['rulemlMapClosure'] = block.mapClosure;
  const actIndex = block.index ?? block.actIndex;
  if (actIndex !== undefined) labels['rulemlActIndex'] = actIndex;
  return labels;
}

function formulaLabels(record: RulemlRecord): Record<string, string> {
  const labels: Record<string, string> = {
    rulemlElement: 'formula',
    rulemlIndex: String(record.ordinal),
    rulemlKind: record.formula.k,
    rulemlPerformative: record.performative,
    rulemlFormula: JSON.stringify(record.formula),
  };
  if (record.variables.length > 0) labels['rulemlVariables'] = record.variables.join(' ');
  if (record.mapClosure !== undefined) labels['rulemlMapClosure'] = record.mapClosure;
  if (record.actIndex !== undefined) labels['rulemlActIndex'] = record.actIndex;
  if (record.name !== undefined) labels['rulemlName'] = record.name;
  return labels;
}

function blockChunk(block: RulemlBlock, index: number, text: string): NormalisedChunk {
  return {
    id: block.element === 'act' ? `act-${index + 1}` : `performative-${index + 1}`,
    kind: 'block',
    span: block.span,
    text: sliceCodePoints(text, block.span.start, block.span.end),
    labels: blockLabels(block),
  };
}

function formulaChunk(record: RulemlRecord, text: string): NormalisedChunk {
  return {
    id: `formula-${record.ordinal}`,
    kind: 'symbol',
    span: record.span,
    text: sliceCodePoints(text, record.span.start, record.span.end),
    labels: formulaLabels(record),
  };
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const read = readRuleml(text);
    if (read.status === 'failure') {
      return { chunks: [], refusals: [refuse('decode-failed', `ruleml: ${read.failure}`)] };
    }
    if (read.status === 'empty') {
      return { chunks: [], refusals: [refuse('empty', 'ruleml source has no content')] };
    }
    const chunks: NormalisedChunk[] = [
      ...read.blocks.map((block, index) => blockChunk(block, index, text)),
      ...read.formulas.map((record) => formulaChunk(record, text)),
    ];
    chunks.sort((left, right) => left.span.start - right.span.start);
    const refusals: Refusal[] = read.failures.map((message) =>
      refuse('decode-failed', `ruleml: ${message}`),
    );
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'ruleml source declares no formulas'));
    }
    return { chunks, refusals };
  },
};

/** The RuleML adapter's entry, as registered in the built-in table. */
export const rulemlAdapter: AdapterEntry = { detector, decoder };
