/**
 * Prove the adapter reaches the store, before any score means anything.
 *
 * Run inside **their** tree with bun, after `tsc --noEmit` has already said the types line up. This file
 * answers the one question types cannot: does `search` return the turn that contains the answer, from an
 * adapter that looks like a provider to their pipeline?
 *
 * It costs nothing. The bridge is lexical (`build: 'none'` in its manifest), so no provider is called and
 * no token is spent -- which is why it is the first thing the workflow runs and the reason nothing is
 * quoted from a run that has not reached it.
 *
 * Two sessions, two questions, and one deliberate miss. The questions assert **rank**, not membership: a
 * store that returns both sessions with the wrong one first would pass a "contains" check and give their
 * reader the wrong prompt. The miss asserts the floor: their `SearchOptions.threshold` is a similarity
 * floor, the adapter copies it into the request, and the bridge applies it to `score` -- so a query whose
 * words appear nowhere in the corpus returns nothing. Without that floor the store returns both sessions
 * at score 0, which is what this file printed on the run that found the gap.
 */

import { CortexProvider } from './src/providers/cortex';
import type { UnifiedSession } from './src/types/unified';

const sessions: UnifiedSession[] = [
  {
    sessionId: 'smoke-a',
    messages: [
      {
        role: 'user',
        content: 'I moved to Lisbon in March and my landlord is called Duarte.',
        timestamp: '2026-03-04T10:00:00Z',
      },
      { role: 'assistant', content: 'Noted: Lisbon, landlord Duarte, moved in March 2026.' },
    ],
  },
  {
    sessionId: 'smoke-b',
    messages: [
      {
        role: 'user',
        content: 'My laptop is a Framework 13 and it runs Arch with a tiling window manager.',
        timestamp: '2026-03-11T09:30:00Z',
      },
    ],
  },
];

const expectations: Array<{ query: string; first: string }> = [
  { query: 'who is my landlord?', first: 'Duarte' },
  { query: 'what laptop do I use?', first: 'Framework' },
];

/** The floor their harness can send, and the lowest score `lexicalRelevance` gives to real overlap. */
const FLOOR = 0.01;

function fail(message: string): never {
  process.stderr.write(`smoke: ${message}\n`);
  process.exit(1);
}

const provider = new CortexProvider();
await provider.initialize({ apiKey: '' });

if (provider.name !== 'cortex') fail(`name is ${provider.name}`);

const ingested = await provider.ingest(sessions, { containerTag: 'smoke' });
const progress: number[] = [];
await provider.awaitIndexing(ingested, 'smoke', (update) => progress.push(update.total));

if (ingested.documentIds.length !== sessions.length) {
  fail(`ingested ${ingested.documentIds.length} of ${sessions.length} document(s)`);
}
if (progress.length !== 1 || progress[0] !== sessions.length) {
  fail(`awaitIndexing reported ${JSON.stringify(progress)} for ${sessions.length} document(s)`);
}

for (const expectation of expectations) {
  const results = await provider.search(expectation.query, { containerTag: 'smoke', limit: 5 });
  if (results.length === 0) fail(`"${expectation.query}" returned nothing`);
  const first = String(results[0]?.content ?? '');
  if (!first.includes(expectation.first)) {
    // Rank, not membership: the harness formats hits in the order it receives them, so "the right session is
    // somewhere in the list" is a weaker claim than the one this smoke has to make.
    fail(
      `"${expectation.query}" put the wrong hit first: wanted ${expectation.first}, got ${first.slice(0, 120)}`,
    );
  }
  process.stdout.write(`ok  "${expectation.query}" -> first hit is ${expectation.first}\n`);
}

// The floor: a question none of whose words appear in either session. Their harness sends a floor per search and
// the adapter passes it through, so the store must say "nothing" rather than hand the reader both sessions at
// score 0 -- which is what it did before the floor reached it, and what the first dispatch of this job printed.
const miss = await provider.search('what is the capital of Portugal?', {
  containerTag: 'smoke',
  limit: 5,
  threshold: FLOOR,
});
if (miss.length !== 0) {
  fail(
    `a query with no overlapping term returned ${String(miss.length)} hit(s) under a ${String(FLOOR)} floor: ` +
      `${JSON.stringify(miss.map((hit) => hit.content).slice(0, 2))}`,
  );
}
// ... and the floor must not be so eager that it cuts a real hit, or the check above would pass on a store
// that answered nothing at all.
const kept = await provider.search('who is my landlord?', {
  containerTag: 'smoke',
  limit: 5,
  threshold: FLOOR,
});
if (kept.length === 0) fail('the floor cut the session that answers the question');
process.stdout.write(`ok  a ${String(FLOOR)} floor drops the miss and keeps the hit\n`);

// `clear` is what their harness calls between containers. A store that kept its corpus would answer every
// question from every haystack it had ever seen -- which scores well and measures nothing.
await provider.clear('smoke');
const afterClear = await provider.search('who is my landlord?', {
  containerTag: 'smoke',
  limit: 5,
});
if (afterClear.length !== 0) fail(`clear left ${String(afterClear.length)} hit(s)`);
process.stdout.write('ok  clear left nothing behind\n');

// The child is a process, and a live child keeps this one's event loop open: without this the smoke prints its
// verdict and then hangs until the job's timeout, which is a red job reporting the opposite of the transcript.
await provider.close();
process.stdout.write('smoke passed\n');
