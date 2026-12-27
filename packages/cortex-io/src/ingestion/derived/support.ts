/**
 * Shared pieces of the derived-knowledge readers (`codegraph` and `agent-trace`).
 *
 * ## Why these readers convert to plain values first
 *
 * Both formats are JSON trees whose units (one node, one edge, one span) are JSON objects. The
 * decoder needs two things from the same parse: the code-point range of each unit, which only the
 * positioned tree carries, and the unit's fields, which are far easier to validate as plain
 * JavaScript values than through `JsonNode` accessors. Converting one positioned subtree with
 * `plainValue` and reading the offsets from the tree gives both without two validation paths, and
 * the same plain-value reader serves JSONL lines that have no positions to inspect.
 *
 * ## Why this error exists
 *
 * A document-level defect (not a JSON object, missing top-level member, wrong schema version)
 * stops the whole read and is thrown as {@link DerivedInputError}; the message already carries the
 * format prefix (`codegraph:` or `agent-trace:`) so a decoder can hand it straight to a refusal.
 * Per-unit defects are collected as refusals by each reader instead.
 */

import type { JsonNode } from '../text/json.js';

/** A document-level defect of a derived input; the message carries the format prefix. */
export class DerivedInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DerivedInputError';
  }
}

/** Whether a plain value is a JSON object (non-null, not an array). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Turn a positioned JSON tree into plain values; positions stay available on the tree itself. */
export function plainValue(node: JsonNode): unknown {
  switch (node.kind) {
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const member of node.members) out[member.key] = plainValue(member.value);
      return out;
    }
    case 'array':
      return node.items.map(plainValue);
    case 'string':
    case 'number':
    case 'boolean':
      return node.value;
    case 'null':
      return null;
  }
}

/** A short description of an offending value for an error detail. */
export function describeValue(value: unknown): string {
  if (value === undefined) return '(missing)';
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'number':
    case 'boolean':
      return String(value);
    case 'object':
      return 'object';
    default:
      return typeof value;
  }
}
