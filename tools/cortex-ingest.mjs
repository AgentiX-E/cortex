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
 *
 * Every declaration file is read here, at the host, because the package keeps file access out of
 * `src/`. Exit status is 0 when the requested work produced its summary and 1 when the bundle, the
 * learning chain or the grounding chain refused, or a declaration file could not be read; usage
 * errors (a missing uri, `--ground` without `--learn`, an unknown `--policy`) exit 2.
 */

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  assembleGrounding,
  assembleLearning,
  compileDeclaredOntology,
  foldDeclaredQuads,
  ingest,
  termMentions,
} from '../packages/cortex-ingestion/dist/index.js';

const POLICIES = ['default-graph', 'refuse'];

const USAGE =
  'usage: node tools/cortex-ingest.mjs <uri> [--tenant T] [--workspace W] [--format hint] ' +
  '[--ontology document.json] [--fold quads.json [--policy default-graph|refuse]] ' +
  '[--learn config.json [--ground ids.json]]';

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
if (
  options.policy !== undefined &&
  options.fold !== undefined &&
  !POLICIES.includes(options.policy)
) {
  console.error(`--policy must be one of ${POLICIES.join(', ')}, found ${options.policy}`);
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
