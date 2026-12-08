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
 * Two sessions, three questions, and one deliberate miss: a search that returns everything would pass a
 * check that only asked "did it return hits".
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

const expectations: Array<{ query: string; contains: string; absent?: string }> = [
  { query: 'who is my landlord?', contains: 'Duarte' },
  { query: 'what laptop do I use?', contains: 'Framework' },
  { query: 'what is the capital of Portugal?', contains: 'Lisbon', absent: 'Framework' },
];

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
  const text = results.map((hit) => String(hit.content)).join('\n');
  if (results.length === 0) fail(`"${expectation.query}" returned nothing`);
  if (!text.includes(expectation.contains)) {
    fail(
      `"${expectation.query}" returned no hit containing ${expectation.contains}: ${text.slice(0, 200)}`,
    );
  }
  if (expectation.absent !== undefined && text.includes(expectation.absent)) {
    fail(
      `"${expectation.query}" returned a hit containing ${expectation.absent}, which is the other session`,
    );
  }
  process.stdout.write(`ok  "${expectation.query}" -> ${String(results.length)} hit(s)\n`);
}

// `clear` is what their harness calls between containers. A store that kept its corpus would answer every
// question from every haystack it had ever seen -- which scores well and measures nothing.
await provider.clear('smoke');
const afterClear = await provider.search('who is my landlord?', {
  containerTag: 'smoke',
  limit: 5,
});
if (afterClear.length !== 0) fail(`clear left ${String(afterClear.length)} hit(s)`);
process.stdout.write('ok  clear left nothing behind\n');
process.stdout.write('smoke passed\n');
