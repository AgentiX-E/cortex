#!/usr/bin/env node
/**
 * What a dispatch costs, before it is dispatched.
 *
 * ## Why this exists
 *
 * Every cost figure this campaign has produced was computed **after** the run, from the artifact, by
 * hand. That is the right way to record a bill and the wrong way to decide whether to pay one: the
 * estimate that framed the last round's plan was off by an order of magnitude, and nothing in the
 * repository could contradict it because no tool turned `question x run` into CNY. A number nobody
 * re-derives is a number that drifts.
 *
 * The gap is not arithmetic. It is that the bill has **three** factors and only two of them are in
 * any artifact:
 *
 * | factor | where it comes from | certainty |
 * | --- | --- | --- |
 * | prompt tokens per question per run | `cost.json`, measured on an archived arm | exact |
 * | the cached share of those tokens | same file, same arm | exact |
 * | completion tokens | **no artifact records it per call** | a range |
 *
 * So this tool reports the first two as a figure and the third as a **band**, and prints the band
 * rather than a midpoint. A point estimate of the one unknown term is how a budget acquires three
 * significant figures and no authority.
 *
 * ## Why the tier is not optional
 *
 * The provider bills peak hours at exactly twice the off-peak rate, and the peak windows are Beijing
 * weekday 09:00-12:00 and 14:00-18:00. On this campaign's measured unit cost that is a swing of
 * roughly one hundred CNY on a single four-repetition run -- larger than every token-side
 * optimisation the repository has measured. A tool that quotes one number is therefore wrong by
 * either half or double, and which one depends on the hour, not on the arm.
 *
 * ## Why holidays are a flag and not a table
 *
 * The provider's rule excludes Chinese statutory holidays, and their dates move with the lunar
 * calendar. A list encoded here would be right this year and silently wrong next year, and a price
 * table that expires without saying so is worse than one that over-states. `--holiday` lets a caller
 * who knows state it; the default applies the weekday rule alone, which prices a holiday as peak --
 * too high, never too low.
 */

import process from 'node:process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { candidates } from './workspace-root.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PRICES = join(HERE, 'prices');

/**
 * The archived arm the unit cost is read from, through the workspace resolver.
 *
 * The documents repository is beside this checkout on a developer's machine and **inside** it on CI,
 * where `verify.yml` checks it out at `path: cortex-docs`. `tools/workspace-root.mjs` exists because
 * every reader of evidence had that bug at once; joining `..` by hand here would reintroduce it in a
 * tool whose whole purpose is to be trusted about a number.
 */
const UNIT_PATH = 'cortex-docs/evidence/longmemeval/cost.json';

function defaultUnitPath() {
  const options = candidates(UNIT_PATH);
  return options.find((file) => existsSync(file)) ?? options.at(-1);
}

/** Minutes since midnight for a `HH:MM` string, so windows compare as numbers rather than strings. */
function minutesOf(hhmm) {
  const [hours, minutes] = hhmm.split(':').map(Number);
  return hours * 60 + minutes;
}

/**
 * Which tier a moment falls in, in the calendar's own timezone.
 *
 * Formatted with `Intl` rather than by shifting the epoch: a fixed UTC offset is wrong twice a year
 * in every zone that observes daylight saving, and reading the wall clock the calendar itself would
 * print is the only version of this that cannot drift. The weekday is taken from the same formatter
 * for the same reason -- deriving it from `getUTCDay()` would answer about a different day whenever
 * the run's instant and the billing calendar disagree by a few hours.
 */
export function tierAt(at, calendar) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: calendar.timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(at);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  // `hour` is `24` at midnight under `hour12: false` in some ICU versions; 24:00 is 00:00.
  const minuteOfDay = (Number(get('hour')) % 24) * 60 + Number(get('minute'));
  const onBillingDay = calendar.weekdays.includes(weekday);
  if (!onBillingDay) return 'offPeak';
  for (const [from, to] of calendar.windows) {
    if (minuteOfDay >= minutesOf(from) && minuteOfDay < minutesOf(to)) return 'peak';
  }
  return 'offPeak';
}

/**
 * The prompt half of the bill, which is the half the artifacts measure.
 *
 * Cached and uncached tokens are billed at rates that differ by two orders of magnitude, so they are
 * projected separately rather than multiplied by a blended rate: a blended figure would move with the
 * cache share, which is a property of the prefix and not of the work, and two arms with the same
 * traffic would read as different costs.
 */
