/**
 * The published tool allowlist: a domain resolves its own tools and nothing else.
 *
 * The failure this prevents is not a bad call; it is a *reachable* tool. A registry that answers "is
 * this tool allowed?" by searching every domain turns each domain's surface into the union of all of
 * them, and the model is then one prompt injection away from a tool it was never offered. So the tests
 * below care most about the negative space: what a domain refuses even when the name exists elsewhere,
 * and what the rendered listing cannot contain.
 */

import { describe, expect, it } from 'vitest';

import {
  ALLOWLIST_REFUSAL_MEANING,
  REGISTRY_PROBLEM_MEANING,
  declareToolRegistry,
  renderToolList,
  resolveToolCall,
  toolsOf,
  type ToolDomainProblemKind,
  type ToolRegistry,
} from '../evolution/allowlist.js';

const search = {
  name: 'search',
  parameters: [
    { name: 'query', type: 'string', required: true },
    { name: 'limit', type: 'number' },
  ],
};

const lookup = { name: 'lookup', parameters: [{ name: 'id', type: 'string', required: true }] };
const refund = { name: 'refund', parameters: [{ name: 'order', type: 'string', required: true }] };

const declaration = [
  {
    id: 'research',
    description: 'read-only retrieval',
    tools: [search, lookup],
  },
  {
    id: 'billing',
    description: 'money movement',
    tools: [refund],
  },
];

function registry(): ToolRegistry {
  const reading = declareToolRegistry(declaration);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.registry;
}

function problemOf(input: unknown): ToolDomainProblemKind[] {
  const reading = declareToolRegistry(input);
  if (reading.ok) throw new Error('expected a refusal');
  return reading.problems.map((one) => one.problem);
}

describe('a domain exposes its own tools', () => {
  it('lists exactly what it declares, sorted by name', () => {
    const listing = toolsOf(registry(), 'research');
    expect(listing.ok).toBe(true);
    if (!listing.ok) return;
    expect(listing.tools.map((one) => one.name)).toEqual(['lookup', 'search']);
    expect(listing.domain).toBe('research');
  });

  it('refuses a domain it does not hold', () => {
    const listing = toolsOf(registry(), 'admin');
    expect(listing.ok).toBe(false);
    if (!listing.ok) expect(listing.reason).toBe('unknown-domain');
  });

  it('resolves a call to a listed tool', () => {
    const call = resolveToolCall(registry(), 'research', 'search');
    expect(call.ok).toBe(true);
    if (call.ok) expect(call.tool.name).toBe('search');
  });

  it('refuses a tool held by another domain, and says which domain holds it', () => {
    const call = resolveToolCall(registry(), 'research', 'refund');
    expect(call.ok).toBe(false);
    if (call.ok) return;
    expect(call.reason).toBe('unlisted-tool');
    expect(call.detail).toContain('billing');
  });

  it('never leaks another domain through the listing it publishes', () => {
    const listing = toolsOf(registry(), 'research');
    if (!listing.ok) return;
    const names = listing.tools.map((one) => one.name);
    expect(names).not.toContain('refund');
    expect(names.every((one) => one !== 'refund')).toBe(true);
  });

  it('says so when no domain at all holds the name it was asked for', () => {
    const call = resolveToolCall(registry(), 'research', 'delete_everything');
    expect(call.ok).toBe(false);
    if (call.ok) return;
    expect(call.reason).toBe('unlisted-tool');
    expect(call.detail).toContain('no published domain enumerates it');
  });

  it('refuses an empty domain identifier and an unknown domain identifier the same way', () => {
    expect(resolveToolCall(registry(), '', 'search')).toMatchObject({
      ok: false,
      reason: 'unknown-domain',
    });
  });
});

