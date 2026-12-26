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
 *
 * Exit status is 0 when a bundle was produced (refusals may still be listed inside it) and 1 when
 * nothing survived, with the named refusals on stdout so the caller can see the reason either way.
 */

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { ingest } from '../packages/cortex-ingestion/dist/index.js';

function parseArgs(argv) {
  const positional = [];
  const options = { tenant: 'default', workspace: 'default', format: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--tenant') options.tenant = argv[++index];
    else if (arg === '--workspace') options.workspace = argv[++index];
    else if (arg === '--format') options.format = argv[++index];
    else positional.push(arg);
  }
  return { uri: positional[0], options };
}

const { uri, options } = parseArgs(process.argv.slice(2));
if (uri === undefined) {
  console.error(
    'usage: node tools/cortex-ingest.mjs <uri> [--tenant T] [--workspace W] [--format hint]',
  );
  process.exit(2);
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
        table: bundle.table === undefined ? null : bundle.table.columns.map((column) => column.name),
        refusals: bundle.refusals,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

console.log(JSON.stringify({ ok: false, refusals: outcome.refusals }, null, 2));
process.exit(1);
