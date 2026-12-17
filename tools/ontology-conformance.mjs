#!/usr/bin/env node
/**
 * The ontology kernel consumer conformance kit.
 *
 *     node tools/ontology-conformance.mjs                        # run the neutral fixture
 *     node tools/ontology-conformance.mjs --input <input.json>    # run a consumer input
 *
 * A consumer supplies one JSON document describing an ontology document, its function specs, the
 * snapshot records, and the kernel's policy, evaluator, toolchain and logical tick. The kit runs
 * the whole chain against the built package:
 *
 *     checkDl -> compileOntology -> buildGraphSnapshot -> compose/trial/register/freeze -> snapshot ->
 *     compileKernel -> verifyKernelDigest -> executeKernel
 *
 * and prints one deterministic JSON report:
 *
 *     { kit, ok, inputDigest, fingerprint, dl, functions, snapshot, catalog, kernelId, digestVerified,
 *       execution: { ok, code, rows, span } }
 *
 * The report has no timestamp, no random value and no absolute path, so two runs over the same input
 * print the same bytes. Exit status: 0 when the chain completed and verified, 1 when a value refused
 * (the report carries `stage` and `code`), 2 for a usage, parse or input-shape error.
 *
 * ## Input shape (version 1)
 *
 *   document        OntologyDocument: { id, classes[], properties[] } (required)
 *   functions       FunctionSpecInput[] (required, non-empty)
 *   records         SnapshotRecordInput[] (required)
 *   policy          object (required)
 *   evaluator       { id, digest } (required, non-empty strings)
 *   toolchain       object (required)
 *   ticks           non-negative integer stamped on the request (optional, default 0)
 *   sampleRecords   records for the trial graph (optional, default the full records)
 *   input           rows passed to the trial and the request (optional, default [])
 *   slots           slot values passed to the trial and the request (optional, default {})
 *   questions       strings for the operating write set (optional, default [])
 *   object          `O` part of the kernel (optional, default {})
 *   call            name of the function the report executes (optional, default the first spec)
 *
 * The neutral fixture lives beside this file (`tools/ontology-conformance.fixture.json`) and is the
 * only ontology committed here; a consumer runs the kit against its own input in its own repository.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const ENTRY = join(REPO, 'packages', 'cortex-core', 'dist', 'ontology', 'index.js');
const FIXTURE = join(HERE, 'ontology-conformance.fixture.json');

/** Bumped when the input shape or report shape changes incompatibly. */
export const KIT_ID = 'cortex-ontology-conformance/1';

