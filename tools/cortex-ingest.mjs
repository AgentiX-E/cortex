#!/usr/bin/env node
/**
 * The ingestion CLI: ingest one local source and print the anchored bundle summary as JSON.
 *
 * ## Why this is a tool rather than a package binary
 *
 * The package's own contract keeps file system access out of `src/`: `IngestionPorts.readSource` is
 * the single read boundary a host supplies. A binary shipped from the package would have to import
 * `node:fs` inside the package tree, which is the boundary the entry guard exists to keep. The
 * tool is the host: it reads the file, hands the bytes to `ingest`, and prints what came back.
 *
 * ## Usage
 *
 *     node tools/cortex-ingest.mjs <uri> [--tenant T] [--workspace W] [--format hint]
 *                                   [--ontology document.json] [--fold quads.json [--policy P]]
 *                                   [--learn config.json [--ground ids.json]]
 *                                   [--unit unit.json] [--closure quads.json [--on-truncated P]]
 *                                   [--diff from.json to.json]
 *                                   [--shapes data.json shapes.json [--on-unread-shapes P]]
 *                                   [--query query.json]
 *
 * - `--ontology` compiles a declared `OntologyDocument` (gate 1) and reports the shape count and
 *   fingerprint. `--fold` folds a JSON list of graph quads under `--policy` (`default-graph` or
 *   `refuse`, default `default-graph`) and reports the provenance or the named refusal.
 * - `--learn` runs the bundle through the ontology learning chain: the JSON file carries the caller
 *   declarations (`candidates`, `types`, `rules`, and optionally a `proposal`) and nothing is
 *   defaulted by this tool, so the printed report can be re-derived from the file it names.
 * - `--ground` runs the grounding chain over the learned terms: the JSON file declares the closed
 *   identifier set, and the surfaces are the admitted terms' own spellings. It needs `--learn`,
 *   because a mention is only evidence once a term has been admitted.
 * - `--unit` runs gate 2 over a declared knowledge unit (`frame`, `facts`, `edges`, optional
 *   `context`, and a required `policy` of `strict` or `record`) and prints the whole-unit reading or
 *   every fact and edge finding. The policy is refused unless it is one of the two names: the
 *   kernel reads any other value as the migration reading, and a typo must not fail open.
 * - `--closure` runs gate 3 over a declared list of RDF quads (`{s, p, o}` term objects) and prints
 *   the seed and closure fingerprints, the derived count, the fixpoint flag and the datatype-pair
 *   census; `--on-truncated` (`report` or `refuse`, default `report`) chooses whether a truncated
 *   datatype pair rule is reported or refused. `--diff <from.json> <to.json>` diffs two declared
 *   ontology documents and prints both compiled fingerprints and the ordered change list.
 * - `--shapes` runs gate 4 over two quad lists (data, shapes): it prints `conforms`, the result
 *   count, the focus census and the unread predicates. `--on-unread-shapes` (`report` or `refuse`,
 *   default `report`) chooses whether a shapes graph with predicates this build does not interpret
 *   is reported or refused. `--query` runs gate 5 over a declaration carrying `catalog`, `vocabulary`,
 *   `metrics`, `policy`, `actor`, `question` and optionally `operation`, and prints the tier choice,
 *   the operation decision and the answer plan.
 *
 * Every declaration file is read here, at the host, because the package keeps file access out of
 * `src/`. Exit status is 0 when the requested work produced its summary — a gate reading that
 * refused is still its summary — and 1 when the bundle, the learning chain or the grounding chain
 * refused, or a declaration file could not be read; usage errors (a missing uri, `--ground` without
 * `--learn`, an unknown `--policy`, `--on-truncated` or `--on-unread-shapes`, `--diff` or `--shapes`
 * without both paths) exit 2.
 */

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  admitDeclaredOperation,
  assembleAnswerPlan,
  assembleConsistency,
  assembleGrounding,
  assembleLearning,
  assembleShapeCheck,
  chooseDeclaredTier,
  compileDeclaredMetric,
  compileDeclaredOntology,
  diffDeclaredDocuments,
  foldDeclaredQuads,
  ingest,
  materializeDeclaredClosure,
  termMentions,
} from '../packages/cortex-ingestion/dist/index.js';
import { compileModel, declareCatalog } from '../packages/cortex-core/dist/ontology/index.js';

const POLICIES = ['default-graph', 'refuse'];
const TRUNCATIONS = ['report', 'refuse'];
const UNIT_POLICIES = ['strict', 'record'];
const UNREAD_SHAPES = ['report', 'refuse'];
const QUERY_OPERATIONS = ['aggregate', 'export', 'read'];

