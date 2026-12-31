#!/usr/bin/env node
/**
 * What a stored transcript costs per question, measured rather than argued.
 *
 * ## The claim this exists to keep honest
 *
 * `Corpus` reads the whole transcript on every question (`sessions()`), so `askStored()` is O(corpus). That
 * is a real cost and the design accepted it on an argument: the answer path is **already** O(corpus), because
 * `answerSessions` admits every turn in the caller's `context` before it selects anything. If that is true,
 * the read is a constant factor on work that was already being done, and storing the transcript changes
 * nothing about the shape of the cost.
 *
 * If it is false — if the read dominates assembly by more than 2x — the design is wrong in the direction that
 * matters, and the registered fallback is to drop `askStored` and keep only `remember` (the caller passes the
 * context it just stored). `docs/07-sota-v4-review-and-plan.md` §6 writes that down as a falsifiable clause
 * before the code existed; this file is how it is checked.
 *
 * ## Why 10^5 turns and not a fixture
 *
 * Because the ratio is only interesting at a size where the two halves have different shapes. On ten turns
 * both are microseconds and the answer is noise. 10^5 turns is 500 sessions of 200, roughly a year of one
 * person's conversations, and it is the size the design's own reading-amplification argument names.
 *
 * ## What is timed, and what is held constant
 *
 * | reading | what runs |
 * | --- | --- |
 * | `read` | `corpus.sessions()` — one full scan of two tables, JSON-parsed and grouped |
 * | `assemble` | `answerSessions(question, sessions)` over the same array, with a stub reader |
 * | `stored` | `askStored(question)` — the two together, through the product's public method |
 *
 * The reader is a stub that returns a constant: this measures the machine's work, not a provider's latency,
 * and a network call in either arm would swamp both. `maxPromptChars` is the registered arm's room, because
 * the alternative — no cap on 10^5 turns — builds a twelve-megabyte prompt and measures string concatenation
 * instead.
 *
 * ## Why every reading is the fastest of three, not one sample
 *
 * Because the artifact is read by a gate that asserts an ordering between two of them — `stored >= assemble`,
 * i.e. the stored path does at least the work the assembly path does — and two single samples of a loaded
 * machine do not preserve an ordering that holds for the code. Measured on 2026-11-16 while a browser suite
 * ran beside this: `assemble` 2004.87 ms against `stored` 1848.67 ms, an inversion of 8% in a relationship
 * that is a *decomposition* of the same work. The check was right and the estimator was not: load only ever
 * adds time, so the minimum over repetitions is the sample least contaminated by it, and it is the estimator
 * every later comparison in this file uses.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Where the artifact goes **when the caller says so**, and nowhere by default.
 *
 * ## Why this is not the tracked path with a default
 *
 * Because `pnpm check` runs this file, and the tracked path lives in another repository
 * (`cortex-docs/evidence/corpus/read-cost.json`). A gate that writes a tracked file is a gate whose
 * output depends on the machine's load, and this one dirtied three rounds of commits with an
 * 0.11 → 0.13 re-timing that no round had asked for. The value is a measurement, so it belongs in a
 * commit that says "re-timed"; the gate only has to know the clause still holds.
 *
 * `pnpm corpus:census` therefore reads, and `pnpm corpus:census:write` writes. Both run the same
 * arithmetic -- there is no second code path a reader has to trust -- and the only difference is where
 * the JSON ends up.
 */
const OUT = (() => {
  const at = process.argv.indexOf('--out');
  if (at === -1) return undefined;
  const target = process.argv[at + 1];
  if (target === undefined || target.startsWith('--')) {
    throw new Error('--out needs a path, e.g. --out ../cortex-docs/evidence/corpus/read-cost.json');
  }
  return resolve(process.cwd(), target);
})();

