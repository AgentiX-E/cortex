/**
 * Tests for the L2 summary surface: isolation-filtered reads and provenance-aware erasure.
 *
 * The two properties `DESIGN-LAYERED-MEMORY.md` §6 makes a gate for wiring a layer into the prompt
 * are checked here directly: a scope that does not match never sees a record, and an erasure that
 * names a turn id or its wording removes the summary that was derived from it.
 */
import { describe, expect, it } from 'vitest';
import {
  createLayeredProfileStore,
  createLayeredSummaryStore,
  extractiveProfiles,
  extractiveSessionSummary,
  type Profile,
  type SessionSummary,
} from '../index.js';

const A = { teamId: 'team-a', userId: 'u1', agentId: 'a1', sessionId: 's-1' } as const;
const B = { teamId: 'team-b', userId: 'u1', agentId: 'a1', sessionId: 's-1' } as const;

function summary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    ...extractiveSessionSummary({
      sessionId: 's-1',
      isolation: A,
      turns: [
        { id: 'turn-1', content: 'I moved to Lisbon.' },
        { id: 'turn-2', content: 'The lease runs two years.' },
      ],
      chars: 200,
    }),
    ...overrides,
  };
}

describe('createLayeredSummaryStore', () => {
  it('stores a record and returns it only to a matching isolation filter', () => {
    const store = createLayeredSummaryStore();
    const record = summary();
    store.put(record);
    expect(store.size()).toBe(1);
    expect(store.get('s-1', { teamId: 'team-a' })).toEqual(record);
    expect(store.get('s-1', { teamId: 'team-b' })).toBeUndefined();
    expect(store.list({ teamId: 'team-a' })).toHaveLength(1);
    expect(store.list({ teamId: 'team-b' })).toEqual([]);
    expect(store.list({ userId: 'u1' })).toHaveLength(1);
    expect(store.get('missing', { teamId: 'team-a' })).toBeUndefined();
  });

  it('replaces a record for the same scope and session', () => {
    const store = createLayeredSummaryStore();
    store.put(summary());
    const replacement = summary({ text: 'Replacement summary.', sourceTurnIds: ['turn-3'] });
    store.put(replacement);
    expect(store.size()).toBe(1);
    expect(store.get('s-1', { teamId: 'team-a' })?.text).toBe('Replacement summary.');
  });

  it('keeps two tenants with the same session id apart', () => {
    const store = createLayeredSummaryStore();
    store.put(summary());
    store.put(
      extractiveSessionSummary({
        sessionId: 's-1',
        isolation: B,
        turns: [{ id: 'turn-9', content: 'A different tenant.' }],
        chars: 200,
      }),
    );
    expect(store.size()).toBe(2);
    expect(store.get('s-1', { teamId: 'team-a' })?.isolation.teamId).toBe('team-a');
    expect(store.get('s-1', { teamId: 'team-b' })?.isolation.teamId).toBe('team-b');
  });

  it('removes summaries by wording, provenance id or session key', () => {
    const store = createLayeredSummaryStore();
    store.put(summary());
    expect(store.held(['Lisbon'])).toBe(1);
    expect(store.held(['turn-2'])).toBe(1);
    expect(store.held(['s-1'])).toBe(1);
    expect(store.held(['unrelated'])).toBe(0);
    // An empty string is skipped rather than matching every record as a substring.
    expect(store.held([''])).toBe(0);
    expect(store.held([42 as never])).toBe(0);
    expect(store.forget(['unrelated'])).toBe(0);
    expect(store.forget(['Lisbon'])).toBe(1);
    expect(store.size()).toBe(0);
    expect(store.held(['Lisbon'])).toBe(0);
  });

  it('erases every scope for one session id', () => {
    const store = createLayeredSummaryStore();
    store.put(summary());
    store.put(summary({ isolation: B }));
    expect(store.eraseSession('s-1')).toBe(2);
    expect(store.size()).toBe(0);
    expect(store.eraseSession('s-1')).toBe(0);
    store.put(summary());
    expect(store.eraseSession('other')).toBe(0);
  });

  it('freezes the stored copy and normalises the scope', () => {
    const store = createLayeredSummaryStore();
    store.put(summary({ isolation: { userId: ' u1 ', agentId: 'a1', sessionId: 's-1' } }));
    const stored = store.get('s-1', { userId: 'u1' });
    expect(stored?.isolation).toEqual({ userId: 'u1', agentId: 'a1', sessionId: 's-1' });
    expect(Object.isFrozen(stored)).toBe(true);
    expect(Object.isFrozen(stored?.sourceTurnIds)).toBe(true);
  });

  it('refuses malformed records and an empty filter', () => {
    const store = createLayeredSummaryStore();
    expect(() => store.put(summary({ layer: 'l3' as unknown as 'l2' }))).toThrow(/only l2/);
    expect(() => store.put(summary({ key: '  ' }))).toThrow(/key must not be blank/);
    expect(() => store.put(summary({ text: ' ' }))).toThrow(/text must not be blank/);
    expect(() => store.put(summary({ sourceTurnIds: [] }))).toThrow(/provenance must not be empty/);
    expect(() =>
      store.put(summary({ isolation: { userId: 'u1', agentId: '', sessionId: 's-1' } })),
    ).toThrow(/isolation agentId/);
    expect(() => store.list({})).toThrow(/must name at least one dimension/);
  });
});