const USAGE =
  'usage: node tools/cortex-ingest.mjs <uri> [--tenant T] [--workspace W] [--format hint] ' +
  '[--ontology document.json] [--fold quads.json [--policy default-graph|refuse]] ' +
  '[--learn config.json [--ground ids.json]] [--unit unit.json] ' +
  '[--closure quads.json [--on-truncated report|refuse]] [--diff from.json to.json] ' +
  '[--shapes data.json shapes.json [--on-unread-shapes report|refuse]] [--query query.json]';

function parseArgs(argv) {
  const positional = [];
  const options = {
    tenant: 'default',
    workspace: 'default',
    format: undefined,
    ontology: undefined,
    fold: undefined,
    policy: undefined,
    learn: undefined,
    ground: undefined,
    unit: undefined,
    closure: undefined,
    onTruncated: undefined,
    diff: undefined,
    shapes: undefined,
    onUnreadShapes: undefined,
    query: undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--tenant') options.tenant = argv[++index];
    else if (arg === '--workspace') options.workspace = argv[++index];
    else if (arg === '--format') options.format = argv[++index];
    else if (arg === '--ontology') options.ontology = argv[++index];
    else if (arg === '--fold') options.fold = argv[++index];
    else if (arg === '--policy') options.policy = argv[++index];
    else if (arg === '--learn') options.learn = argv[++index];
    else if (arg === '--ground') options.ground = argv[++index];
    else if (arg === '--unit') options.unit = argv[++index];
    else if (arg === '--closure') options.closure = argv[++index];
    else if (arg === '--on-truncated') options.onTruncated = argv[++index];
    else if (arg === '--diff') {
      const from = argv[++index];
      const to = argv[++index];
      options.diff = { from, to };
    } else if (arg === '--shapes') {
      const data = argv[++index];
      const shapes = argv[++index];
      options.shapes = { data, shapes };
    } else if (arg === '--on-unread-shapes') options.onUnreadShapes = argv[++index];
    else if (arg === '--query') options.query = argv[++index];
    else positional.push(arg);
  }
  return { uri: positional[0], options };
}

const { uri, options } = parseArgs(process.argv.slice(2));
if (uri === undefined) {
  console.error(USAGE);
  process.exit(2);
}
if (options.ground !== undefined && options.learn === undefined) {
  console.error('--ground needs --learn: mentions are the admitted terms of the learned report');
  console.error(USAGE);
  process.exit(2);
}
if (options.policy !== undefined && !POLICIES.includes(options.policy)) {
  console.error(`--policy must be one of ${POLICIES.join(', ')}, found ${options.policy}`);
  console.error(USAGE);
  process.exit(2);
}
if (
  options.onTruncated !== undefined &&
  (options.closure === undefined || !TRUNCATIONS.includes(options.onTruncated))
) {
  console.error(
    `--on-truncated needs --closure and must be one of ${TRUNCATIONS.join(', ')}, found ${options.onTruncated}`,
  );
  console.error(USAGE);
  process.exit(2);
}
if (
  options.diff !== undefined &&
  (options.diff.from === undefined || options.diff.to === undefined)
) {
  console.error('--diff needs two declaration paths: --diff from.json to.json');
  console.error(USAGE);
  process.exit(2);
}
if (
  options.shapes !== undefined &&
  (options.shapes.data === undefined || options.shapes.shapes === undefined)
) {
  console.error('--shapes needs two quad paths: --shapes data.json shapes.json');
  console.error(USAGE);
  process.exit(2);
}
if (
  options.onUnreadShapes !== undefined &&
  (options.shapes === undefined || !UNREAD_SHAPES.includes(options.onUnreadShapes))
) {
  console.error(
    `--on-unread-shapes needs --shapes and must be one of ${UNREAD_SHAPES.join(', ')}, found ${options.onUnreadShapes}`,
  );
  console.error(USAGE);
  process.exit(2);
}

/** Read one caller declaration file at the host; a host failure is reported, never guessed around. */
async function readDeclaration(path, what) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.log(
      JSON.stringify({ ok: false, error: `cannot read ${what} ${path}: ${detail}` }, null, 2),
    );
    process.exit(1);
  }
}

/** Run one host call on a declaration; a value the kernel cannot read is a host failure. */
function orExit(action, what) {
  try {
    return action();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.log(JSON.stringify({ ok: false, error: `cannot ${what}: ${detail}` }, null, 2));
    process.exit(1);
  }
}

/** Print a kernel refusal and exit 1. */
function refuse(refusal) {
  console.log(JSON.stringify({ ok: false, refusal }, null, 2));
  process.exit(1);
}

