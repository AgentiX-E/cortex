#!/usr/bin/env node
/**
 * Serve the playground portal over HTTP: the capability map, the upload reading API, the durable
 * approval queue whose pause and resume runs are streamed as AG-UI events over SSE, and the
 * memory-card replica whose dual-store sync route merges a browser replica into the server's.
 *
 *     node tools/playground-server.mjs [--port N] [--queue FILE] [--cards FILE]
 *
 * Prints the listening URL on stdout (`playground listening on http://127.0.0.1:PORT (queue: ...)`)
 * and serves until SIGINT or SIGTERM, then closes the listener and exits. The queue file defaults
 * to `.cortex-playground/queue.json` under the working directory and is created on the first ask;
 * the signing key comes from `CORTEX_APPROVAL_KEY` and falls back to a documented demo key so a
 * local run works out of the box — a deployment sets the variable.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ledgerRows } from './playground-page.mjs';
import { capabilityTiles } from '../packages/cortex-playground/dist/index.js';
import {
  openCardFile,
  openQueueFile,
  startPlaygroundServer,
} from '../packages/cortex-playground/dist/node/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const LEDGER = join(REPO, 'docs', 'PRODUCT-CAPABILITY-LEDGER.md');
const DEMO_KEY = 'playground-demo-key';

const USAGE = 'usage: node tools/playground-server.mjs [--port N] [--queue FILE] [--cards FILE]\n';

function usageError() {
  process.stderr.write(USAGE);
  return 2;
}

function parseArgs(argv) {
  const options = {
    port: 0,
    queue: join(process.cwd(), '.cortex-playground', 'queue.json'),
    cards: join(process.cwd(), '.cortex-playground', 'cards.json'),
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--port') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--') || !/^[0-9]+$/.test(value)) {
        return undefined;
      }
      const port = Number(value);
      if (port > 65535) return undefined;
      options.port = port;
      index += 1;
    } else if (argument === '--queue') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) return undefined;
      options.queue = value;
      index += 1;
    } else if (argument === '--cards') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) return undefined;
      options.cards = value;
      index += 1;
    } else {
      return undefined;
    }
  }
  return options;
}

async function main(argv) {
  const options = parseArgs(argv);
  if (options === undefined) return usageError();
  const rows = ledgerRows(readFileSync(LEDGER, 'utf8'));
  const tiles = capabilityTiles(rows);
  const store = openQueueFile(resolve(options.queue));
  const cards = openCardFile(resolve(options.cards));
  const configuredKey = process.env.CORTEX_APPROVAL_KEY;
  const approvalKey =
    configuredKey === undefined || configuredKey.trim() === '' ? DEMO_KEY : configuredKey;
  const server = await startPlaygroundServer({
    tiles,
    approvalKey,
    store,
    cards,
    port: options.port,
  });
  process.stdout.write(
    `playground listening on ${server.url} (queue: ${store.file}; cards: ${cards.file}; ` +
      `${String(tiles.length)} tiles; signing key: ${
        approvalKey === DEMO_KEY ? 'demo key, set CORTEX_APPROVAL_KEY' : 'from CORTEX_APPROVAL_KEY'
      })\n`,
  );
  const stop = () => {
    server.close().then(
      () => {
        process.exitCode = 0;
      },
      (error) => {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
      },
    );
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return undefined;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then(
    (code) => {
      if (code !== undefined) process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