const { MemoryEmbeddingCacheStore } = await import(
  join(REPO, 'packages/cortex-core/dist/index.js')
);
const { Corpus } = await import(join(REPO, 'packages/cortex-memory/dist/corpus.js'));
const { CortexMemory } = await import(join(REPO, 'packages/cortex-memory/dist/memory.js'));
const { SqliteStorage } = await import(
  join(REPO, 'packages/cortex-storage/dist/storage/sqlite.js')
);

const NOW = 1_759_470_000_000;
const SESSIONS = 500;
const TURNS_PER_SESSION = 200;
const ROOM = 48_000;

/** The stub reader. Constant, so the two arms differ only in what the machine does. */
const llm = {
  complete: () => Promise.resolve('Anke'),
  completeStructured: () => Promise.resolve({}),
};

/**
 * One turn of plausible prose.
 *
 * Deterministic, and different in every session: a corpus of one repeated sentence would let a JSON parser
 * intern the string and make the read look cheaper than it is.
 */
function turn(session, ordinal) {
  return (
    `[2023/05/${String((ordinal % 28) + 1).padStart(2, '0')} (Sat) 10:00] user: In session ${String(session)} ` +
    `I mentioned turn ${String(ordinal)} about the invoice for the bicycle repair, ` +
    'and Anke said it would be settled before the end of the month.'
  );
}

const dir = mkdtempSync(join(tmpdir(), 'cortex-corpus-read-'));
const store = new SqliteStorage({ filename: join(dir, 'corpus.db') });
const corpus = new Corpus({ store, now: NOW });

const writing = Date.now();
for (let session = 0; session < SESSIONS; session += 1) {
  const turns = [];
  for (let ordinal = 0; ordinal < TURNS_PER_SESSION; ordinal += 1) {
    turns.push({ sessionId: `s${String(session)}`, ordinal, text: turn(session, ordinal) });
  }
  // Batched per session: the corpus appends a transcript in the shape a conversation arrives in, and one
  // turn per transaction would measure the transaction overhead rather than the read.
  await corpus.append(turns);
}
const writeMs = Date.now() - writing;

const memory = new CortexMemory({
  llm,
  now: NOW,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: Number.POSITIVE_INFINITY },
  maxPromptChars: ROOM,
  corpus,
  // The vector channel is deliberately off: an embedding call per turn would put a network stub in the
  // middle of both arms and the ratio would measure that instead.
  index: { store: new MemoryEmbeddingCacheStore() },
});

const question = 'When will the invoice for the bicycle repair be settled?';

// Warm the two code paths so the first arm does not pay for JIT and the second arm's numbers do not inherit
// a colder machine. One throwaway question at a tenth of the size would not be comparable, so the warm-up is
// the same size as the measurement -- it costs one extra read and one extra assembly.
//
// A full collection runs **before** every sample, outside the timed window. Process CPU time removed the
// host contention that inverted the pair twice, yet the full suite on 2026-12-31 still inverted it by
// 0.04% (stored 1800.91 ms against assemble 1801.62 ms): the stored arm allocates the whole transcript
// before the answer while the assembly arm allocates only the answer, so the two arms started their
// samples on different heaps and V8 attributed a different amount of garbage-collection work to them.
// Starting every sample from the same collected heap keeps the decomposition an identity of work rather
// than of whatever the previous repetition left behind.
setFlagsFromString('--expose_gc');
const collectGarbage = runInNewContext('gc');
const timed = async (fn) => {
  collectGarbage();
  const started = process.cpuUsage();
  const value = await fn();
  const used = process.cpuUsage(started);
  return { ms: (used.user + used.system) / 1000, value };
};
const warmRead = await timed(() => corpus.sessions());
await memory.askStored(question);
const warm = {
  readMs: warmRead.ms,
  assembleMs: (await timed(() => memory.answerSessions(question, warmRead.value))).ms,
};

/**
 * A read that is genuinely slower, so the gate can be shown to fire.
 *
 * Not a multiplied number: the arm really runs the scan `SLOW_READS` times, and the timing is the measurement
 * of that. A gate nobody has watched fail is a gate that may be comparing nothing, and inflating a variable
 * would leave the artifact carrying a figure no code produced.
 */
