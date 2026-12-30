/**
 * The SHACL 1.2 inference views: the closed summary tree, the escaped derivation page with the
 * rules, trace, inferred, derived and temporary triples, and the refuse-to-print rule of the
 * catalogue.
 */
import { describe, expect, it } from 'vitest';

import { inferenceComponent, renderInferencePage } from '../index.js';
import type { InferenceApplicationView, InferenceReading, InferenceRuleView } from '../index.js';

type AcceptedReading = Extract<InferenceReading, { ok: true }>;

const TRIPLE = 'http://example.org/alice http://example.org/derived http://example.org/x .';

const RULE: InferenceRuleView = {
  id: 'http://example.org/r',
  kind: 'sparql',
  layer: 0,
  order: 2,
  once: true,
  conditions: ['I<http://example.org/Condition>'],
  expectedPredicates: ['http://example.org/area'],
};

const APPLICATION: InferenceApplicationView = {
  rule: 'http://example.org/r',
  layer: 0,
  order: 2,
  pass: null,
  once: true,
  focus: 'http://example.org/alice',
  added: [TRIPLE],
};

function accepted(overrides: Partial<AcceptedReading> = {}): AcceptedReading {
  return {
    ok: true,
    tenant: 'portal',
    shapesFileName: 'shapes.ttl',
    dataFileName: 'data.ttl',
    shapesFormat: 'turtle',
    dataFormat: 'turtle',
    ruleCount: 1,
    ruleSetCount: 0,
    rules: [RULE],
    ignored: [],
    layers: [0],
    inferred: [TRIPLE],
    derived: [],
    temporary: [],
    applications: [APPLICATION],
    failures: [],
    ...overrides,
  };
}

describe('inferenceComponent', () => {
  it('summarises formats, counts and the clean verdict', () => {
    expect(inferenceComponent(accepted())).toEqual({
      kind: 'panel',
      props: { title: 'SHACL 1.2 inference rules' },
      children: [
        { kind: 'metric', props: { label: 'shapes format', value: 'turtle' } },
        { kind: 'metric', props: { label: 'data format', value: 'turtle' } },
        { kind: 'metric', props: { label: 'rules', value: '1' } },
        { kind: 'metric', props: { label: 'rule sets', value: '0' } },
        { kind: 'metric', props: { label: 'layers', value: '1' } },
        { kind: 'metric', props: { label: 'inferred triples', value: '1' } },
        { kind: 'metric', props: { label: 'derived triples', value: '0' } },
        { kind: 'metric', props: { label: 'temporary triples', value: '0' } },
        { kind: 'metric', props: { label: 'applications', value: '1' } },
        { kind: 'metric', props: { label: 'failures', value: '0' } },
        { kind: 'metric', props: { label: 'unread predicates', value: '0' } },
        { kind: 'badge', props: { text: 'no failed checks', tone: 'product' } },
        { kind: 'badge', props: { text: 'every shape predicate read', tone: 'product' } },
      ],
    });
  });

  it('reports failures and unread predicates as gap badges', () => {
    const tree = inferenceComponent(
      accepted({
        failures: ['sh:rule on x: no query port is bound'],
        ignored: ['sh:js (JavaScript-based constraints are not implemented) on x'],
      }),
    );
    expect(tree.kind).toBe('panel');
    const children = (tree as { readonly children: readonly unknown[] }).children as readonly {
      readonly kind: string;
      readonly props: { readonly text?: string; readonly tone?: string };
    }[];
    expect(children).toContainEqual({
      kind: 'badge',
      props: { text: '1 failed check(s)', tone: 'gap' },
    });
    expect(children).toContainEqual({
      kind: 'badge',
      props: { text: '1 unread shape predicate(s)', tone: 'gap' },
    });
  });

  it('shows one refusal badge per refusal of a refused reading', () => {
    expect(
      inferenceComponent({
        ok: false,
        shapesFileName: 's.ttl',
        dataFileName: 'd.ttl',
        refusals: [{ reason: 'shapes-not-a-graph', detail: 'shapes (s.ttl) decoded as x' }],
      }),
    ).toEqual({
      kind: 'panel',
      props: { title: 'SHACL 1.2 inference rules' },
      children: [
        { kind: 'badge', props: { text: 'refused', tone: 'gap' } },
        { kind: 'badge', props: { text: 'refused: shapes-not-a-graph', tone: 'gap' } },
      ],
    });
  });
});