describe('a registry that cannot be published', () => {
  it('refuses domains that are not a list', () => {
    expect(problemOf({ id: 'x' })).toEqual(['not-a-list']);
  });

  it('refuses a domain that is not a record', () => {
    expect(problemOf([null])).toEqual(['not-a-domain']);
  });

  it('refuses a domain with no identifier', () => {
    expect(problemOf([{ id: '  ', tools: [search] }])).toEqual(['empty-id']);
    expect(problemOf([{ id: [], tools: [search] }])).toEqual(['empty-id']);
  });

  it('refuses a tool list that is not a list', () => {
    expect(problemOf([{ id: 'a', tools: 'nope' }])).toEqual(['not-a-list']);
  });

  it('refuses a tool that is not a record, and an unreadable parameter list', () => {
    expect(problemOf([{ id: 'a', tools: [5] }])).toEqual(['invalid-tool']);
    expect(problemOf([{ id: 'a', tools: [{ name: 'x', parameters: 'nope' }] }])).toEqual([
      'invalid-tool',
    ]);
  });

  it('refuses two domains with one identifier', () => {
    expect(
      problemOf([
        { id: 'a', tools: [search] },
        { id: 'a', tools: [lookup] },
      ]),
    ).toEqual(['duplicate-domain']);
  });

  it('refuses a domain that enumerates nothing', () => {
    expect(problemOf([{ id: 'a', tools: [] }])).toEqual(['empty-tools']);
  });

  it('refuses a tool the session layer would not expose', () => {
    const completion = {
      name: 'finish',
      parameters: [{ name: 'done', type: 'boolean' }],
    };
    expect(problemOf([{ id: 'a', tools: [completion] }])).toEqual(['invalid-tool']);
  });

  it('refuses the same tool twice inside one domain', () => {
    expect(problemOf([{ id: 'a', tools: [search, search] }])).toEqual(['duplicate-tool']);
  });

  it('refuses a name that two domains declare differently, because the schema is the contract', () => {
    expect(
      problemOf([
        { id: 'a', tools: [search] },
        { id: 'b', tools: [{ name: 'search', parameters: [] }] },
      ]),
    ).toEqual(['conflicting-tool']);
  });

  it('allows a name two domains declare identically, because a shared tool is still enumerated', () => {
    const reading = declareToolRegistry([
      { id: 'a', tools: [search] },
      { id: 'b', tools: [search] },
    ]);
    expect(reading.ok).toBe(true);
  });
});

describe('the rendered surface', () => {
  it('renders the domain it was asked for, sorted, with optional parameters marked', () => {
    const listing = toolsOf(registry(), 'research');
    if (!listing.ok) return;
    expect(renderToolList(listing)).toBe(
      ['lookup(id: string)', 'search(query: string, limit?: number)'].join('\n'),
    );
  });

  it('does not change when a neighbouring domain grows, which is the whole point of scoping', () => {
    const before = toolsOf(registry(), 'research');
    const bigger = declareToolRegistry([
      ...declaration,
      {
        id: 'billing',
        description: 'money movement',
        tools: [refund, { name: 'refund_all', parameters: [] }, { name: 'void', parameters: [] }],
      },
    ]);
    if (!before.ok || !bigger.ok) return;
    const after = toolsOf(bigger.registry, 'research');
    if (!after.ok) return;
    expect(renderToolList(after)).toBe(renderToolList(before));
  });

  it('renders an untyped optional parameter without inventing a type', () => {
    const reading = declareToolRegistry([
      { id: 'a', tools: [{ name: 'ask', parameters: [{ name: 'what' }] }] },
    ]);
    if (!reading.ok) return;
    const listing = toolsOf(reading.registry, 'a');
    if (!listing.ok) return;
    expect(renderToolList(listing)).toBe('ask(what?)');
  });

  it('renders nothing for a domain it could not list', () => {
    expect(renderToolList({ ok: false, reason: 'unknown-domain', detail: 'x' })).toBe('');
  });

  it('renders a tool with no parameters without inventing a signature', () => {
    const reading = declareToolRegistry([{ id: 'a', tools: [{ name: 'ping', parameters: [] }] }]);
    if (!reading.ok) return;
    const listing = toolsOf(reading.registry, 'a');
    if (!listing.ok) return;
    expect(renderToolList(listing)).toBe('ping()');
  });
});

describe('the published vocabularies', () => {
  it('publishes one sentence per problem kind and per call refusal', () => {
    expect(Object.keys(REGISTRY_PROBLEM_MEANING).sort()).toEqual(
      [
        'conflicting-tool',
        'duplicate-domain',
        'duplicate-tool',
        'empty-id',
        'empty-tools',
        'invalid-tool',
        'not-a-domain',
        'not-a-list',
      ].sort(),
    );
    expect(Object.keys(ALLOWLIST_REFUSAL_MEANING).sort()).toEqual([
      'unknown-domain',
      'unlisted-tool',
    ]);
  });

  it('reaches every call refusal, which is what makes the enum closed', () => {
    const reached = new Set<string>();
    const unknown = resolveToolCall(registry(), 'nope', 'search');
    if (!unknown.ok) reached.add(unknown.reason);
    const unlisted = resolveToolCall(registry(), 'research', 'refund');
    if (!unlisted.ok) reached.add(unlisted.reason);
    expect([...reached].sort()).toEqual(Object.keys(ALLOWLIST_REFUSAL_MEANING).sort());
  });
});
