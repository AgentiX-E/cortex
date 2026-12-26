import { describe, expect, it } from 'vitest';

import {
  BADGE_TONES,
  COMPONENT_CATALOGUE,
  COMPONENT_KINDS,
  escapeHtml,
  renderComponent,
  validateComponent,
  type ComponentRefusal,
} from '../index.js';

function refusalKinds(refusals: readonly ComponentRefusal[]): string[] {
  return refusals.map((refusal) => refusal.kind);
}

function panel(title: string, children?: unknown[]): Record<string, unknown> {
  const node: Record<string, unknown> = { kind: 'panel', props: { title } };
  if (children !== undefined) node['children'] = children;
  return node;
}

describe('the closed component catalogue', () => {
  it('declares exactly the four kinds the portal draws and freezes it', () => {
    expect(COMPONENT_KINDS).toEqual(['panel', 'metric', 'badge', 'action']);
    expect(Object.keys(COMPONENT_CATALOGUE).sort()).toEqual([...COMPONENT_KINDS].sort());
    expect(Object.isFrozen(COMPONENT_CATALOGUE)).toBe(true);
    expect(BADGE_TONES).toEqual(['product', 'instrument', 'blocked', 'gap']);
  });

  it('validates a panel with children and renders its title and children', () => {
    const tree = panel('Ledger', [
      { kind: 'metric', props: { label: 'tests', value: '139' } },
      { kind: 'badge', props: { text: 'product', tone: 'product' } },
    ]);
    expect(validateComponent(tree)).toEqual({ ok: true });
    const rendered = renderComponent(tree);
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    expect(rendered.html).toContain('<h2>Ledger</h2>');
    expect(rendered.html).toContain('pg-metric-label">tests</span>');
    expect(rendered.html).toContain('pg-metric-value">139</strong>');
    expect(rendered.html).toContain('pg-badge-product">product</span>');
  });

  it('renders a panel without children and every badge tone', () => {
    expect(renderComponent(panel('Empty'))).toEqual({
      ok: true,
      html: '<section class="pg-panel"><h2>Empty</h2></section>',
    });
    for (const tone of BADGE_TONES) {
      const rendered = renderComponent({ kind: 'badge', props: { text: tone, tone } });
      expect(rendered).toEqual({
        ok: true,
        html: `<span class="pg-badge pg-badge-${tone}">${tone}</span>`,
      });
    }
  });

  it('renders an action button enabled and disabled', () => {
    expect(
      renderComponent({
        kind: 'action',
        props: { id: 'approve-1', label: 'Approve', enabled: true },
      }),
    ).toEqual({
      ok: true,
      html: '<button type="button" class="pg-action" data-action-id="approve-1">Approve</button>',
    });
    expect(
      renderComponent({ kind: 'action', props: { id: 'deny-1', label: 'Deny', enabled: false } }),
    ).toEqual({
      ok: true,
      html: '<button type="button" class="pg-action" data-action-id="deny-1" disabled>Deny</button>',
    });
  });

  it('escapes every character that matters in an HTML interpolation', () => {
    expect(escapeHtml(`a & b < c > d " e ' f`)).toBe('a &amp; b &lt; c &gt; d &quot; e &#39; f');
    const rendered = renderComponent({
      kind: 'metric',
      props: { label: 'R&D "x"', value: `it's` },
    });
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    expect(rendered.html).toContain('R&amp;D &quot;x&quot;');
    expect(rendered.html).toContain('it&#39;s');
  });
});

