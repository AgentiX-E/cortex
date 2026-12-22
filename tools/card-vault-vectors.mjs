#!/usr/bin/env node
/**
 * Runs the card-vault conformance vectors against the built packages.
 *
 * `docs/card-vault-vectors.json` is the published contract for a host that builds a card vault on
 * Cortex: the inputs (which sentences, which operations) and the expected observations. This
 * runner is the small interpreter that applies each vector to a fresh in-memory vault with a fixed
 * clock and compares the observation with the expectation. A published vector that the code does
 * not satisfy is a documentation defect, so the runner fails the push.
 *
 * ## Why each vector gets a fresh vault
 *
 * Steps inside a vector are sequential and share state (admit, then open, then edit). Vectors are
 * independent: a shared vault would let vector order decide a vector's outcome, and an ordering
 * dependency that is invisible in a green run is exactly the class of flakiness this repository
 * does not keep.
 *
 * ## What an expectation means
 *
 * Subset match: every key named in an expectation must equal the observed value, objects recurse,
 * arrays must be the same length element-for-element. `messageIncludes` is the one special key: on
 * an error observation it asserts a substring of the thrown message, because messages are prose
 * while the class name is the stable identifier.
 *
 * Usage: node tools/card-vault-vectors.mjs [--vectors path]
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CardQueue, FederatedStorage, TriageWriter } from '../packages/cortex-core/dist/index.js';
import {
  checkDl,
  compileOntology,
  exportOWL,
  exportSHACL,
} from '../packages/cortex-core/dist/ontology/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const DEFAULT_FILE = resolve(REPO, 'docs/card-vault-vectors.json');

/** The categories a valid vector file must cover; removing one leaves the contract untested. */
export const REQUIRED_CATEGORIES = ['admission', 'refusal', 'edit', 'forget', 'ontology'];
export const KNOWN_CATEGORIES = [...REQUIRED_CATEGORIES, 'lifecycle'];

const START = 1_700_000_000_000;
const DECAY_MS = 1000;

/**
 * A minimal in-memory `Storage`: also the smallest example of the custom-backend contract in §9.
 * Values are cloned on the way in and out, so a caller cannot mutate a stored row by holding on to
 * the object it wrote.
 */
class MemoryStore {
  #tables = new Map();