function isPlain(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function refuse(stage, code, extra = {}) {
  return { kit: KIT_ID, ok: false, stage, code, ...extra };
}

/** Structural check of the input envelope; the value modules check everything inside. */
function validateInput(input) {
  if (!isPlain(input)) return { ok: false, code: 'not-an-input' };
  if (!isPlain(input.document)) return { ok: false, code: 'missing-document' };
  if (!Array.isArray(input.functions) || input.functions.length === 0) {
    return { ok: false, code: 'missing-functions' };
  }
  if (!Array.isArray(input.records)) return { ok: false, code: 'missing-records' };
  if (input.sampleRecords !== undefined && !Array.isArray(input.sampleRecords)) {
    return { ok: false, code: 'bad-sample-records' };
  }
  if (!isPlain(input.policy)) return { ok: false, code: 'missing-policy' };
  if (!isPlain(input.evaluator)) return { ok: false, code: 'missing-evaluator' };
  if (!isPlain(input.toolchain)) return { ok: false, code: 'missing-toolchain' };
  if (input.ticks !== undefined && (!Number.isInteger(input.ticks) || input.ticks < 0)) {
    return { ok: false, code: 'bad-ticks' };
  }
  if (input.input !== undefined && !Array.isArray(input.input)) {
    return { ok: false, code: 'bad-input-rows' };
  }
  if (input.slots !== undefined && !isPlain(input.slots)) return { ok: false, code: 'bad-slots' };
  if (input.questions !== undefined && !Array.isArray(input.questions)) {
    return { ok: false, code: 'bad-questions' };
  }
  if (input.object !== undefined && !isPlain(input.object)) return { ok: false, code: 'bad-object' };
  if (input.call !== undefined && typeof input.call !== 'string') {
    return { ok: false, code: 'bad-call' };
  }
  return { ok: true };
}

export async function runConformance(input, module) {
  const checked = validateInput(input);
  if (!checked.ok) return { report: refuse('input', checked.code), status: 2 };
  const {
    checkDl,
    compileOntology,
    buildGraphSnapshot,
    createFunctionCatalog,
    composeFunction,
    trialFunction,
    registerFunction,
    freezeFunctionCatalog,
    verifyFunctionCatalog,
    compileKernel,
    verifyKernelDigest,
    executeKernel,
    sha256Hex,
    canonicalJson,
  } = module;

  const dl = checkDl(input.document);
  if (!dl.ok) {
    return { report: refuse('checkDl', dl.code), status: 1 };
  }
  let compiled;
  try {
    compiled = compileOntology(input.document);
  } catch (error) {
    return { report: refuse('compileOntology', 'threw', { detail: String(error) }), status: 1 };
  }

  const options = { chunkSize: 64, quarantine: true };
  const full = buildGraphSnapshot(input.records, options);
  if (!full.ok) return { report: refuse('buildGraphSnapshot', full.code), status: 1 };
  const sample =
    input.sampleRecords === undefined
      ? full
      : buildGraphSnapshot(input.sampleRecords, options);
  if (!sample.ok) return { report: refuse('buildGraphSnapshot', sample.code, { graph: 'sample' }), status: 1 };

  const context = {
    sample: sample.snapshot,
    full: full.snapshot,
    input: input.input,
    slots: input.slots,
  };
  let catalog = createFunctionCatalog();
  const functions = [];
  for (let index = 0; index < input.functions.length; index += 1) {
    const raw = input.functions[index];
    const composed = composeFunction(raw);
    if (!composed.ok) {
      return {
        report: refuse('composeFunction', composed.code, {
          index,
          ...(composed.path === undefined ? {} : { path: composed.path }),
        }),
        status: 1,
      };
    }
    const trial = trialFunction(composed.spec, context);
    if (!trial.ok) {
      return {
        report: refuse('trialFunction', trial.code, {
          index,
          ...(trial.path === undefined ? {} : { path: trial.path }),
        }),
        status: 1,
      };
    }
    const registered = registerFunction(catalog, composed.spec, trial);
    if (!registered.ok) {
      return {
        report: refuse('registerFunction', registered.code, {
          index,
          ...(registered.path === undefined ? {} : { path: registered.path }),
        }),
        status: 1,
      };
    }
    catalog = registered.catalog;
    functions.push({
      name: composed.spec.name,
      digest: composed.spec.digest,
      stable: trial.stable,
    });
  }
  const frozen = freezeFunctionCatalog(catalog);
  if (!frozen.ok) {
    return { report: refuse('freezeFunctionCatalog', frozen.code), status: 1 };
  }
  const verifiedCatalog = verifyFunctionCatalog(frozen.catalog);
  if (!verifiedCatalog.ok) {
    return { report: refuse('verifyFunctionCatalog', verifiedCatalog.code), status: 1 };
  }

  const compiledKernel = compileKernel({
    S: compiled.document,
    F: frozen.catalog,
    O: input.object ?? {},
    G: full.snapshot,
    OWS: { questions: input.questions ?? [] },
    policy: input.policy,
    evaluator: { id: input.evaluator.id, digest: input.evaluator.digest },
    toolchain: input.toolchain,
  });
  if (!compiledKernel.ok) {
    return {
      report: refuse('compileKernel', compiledKernel.code, {
        ...(compiledKernel.path === undefined ? {} : { path: compiledKernel.path }),
      }),
      status: 1,
    };
  }
  const kernel = compiledKernel.kernel;
  const verified = verifyKernelDigest(kernel);
  if (!verified.ok) {
    return { report: refuse('verifyKernelDigest', verified.code), status: 1 };
  }

  const call = input.call ?? functions[0].name;
  const request = {
    function: call,
    ...(input.input === undefined ? {} : { input: input.input }),
    ...(input.slots === undefined ? {} : { slots: input.slots }),
    tick: input.ticks ?? 0,
  };
  const execution = executeKernel(kernel, request);
  const executionReport = {
    ok: execution.ok,
    code: execution.code,
    rows: execution.value,
    span: execution.span,
  };
  if (!execution.ok) {
    return {
      report: {
        kit: KIT_ID,
        ok: false,
        stage: 'executeKernel',
        code: execution.code,
        fingerprint: compiled.fingerprint,
        kernelId: kernel.kernelId,
        digestVerified: true,
        execution: executionReport,
      },
      status: 1,
    };
  }

  const report = {
    kit: KIT_ID,
    ok: true,
    inputDigest: sha256Hex(canonicalJson(input)),
    fingerprint: compiled.fingerprint,
    dl: { ok: true },
    functions,
    snapshot: {
      fingerprint: full.snapshot.fingerprint,
      records: full.snapshot.records.length,
      quarantined: full.snapshot.quarantined,
    },
    catalog: { digest: frozen.catalog.digest, entries: frozen.catalog.entries.length },
    kernelId: kernel.kernelId,
    generation: kernel.generation,
    digestVerified: true,
    execution: executionReport,
  };
  return { report, status: 0 };
}

function parseArgs(argv) {
  let input = FIXTURE;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--input') {
      const value = argv[index + 1];
      if (value === undefined) return { error: 'missing value for --input' };
      input = resolve(value);
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      return { help: true };
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }
  return { input };
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.help === true) {
    process.stdout.write(
      'usage: node tools/ontology-conformance.mjs [--input <input.json>]\n' +
        'runs the ontology kernel conformance chain and prints one JSON report\n',
    );
    return;
  }
  if (parsed.error !== undefined) {
    process.stderr.write(`ontology-conformance: ${parsed.error}\n`);
    process.exitCode = 2;
    return;
  }
  if (!existsSync(ENTRY)) {
    process.stderr.write(
      `ontology-conformance: built entry ${ENTRY} is missing; run "pnpm build" first\n`,
    );
    process.exitCode = 2;
    return;
  }
  if (!existsSync(parsed.input)) {
    process.stderr.write(`ontology-conformance: input file not found: ${parsed.input}\n`);
    process.exitCode = 2;
    return;
  }
  let input;
  try {
    input = JSON.parse(readFileSync(parsed.input, 'utf8'));
  } catch (error) {
    const report = refuse('input', 'not-json', { detail: String(error) });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = 2;
    return;
  }
  const module = await import(pathToFileURL(ENTRY).href);
  const { report, status } = await runConformance(input, module);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = status;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
