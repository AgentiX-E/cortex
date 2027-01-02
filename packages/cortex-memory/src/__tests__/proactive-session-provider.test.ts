import { describe, expect, it } from 'vitest';
import {
  CortexSessionProvider,
  createProactiveSessionProvider,
  type ProviderSession,
} from '../index.js';

const options = {
  now: 1_700_000_000_000,
  sessionBudget: 4,
  budgetUnit: 'turns' as const,
  trim: true,
  label: 'proactive-session',
};
const sessions: ProviderSession[] = [
  {
    id: 's-b',
    at: 100,
    turns: [
      { role: 'user', content: 'the expense report is due friday' },
      { role: 'assistant', content: 'noted' },
    ],
  },
  { id: 's-a', at: 200, turns: [{ role: 'user', content: 'call the bank about the loan' }] },
  { id: 's-c', at: 300, turns: [] },
];

describe('createProactiveSessionProvider', () => {
  it('exposes the same surface as CortexSessionProvider', () => {
    const provider = createProactiveSessionProvider(options);
    expect(provider.name).toBe('proactive-session');
    expect(provider.build).toBe('none');
    expect(typeof provider.ingest).toBe('function');
    expect(typeof provider.search).toBe('function');
    expect(typeof provider.reset).toBe('function');
    const reference = new CortexSessionProvider(options);
    expect(reference.name).toBe(provider.name);
    expect(reference.build).toBe(provider.build);
  });

  it('defaults its label and budget exactly as the reference provider does', () => {
    const provider = createProactiveSessionProvider({ now: 5 });
    expect(provider.name).toBe('cortex-session');
    expect(provider.build).toBe('none');
  });

  it('ingests sessions with the same dedupe and replacement report', async () => {
    const provider = createProactiveSessionProvider(options);
    const reference = new CortexSessionProvider(options);
    const first = await provider.ingest(sessions);
    const expected = await reference.ingest(sessions);
    expect(first).toEqual(expected);
    expect(first).toMatchObject({ sessions: 2, turns: 3, duplicates: 0, replaced: 0 });
    expect(first.skipped).toEqual(['empty:s-c']);

    const again = await provider.ingest(sessions);
    expect(again.duplicates).toBe(2);
    expect(again.replaced).toBe(0);
  });

  it('searches with the same ranking, budget and hits as the reference provider', async () => {
    const provider = createProactiveSessionProvider(options);
    const reference = new CortexSessionProvider(options);
    await provider.ingest(sessions);
    await reference.ingest(sessions);
    const query = { limit: 5 };
    expect(await provider.search('expense report', query)).toEqual(
      await reference.search('expense report', query),
    );
    expect(await provider.search('bank loan', query)).toEqual(
      await reference.search('bank loan', query),
    );
  });

  it('resets its corpus', async () => {
    const provider = createProactiveSessionProvider(options);
    await provider.ingest(sessions);
    await provider.reset();
    expect(await provider.search('expense report', { limit: 3 })).toEqual([]);
  });
});
