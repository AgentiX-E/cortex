/**
 * The built-in adapter table: the six formats this slice decodes.
 *
 * They are registered through the same `createRegistry` a host would use, with the same validation
 * and the same collision rules — no shortcut for built-ins, so an adapter added here cannot have a
 * privilege a host's own adapter lacks.
 */

import type { AdapterRegistryLike } from '../spi/contracts.js';
import { csvAdapter } from '../adapters/structured/csv.js';
import { jsonlAdapter } from '../adapters/structured/jsonl.js';
import { tsvAdapter } from '../adapters/structured/tsv.js';
import { htmlAdapter } from '../adapters/text/html.js';
import { markdownAdapter } from '../adapters/text/markdown.js';
import { transcriptAdapter } from '../adapters/text/transcript.js';
import { createRegistry } from './registry.js';

/** The registry the runtime uses when the host does not inject one. */
export function createBuiltinRegistry(): AdapterRegistryLike {
  return createRegistry([
    csvAdapter,
    jsonlAdapter,
    markdownAdapter,
    transcriptAdapter,
    tsvAdapter,
    htmlAdapter,
  ]);
}
