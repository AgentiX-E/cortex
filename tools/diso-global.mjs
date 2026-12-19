#!/usr/bin/env node
/**
 * DISO-OAEI 2026 Task 1 harness: lexical global alignment, partiality-corrected scoring.
 *
 * The heavy lifting — conversion of OWL/RDF-XML into `OntologyDocument` values and the two
 * reference sets — is `tools/diso-prepare.py`, because the kernel has no XML parser. This tool
 * reads the converted JSON, proposes the kernel's lexical class and property zones, and scores
 * them with the tested arithmetic in `packages/cortex-eval/dist/ontology-diso.js`. It emits one
 * OAEI Alignment RDF per pair when `--emit-rdf` is given, so the official `scripts/score_global.py`
 * can be run on the same alignment and its counts compared with the report.
 *
 * ## One arm
 *
 * There is no model call here: the lexical proposer is deterministic (0 LLM calls, 0 CNY). The
 * lexical zone is the one the kernel already publishes for the Conference track; the emitters
 * carry no identity in the prediction, because the official scorer compares IRIs.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);

function usage() {
  console.error(
    'usage: node tools/diso-global.mjs --input <cases.json> [--out report.json] [--emit-rdf <dir>] [--skip-individuals]',
  );
}

function parseArgs(argv) {
  const options = { input: null, out: null, emitRdf: null, skipIndividuals: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--input' || arg === '--out' || arg === '--emit-rdf') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
      index += 1;
      const key = arg === '--emit-rdf' ? 'emitRdf' : arg.slice(2);
      options[key] = value;
    } else if (arg === '--skip-individuals') {
      options.skipIndividuals = true;
    } else if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  if (options.input === null) throw new Error('--input is required');
  return options;
}

async function loadModule(path, label) {
  try {
    return await import(pathToFileURL(path).href);
  } catch (error) {
    throw new Error(`cannot load ${label} at ${path}; run \`pnpm build\` first: ${error.message}`);
  }
}

function format(value) {
  return Number(value).toFixed(4);
}

function escapeAttribute(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function normalizeName(text) {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function localName(iri) {
  return iri.slice(Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/')) + 1);
}

function individualKey(entry) {
  if (
    entry === null ||
    typeof entry !== 'object' ||
    typeof entry.id !== 'string' ||
    entry.id === ''
  ) {
    return null;
  }
  const raw =
    typeof entry.label === 'string' && entry.label !== '' ? entry.label : localName(entry.id);
  const key = normalizeName(raw);
  return key === '' ? null : key;
}

/**
 * Pair individuals whose display key (label, or local name when the label is absent) is unique on
 * both sides. One-to-one uniqueness is what keeps the zone honest: on the DISO pairs a shared
 * label such as "shared" is ambiguous and is refused rather than guessed, and the returned zone
 * only contains pairs that survive that rule.
 */
function proposeIndividuals(sourceIndividuals, targetIndividuals) {
  const source = Array.isArray(sourceIndividuals) ? sourceIndividuals : [];
  const target = Array.isArray(targetIndividuals) ? targetIndividuals : [];
  const sourceByKey = new Map();
  const targetByKey = new Map();
  const bump = (map, key, id) => {
    const current = map.get(key);
    if (current === undefined) map.set(key, { count: 1, id });
    else current.count += 1;
  };
  for (const entry of source) {
    const key = individualKey(entry);
    if (key !== null) bump(sourceByKey, key, entry.id);
  }
  for (const entry of target) {
    const key = individualKey(entry);
    if (key !== null) bump(targetByKey, key, entry.id);
  }
  const pairs = [];
  for (const [key, left] of sourceByKey) {
    if (left.count !== 1) continue;
    const right = targetByKey.get(key);
    if (right === undefined || right.count !== 1) continue;
    pairs.push({ source: left.id, target: right.id });
  }
  return pairs;
}

function canonicalPairs(pairs) {
  const seen = new Map();
  for (const pair of pairs) seen.set(`${pair.source}\u0000${pair.target}`, pair);
  return [...seen.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, pair]) => ({ source: pair.source, target: pair.target }));
}

