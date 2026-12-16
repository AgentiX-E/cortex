#!/usr/bin/env node
/**
 * Admit LLMs4OL model proposals through the product learning gate, and compare the model arm with
 * the zero-token lexical arm on the same corpus.
 *
 * The scorer in `cortex-eval` measures the official graph-similarity numbers. This tool closes the
 * evaluation-to-product seam: it drives `createLearningGate` from `cortex-memory` over the same case
 * passages, turns the prediction triples into term claims whose spans are located in the passage
 * (or counts them unlocatable rather than inventing a span), and lets the gate's own span re-read
 * decide what enters the graph. A term enters only when `normalise(slice(text, span))` equals its
 * key, so the report's `fabricated` count is the gate's literal zero rather than a claim. The cue
 * arm runs the same gate and the same rules on the same passage with no model, which is the floor
 * the model must beat.
 *
 * It reads the bench report's `predictions` map, so the run is offline and costs no tokens. The
 * report is a value: no file is required to be present on the network and no model is called.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);

function usage() {
  console.error(
    'usage: node tools/llms4ol-gate.mjs --task a|b --input <dataset.json> --report <bench-report.json> [--limit 0] [--label public-test] [--out gate-report.json]',
  );
}

function parseArgs(argv) {
  const options = {
    task: null,
    input: null,
    report: null,
    limit: 0,
    label: 'public-test',
    out: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    }
    if (!arg.startsWith('--')) throw new Error(`unknown argument ${arg}`);
    const name = arg.slice(2);
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${arg} needs a value`);
    index += 1;
    if (name === 'task') {
      const lowered = value.toLowerCase();
      if (lowered !== 'a' && lowered !== 'b') throw new Error('--task must be a or b');
      options.task = lowered.toUpperCase();
    } else if (name === 'input') options.input = value;
    else if (name === 'report') options.report = value;
    else if (name === 'label') options.label = value;
    else if (name === 'out') options.out = value;
    else if (name === 'limit') {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error('--limit must be a non-negative integer');
      }
      options.limit = parsed;
    } else throw new Error(`unknown argument ${arg}`);
  }
  if (options.task === null) throw new Error('--task is required');
  if (options.input === null) throw new Error('--input is required');
  if (options.report === null) throw new Error('--report is required');
  return options;
}

function normalise(value) {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase();
}

function codePointCount(text) {
  return Array.from(text).length;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** Locate the first occurrence of a normalised term in the passage, in code-point offsets. */
function locateSpan(text, key, docId) {
  const pattern = key.split(' ').map(escapeRegExp).join('\\s+');
  const match = new RegExp(pattern, 'iu').exec(text);
  if (match === null) return null;
  return {
    docId,
    start: codePointCount(text.slice(0, match.index)),
    end: codePointCount(text.slice(0, match.index)) + codePointCount(match[0]),
  };
}

function triplesOf(value, field, id) {
  if (!Array.isArray(value)) throw new Error(`case ${id}: ${field} is not a list`);
  for (const entry of value) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 3 ||
      !entry.every((part) => typeof part === 'string' && part.trim() !== '')
    ) {
      throw new Error(`case ${id}: ${field} holds a malformed triple ${JSON.stringify(entry)}`);
    }
  }
  return value.map((triple) => triple.map(normalise));
}

function stringsOf(value, field, id) {
  if (
    !Array.isArray(value) ||
    !value.every((part) => typeof part === 'string' && part.trim() !== '')
  ) {
    throw new Error(`case ${id}: ${field} is not a list of non-empty strings`);
  }
  return value;
}

const STOPWORDS = [
  'the',
  'a',
  'an',
  'of',
  'in',
  'on',
  'and',
  'or',
  'is',
  'are',
  'as',
  'to',
  'by',
  'with',
  'for',
  'from',
  'that',
  'this',
  'which',
  'their',
  'its',
  'be',
  'been',
  'has',
  'have',
  'into',
  'within',
  'such',
  'these',
  'those',
  'it',
  'at',
  'not',
  'but',
  'also',
  'than',
  'where',
  'when',
];