describe('createLayeredProfileStore', () => {
  function profile(overrides: Partial<Profile> = {}): Profile {
    const [first] = extractiveProfiles({
      isolation: A,
      atoms: [
        { id: 'atom-1', kind: 'identity', text: 'Lives in Lisbon.', sourceTurnIds: ['turn-1'] },
      ],
      kinds: ['identity'],
      chars: 200,
    });
    return { ...(first as Profile), ...overrides };
  }

  it('stores, filters by isolation and erases by wording, provenance or slot key', () => {
    const store = createLayeredProfileStore();
    store.put(profile());
    expect(store.size()).toBe(1);
    expect(store.get('identity', { teamId: 'team-a' })?.text).toBe('Lives in Lisbon.');
    expect(store.get('identity', { teamId: 'team-b' })).toBeUndefined();
    expect(store.list({ userId: 'u1' })).toHaveLength(1);
    expect(store.list({ teamId: 'team-b' })).toEqual([]);
    expect(store.held(['Lisbon'])).toBe(1);
    expect(store.held(['turn-1'])).toBe(1);
    expect(store.held(['identity'])).toBe(1);
    expect(store.forget(['turn-1'])).toBe(1);
    expect(store.held(['Lisbon'])).toBe(0);

    store.put(profile());
    store.put(profile({ isolation: B }));
    expect(store.eraseProfile('identity')).toBe(2);
    expect(store.size()).toBe(0);
    expect(store.eraseProfile('identity')).toBe(0);
  });

  it('refuses a summary record, malformed fields and an empty filter', () => {
    const store = createLayeredProfileStore();
    const summary = extractiveSessionSummary({
      sessionId: 's-1',
      isolation: A,
      turns: [{ id: 'turn-1', content: 'Hello.' }],
      chars: 50,
    });
    expect(() => store.put(summary as unknown as Profile)).toThrow(/only l3/);
    expect(() => store.put(profile({ key: '  ' }))).toThrow(/key must not be blank/);
    expect(() => store.put(profile({ text: ' ' }))).toThrow(/text must not be blank/);
    expect(() => store.put(profile({ sourceTurnIds: [] }))).toThrow(/provenance must not be empty/);
    expect(() => store.list({})).toThrow(/must name at least one dimension/);
  });

  it('freezes the stored copy', () => {
    const store = createLayeredProfileStore();
    store.put(profile());
    const stored = store.get('identity', { teamId: 'team-a' });
    expect(Object.isFrozen(stored)).toBe(true);
    expect(Object.isFrozen(stored?.sourceTurnIds)).toBe(true);
  });
});
