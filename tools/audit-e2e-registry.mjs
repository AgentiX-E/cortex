#!/usr/bin/env node
/**
 * Audit the end-to-end registry that maps every proactive/session layer to a runnable command.
 *
 * ## What is checked
 *
 * The registry is `packages/cortex-eval/src/e2e-registry.json` with schema
 * `cortex.e2e.registry/1`. Every entry names a feature, a layer from L0 to L5, the command that
 * exercises it and the assertions the command makes. The audit refuses:
 *
 * - a registry that is not an object or carries another schema;
 * - an empty entries list, non-unique or blank identifiers, blank features or empty assertions;
 * - a layer outside L0-L5, or a registry that leaves a required layer without any entry;
 * - a command outside the canonical form
 *   `pnpm --filter @agentix-e/<package> exec vitest run <test-file>` whose package or test file
 *   does not exist on disk.
 *
 * The audit reads files only: it does not run the registered tests, so it is fast enough for the
 * pre-commit path while still catching a deleted test file or a mistyped package name.
 *
 * Usage: node tools/audit-e2e-registry.mjs [--registry <path>]
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REGISTRY_SCHEMA = 'cortex.e2e.registry/1';
export const REQUIRED_LAYERS = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5'];

const DEFAULT_REGISTRY = 'packages/cortex-eval/src/e2e-registry.json';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COMMAND = /^pnpm --filter (@agentix-e\/[a-z0-9-]+) exec vitest run (\S+)$/;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Audit a parsed registry value. Returns the entry count, the layers found and the problems
 * found, each problem naming the entry it belongs to.
 */
export function auditE2eRegistry(registry, { root = ROOT } = {}) {
  const problems = [];
  if (!isRecord(registry)) {
    return { total: 0, layers: [], problems: ['registry must be an object'] };
  }
  if (registry.schema !== REGISTRY_SCHEMA) {
    problems.push(`registry schema must be ${REGISTRY_SCHEMA}`);
  }
  const entries = registry.entries;
  if (!Array.isArray(entries) || entries.length === 0) {
    problems.push('registry entries must be a non-empty array');
    return { total: Array.isArray(entries) ? entries.length : 0, layers: [], problems };
  }

  const seenIds = new Set();
  const layers = new Set();
  entries.forEach((entry, index) => {
    const label = `entry ${String(index)}`;
    if (!isRecord(entry)) {
      problems.push(`${label} must be an object`);
      return;
    }
    const id = entry.id;
    if (typeof id !== 'string' || id.trim() === '') {
      problems.push(`${label} id must be a non-empty string`);
    } else if (seenIds.has(id)) {
      problems.push(`${label} duplicates id ${id}`);
    } else {
      seenIds.add(id);
    }
    const name = typeof id === 'string' && id !== '' ? id : label;
    if (typeof entry.feature !== 'string' || entry.feature.trim() === '') {
      problems.push(`${name} feature must be a non-empty string`);
    }
    if (typeof entry.layer !== 'string' || !REQUIRED_LAYERS.includes(entry.layer)) {
      problems.push(`${name} layer must be one of ${REQUIRED_LAYERS.join(', ')}`);
    } else {
      layers.add(entry.layer);
    }
    if (
      !Array.isArray(entry.asserts) ||
      entry.asserts.length === 0 ||
      entry.asserts.some((value) => typeof value !== 'string' || value.trim() === '')
    ) {
      problems.push(`${name} asserts must be a non-empty array of non-empty strings`);
    }
    if (typeof entry.command !== 'string' || entry.command.trim() === '') {
      problems.push(`${name} command must be a non-empty string`);
      return;
    }
    const match = COMMAND.exec(entry.command);
    if (match === null) {
      problems.push(
        `${name} command must match pnpm --filter @agentix-e/<package> exec vitest run <test-file>`,
      );
      return;
    }
    const packageName = match[1];
    const testFile = match[2];
    const packageDir = join(root, 'packages', packageName.slice('@agentix-e/'.length));
    if (!existsSync(packageDir)) {
      problems.push(`${name} package ${packageName} does not exist`);
      return;
    }
    if (!existsSync(join(packageDir, testFile))) {
      problems.push(`${name} test file ${testFile} does not exist in ${packageName}`);
    }
  });

  for (const layer of REQUIRED_LAYERS) {
    if (!layers.has(layer)) problems.push(`layer ${layer} has no entries`);
  }
  return {
    total: entries.length,
    layers: REQUIRED_LAYERS.filter((layer) => layers.has(layer)),
    problems,
  };
}

function main(argv) {
  let registryPath = DEFAULT_REGISTRY;
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--registry') {
      registryPath = argv[index + 1] ?? '';
      index += 1;
    }
  }
  if (registryPath === '') {
    console.error('e2e-registry: --registry needs a path');
    process.exit(1);
  }
  const absolute = resolve(process.cwd(), registryPath);
  if (!existsSync(absolute)) {
    console.error(`e2e-registry: ${registryPath} does not exist`);
    process.exit(1);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(absolute, 'utf8'));
  } catch (error) {
    console.error(`e2e-registry: could not parse ${registryPath}: ${error.message}`);
    process.exit(1);
  }
  const result = auditE2eRegistry(parsed);
  if (result.problems.length > 0) {
    for (const problem of result.problems) console.error(`e2e-registry: ${problem}`);
    process.exit(1);
  }
  console.log(
    `e2e-registry: ${String(result.total)} entries across ${result.layers.join(' ')}`,
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