// The declared relation vocabulary and the surface cues the gate may match between two mentions.
// A model's terms can still be admitted without an edge; an edge appears only where the passage's
// own words between two admitted mentions equal one of these cues.
const RULES = [
  {
    id: 'llms4ol-is-a',
    kind: 'subsumption',
    relation: 'is-a',
    cues: [
      'is a',
      'is an',
      'is a kind of',
      'is a type of',
      'is a class of',
      'classified as',
      'categorized as',
      'recognized as',
      'defined as',
      'grouped as',
      'derivative of',
      'kind of',
      'as a class of',
      'a class of',
      'extends',
      'subclass of',
    ],
  },
  {
    id: 'llms4ol-instance-of',
    kind: 'relation',
    relation: 'instance-of',
    cues: ['is an instance of', 'instance of', 'is an example of', 'example of', 'is a member of'],
  },
  {
    id: 'llms4ol-disjoint-with',
    kind: 'relation',
    relation: 'disjoint-with',
    cues: ['disjoint with', 'disjoint from'],
  },
  {
    id: 'llms4ol-equivalent-class',
    kind: 'relation',
    relation: 'equivalent-class',
    cues: ['equivalent to', 'equivalent class', 'same as'],
  },
  {
    id: 'llms4ol-part-of',
    kind: 'relation',
    relation: 'part-of',
    cues: ['part of', 'component of'],
  },
  {
    id: 'llms4ol-is-defined-by',
    kind: 'relation',
    relation: 'is-defined-by',
    cues: ['defined by'],
  },
];

function tripleRows(triples) {
  return new Set(triples.map((triple) => triple.join('\u0000')));
}

function edgeRows(report, excluded) {
  const rows = new Set();
  for (const edge of [...report.subsumption, ...report.relations]) {
    const row = `${edge.from}\u0000${edge.relation}\u0000${edge.to}`;
    if (!excluded.has(row)) rows.add(row);
  }
  return rows;
}

function f1Of(predicted, gold) {
  let hit = 0;
  for (const row of predicted) if (gold.has(row)) hit += 1;
  return f1FromCounts(hit, predicted.size, gold.size);
}

function f1FromCounts(hit, predicted, reference) {
  const precision = predicted === 0 ? 0 : hit / predicted;
  const recall = reference === 0 ? 0 : hit / reference;
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { predicted, reference, tp: hit, precision, recall, f1 };
}

function heldReasonsOf(report, into) {
  for (const held of report.held) into[held.reason] = (into[held.reason] ?? 0) + 1;
}

function heldEdgeReasonsOf(report, into) {
  for (const held of report.heldEdges) into[held.reason] = (into[held.reason] ?? 0) + 1;
}