const FAULT = process.env['CORTEX_CORPUS_READ_CENSUS_FAULT'];

/**
 * How many scans the faulted arm runs, calibrated so the fault dominates **on this machine**.
 *
 * It used to be the constant 25, which is a guess at dominance rather than a construction: 25 scans outran
 * twice the assembly on the machine that produced the archived reading, and came to **1.67x** on the machine
 * that ran the suite on 2026-11-19 -- so the clause did not fire and the test asserting that it fires filed a
 * failure against the very thing the fault exists to demonstrate. A premise expressed as a multiplier against
 * a machine-dependent ratio is not a premise.
 *
 * The warm-up above has already timed one assembly and one scan, so the count can be measured instead of
 * guessed: enough scans to reach three times the warm-up assembly at the warm-up scan's cost. Three and not
 * two because the two halves of the published ratio are measured in the faulted process too, where the
 * assembly may be slower. The floor of 25 keeps the archived reading's shape on a machine slow enough that 25
 * already dominates, and `readRepeats` records the count so two censuses can be compared.
 */
const DOMINANCE_TARGET = 3;
const SLOW_READS =
  FAULT === 'slow-read'
    ? Math.max(25, Math.ceil((DOMINANCE_TARGET * warm.assembleMs) / Math.max(warm.readMs, 0.001)))
    : 1;

/**
 * The fastest of {@link REPS} runs, and the last value the run produced.
 *
 * `REPS` rather than one: see the header on why an ordering between two single samples is not a measurement.
 * The value is returned so a repeated run can hand its result to the next measurement — `read` produces the
 * session array the assembly is timed over, and re-reading it three times must still leave one array behind.
 */
const REPS = 3;
async function fastest(fn) {
  let best = Number.POSITIVE_INFINITY;
  let value;
  for (let attempt = 0; attempt < REPS; attempt += 1) {
    const timedRun = await timed(fn);
    value = timedRun.value;
    if (timedRun.ms < best) best = timedRun.ms;
  }
  return { ms: best, value };
}

const read = await fastest(async () => {
  let sessions = await corpus.sessions();
  for (let attempt = 1; attempt < SLOW_READS; attempt += 1) sessions = await corpus.sessions();
  return sessions;
});
const readMs = read.ms;
const readSessions = read.value;

/**
 * The decomposition pair, measured in the same repetitions rather than one after the other.
 *
 * `stored` runs `read` and `assemble` together, so its work cannot be below the assembly it contains.
 * Two separate `fastest` passes can still invert that ordering: the assembly pass warms the JIT for the
 * stored pass that follows it, and a loaded machine's minimum drifts with it. Measured in the full suite on
 * 2026-12-31: `stored` 1860.5 ms against `assemble` 1902.61 ms, 2.2% inverted on a clause that is an
 * identity; alternating the two calls inside every repetition fixed that pair, yet the next full-suite run
 * inverted again at 1845.21 ms against 1986.82 ms, because scheduler preemption on a busy host adds wall time
 * to whichever arm catches the spike. The decomposition is an identity of work, so every timing is process
 * CPU time (`process.cpuUsage`) rather than wall time: contention on other processes does not enter the
 * reading, and the read's own work stays visible above the assembly it is added to. Alternating the order
 * inside every repetition still gives both paths the same JIT warmth. A third full-suite run still inverted
 * by 0.04% (1800.91 ms against 1801.62 ms): both arms started on different heaps, so the collector's work
 * landed unevenly. Every sample now begins with a full collection (`timed`), and the pair is sampled five
 * times rather than three. The stored arm is still the product's public `askStored()`, not a derived sum.
 */
