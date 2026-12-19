#!/usr/bin/env node
/**
 * DISO-OAEI 2026 Task 1 harness: lexical global alignment, partiality-corrected scoring.
 *
 * The heavy lifting — conversion of OWL/RDF-XML into `OntologyDocument` values and the two
 * reference sets — is `tools/diso-prepare.py`, because the kernel has no XML parser. This tool
 * reads the converted JSON, proposes the kernel's lexical class and property zones, and scores
 * them with the tested arithmetic in `packages/cortex-eval/dist/ontology-diso.js`. It emits one
 * OAEI Alignment RDF per pair when `--emit-rdf` is given, so the official `scripts/score_global.py`
 * can be run on the same alignment and its counts compared with the report. `--completions` merges
 * the candidate-restricted model selections that `tools/diso-complete.mjs` wrote, only where
 * neither endpoint is already matched by the lexical zone.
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
    'usage: node tools/diso-global.mjs --input <cases.json> [--out report.json] [--emit-rdf <dir>] [--skip-individuals] [--completions <file>]',
  );
}

function parseArgs(argv) {
  const options = {
    input: null,
    out: null,
    emitRdf: null,
    skipIndividuals: false,
    completions: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--input' || arg === '--out' || arg === '--emit-rdf' || arg === '--completions') {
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

/**
 * A trailing parenthetical qualifier on a label is a disambiguator, not part of the name:
 * `Hour (unit of temporal duration)` and `Hour` denote the same individual. Stripping it adds an
 * alternate key; uniqueness on both sides still decides whether the key may be used, so a
 * qualifier that collapses two entities of the same side simply stays ambiguous.
 */
const TRAILING_QUALIFIER = /\s*\([^()]*\)\s*$/u;

function unqualified(label) {
  const stripped = label.replace(TRAILING_QUALIFIER, '').trim();
  return stripped === '' ? null : stripped;
}

function individualKeys(entry) {
  if (
    entry === null ||
    typeof entry !== 'object' ||
    typeof entry.id !== 'string' ||
    entry.id === ''
  ) {
    return [];
  }
  const primary =
    typeof entry.label === 'string' && entry.label !== '' ? entry.label : localName(entry.id);
  const keys = new Set();
  const add = (text) => {
    if (typeof text !== 'string') return;
    const key = normalizeName(text);
    if (key !== '') keys.add(key);
  };
  add(primary);
  const base = unqualified(primary);
  if (base !== null) add(base);
  if (Array.isArray(entry.aliases)) for (const alias of entry.aliases) add(alias);
  return [...keys];
}

/**
 * Pair individuals whose name key is unique on both sides and whose surviving edges are mutual.
 *
 * An individual's keys are its label (or local name when unlabelled) and the short single-line
 * `rdfs:comment` aliases the converter keeps. A key shared by two entities on either side is
 * ambiguous and never matched; after collecting candidate edges from keys unique on both sides,
 * only edges whose source has exactly one candidate and whose target has exactly one candidate
 * survive. On the DISO pairs this lets a JC3IEDM code individual (`ABW`, comment "Aruba") meet a
 * MIO `Country_..._ARUBA` individual without any model call, while refusing shared labels.
 */
function proposeIndividuals(sourceIndividuals, targetIndividuals) {
  const source = Array.isArray(sourceIndividuals) ? sourceIndividuals : [];
  const target = Array.isArray(targetIndividuals) ? targetIndividuals : [];
  const collect = (entries) => {
    const byKey = new Map();
    for (const entry of entries) {
      for (const key of individualKeys(entry)) {
        const current = byKey.get(key);
        if (current === undefined) byKey.set(key, { count: 1, id: entry.id });
        else current.count += 1;
      }
    }
    return byKey;
  };
  const sourceByKey = collect(source);
  const targetByKey = collect(target);
  const edges = [];
  for (const [key, left] of sourceByKey) {
    if (left.count !== 1) continue;
    const right = targetByKey.get(key);
    if (right === undefined || right.count !== 1) continue;
    edges.push({ source: left.id, target: right.id });
  }
  const sourceDegree = new Map();
  const targetDegree = new Map();
  for (const edge of edges) {
    sourceDegree.set(edge.source, (sourceDegree.get(edge.source) ?? 0) + 1);
    targetDegree.set(edge.target, (targetDegree.get(edge.target) ?? 0) + 1);
  }
  const seen = new Set();
  const pairs = [];
  for (const edge of edges) {
    const id = `${edge.source}\u0000${edge.target}`;
    if (seen.has(id)) continue;
    if (sourceDegree.get(edge.source) !== 1 || targetDegree.get(edge.target) !== 1) continue;
    seen.add(id);
    pairs.push(edge);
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
  let completions = null;
  if (options.completions !== null) {
    const payload = JSON.parse(readFileSync(options.completions, 'utf8'));
    if (
      payload.completions === null ||
      typeof payload.completions !== 'object' ||
      Array.isArray(payload.completions)
    ) {
      throw new Error(`${options.completions} has no completions map`);
    }
    completions = payload.completions;
  }
  let completionAdded = 0;
  let completionDropped = 0;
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
    const basePairs = canonicalPairs([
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
    let pairs = basePairs;
    if (completions !== null) {
      const extra = completions[entry.id] ?? [];
      if (!Array.isArray(extra)) {
        throw new Error(`${options.completions}: completions for ${entry.id} is not a list`);
      }
      const baseSources = new Set(basePairs.map((pair) => pair.source));
      const baseTargets = new Set(basePairs.map((pair) => pair.target));
      const seenPairs = new Set(basePairs.map((pair) => `${pair.source}\u0000${pair.target}`));
      const accepted = [];
      for (const pair of extra) {
        if (
          pair === null ||
          typeof pair !== 'object' ||
          typeof pair.source !== 'string' ||
          typeof pair.target !== 'string'
        ) {
          throw new Error(
            `${options.completions}: completion for ${entry.id} needs string source and target`,
          );
        }
        // The DISO references align same-named entities many-to-many, so completions may share an
        // endpoint with each other; only a lexical proposal or an exact repeat is refused.
        const key = `${pair.source}\u0000${pair.target}`;
        if (baseSources.has(pair.source) || baseTargets.has(pair.target) || seenPairs.has(key)) {
          completionDropped += 1;
          continue;
        }
        seenPairs.add(key);
        accepted.push({ source: pair.source, target: pair.target });
        completionAdded += 1;
      }
      pairs = canonicalPairs([...basePairs, ...accepted]);
    }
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
  console.log(
    completions === null
      ? `diso task 1: cases=${report.pairs.length} arm=lexical`
      : `diso task 1: cases=${report.pairs.length} arm=lexical+completion added=${completionAdded} dropped=${completionDropped}`,
  );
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
    const meta = {
      arm: completions === null ? 'lexical' : 'lexical+completion',
      ...(options.skipIndividuals ? { individuals: false } : {}),
      ...(completions === null
        ? {}
        : { completions: { added: completionAdded, dropped: completionDropped } }),
    };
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