/**
 * Gate 5's declaration: the host builds the catalogue and the model, then asks the three single
 * questions and the plan from one file. A catalogue or vocabulary that does not compile is a
 * reading (stage + problems), not a crash: the gate refused before a question was asked.
 */
function queryReading(declaration) {
  if (declaration === null || typeof declaration !== 'object' || Array.isArray(declaration)) {
    return { ok: false, stage: 'declaration', error: 'the query declaration must be an object' };
  }
  const catalog = declareCatalog(declaration.catalog);
  if (!catalog.ok) return { ok: false, stage: 'catalog', problems: catalog.problems };
  const vocabulary = compileModel(catalog.snapshot, declaration.vocabulary);
  if (!vocabulary.ok) return { ok: false, stage: 'vocabulary', problems: vocabulary.problems };
  const metrics = declaration.metrics ?? [];
  const capability = { metrics, model: vocabulary.model };
  const question = declaration.question ?? { metrics: [], terms: [] };
  const policy = declaration.policy ?? [];
  const actor = declaration.actor ?? { id: '', roles: [] };
  const compiled = metrics.map((metric) => {
    const reading = compileDeclaredMetric(metric, catalog.snapshot, vocabulary.model);
    return reading.ok
      ? {
          id: metric.id,
          ok: true,
          sql: reading.artefact.body.sql,
          parameters: reading.artefact.body.parameters,
        }
      : { id: metric.id, ok: false, refusal: reading.refusal, detail: reading.detail };
  });
  let admitted;
  if (declaration.operation !== undefined) {
    const operation = declaration.operation;
    if (
      operation === null ||
      typeof operation !== 'object' ||
      !QUERY_OPERATIONS.includes(operation.operation)
    ) {
      return {
        ok: false,
        stage: 'operation',
        error: `operation must name one of ${QUERY_OPERATIONS.join(', ')} and a table`,
      };
    }
    admitted = admitDeclaredOperation(policy, actor, operation.table, operation.operation);
  }
  return {
    ok: true,
    metrics: compiled,
    tier: chooseDeclaredTier(question, capability),
    admitted,
    plan: assembleAnswerPlan({
      question,
      capability,
      snapshot: catalog.snapshot,
      policy,
      actor,
    }),
  };
}

/** Gate 1's declared side: compiled model and folded quads, when the caller supplied them. */
async function gateDeclarations() {
  const summary = {};
  if (options.ontology !== undefined) {
    const document = await readDeclaration(options.ontology, 'ontology declaration');
    const compiled = orExit(
      () => compileDeclaredOntology(document),
      `compile ontology ${options.ontology}`,
    );
    summary.ontology = {
      id: compiled.document.id,
      classes: compiled.document.classes.length,
      properties: compiled.document.properties.length,
      shapes: compiled.shapes.shapes.length,
      fingerprint: compiled.fingerprint,
    };
  }
  if (options.fold !== undefined) {
    const quads = await readDeclaration(options.fold, 'graph quads');
    const reading = orExit(
      () => foldDeclaredQuads(quads, options.policy ?? 'default-graph'),
      `fold quads ${options.fold}`,
    );
    summary.fold = reading.refused
      ? { refused: true, reason: reading.reason, graphs: reading.graphs }
      : {
          refused: false,
          policy: reading.provenance.policy,
          graphs: reading.provenance.graphs,
          counts: reading.provenance.counts,
          triples: reading.triples.length,
          fingerprint: reading.provenance.fingerprint,
        };
  }
  if (options.unit !== undefined) {
    const declaration = await readDeclaration(options.unit, 'knowledge unit declaration');
    if (
      declaration === null ||
      typeof declaration !== 'object' ||
      !UNIT_POLICIES.includes(declaration.policy)
    ) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            error: `unit declaration ${options.unit} must declare policy ${UNIT_POLICIES.map((name) => JSON.stringify(name)).join(' or ')}`,
          },
          null,
          2,
        ),
      );
      process.exit(1);
    }
    const outcome = orExit(() => assembleConsistency(declaration), `check unit ${options.unit}`);
    summary.unit = outcome.ok
      ? {
          ok: true,
          policy: declaration.policy,
          facts: outcome.unit.facts.length,
          edges: outcome.unit.edges.length,
          unresolved: outcome.unit.unresolved.map((marker) => marker.token),
        }
      : { ok: false, refusal: outcome.refusal };
  }
  if (options.closure !== undefined) {
    const quads = await readDeclaration(options.closure, 'closure quads');
    const outcome = orExit(
      () => materializeDeclaredClosure(quads, { onTruncated: options.onTruncated ?? 'report' }),
      `close quads ${options.closure}`,
    );
    summary.closure = outcome.ok
      ? {
          ok: true,
          seedFingerprint: outcome.assembly.seedFingerprint,
          fingerprint: outcome.assembly.closure.fingerprint,
          iterations: outcome.assembly.closure.iterations,
          reachedFixpoint: outcome.assembly.closure.reachedFixpoint,
          quads: outcome.assembly.closure.quads.length,
          derived: outcome.assembly.closure.derived.length,
          inconsistencies: outcome.assembly.closure.inconsistencies.map(
            (witness) => witness.ruleId,
          ),
          datatypePairs: outcome.assembly.closure.datatypePairs,
        }
      : { ok: false, reason: outcome.reason };
  }
  if (options.diff !== undefined) {
    const from = await readDeclaration(options.diff.from, 'diff base ontology');
    const to = await readDeclaration(options.diff.to, 'diff candidate ontology');
    summary.diff = orExit(
      () => diffDeclaredDocuments(from, to),
      `diff ontologies ${options.diff.from} ${options.diff.to}`,
    );
  }
  if (options.shapes !== undefined) {
    const data = await readDeclaration(options.shapes.data, 'shape data quads');
    const shapes = await readDeclaration(options.shapes.shapes, 'shape quads');
    const outcome = orExit(
      () =>
        assembleShapeCheck(data, shapes, { onUnreadShapes: options.onUnreadShapes ?? 'report' }),
      `check shapes ${options.shapes.data} against ${options.shapes.shapes}`,
    );
    summary.shapes = outcome.ok
      ? {
          ok: true,
          conforms: outcome.assembly.report.conforms,
          results: outcome.assembly.report.results.length,
          focusCensus: outcome.assembly.report.focusCensus,
          unread: outcome.assembly.unread,
        }
      : { ok: false, reason: outcome.reason };
  }
  if (options.query !== undefined) {
    const declaration = await readDeclaration(options.query, 'query declaration');
    summary.query = orExit(() => queryReading(declaration), `plan query ${options.query}`);
  }
  return summary;
}