async function pairedFastest(first, second) {
  let firstBest = Number.POSITIVE_INFINITY;
  let secondBest = Number.POSITIVE_INFINITY;
  // More repetitions than the single-arm `fastest`: the identity compares two minima that each carry a
  // little collection noise, so the pair is sampled five times with the order swapped on odd attempts.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const calls = attempt % 2 === 0 ? [first, second] : [second, first];
    for (const call of calls) {
      const elapsed = (await timed(call)).ms;
      if (call === first) firstBest = Math.min(firstBest, elapsed);
      else secondBest = Math.min(secondBest, elapsed);
    }
  }
  return { firstMs: firstBest, secondMs: secondBest };
}

const decomposition = await pairedFastest(
  () => memory.answerSessions(question, readSessions),
  () => memory.askStored(question),
);
const assembleMs = decomposition.firstMs;
const storedMs = decomposition.secondMs;

const turns = await corpus.size();
const ratio = readMs / assembleMs;
await store.close();
rmSync(dir, { recursive: true, force: true });

const census = {
  $comment:
    'Written by tools/corpus-read-census.mjs. A corpus of 10^5 turns in a real SQLite file, then three ' +
    'timings in process CPU milliseconds: the read (`corpus.sessions()`), the assembly (`answerSessions` ' +
    'over the same array with a stub reader at the registered 48k room), and the two together through ' +
    '`askStored()`. The single arms are the fastest of ' +
    `${String(REPS)} runs and the decomposition pair the fastest of 5 alternating samples, each starting ` +
    'from a full collection, because load only adds time and the gate compares two of them; CPU time keeps ' +
    'other processes on a busy host out of the decomposition `stored >= assemble`, which is an identity of ' +
    'work. The ratio is the ' +
    'registered falsifiable clause: above 2.0 the read-amplification design does not hold and `askStored` is ' +
    'withdrawn in favour of `remember` alone.',
  dataset: `${String(turns)} turns, ${String(SESSIONS)} sessions x ${String(TURNS_PER_SESSION)}, one SQLite file`,
  room: ROOM,
  fault: FAULT ?? null,
  readRepeats: SLOW_READS,
  readMs: round(readMs),
  assembleMs: round(assembleMs),
  storedMs: round(storedMs),
  writeMs,
  ratio: round(ratio),
  reading:
    'read / assemble. One number, because the clause is one comparison: does the transcript scan cost more ' +
    'than twice the work the answer path was already doing over the same turns?',
};

function round(value) {
  return Math.round(value * 100) / 100;
}

// A reader by default and a writer only when told where: the JSON is the same value either way, so a
// gate that reads it and a round that records it cannot disagree about what was measured.
//
// The JSON is printed **last** on the read path, so `stdout` is one parseable object rather than an object
// followed by a sentence about it. That ordering is not cosmetic: the test that asserts this tool no longer
// writes the tracked file parses the output, and a summary line after the closing brace would make it fail
// for the format rather than for the write.
if (OUT !== undefined) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(census, null, 2)}\n`);
  console.log(`wrote ${OUT}`);
}

// The clause, in the tool rather than in a reader. `answerSessions` is the comparison rather than a
// hand-built prompt: it is the work `askStored` delegates to, so the difference between the two timings is
// the read and nothing else.
if (census.ratio > 2) {
  console.error(
    `FAILED: the transcript read cost ${String(census.ratio)}x the answer path's own work over the same ` +
      `${String(turns)} turns (read ${String(census.readMs)}ms, assemble ${String(census.assembleMs)}ms). ` +
      'The registered clause says the read-amplification design does not hold above 2.0x -- drop `askStored` ' +
      'and keep `remember`, and record the reading in the plan.',
  );
  process.exitCode = 1;
} else {
  console.log(
    `corpus read census ok -- ${String(turns)} turns; read ${String(census.readMs)}ms, assemble ` +
      `${String(census.assembleMs)}ms, stored ${String(census.storedMs)}ms; ratio ${String(census.ratio)}x ` +
      `(clause: <= 2.0x)`,
  );
  if (OUT === undefined) process.stdout.write(`${JSON.stringify(census, null, 2)}\n`);
}