function edgeOriginCounts(report) {
  const counts = { cue: 0, proposal: 0 };
  for (const edge of [...report.subsumption, ...report.relations]) {
    if (edge.origin === 'proposal') counts.proposal += 1;
    else counts.cue += 1;
  }
  return counts;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const rawText = readFileSync(options.input, 'utf8');
  const records = JSON.parse(rawText);
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`${options.input} is not a non-empty JSON array`);
  }
  const reportText = readFileSync(options.report, 'utf8');
  const sourceReport = JSON.parse(reportText);
  if (
    typeof sourceReport !== 'object' ||
    sourceReport === null ||
    typeof sourceReport.predictions !== 'object' ||
    sourceReport.predictions === null ||
    Array.isArray(sourceReport.predictions)
  ) {
    throw new Error(`${options.report}: expected a bench report with a predictions map`);
  }
  const predictions = sourceReport.predictions;
  const sorted = [...records].sort((left, right) =>
    String(left.id).localeCompare(String(right.id)),
  );
  const selected = options.limit === 0 ? sorted : sorted.slice(0, options.limit);

  const memoryPath = pathToFileURL(
    join(REPO, 'packages', 'cortex-memory', 'dist', 'index.js'),
  ).href;
  const { createLearningGate } = await importCortexMemory(memoryPath);

  const totals = {
    cases: selected.length,
    missingPredictions: 0,
    model: {
      proposedTerms: 0,
      locatedTerms: 0,
      unlocatableTerms: 0,
      admittedTerms: 0,
      heldTerms: 0,
      goldTerms: 0,
      goldTermsAdmitted: 0,
      predictedTriples: 0,
      groundedTriples: 0,
      predictedEdges: 0,
      referenceEdges: 0,
      edgeTruePositives: 0,
      proposalEdges: 0,
      heldEdges: 0,
      fabricated: 0,
      heldReasons: {},
      heldEdgeReasons: {},
    },
    cue: {
      admittedTerms: 0,
      heldTerms: 0,
      goldTerms: 0,
      goldTermsAdmitted: 0,
      predictedEdges: 0,
      referenceEdges: 0,
      edgeTruePositives: 0,
      fabricated: 0,
    },
    macro: {
      model: { termRecall: 0, termPrecision: 0, edgeF1: 0, groundedTripleRate: 0 },
      cue: { termRecall: 0, termPrecision: 0, edgeF1: 0 },
    },
  };
  const perCase = [];

  for (const raw of selected) {
    if (typeof raw !== 'object' || raw === null) throw new Error('dataset entry is not an object');
    const id = raw.id;
    if (typeof id !== 'string' || id === '') throw new Error('dataset entry has no string id');
    const context = raw.context;
    if (typeof context !== 'string' || context.trim() === '') {
      throw new Error(`case ${id}: context is not a non-empty string`);
    }
    const declaredTypes = stringsOf(raw.types, 'types', id);
    const gold =
      options.task === 'A'
        ? triplesOf(raw['primitive-ontology-triples'], 'primitive-ontology-triples', id)
        : triplesOf(
            raw['extended-primitive-ontology-triples'],
            'extended-primitive-ontology-triples',
            id,
          );
    const initial =
      options.task === 'A'
        ? []
        : triplesOf(
            raw['initial-primitive-ontology-triples'],
            'initial-primitive-ontology-triples',
            id,
          );
    const goldTerms = new Set([...gold, ...initial].flatMap((triple) => [triple[0], triple[2]]));
    const goldEdges = tripleRows(gold);
    const initialEdges = tripleRows(initial);
    const rawPredicted = predictions[id];
    if (rawPredicted === undefined) totals.missingPredictions += 1;
    const predicted = Array.isArray(rawPredicted)
      ? rawPredicted.map((triple) => {
          if (
            !Array.isArray(triple) ||
            triple.length !== 3 ||
            !triple.every((part) => typeof part === 'string')
          ) {
            throw new Error(`case ${id}: malformed predicted triple`);
          }
          return triple.map(normalise);
        })
      : [];
    if (rawPredicted !== undefined && !Array.isArray(rawPredicted)) {
      throw new Error(`case ${id}: predictions entry is not a list of triples`);
    }

    const typeIds = new Map();
    for (const type of declaredTypes) {
      const trimmed = type.trim();
      typeIds.set(normalise(trimmed), trimmed);
    }
    const fallbackType = typeIds.has('ontology-term')
      ? typeIds.get('ontology-term')
      : 'ontology-term';
    const typeInput = [...typeIds.values()].map((type) => ({
      id: type,
      label: type,
      cues: [{ kind: 'equals', text: type }],
    }));
    if (!typeIds.has('ontology-term')) {
      typeInput.push({ id: 'ontology-term', label: 'Ontology term', cues: [] });
    }
    const opened = createLearningGate({
      documents: [{ id, text: context }],
      types: typeInput,
      rules: RULES,
      stopwords: STOPWORDS,
      minCount: 1,
      maxWords: 4,
      minCohesion: 0,
    });
    if (!opened.ok) throw new Error(`case ${id}: gate refused at ${opened.stage}`);
    const gate = opened.gate;

    const cue = gate.cue();
    if (!cue.ok) throw new Error(`case ${id}: cue arm refused: ${cue.detail}`);
    const cueTerms = new Set(cue.report.terms.map((one) => one.key));
    const cueEdges = edgeRows(cue.report, initialEdges);
    const cueTermHit = [...cueTerms].filter((key) => goldTerms.has(key)).length;
    const cueEdge = f1Of(cueEdges, goldEdges);
    totals.cue.admittedTerms += cueTerms.size;
    totals.cue.heldTerms += cue.report.held.length;
    totals.cue.goldTerms += goldTerms.size;
    totals.cue.goldTermsAdmitted += cueTermHit;
    totals.cue.predictedEdges += cueEdge.predicted;
    totals.cue.referenceEdges += cueEdge.reference;
    totals.cue.edgeTruePositives += cueEdge.tp;
    totals.cue.fabricated += cue.report.fabricated;

    const typeOf = new Map();
    for (const [subject, relation, object] of predicted) {
      if (relation === 'instance-of' && typeIds.has(object) && !typeOf.has(subject)) {
        typeOf.set(subject, typeIds.get(object));
      }
    }
    const entities = [...new Set(predicted.flatMap((triple) => [triple[0], triple[2]]))].sort();
    const claims = [];
    let unlocatable = 0;
    const unlocatableSamples = [];
    for (const key of entities) {
      const span = locateSpan(context, key, id);
      if (span === null) {
        unlocatable += 1;
        if (unlocatableSamples.length < 5) unlocatableSamples.push(key);
        continue;
      }
      let type = typeOf.get(key);
      if (type === undefined) type = typeIds.get(key) ?? fallbackType;
      claims.push({ key, form: key, type, span });
    }
    const admittedReading = gate.admit({
      terms: claims,
      edges: predicted.map(([from, relation, to]) => ({ from, relation, to })),
    });
    if (!admittedReading.ok)
      throw new Error(`case ${id}: admission refused: ${admittedReading.detail}`);
    const modelReport = admittedReading.report;
    const modelTerms = new Set(modelReport.terms.map((one) => one.key));
    const modelEdges = edgeRows(modelReport, initialEdges);
    const modelTermHit = [...modelTerms].filter((key) => goldTerms.has(key)).length;
    const modelEdge = f1Of(modelEdges, goldEdges);
    const groundedTriples = predicted.filter(
      (triple) => modelTerms.has(triple[0]) && modelTerms.has(triple[2]),
    ).length;

    totals.model.proposedTerms += entities.length;
    totals.model.locatedTerms += claims.length;
    totals.model.unlocatableTerms += unlocatable;
    totals.model.admittedTerms += modelTerms.size;
    totals.model.heldTerms += modelReport.held.length;
    totals.model.goldTerms += goldTerms.size;
    totals.model.goldTermsAdmitted += modelTermHit;
    totals.model.predictedTriples += predicted.length;
    totals.model.groundedTriples += groundedTriples;
    totals.model.predictedEdges += modelEdge.predicted;
    totals.model.referenceEdges += modelEdge.reference;
    totals.model.edgeTruePositives += modelEdge.tp;
    const origins = edgeOriginCounts(modelReport);
    totals.model.proposalEdges += origins.proposal;
    totals.model.heldEdges += modelReport.heldEdges.length;
    totals.model.fabricated += modelReport.fabricated;
    heldReasonsOf(modelReport, totals.model.heldReasons);
    heldEdgeReasonsOf(modelReport, totals.model.heldEdgeReasons);

    const termRecall = (hit, size) => (size === 0 ? 0 : hit / size);
    const termPrecision = (hit, admitted) => (admitted === 0 ? 0 : hit / admitted);
    const caseArc = {
      id,
      goldTerms: goldTerms.size,
      goldEdges: goldEdges.size,
      predictions: predicted.length,
      model: {
        proposedTerms: entities.length,
        locatedTerms: claims.length,
        unlocatableTerms: unlocatable,
        unlocatableSamples,
        admittedTerms: modelTerms.size,
        heldTerms: modelReport.held.length,
        termRecall: termRecall(modelTermHit, goldTerms.size),
        termPrecision: termPrecision(modelTermHit, modelTerms.size),
        groundedTriples,
        groundedTripleRate: predicted.length === 0 ? 0 : groundedTriples / predicted.length,
        edgeF1: modelEdge.f1,
        edges: { ...modelEdge },
        proposalEdges: origins.proposal,
        heldEdges: modelReport.heldEdges.length,
        fabricated: modelReport.fabricated,
        fingerprint: modelReport.fingerprint,
      },
      cue: {
        admittedTerms: cueTerms.size,
        heldTerms: cue.report.held.length,
        termRecall: termRecall(cueTermHit, goldTerms.size),
        termPrecision: termPrecision(cueTermHit, cueTerms.size),
        edgeF1: cueEdge.f1,
        edges: { ...cueEdge },
        fabricated: cue.report.fabricated,
      },
    };
    perCase.push(caseArc);
    totals.macro.model.termRecall += caseArc.model.termRecall;
    totals.macro.model.termPrecision += caseArc.model.termPrecision;
    totals.macro.model.edgeF1 += caseArc.model.edgeF1;
    totals.macro.model.groundedTripleRate += caseArc.model.groundedTripleRate;
    totals.macro.cue.termRecall += caseArc.cue.termRecall;
    totals.macro.cue.termPrecision += caseArc.cue.termPrecision;
    totals.macro.cue.edgeF1 += caseArc.cue.edgeF1;
  }

  const cases = perCase.length;
  if (cases > 0) {
    for (const arm of ['model', 'cue']) {
      for (const key of Object.keys(totals.macro[arm])) {
        totals.macro[arm][key] /= cases;
      }
    }
  }
  const summary = {
    modelTermRecall: f1FromCounts(
      totals.model.goldTermsAdmitted,
      totals.model.goldTerms,
      totals.model.goldTerms,
    ).recall,
    modelTermPrecision: f1FromCounts(
      totals.model.goldTermsAdmitted,
      totals.model.admittedTerms,
      totals.model.goldTerms,
    ).precision,
    cueTermRecall: f1FromCounts(
      totals.cue.goldTermsAdmitted,
      totals.cue.goldTerms,
      totals.cue.goldTerms,
    ).recall,
    cueTermPrecision: f1FromCounts(
      totals.cue.goldTermsAdmitted,
      totals.cue.admittedTerms,
      totals.cue.goldTerms,
    ).precision,
    modelGroundedTripleRate: f1FromCounts(
      totals.model.groundedTriples,
      totals.model.predictedTriples,
      totals.model.predictedTriples,
    ).recall,
    modelEdge: f1FromCounts(
      totals.model.edgeTruePositives,
      totals.model.predictedEdges,
      totals.model.referenceEdges,
    ),
    cueEdge: f1FromCounts(
      totals.cue.edgeTruePositives,
      totals.cue.predictedEdges,
      totals.cue.referenceEdges,
    ),
  };
  const meta = {
    tool: 'tools/llms4ol-gate.mjs',
    task: options.task,
    label: options.label,
    dataset: basename(options.input),
    datasetSha256: createHash('sha256').update(rawText).digest('hex'),
    report: basename(options.report),
    reportSha256: createHash('sha256').update(reportText).digest('hex'),
    source:
      typeof sourceReport.meta === 'object' && sourceReport.meta !== null
        ? {
            arm: sourceReport.meta.arm ?? null,
            model: sourceReport.meta.model ?? null,
            family: sourceReport.meta.family ?? null,
            label: sourceReport.meta.label ?? null,
          }
        : null,
    casesRequested: sorted.length,
    casesSelected: cases,
    rules: RULES.map((rule) => rule.id),
    termDefinition: 'all triple endpoints of the case ontology (initial + extended for Task B)',
    edgeDefinition:
      'Task A primitive triples; Task B extended triples with initial triples excluded from the predicted edge set',
    productPath:
      'cortex-memory createLearningGate: term claims span-checked and relation claims grounded on the window between two admitted mentions (edges tagged origin: proposal), fabricated: 0',
  };

  console.log(
    `llms4ol gate: task=${meta.task} dataset=${meta.dataset} cases=${cases} modelAdmitted=${totals.model.admittedTerms}/${totals.model.proposedTerms} (located=${totals.model.locatedTerms} unlocatable=${totals.model.unlocatableTerms}) cueAdmitted=${totals.cue.admittedTerms}`,
  );
  console.log(
    `model arm: termRecall=${totals.macro.model.termRecall.toFixed(4)} termPrecision=${totals.macro.model.termPrecision.toFixed(4)} groundedTripleRate=${totals.macro.model.groundedTripleRate.toFixed(4)} edgeF1=${totals.macro.model.edgeF1.toFixed(4)} proposalEdges=${totals.model.proposalEdges} heldEdges=${totals.model.heldEdges} fabricated=${totals.model.fabricated}`,
  );
  console.log(
    `cue arm:   termRecall=${totals.macro.cue.termRecall.toFixed(4)} termPrecision=${totals.macro.cue.termPrecision.toFixed(4)} edgeF1=${totals.macro.cue.edgeF1.toFixed(4)} fabricated=${totals.cue.fabricated}`,
  );
  if (options.out !== null) {
    writeFileSync(
      options.out,
      `${JSON.stringify({ meta, summary, totals, cases: perCase }, null, 2)}\n`,
      'utf8',
    );
    console.log(`wrote ${options.out}`);
  }
}

async function importCortexMemory(path) {
  return import(path).catch((error) => {
    throw new Error(`cannot load cortex-memory build; run \`pnpm build\` first: ${error.message}`);
  });
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