/** Print what the learning chain produced or refused, with the grounding chain when asked. */
async function learn(bundle, configPath) {
  const config = await readDeclaration(configPath, 'learning config');
  const outcome = assembleLearning(bundle, config);
  if (!outcome.ok) refuse(outcome.refusal);
  const { learning } = outcome;

  let grounding;
  if (options.ground !== undefined) {
    const ids = await readDeclaration(options.ground, 'grounding ids');
    const grounded = assembleGrounding(ids, termMentions(learning.report));
    if (!grounded.ok) refuse(grounded.refusal);
    grounding = {
      setFingerprint: grounded.grounding.set.fingerprint,
      total: grounded.grounding.report.total,
      grounded: grounded.grounding.report.grounded.map((one) => `${one.surface}->${one.id}`),
      held: grounded.grounding.report.held.map((one) => `${one.surface}:${one.reason}`),
      fabricated: grounded.grounding.report.fabricated,
    };
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        documents: learning.documents.documents.length,
        fingerprint: learning.documents.fingerprint,
        candidates: learning.candidates.length,
        typed: learning.typing.typed.length,
        heldTypes: learning.typing.held.length,
        terms: learning.report.terms.map((term) => `${term.key}:${term.type}`),
        subsumption: learning.report.subsumption.map((edge) => `${edge.from}->${edge.to}`),
        relations: learning.report.relations.map((edge) => `${edge.from}->${edge.to}`),
        held: learning.report.held.map((term) => `${term.key}:${term.reason}`),
        fabricated: learning.report.fabricated,
        reportFingerprint: learning.report.fingerprint,
        grounding,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

const ref = {
  uri,
  kind: options.format,
  tenant: options.tenant,
  workspace: options.workspace,
};

const outcome = await ingest(ref, {
  readSource: async (source) => new Uint8Array(await readFile(source.uri)),
});

if (outcome.ok) {
  const bundle = outcome.bundle;
  const declarations = await gateDeclarations();
  console.log(
    JSON.stringify(
      {
        ok: true,
        file: basename(uri),
        formatId: bundle.formatId,
        formatVersion: bundle.formatVersion,
        sourceHash: bundle.sourceHash,
        chunks: bundle.chunks.length,
        anchors: bundle.anchors.length,
        table:
          bundle.table === undefined ? null : bundle.table.columns.map((column) => column.name),
        refusals: bundle.refusals,
        ...declarations,
      },
      null,
      2,
    ),
  );
  if (options.learn !== undefined) await learn(bundle, options.learn);
  process.exit(0);
}

console.log(JSON.stringify({ ok: false, refusals: outcome.refusals }, null, 2));
process.exit(1);