function alignmentRdf(entry, source, target, pairs) {
  const cells = pairs
    .map(
      (pair) =>
        '      <Cell>\n' +
        `        <entity1 rdf:resource="${escapeAttribute(pair.source)}"/>\n` +
        `        <entity2 rdf:resource="${escapeAttribute(pair.target)}"/>\n` +
        '        <relation>=</relation>\n' +
        '      </Cell>\n',
    )
    .join('');
  return (
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<rdf:RDF xmlns="http://knowledgeweb.semanticweb.org/heterogeneity/alignment"\n' +
    '         xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n' +
    '  <Alignment>\n' +
    '    <xml>yes</xml>\n' +
    '    <level>0</level>\n' +
    '    <type>11</type>\n' +
    `    <onto1>${escapeAttribute(source.document.id)}</onto1>\n` +
    `    <onto2>${escapeAttribute(target.document.id)}</onto2>\n` +
    `    <map id="${escapeAttribute(entry.id)}">\n` +
    cells +
    '    </map>\n' +
    '  </Alignment>\n' +
    '</rdf:RDF>\n'
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const scorer = await loadModule(
    join(REPO, 'packages', 'cortex-eval', 'dist', 'ontology-diso.js'),
    'cortex-eval DISO scorer',
  );
  const core = await loadModule(
    join(REPO, 'packages', 'cortex-core', 'dist', 'ontology', 'index.js'),
    'cortex-core ontology entry',
  );
  const dataset = JSON.parse(readFileSync(options.input, 'utf8'));
  if (!Array.isArray(dataset.cases) || dataset.cases.length === 0) {
    throw new Error(`${options.input} has no cases`);
  }
  if (dataset.ontologies === null || typeof dataset.ontologies !== 'object') {
    throw new Error(`${options.input} has no ontologies`);
  }

  const cases = [...dataset.cases].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
  const predictions = {};
  if (options.emitRdf !== null) mkdirSync(options.emitRdf, { recursive: true });
  for (const entry of cases) {
    const source = dataset.ontologies[entry.source];
    const target = dataset.ontologies[entry.target];
    if (source === undefined || target === undefined) {
      throw new Error(
        `pair ${entry.id} names an ontology missing from the fixture (${entry.source}, ${entry.target})`,
      );
    }
    const classProposal = core.proposeAlignments(source.document, target.document);
    if (!classProposal.ok) {
      throw new Error(`pair ${entry.id}: class proposal refused (${classProposal.reason})`);
    }
    const propertyProposal = core.proposePropertyAlignments(
      source.document,
      target.document,
      classProposal.zone,
    );
    if (!propertyProposal.ok) {
      throw new Error(`pair ${entry.id}: property proposal refused (${propertyProposal.reason})`);
    }
    const individualProposal = options.skipIndividuals
      ? []
      : proposeIndividuals(source.individuals, target.individuals);
    const pairs = canonicalPairs([
      ...classProposal.zone.candidates.map(({ source: left, target: right }) => ({
        source: left,
        target: right,
      })),
      ...propertyProposal.zone.candidates.map(({ source: left, target: right }) => ({
        source: left,
        target: right,
      })),
      ...individualProposal,
    ]);
    predictions[entry.id] = pairs;
    if (options.emitRdf !== null) {
      writeFileSync(
        join(options.emitRdf, `${entry.id}.rdf`),
        alignmentRdf(entry, source, target, pairs),
        'utf8',
      );
    }
  }

  const report = scorer.scoreDisoDataset(dataset, predictions);
  console.log(`diso task 1: cases=${report.pairs.length} arm=lexical`);
  for (const pair of report.pairs) {
    console.log(
      `  ${pair.id}: rplus(P=${format(pair.rplus.precision)} R=${format(pair.rplus.recall)} F1=${format(pair.rplus.f1)} tp=${pair.rplus.tp}/${pair.rplus.judgeable}/${pair.rplus.reference}) rapprox(P=${format(pair.rapprox.precision)} R=${format(pair.rapprox.recall)} F1=${format(pair.rapprox.f1)} tp=${pair.rapprox.tp}/${pair.rapprox.judgeable}/${pair.rapprox.reference}) predicted=${pair.rplus.predicted}`,
    );
  }
  for (const [label, aggregate] of [
    ['rplus', report.rplus],
    ['rapprox', report.rapprox],
  ]) {
    console.log(
      `${label}: micro P=${format(aggregate.micro.precision)} R=${format(aggregate.micro.recall)} F1=${format(aggregate.micro.f1)} (tp=${aggregate.micro.tp} judgeable=${aggregate.micro.judgeable} ref=${aggregate.micro.reference} predicted=${aggregate.micro.predicted}) macro P=${format(aggregate.macro.precision)} R=${format(aggregate.macro.recall)} F1=${format(aggregate.macro.f1)}`,
    );
  }
  if (options.out !== null) {
    const meta = options.skipIndividuals
      ? { arm: 'lexical', individuals: false }
      : { arm: 'lexical' };
    writeFileSync(
      options.out,
      `${JSON.stringify({ tool: 'tools/diso-global.mjs', meta, report }, null, 2)}\n`,
      'utf8',
    );
    console.log(`wrote ${options.out}`);
  }
  if (options.emitRdf !== null) {
    console.log(`wrote ${report.pairs.length} alignment RDF(s) to ${options.emitRdf}`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