export function projectPrompt({ questions, runs, perQuestionPerRun, cachedShare }, price) {
  const calls = questions * runs;
  const total = Math.round(calls * perQuestionPerRun);
  const hit = Math.round(total * cachedShare);
  const miss = total - hit;
  const cachedCny = (hit / 1e6) * price.cacheHit;
  const uncachedCny = (miss / 1e6) * price.cacheMiss;
  return { calls, total, hit, miss, cachedCny, uncachedCny, cny: cachedCny + uncachedCny };
}

/** The completion half, as a band: no artifact records completion per call, so three unit values are priced. */
export function projectCompletion({ questions, runs }, perCall, price) {
  return perCall.map((unit) => {
    const tokens = Math.round(questions * runs * unit);
    return { perCall: unit, tokens, cny: (tokens / 1e6) * price.output };
  });
}

/** Resolve a model's rates for one tier, in the shape the two projectors expect. */
export function ratesFor(table, model, tier) {
  const entry = table.models[model];
  if (entry === undefined) {
    throw new Error(
      `unknown model ${JSON.stringify(model)}; the table prices ${Object.keys(table.models).join(', ')}`,
    );
  }
  return {
    cacheHit: entry.cacheHitCnyPerMillion[tier],
    cacheMiss: entry.cacheMissCnyPerMillion[tier],
    output: entry.outputCnyPerMillion[tier],
  };
}

/**
 * The unit costs an arm is priced at, and the arm they were measured on.
 *
 * Read from the archived evidence rather than typed here, because a unit cost with no run id behind
 * it is the same defect as a threshold with no denominator: it cannot be checked, so it cannot be
 * corrected.
 */
export function readUnit(file) {
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  const perQuestionPerRun = parsed.readings?.perQuestionPerRun ?? parsed.unit?.perQuestionPerRun;
  const inputs = parsed.inputs ?? parsed.unit ?? {};
  if (typeof perQuestionPerRun !== 'number' || !Number.isFinite(perQuestionPerRun)) {
    throw new Error(`${file} carries no readings.perQuestionPerRun to price against`);
  }
  const promptTokens = inputs.promptTokens;
  const hitTokens = inputs.cacheHitPromptTokens;
  if (typeof promptTokens !== 'number' || typeof hitTokens !== 'number' || promptTokens <= 0) {
    throw new Error(
      `${file} carries no promptTokens/cacheHitPromptTokens to derive the cached share`,
    );
  }
  return {
    perQuestionPerRun,
    cachedShare: hitTokens / promptTokens,
    run: parsed.run ?? inputs.run ?? null,
  };
}

/**
 * Refuse a table whose rates cannot be a rate card.
 *
 * Three properties, each of which a typo would break and none of which a reader would notice:
 * a cached token cannot cost more than an uncached one, an uncached one cannot cost more than an
 * output one, and peak is exactly double off-peak because the provider says so in words. Checking the
 * third against the product rather than against a copy of itself is what makes it a check.
 */
export function checkTable(table) {
  const problems = [];
  for (const [name, entry] of Object.entries(table.models)) {
    for (const tier of ['offPeak', 'peak']) {
      const hit = entry.cacheHitCnyPerMillion[tier];
      const miss = entry.cacheMissCnyPerMillion[tier];
      const out = entry.outputCnyPerMillion[tier];
      if (!(hit < miss))
        problems.push(`${name}/${tier}: cached (${hit}) is not below uncached (${miss})`);
      if (!(miss < out))
        problems.push(`${name}/${tier}: uncached (${miss}) is not below output (${out})`);
      if (tier === 'peak') {
        const off = entry.cacheMissCnyPerMillion.offPeak;
        if (Math.abs(miss - 2 * off) > 1e-9) {
          problems.push(`${name}: peak uncached ${miss} is not twice off-peak ${off}`);
        }
      }
    }
  }
  const windows = table.peakCalendar.windows;
  const spans = windows.map(([from, to]) => [minutesOf(from), minutesOf(to)]);
  for (const [from, to] of spans) {
    if (!(from < to)) problems.push(`peak window ${from}-${to} is empty or inverted`);
    if (from < 0 || to > 24 * 60) problems.push(`peak window ${from}-${to} runs outside a day`);
  }
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i][0] < sorted[i - 1][1])
      problems.push(`peak windows overlap at minute ${sorted[i][0]}`);
  }
  return problems;
}

