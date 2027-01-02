import { describe, expect, it } from 'vitest';
import type { OpenLoop, ProactiveIntentionStatus, SessionSummary } from '@agentix-e/cortex-core';
import {
  proactiveStateComponent,
  sessionListComponent,
  sessionSummaryComponent,
  sessionViewComponent,
  validateComponent,
} from '../index.js';

function summary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: 's1',
    turns: 3,
    lastOrdinal: 2,
    startedAt: 10,
    updatedAt: 30,
    digest: 'abcdef0123456789',
    text: 'first turn | last turn',
    openLoopIds: [],
    skillIds: [],
    ...overrides,
  };
}

function loop(overrides: Partial<OpenLoop> = {}): OpenLoop {
  return {
    id: 'loop-1',
    sessionId: 's1',
    text: 'submit the report',
    targets: ['report'],
    status: 'open',
    createdAt: 1,
    digest: 'digest-1',
    ...overrides,
  };
}

describe('sessionListComponent', () => {
  it('reports missing and empty lists as a gap', () => {
    for (const input of [undefined, [] as const]) {
      expect(sessionListComponent(input)).toEqual({
        kind: 'panel',
        props: { title: 'Sessions' },
        children: [{ kind: 'badge', props: { text: 'no sessions', tone: 'gap' } }],
      });
    }
  });

  it('lists each summary in order with placeholders for blank or unsafe ids', () => {
    const tree = sessionListComponent([
      summary(),
      summary({ sessionId: '', turns: 0 }),
      summary({ sessionId: '<script>', turns: 1 }),
    ]);
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'Sessions' },
      children: [
        { kind: 'badge', props: { text: 's1 · 3 turns', tone: 'product' } },
        { kind: 'badge', props: { text: 'unnamed session · 0 turns', tone: 'product' } },
        { kind: 'badge', props: { text: 'unnamed session · 1 turns', tone: 'product' } },
      ],
    });
    expect(validateComponent(tree)).toEqual({ ok: true });
  });
});

describe('sessionSummaryComponent', () => {
  it('reports a missing summary as a gap', () => {
    expect(sessionSummaryComponent(undefined)).toEqual({
      kind: 'panel',
      props: { title: 'Session summary' },
      children: [{ kind: 'badge', props: { text: 'no summary', tone: 'gap' } }],
    });
  });

  it('reports counts, digest prefix and badges for a summary', () => {
    const tree = sessionSummaryComponent(
      summary({ openLoopIds: ['loop-1'], skillIds: ['skill-a'] }),
    );
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'Session summary' },
      children: [
        { kind: 'metric', props: { label: 'session', value: 's1' } },
        { kind: 'metric', props: { label: 'turns', value: '3' } },
        { kind: 'metric', props: { label: 'last ordinal', value: '2' } },
        { kind: 'metric', props: { label: 'characters', value: '22' } },
        { kind: 'metric', props: { label: 'open loops', value: '1' } },
        { kind: 'metric', props: { label: 'skills', value: '1' } },
        { kind: 'metric', props: { label: 'digest', value: 'abcdef01' } },
        { kind: 'badge', props: { text: '3 turns', tone: 'product' } },
        { kind: 'badge', props: { text: '1 open loops', tone: 'instrument' } },
      ],
    });
    expect(validateComponent(tree)).toEqual({ ok: true });
  });

  it('reports an empty session with a gap badge and no open loops badge', () => {
    const tree = sessionSummaryComponent(summary({ sessionId: '', turns: 0, openLoopIds: [] }));
    const children = tree.children ?? [];
    expect(children).toContainEqual({
      kind: 'metric',
      props: { label: 'session', value: 'unnamed session' },
    });
    expect(children).toContainEqual({
      kind: 'badge',
      props: { text: 'empty session', tone: 'gap' },
    });
    expect(children.some((node) => node.kind === 'metric' && node.props?.label === 'digest')).toBe(
      true,
    );
    expect(tree).not.toHaveProperty('refusals');
    expect(validateComponent(tree)).toEqual({ ok: true });
  });

  it('marks non-hex, missing and markup digests without copying them', () => {
    const nonHex = sessionSummaryComponent(summary({ digest: 'XYZ!' }));
    const missing = sessionSummaryComponent(summary({ digest: '' }));
    const markup = sessionSummaryComponent(summary({ digest: '<b>' }));
    const digestOf = (tree: typeof nonHex): unknown =>
      tree.children?.find((node) => node.props?.label === 'digest')?.props?.value;
    expect(digestOf(nonHex)).toBe('unprintable digest');
    expect(digestOf(missing)).toBe('missing digest');
    expect(digestOf(markup)).toBe('unprintable digest');
    for (const tree of [nonHex, missing, markup]) {
      expect(validateComponent(tree)).toEqual({ ok: true });
    }
  });

  it('marks an unsafe session id and never copies the summary text', () => {
    const tree = sessionSummaryComponent(
      summary({ sessionId: 'a<b', text: '<img src=x onerror=alert(1)>' }),
    );
    expect(tree.children).toContainEqual({
      kind: 'metric',
      props: { label: 'session', value: 'unnamed session' },
    });
    expect(JSON.stringify(tree)).not.toContain('<');
    expect(validateComponent(tree)).toEqual({ ok: true });
  });
});