describe('renderInferencePage', () => {
  it('prints the rules, applications, inferred triples and failures escaped', () => {
    const html = renderInferencePage(
      accepted({
        rules: [{ ...RULE, problem: 'a <bad> rule' }],
        applications: [
          {
            ...APPLICATION,
            focus: 'http://example.org/a<b>',
            added: [],
          },
          {
            rule: APPLICATION.rule,
            layer: APPLICATION.layer,
            order: APPLICATION.order,
            pass: 0,
            once: false,
            added: [TRIPLE],
          },
        ],
        derived: ['http://example.org/alice http://example.org/area "10"^^x .'],
        temporary: ['http://example.org/alice http://example.org/t "1"^^x .'],
        failures: ['sh:rule on <x>: refused'],
        ignored: ['sh:js on <x>'],
      }),
    );
    expect(html).toContain('<h1>SHACL 1.2 inference rules</h1>');
    expect(html).toContain('<p class="pg-file">shapes: shapes.ttl · data: data.ttl</p>');
    expect(html).toContain('<h2>Rules</h2><ol class="pg-rules">');
    expect(html).toContain('<code>http://example.org/r</code>');
    expect(html).toContain('<span class="pg-rule-kind">sparql</span>');
    expect(html).toContain('<span class="pg-rule-schedule">layer 0 · order 2 · run once</span>');
    expect(html).toContain(
      '<span class="pg-rule-conditions">conditions: <code>I&lt;http://example.org/Condition&gt;</code></span>',
    );
    expect(html).toContain(
      '<span class="pg-rule-expected">expected: <code>http://example.org/area</code></span>',
    );
    expect(html).toContain('<span class="pg-warning">a &lt;bad&gt; rule</span>');
    expect(html).toContain('<h2>Rule applications</h2><ol class="pg-applications">');
    expect(html).toContain(
      '<span class="pg-application-position">layer 0 · order 2 · run once</span>',
    );
    expect(html).toContain(
      '<span class="pg-application-focus">focus http://example.org/a&lt;b&gt;</span>',
    );
    expect(html).toContain('<span class="pg-application-added">no new triple</span>');
    expect(html).toContain(
      '<span class="pg-application-position">layer 0 · order 2 · pass 0</span>',
    );
    expect(html).toContain('<span class="pg-application-focus">global</span>');
    expect(html).toContain(`<code>${TRIPLE}</code>`);
    expect(html).toContain('<h2>Inferred triples</h2><ol class="pg-triples">');
    expect(html).toContain(
      '<h2>Derived triples</h2><ol class="pg-triples"><li class="pg-triple"><code>http://example.org/alice http://example.org/area &quot;10&quot;^^x .</code></li></ol>',
    );
    expect(html).toContain('<h2>Temporary triples</h2><ol class="pg-triples">');
    expect(html).toContain('<h2>Failed checks</h2><ul class="pg-failures">');
    expect(html).toContain(
      '<li class="pg-failure-row"><code>sh:rule on &lt;x&gt;: refused</code></li>',
    );
    expect(html).toContain('<h2>Unread shape predicates</h2><ul class="pg-ignored">');
    expect(html).not.toContain('<script');
    expect(html).toContain("default-src 'none'");
  });

  it('prints the empty derivations as empty notes rather than blank sections', () => {
    const html = renderInferencePage(
      accepted({
        ruleCount: 0,
        rules: [],
        inferred: [],
        derived: [],
        temporary: [],
        applications: [],
        failures: [],
        ignored: [],
        layers: [],
      }),
    );
    expect(html).toContain('<p class="pg-empty">The shapes graph declares no inference rule.</p>');
    expect(html).toContain(
      '<h2>Rule applications</h2><p class="pg-empty">No rule application ran.</p>',
    );
    expect(html).toContain(
      '<p class="pg-empty">The rules inferred no triple the data graph did not state.</p>',
    );
    expect(html).not.toContain('<h2>Derived triples</h2>');
    expect(html).not.toContain('<h2>Temporary triples</h2>');
    expect(html).not.toContain('<h2>Failed checks</h2>');
    expect(html).not.toContain('<h2>Unread shape predicates</h2>');
  });

  it('prints a refused reading with its refusal list', () => {
    const html = renderInferencePage({
      ok: false,
      shapesFileName: 's.ttl',
      dataFileName: 'd.ttl',
      refusals: [{ reason: 'data-not-a-graph', detail: 'data (d.ttl) decoded as csv' }],
    });
    expect(html).toContain('<p class="pg-empty">The inference did not run.</p>');
    expect(html).toContain(
      '<li class="pg-refusal">data-not-a-graph: data (d.ttl) decoded as csv</li>',
    );
    expect(html).not.toContain('<h2>Rules</h2>');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    expect(() => renderInferencePage(accepted({ shapesFormat: 'bad<x>' }))).toThrow(
      'portal refused the inference view: root.children[0].props.value',
    );
  });
});