/** CNY with two decimals and thousands separators, because a bill is read digit by digit. */
function cny(value) {
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function parseArgs(argv) {
  const flags = {
    model: 'deepseek-flash',
    questions: 500,
    runs: 4,
    at: new Date(),
    holiday: false,
    json: false,
    check: false,
    unit: defaultUnitPath(),
    completion: [256, 512, 1024],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--model':
        flags.model = next();
        break;
      case '--questions':
        flags.questions = Number(next());
        break;
      case '--runs':
        flags.runs = Number(next());
        break;
      case '--at':
        flags.at = new Date(next());
        break;
      case '--holiday':
        flags.holiday = true;
        break;
      case '--json':
        flags.json = true;
        break;
      case '--check':
        flags.check = true;
        break;
      case '--unit':
        flags.unit = resolve(next());
        break;
      case '--completion':
        flags.completion = next().split(',').map(Number);
        break;
      default:
        throw new Error(`unknown flag ${JSON.stringify(arg)}`);
    }
  }
  for (const name of ['questions', 'runs']) {
    if (!Number.isInteger(flags[name]) || flags[name] <= 0) {
      throw new Error(`--${name} must be a positive integer, got ${flags[name]}`);
    }
  }
  if (Number.isNaN(flags.at.getTime())) throw new Error('--at is not a date');
  if (flags.completion.some((unit) => !(unit > 0))) {
    throw new Error('--completion units must all be positive');
  }
  return flags;
}

function main(argv) {
  const flags = parseArgs(argv);
  const table = JSON.parse(readFileSync(join(PRICES, 'deepseek.json'), 'utf8'));
  const problems = checkTable(table);
  if (flags.check) {
    if (problems.length > 0) {
      process.stderr.write(`price table is not a rate card:\n  ${problems.join('\n  ')}\n`);
      return 1;
    }
    process.stdout.write(
      'ok: rates ordered, peak is double off-peak, windows disjoint and inside a day\n',
    );
    return 0;
  }
  if (problems.length > 0)
    throw new Error(`price table is not a rate card: ${problems.join('; ')}`);

  const unit = readUnit(flags.unit);
  // A stated holiday is off-peak all day; the weekday rule cannot express one, so it is applied here.
  const tier = flags.holiday ? 'offPeak' : tierAt(flags.at, table.peakCalendar);
  const rates = ratesFor(table, flags.model, tier);
  const prompt = projectPrompt({ questions: flags.questions, runs: flags.runs, ...unit }, rates);
  const completion = projectCompletion(
    { questions: flags.questions, runs: flags.runs },
    flags.completion,
    rates,
  );
  const low = prompt.cny + Math.min(...completion.map((row) => row.cny));
  const high = prompt.cny + Math.max(...completion.map((row) => row.cny));

  if (flags.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          model: flags.model,
          tier,
          at: flags.at.toISOString(),
          questions: flags.questions,
          runs: flags.runs,
          unit: {
            perQuestionPerRun: unit.perQuestionPerRun,
            cachedShare: unit.cachedShare,
            run: unit.run,
          },
          rates,
          prompt,
          completion,
          billCny: { low, high },
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  process.stdout.write(
    [
      `${flags.model}  ${tier} (${flags.at.toISOString()})`,
      `  population  ${flags.questions} questions x ${flags.runs} runs = ${prompt.calls} calls`,
      `  unit        ${unit.perQuestionPerRun.toFixed(2)} prompt tokens per question per run` +
        `${unit.run === null ? '' : `, measured on ${unit.run}`}`,
      `  prompt      ${prompt.total.toLocaleString('en-US')} tokens ` +
        `(${prompt.hit.toLocaleString('en-US')} cached, ${(unit.cachedShare * 100).toFixed(1)}%)`,
      `              cached ${cny(prompt.cachedCny)} + uncached ${cny(prompt.uncachedCny)} = ${cny(prompt.cny)}`,
      '  completion  no artifact records it per call, so it is priced as a band:',
      ...completion.map(
        (row) =>
          `              ${String(row.perCall).padStart(4)} tokens/call -> ${row.tokens.toLocaleString('en-US')} tokens = ${cny(row.cny)}`,
      ),
      `  bill        CNY ${cny(low)} .. ${cny(high)}`,
      '',
      'The prompt half is exact; the completion half is the band. Dispatch at off-peak and the whole',
      'figure halves, which is a larger saving than any token-side change measured in this repository.',
    ].join('\n') + '\n',
  );
  return 0;
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('dispatch-price.mjs')) {
  process.exitCode = main(process.argv.slice(2));
}

export { main, parseArgs };