describe('component refusals', () => {
  it('refuses a tree that is not an object', () => {
    for (const bad of [null, undefined, 'panel', 7, []]) {
      const verdict = validateComponent(bad);
      expect(verdict.ok).toBe(false);
      if (verdict.ok) return;
      expect(refusalKinds(verdict.refusals)).toEqual(['not-an-object']);
      expect(verdict.refusals[0]?.path).toBe('root');
    }
  });

  it('refuses an unknown kind, including a script tag injected as a component', () => {
    const script = validateComponent({ kind: 'script', props: { src: 'x' } });
    expect(script.ok).toBe(false);
    if (script.ok) return;
    expect(script.refusals).toEqual([
      { kind: 'unknown-kind', path: 'root', detail: '"script" is not in the component catalogue' },
    ]);
    const noKind = validateComponent({ props: {} });
    expect(noKind.ok).toBe(false);
    if (noKind.ok) return;
    expect(noKind.refusals[0]?.detail).toBe('a component node needs a string "kind"');
  });

  it('refuses an undeclared field on the node itself', () => {
    const verdict = validateComponent({
      kind: 'badge',
      props: { text: 'x', tone: 'gap' },
      onclick: 'alert(1)',
    });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.refusals).toEqual([
      {
        kind: 'unexpected-prop',
        path: 'root',
        detail: '"onclick" is not a field of a component node',
      },
    ]);
  });

  it('refuses props that are not an object and reports every missing prop', () => {
    const notObject = validateComponent({ kind: 'badge', props: ['x'] });
    expect(notObject.ok).toBe(false);
    if (notObject.ok) return;
    expect(notObject.refusals).toEqual([
      { kind: 'bad-prop-type', path: 'root.props', detail: 'props must be an object' },
    ]);
    const missing = validateComponent({ kind: 'metric' });
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(refusalKinds(missing.refusals)).toEqual(['missing-prop', 'missing-prop']);
    expect(missing.refusals.map((refusal) => refusal.path)).toEqual([
      'root.props.label',
      'root.props.value',
    ]);
  });

  it('refuses an undeclared prop rather than ignoring it', () => {
    const verdict = validateComponent({
      kind: 'metric',
      props: { label: 'a', value: 'b', unit: 'km' },
    });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.refusals).toEqual([
      {
        kind: 'unexpected-prop',
        path: 'root.props.unit',
        detail: '"unit" is not a prop of this component',
      },
    ]);
  });

  it('refuses a missing required prop', () => {
    const verdict = validateComponent({ kind: 'badge', props: { text: 'x' } });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.refusals).toEqual([
      { kind: 'missing-prop', path: 'root.props.tone', detail: '"tone" is required' },
    ]);
  });

  it('refuses wrong types, blank text and markup text in string props', () => {
    const wrongType = validateComponent({ kind: 'metric', props: { label: 5, value: 'x' } });
    expect(wrongType.ok).toBe(false);
    if (wrongType.ok) return;
    expect(wrongType.refusals).toEqual([
      { kind: 'bad-prop-type', path: 'root.props.label', detail: 'expected a string' },
    ]);

    const blank = validateComponent({ kind: 'metric', props: { label: 'a', value: '   ' } });
    expect(blank.ok).toBe(false);
    if (blank.ok) return;
    expect(blank.refusals).toEqual([
      { kind: 'bad-prop-type', path: 'root.props.value', detail: 'expected a non-blank string' },
    ]);

    const injected = validateComponent({ kind: 'badge', props: { text: '<b>x</b>', tone: 'gap' } });
    expect(injected.ok).toBe(false);
    if (injected.ok) return;
    expect(injected.refusals).toEqual([
      {
        kind: 'unsafe-text',
        path: 'root.props.text',
        detail: 'text carrying markup characters is refused; components take plain text only',
      },
    ]);
  });

  it('refuses non-boolean action flags and wrong badge tones, naming the enum on a bad tone', () => {
    const flag = validateComponent({
      kind: 'action',
      props: { id: 'a', label: 'b', enabled: 'yes' },
    });
    expect(flag.ok).toBe(false);
    if (flag.ok) return;
    expect(flag.refusals).toEqual([
      { kind: 'bad-prop-type', path: 'root.props.enabled', detail: 'expected a boolean' },
    ]);

    const toneType = validateComponent({ kind: 'badge', props: { text: 'x', tone: 3 } });
    expect(toneType.ok).toBe(false);
    if (toneType.ok) return;
    expect(toneType.refusals).toEqual([
      {
        kind: 'bad-prop-type',
        path: 'root.props.tone',
        detail: 'expected one of the badge tones as a string',
      },
    ]);

    const toneEnum = validateComponent({ kind: 'badge', props: { text: 'x', tone: 'loud' } });
    expect(toneEnum.ok).toBe(false);
    if (toneEnum.ok) return;
    expect(toneEnum.refusals).toEqual([
      {
        kind: 'bad-enum',
        path: 'root.props.tone',
        detail: 'expected one of product, instrument, blocked, gap',
      },
    ]);
  });

  it('refuses children where the kind takes none, and children that are not an array', () => {
    const forbidden = validateComponent({
      kind: 'metric',
      props: { label: 'a', value: 'b' },
      children: [],
    });
    expect(forbidden.ok).toBe(false);
    if (forbidden.ok) return;
    expect(forbidden.refusals).toEqual([
      { kind: 'children-not-allowed', path: 'root', detail: 'metric takes no children' },
    ]);

    const notArray = validateComponent({ kind: 'panel', props: { title: 'x' }, children: 'x' });
    expect(notArray.ok).toBe(false);
    if (notArray.ok) return;
    expect(notArray.refusals).toEqual([
      { kind: 'not-an-object', path: 'root.children', detail: 'children must be an array' },
    ]);
  });

  it('refuses a tree nested deeper than four levels and names the path', () => {
    let tree: Record<string, unknown> = panel('d6');
    for (let i = 5; i >= 0; i -= 1) tree = panel(`d${String(i)}`, [tree]);
    const verdict = validateComponent(tree);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.refusals).toEqual([
      {
        kind: 'too-deep',
        path: 'root.children[0].children[0].children[0].children[0].children[0]',
        detail: 'a view may nest at most 4 levels',
      },
    ]);
  });

  it('refuses a tree with more than 64 nodes and reports the overflow once', () => {
    const children = Array.from({ length: 65 }, (_, index) => ({
      kind: 'badge',
      props: { text: `n${String(index)}`, tone: 'gap' },
    }));
    const verdict = validateComponent(panel('wide', children));
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(refusalKinds(verdict.refusals)).toEqual(['too-many-nodes']);
    expect(verdict.refusals[0]?.detail).toBe('a view may carry at most 64 nodes');
  });

  it('collects several independent refusals in one verdict', () => {
    const verdict = validateComponent(
      panel('multi', [{ kind: 'script' }, { kind: 'metric', props: { label: 'a' } }]),
    );
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(refusalKinds(verdict.refusals)).toEqual(['unknown-kind', 'missing-prop']);
  });

  it('returns the refusals from renderComponent and no html at all', () => {
    const outcome = renderComponent({ kind: 'iframe', props: { src: 'https://example.com' } });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusals[0]?.kind).toBe('unknown-kind');
    expect('html' in outcome).toBe(false);
  });
});