  async put(table, key, value, opts = {}) {
    if (!this.#tables.has(table)) this.#tables.set(table, new Map());
    this.#tables.get(table).set(key, {
      value: structuredClone(value),
      tags: opts.tags === undefined ? [] : [...opts.tags],
    });
  }

  async get(table, key) {
    const row = this.#tables.get(table)?.get(key);
    return row === undefined ? undefined : structuredClone(row.value);
  }

  async del(table, key) {
    this.#tables.get(table)?.delete(key);
  }

  async query(table, predicate = {}) {
    const rows = [...(this.#tables.get(table)?.entries() ?? [])];
    const wanted = predicate.tags ?? [];
    const filtered = rows.filter(([key, row]) => {
      if (!wanted.every((tag) => row.tags.includes(tag))) return false;
      if (predicate.keyPrefix !== undefined && !key.startsWith(predicate.keyPrefix)) return false;
      return true;
    });
    const offset = predicate.offset ?? 0;
    const limit = predicate.limit ?? filtered.length;
    return filtered.slice(offset, offset + limit).map(([, row]) => structuredClone(row.value));
  }

  async transaction(fn) {
    const snapshot = new Map(
      [...this.#tables].map(([table, rows]) => [table, new Map(rows)]),
    );
    try {
      return await fn({
        put: (table, key, value, opts) => this.put(table, key, value, opts),
        get: (table, key) => this.get(table, key),
        del: (table, key) => this.del(table, key),
      });
    } catch (error) {
      this.#tables = snapshot;
      throw error;
    }
  }

  async close() {}

  rows() {
    const out = [];
    for (const [table, entries] of this.#tables) {
      for (const [key, row] of entries) out.push({ table, key, value: row.value });
    }
    return out;
  }

  size() {
    let n = 0;
    for (const rows of this.#tables.values()) n += rows.size;
    return n;
  }
}

/** One environment: a fresh vault on a fixed clock, with the last compiled ontology kept. */
function makeWorld() {
  const world = {
    now: START,
    privateStore: new MemoryStore(),
    sharedStore: new MemoryStore(),
    federation: undefined,
    writer: undefined,
    queue: undefined,
    admits: new Map(),
    compiled: undefined,
  };
  world.federation = new FederatedStorage({
    private: world.privateStore,
    shared: world.sharedStore,
  });
  world.writer = new TriageWriter(world.federation);
  world.queue = new CardQueue(world.federation, world.writer, {
    now: () => world.now,
    decayMs: DECAY_MS,
  });
  return world;
}

function textInStores(world, needle) {
  if (typeof needle !== 'string' || needle === '') return 0;
  let found = 0;
  for (const store of [world.privateStore, world.sharedStore]) {
    for (const row of store.rows()) {
      if (JSON.stringify(row.value).includes(needle)) found += 1;
    }
  }
  return found;
}

async function factRows(world, id) {
  const privateFact = (await world.federation.get('private/facts', id)) ?? null;
  const sharedFact = (await world.federation.get('shared/facts', id)) ?? null;
  return { privateFact, sharedFact };
}

function errorOf(error) {
  return {
    name: error instanceof Error ? error.name : typeof error,
    message: error instanceof Error ? error.message : String(error),
  };
}

const OPS = {
  async advance(world, args) {
    if (typeof args.ms !== 'number' || !Number.isInteger(args.ms)) {
      throw new TypeError('advance needs an integer ms');
    }
    world.now += args.ms;
    return { ok: true, now: world.now };
  },

  async admit(world, args) {
    const admission = await world.writer.admit(args.text, { id: args.id, now: world.now });
    world.admits.set(args.id, admission);
    return {
      ok: true,
      stored: admission.stored,
      visibility: admission.visibility,
      scope: admission.triage.scope,
      rule: admission.triage.rule,
      withheld: admission.stored ? null : admission.withheld,
      version: admission.version,
      owner: admission.owner ?? null,
      rowsPrivate: world.privateStore.size(),
      rowsShared: world.sharedStore.size(),
      textInStores: textInStores(world, args.text),
    };
  },

  async open(world, args) {
    const admission = world.admits.get(args.id);
    if (admission === undefined) throw new Error(`no admission was admitted with id ${args.id}`);
    const options = args.origin === undefined ? {} : { origin: args.origin };
    const card = await world.queue.open(admission, options);
    return { ok: true, card };
  },

  async edit(world, args) {
    const card = await world.queue.edit(args.id, args.text);
    return {
      ok: true,
      card,
      hasRefused: card.refused !== undefined,
      ...(await factRows(world, args.id)),
      editTextInStores: textInStores(world, args.text),
    };
  },

  async accept(world, args) {
    const card = await world.queue.accept(args.id);
    return { ok: true, card, hasRefused: card.refused !== undefined, ...(await factRows(world, args.id)) };
  },

  async dismiss(world, args) {
    const card = await world.queue.dismiss(args.id);
    return { ok: true, card, ...(await factRows(world, args.id)) };
  },

  async refresh(world, args) {
    const card = await world.queue.refresh(args.id);
    return { ok: true, card, ...(await factRows(world, args.id)) };
  },

  async expire(world) {
    const changed = await world.queue.expire();
    return {
      ok: true,
      changed: changed.map((card) => ({ id: card.id, state: card.state, decayAt: card.decayAt })),
    };
  },

  async forget(world, args) {
    const admission = world.admits.get(args.id);
    const { record, card } = await world.queue.forget(args.id, {
      acknowledge: args.acknowledge,
      reason: args.reason,
    });
    return {
      ok: true,
      card,
      cardKeys: card === undefined ? null : Object.keys(card).sort(),
      record,
      admitTextInStores:
        admission === undefined ? null : textInStores(world, admission.text),
    };
  },

  async checkDl(world, args) {
    return { ok: true, dl: checkDl(args.document) };
  },

  async ontology(world, args) {
    const compiled = compileOntology(args.document);
    world.compiled = compiled;
    return {
      ok: true,
      keys: Object.keys(compiled).sort(),
      shapes: compiled.shapes.shapes.length,
      propertyShapes: compiled.shapes.shapes.reduce((n, shape) => n + shape.properties.length, 0),
      owlQuads: exportOWL(compiled.document).length,
      shaclQuads: exportSHACL(compiled.document).length,
      fingerprint: compiled.fingerprint,
      dl: checkDl(args.document),
    };
  },

  async exportOntology(world, args) {
    if (world.compiled === undefined) throw new Error('no compiled ontology to export');
    const input = args.from === 'compiled' ? world.compiled : world.compiled.document;
    const quads = args.target === 'shacl' ? exportSHACL(input) : exportOWL(input);
    return { ok: true, count: quads.length };
  },
};

/** Subset match; `messageIncludes` is the only special key (a substring of `actual.message`). */
export function matches(actual, expected, path = '$') {
  if (expected === null || typeof expected !== 'object') {
    if (Array.isArray(actual)) {
      return { ok: false, detail: `${path}: expected ${JSON.stringify(expected)}, got an array` };
    }
    if (!Object.is(actual, expected)) {
      return {
        ok: false,
        detail: `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
      };
    }
    return { ok: true };
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) {
      return { ok: false, detail: `${path}: expected an array, got ${JSON.stringify(actual)}` };
    }
    if (actual.length !== expected.length) {
      return {
        ok: false,
        detail: `${path}: expected ${expected.length} element(s), got ${actual.length}`,
      };
    }
    for (let i = 0; i < expected.length; i += 1) {
      const inner = matches(actual[i], expected[i], `${path}[${i}]`);
      if (!inner.ok) return inner;
    }
    return { ok: true };
  }
  if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) {
    return { ok: false, detail: `${path}: expected an object, got ${JSON.stringify(actual)}` };
  }
  for (const [key, value] of Object.entries(expected)) {
    if (key === 'messageIncludes') {
      if (typeof actual.message !== 'string' || !actual.message.includes(String(value))) {
        return {
          ok: false,
          detail: `${path}.messageIncludes: expected message to include ${JSON.stringify(value)}, got ${JSON.stringify(actual.message)}`,
        };
      }
      continue;
    }
    if (!(key in actual)) {
      return { ok: false, detail: `${path}.${key}: missing from the observation` };
    }
    const inner = matches(actual[key], value, `${path}.${key}`);
    if (!inner.ok) return inner;
  }
  return { ok: true };
}

function validateVectors(vectors) {
  const problems = [];
  if (!Array.isArray(vectors) || vectors.length === 0) {
    return ['the vector file has no vectors array'];
  }
  const names = new Set();
  const categories = new Set();
  for (const [index, vector] of vectors.entries()) {
    const where = `vector ${index}`;
    if (vector === null || typeof vector !== 'object') {
      problems.push(`${where}: not an object`);
      continue;
    }
    if (typeof vector.name !== 'string' || vector.name === '') problems.push(`${where}: no name`);
    else if (names.has(vector.name)) problems.push(`${vector.name}: duplicate name`);
    else names.add(vector.name);
    if (!KNOWN_CATEGORIES.includes(vector.category)) {
      problems.push(`${vector.name ?? where}: unknown category ${JSON.stringify(vector.category)}`);
    } else categories.add(vector.category);
    if (!Array.isArray(vector.steps) || vector.steps.length === 0) {
      problems.push(`${vector.name ?? where}: no steps`);
      continue;
    }
    for (const [stepIndex, step] of vector.steps.entries()) {
      const label = `${vector.name ?? where} step ${stepIndex}`;
      if (step === null || typeof step !== 'object') {
        problems.push(`${label}: not an object`);
        continue;
      }
      if (typeof step.op !== 'string' || !(step.op in OPS)) {
        problems.push(`${label}: unknown op ${JSON.stringify(step.op)}`);
      }
      if (step.expect === null || typeof step.expect !== 'object' || Array.isArray(step.expect)) {
        problems.push(`${label}: missing expect object`);
      }
    }
  }
  for (const required of REQUIRED_CATEGORIES) {
    if (!categories.has(required)) problems.push(`required category ${required} is not covered`);
  }
  return problems;
}

/** Run every vector and return `{ passed, failed, problems }`. */
export async function runVectors(vectors) {
  const problems = validateVectors(vectors);
  if (problems.length > 0) return { passed: 0, failed: vectors.length, problems };
  let passed = 0;
  const failures = [];
  for (const vector of vectors) {
    const world = makeWorld();
    let ok = true;
    for (const [stepIndex, step] of vector.steps.entries()) {
      const op = OPS[step.op];
      let observation;
      try {
        observation = await op(world, step.args ?? {});
      } catch (error) {
        observation = { ok: false, error: errorOf(error) };
      }
      const verdict = matches(observation, step.expect);
      if (!verdict.ok) {
        ok = false;
        failures.push(
          `${vector.name} step ${stepIndex} (${step.op}) ${verdict.detail}`,
        );
      }
    }
    if (ok) passed += 1;
  }
  return { passed, failed: vectors.length - passed, problems: failures };
}

function main(argv) {
  let file = DEFAULT_FILE;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--vectors' && argv[i + 1] !== undefined) {
      file = resolve(argv[i + 1]);
      i += 1;
    }
  }
  let vectors;
  try {
    vectors = JSON.parse(readFileSync(file, 'utf8')).vectors;
  } catch (error) {
    console.error(`card-vault vectors FAILED: cannot read ${file}: ${error.message}`);
    return 1;
  }
  return runVectors(vectors).then((result) => {
    if (result.problems.length > 0) {
      for (const problem of result.problems) console.error(problem);
      console.error(
        `card-vault vectors FAILED (${result.problems.length} problem(s), ${result.passed} passed)`,
      );
      return 1;
    }
    console.log(
      `card-vault vectors ok -- ${vectors.length} vector(s), ${REQUIRED_CATEGORIES.length} required categories, 0 failed`,
    );
    return 0;
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