describe('proactiveStateComponent', () => {
  it('reports missing and empty loops as a gap', () => {
    const expected = {
      kind: 'panel',
      props: { title: 'Proactive memory' },
      children: [
        { kind: 'badge', props: { text: 'no open loops', tone: 'gap' } },
        { kind: 'metric', props: { label: 'open loops', value: '0' } },
      ],
    };
    expect(proactiveStateComponent(undefined)).toEqual(expected);
    expect(proactiveStateComponent([])).toEqual(expected);
  });

  it('counts open and armed loops as working, reports spoken and resolved, and ignores unknown statuses', () => {
    const loops: OpenLoop[] = [
      loop({ id: 'a', status: 'open' }),
      loop({ id: 'b', status: 'armed' }),
      loop({ id: 'c', status: 'spoken' }),
      loop({ id: 'd', status: 'spoken' }),
      loop({ id: 'e', status: 'resolved' }),
      loop({ id: 'f', status: 'bogus' as ProactiveIntentionStatus }),
    ];
    const tree = proactiveStateComponent(loops);
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'Proactive memory' },
      children: [
        { kind: 'metric', props: { label: 'open loops', value: '2' } },
        { kind: 'metric', props: { label: 'spoken', value: '2' } },
        { kind: 'metric', props: { label: 'resolved', value: '1' } },
        { kind: 'badge', props: { text: '2 open', tone: 'product' } },
        { kind: 'badge', props: { text: '1 armed', tone: 'instrument' } },
      ],
    });
    expect(validateComponent(tree)).toEqual({ ok: true });
  });

  it('shows a gap when only terminal loops are present', () => {
    const tree = proactiveStateComponent([
      loop({ status: 'resolved' }),
      loop({ status: 'spoken' }),
    ]);
    const children = tree.children ?? [];
    expect(children).toContainEqual({
      kind: 'metric',
      props: { label: 'open loops', value: '0' },
    });
    expect(children).toContainEqual({
      kind: 'badge',
      props: { text: 'no open loops', tone: 'gap' },
    });
    expect(children.some((node) => node.props?.text === '1 armed')).toBe(false);
    expect(validateComponent(tree)).toEqual({ ok: true });
  });
});

describe('sessionViewComponent', () => {
  it('degrades every missing part to a gap badge and validates', () => {
    const tree = sessionViewComponent();
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'Session continuity' },
      children: [
        {
          kind: 'panel',
          props: { title: 'Session summary' },
          children: [{ kind: 'badge', props: { text: 'no summary', tone: 'gap' } }],
        },
        { kind: 'badge', props: { text: 'no evidence', tone: 'gap' } },
        {
          kind: 'panel',
          props: { title: 'Proactive memory' },
          children: [
            { kind: 'badge', props: { text: 'no open loops', tone: 'gap' } },
            { kind: 'metric', props: { label: 'open loops', value: '0' } },
          ],
        },
      ],
    });
    expect(validateComponent(tree)).toEqual({ ok: true });
  });

  it('combines the degradation flag, summary, evidence metrics and open loops', () => {
    const tree = sessionViewComponent({
      degraded: true,
      summary: summary(),
      evidence: [
        { sessionId: 's1', ordinal: 0, score: 0.5 },
        { sessionId: 's1', ordinal: 1, score: 0.25 },
        { sessionId: 's2', ordinal: 0, score: 0.4 },
      ],
      openLoops: [loop()],
    });
    const children = tree.children ?? [];
    expect(children[0]).toEqual({
      kind: 'badge',
      props: { text: 'degraded to session', tone: 'gap' },
    });
    expect(children).toContainEqual({
      kind: 'metric',
      props: { label: 'evidence turns', value: '3' },
    });
    expect(children).toContainEqual({
      kind: 'metric',
      props: { label: 'evidence sessions', value: '2' },
    });
    expect(children).toContainEqual({
      kind: 'metric',
      props: { label: 'top score', value: '0.50' },
    });
    expect(children).toContainEqual({
      kind: 'badge',
      props: { text: '3 evidence turns', tone: 'product' },
    });
    expect(validateComponent(tree)).toEqual({ ok: true });
  });

  it('treats an empty evidence list like a missing one and clamps a negative top score', () => {
    const empty = sessionViewComponent({ evidence: [] });
    expect(empty.children?.map((node) => node.kind)).toEqual(['panel', 'badge', 'panel']);

    const negative = sessionViewComponent({
      evidence: [{ sessionId: 's1', ordinal: 0, score: -1 }],
    });
    expect(negative.children).toContainEqual({
      kind: 'metric',
      props: { label: 'top score', value: '0.00' },
    });
    expect(validateComponent(negative)).toEqual({ ok: true });
  });
});
