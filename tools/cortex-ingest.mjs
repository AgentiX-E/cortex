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
 *     node tools/cortex-ingest.mjs <uri> [--tenant T] [--workspace W] [--format hint] [--learn config.json]
 *
 * With `--learn`, the bundle runs through the ontology learning chain: the JSON file carries the
 * caller declarations (`candidates`, `types`, `rules`, and optionally a `proposal`) and nothing is
 * defaulted by this tool, so the printed report can be re-derived from the file it names. The file
 * is read here, at the host, because the package keeps file access out of `src/`.
 *
 * Exit status is 0 when a bundle was produced (refusals may still be listed inside it) and 1 when
 * nothing survived, with the named refusals on stdout so the caller can see the reason either way;
 * a learning refusal or an unreadable declaration file also exits 1.
 */

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { assembleLearning, ingest } from '../packages/cortex-ingestion/dist/index.js';

function parseArgs(argv) {
  const positional = [];
  const options = { tenant: 'default', workspace: 'default', format: undefined, learn: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--tenant') options.tenant = argv[++index];
    else if (arg === '--workspace') options.workspace = argv[++index];
    else if (arg === '--format') options.format = argv[++index];
    else if (arg === '--learn') options.learn = argv[++index];
    else positional.push(arg);
  }
  return { uri: positional[0], options };
}

const { uri, options } = parseArgs(process.argv.slice(2));
if (uri === undefined) {
  console.error(
    'usage: node tools/cortex-ingest.mjs <uri> [--tenant T] [--workspace W] [--format hint] [--learn config.json]',
  );
  process.exit(2);
}

/** Print what the learning chain produced or refused; exit 1 on any refusal. */
async function learn(bundle, configPath) {
  let config;
  try {
    config = JSON.parse(await readFile(configPath, 'utf8'));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.log(
      JSON.stringify(
        { ok: false, error: `cannot read learning config ${configPath}: ${detail}` },
        null,
        2,
      ),
    );
    process.exit(1);
  }
  const outcome = assembleLearning(bundle, config);
  if (!outcome.ok) {
    console.log(JSON.stringify({ ok: false, refusal: outcome.refusal }, null, 2));
    process.exit(1);
  }
  const { learning } = outcome;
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
