/**
 * The RuleML views: the closed summary tree, the escaped page with readable formulas, terms and
 * context rows, and its refuse-to-print rule when a hand-built reading cannot pass the component
 * catalogue.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { renderRulemlPage, rulemlComponent, rulemlOf } from '../index.js';
import type { RulemlReading } from '../index.js';

function chunk(labels?: Record<string, string>): NormalisedChunk {
  return {
    id: 'c',
    kind: 'symbol',
    span: { start: 0, end: 1 },
    text: 'x',
    ...(labels === undefined ? {} : { labels }),
  };
}

function labelsOf(base: Record<string, string | undefined>): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return labels;
}

function formulaChunk(formula: unknown, extra: Record<string, string | undefined> = {}) {
  return chunk(
    labelsOf({
      rulemlElement: 'formula',
      rulemlIndex: '1',
      rulemlKind: (formula as { k: string }).k,
      rulemlPerformative: 'assert',
      rulemlFormula: JSON.stringify(formula),
      ...extra,
    }),
  );
}

type AcceptedReading = Extract<RulemlReading, { ok: true }>;

function readingOf(chunks: readonly NormalisedChunk[], fileName = 'rules.ruleml'): AcceptedReading {
  const projection = rulemlOf(chunks);
  return {
    ok: true,
    fileName,
    formatId: 'ruleml',
    ...projection,
    refusals: [],
  };
}

const VAR = { t: 'v', n: 'x' };
const IND = { t: 'i', v: 'c' };
const ATOM = { k: 'atom', rel: 'p', a: [VAR] };

const TERMS = [
  VAR,
  { t: 'v', n: 'y', ty: 'urn:Person' },
  IND,
  { t: 'i', v: 'c', iri: 'urn:c' },
  { t: 'd', v: 'hi', d: 'xs:string' },
  { t: 'd', v: '' },
  { t: 'k', v: 's' },
  { t: 'r', k: 'repo', x: { t: 'v', n: 'r' } },
  { t: 'r', k: 'resl', x: { t: 'v', n: 'r' } },
  { t: 'e', f: 'when', a: [] },
  {
    t: 'e',
    f: 'add',
    a: [VAR],
    s: [{ r: { t: 'i', v: 'a' }, v: { t: 'd', v: '42' } }],
  },
  { t: 'e', f: 'add', a: [{ t: 'e', f: 'when', a: [] }] },
];

const FORMULAS = [
  { k: 'implies', if: ATOM, then: { k: 'atom', rel: 'q', a: [] } },
  { k: 'atom', rel: 'p', a: TERMS, s: [{ r: { t: 'i', v: 'slot' }, v: VAR }] },
  { k: 'atom', rel: '', iri: 'urn:q', a: [] },
  { k: 'atom', rel: '', a: [VAR] },
  { k: 'and', a: [] },
  { k: 'and', a: [ATOM, { k: 'or', a: [ATOM] }] },
  { k: 'equivalent', a: [ATOM, { k: 'atom', rel: 'q', a: [] }] },
  { k: 'forall', v: [{ n: 'x' }, { n: 'y', ty: 'urn:Person' }], f: ATOM },
  { k: 'exists', v: [{ n: 'z' }], f: ATOM },
  { k: 'neg', f: ATOM },
  { k: 'naf', f: ATOM },
  { k: 'equal', l: VAR, r: IND },
];

const FULL = readingOf(
  [
    chunk({ rulemlElement: 'act', rulemlActIndex: '1' }),
    chunk({
      rulemlElement: 'performative',
      rulemlPerformative: 'assert',
      rulemlMapClosure: 'universal',
      rulemlActIndex: '1',
    }),
    chunk({ rulemlElement: 'performative', rulemlPerformative: 'query' }),
    ...FORMULAS.map((formula, index) =>
      formulaChunk(formula, {
        rulemlIndex: String(index + 1),
        rulemlPerformative: index === 11 ? 'query' : 'assert',
        ...(index === 0
          ? {
              rulemlName: 'ancestor',
              rulemlMapClosure: 'universal',
              rulemlActIndex: '1',
              rulemlVariables: 'x y',
            }
          : {}),
      }),
    ),
  ],
  'rules.ruleml',
);

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

describe('rulemlComponent', () => {
  it('summarises the format, counts, performatives and badges', () => {
    const tree = rulemlComponent(FULL);
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'RuleML' },
      children: [
        { kind: 'metric', props: { label: 'format', value: 'ruleml' } },
        { kind: 'metric', props: { label: 'blocks', value: '3' } },
        { kind: 'metric', props: { label: 'formulas', value: '12' } },
        { kind: 'metric', props: { label: 'variables', value: '2' } },
        { kind: 'metric', props: { label: 'other chunks', value: '0' } },
        { kind: 'badge', props: { text: 'assert', tone: 'product' } },
        { kind: 'badge', props: { text: 'query', tone: 'product' } },
        { kind: 'badge', props: { text: '12 formulas', tone: 'product' } },
        { kind: 'badge', props: { text: '3 blocks', tone: 'product' } },
        { kind: 'badge', props: { text: 'no refusals', tone: 'product' } },
      ],
    });
  });

  it('flags an empty reading and refused or partially refused readings', () => {
    expect(
      rulemlComponent(readingOf([], 'none.ruleml')).children?.map((child) => child.props),
    ).toEqual([
      { label: 'format', value: 'ruleml' },
      { label: 'blocks', value: '0' },
      { label: 'formulas', value: '0' },
      { label: 'variables', value: '0' },
      { label: 'other chunks', value: '0' },
      { text: 'no formulas', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);

    const refused = rulemlComponent({
      ok: false,
      fileName: 'bad.ruleml',
      refusals: [{ reason: 'decode-failed', detail: 'ruleml: bad xml' }],
    });
    expect(refused.children?.map((child) => child.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'refused: decode-failed', tone: 'gap' },
    ]);

    const partial = rulemlComponent({
      ...FULL,
      otherChunks: 3,
      refusals: [{ reason: 'decode-failed', detail: 'ruleml: bad' }],
    });
    expect(partial.children?.at(-1)?.props).toEqual({
      text: 'refused: decode-failed',
      tone: 'gap',
    });
    expect(
      partial.children?.find((child) => child.props?.['label'] === 'other chunks')?.props,
    ).toEqual({ label: 'other chunks', value: '3' });
  });
});

describe('renderRulemlPage', () => {
  it('prints the summary and one card per formula with readable terms and bindings', () => {
    const html = renderRulemlPage(FULL);
    expect(html).toContain('<h1>RuleML rules</h1>');
    expect(html).toContain('<p class="pg-file">rules.ruleml</p>');
    expect(html).toContain('<h2>Formulas</h2>');
    expect(html).toContain(
      '<h3 class="pg-ruleml-title">Formula 1 <span class="pg-kind">implies · assert</span></h3>',
    );
    expect(html).toContain('<dt>name</dt><dd><code>ancestor</code></dd>');
    expect(html).toContain('<dt>mapClosure</dt><dd><code>universal</code></dd>');
    expect(html).toContain('<dt>act</dt><dd><code>1</code></dd>');
    expect(html).toContain('<dt>variables</dt><dd><code>x</code>, <code>y</code></dd>');
    expect(html).toContain('<code>(implies (p ?x) (q))</code>');
    expect(html).toContain('<code>(p ?x ?y:urn:Person c c &quot;hi&quot;^^xs:string');
    expect(html).toContain('&quot;&quot; ~s (repo ?r) (resl ?r)');
    expect(html).toContain('(when) (add ?x [a &quot;42&quot;]) (add (when))');
    expect(html).toContain('[slot ?x]');
    expect(html).toContain('<code>(&lt;urn:q&gt;)</code>');
    expect(html).toContain('<code>(?x)</code>');
    expect(html).toContain('<code>(and)</code>');
    expect(html).toContain('<code>(and (p ?x) (or (p ?x)))</code>');
    expect(html).toContain('<code>(equivalent (p ?x) (q))</code>');
    expect(html).toContain('<code>(forall (x y:urn:Person) (p ?x))</code>');
    expect(html).toContain('<code>(exists (z) (p ?x))</code>');
    expect(html).toContain('<code>(neg (p ?x))</code>');
    expect(html).toContain('<code>(naf (p ?x))</code>');
    expect(html).toContain('<code>(= ?x c)</code>');
    expect(html).toContain(
      '<h3 class="pg-ruleml-title">Formula 12 <span class="pg-kind">equal · query</span></h3>',
    );
    expect(html).not.toContain('<script');
  });

  it('shows the empty state for a reading without formulas', () => {
    const empty = renderRulemlPage(readingOf([], 'none.ruleml'));
    expect(empty).toContain('No RuleML formula was decoded.');
    expect(empty).not.toContain('<h2>Formulas</h2>');
    expect(empty).not.toContain('<section class="pg-ruleml-card">');
  });

  it('shows refused uploads and remaining refusals', () => {
    const refused = renderRulemlPage({
      ok: false,
      fileName: 'bad.ruleml',
      refusals: [{ reason: 'decode-failed', detail: 'ruleml: bad xml' }],
    });
    expect(refused).toContain('The file did not decode.');
    expect(refused).toContain('<li class="pg-refusal">decode-failed: ruleml: bad xml</li>');

    const partial = renderRulemlPage({
      ...FULL,
      refusals: [{ reason: 'decode-failed', detail: 'ruleml: bad' }],
    });
    expect(partial).toContain('<h2>Formulas</h2>');
    expect(partial).toContain('<li class="pg-refusal">decode-failed: ruleml: bad</li>');
  });

  it('escapes markup in every file, formula, variable, context and refusal field', () => {
    const markup = [
      'file<1>.ruleml',
      'name<2>',
      'closure<3>',
      'act<4>',
      'var<5>',
      'data<6>',
      'detail<7>',
    ];
    const html = renderRulemlPage({
      ...readingOf(
        [
          formulaChunk(
            { k: 'atom', rel: 'p', a: [{ t: 'd', v: markup[5] }] },
            {
              rulemlName: markup[1]!,
              rulemlMapClosure: markup[2]!,
              rulemlActIndex: markup[3]!,
              rulemlVariables: markup[4]!,
            },
          ),
        ],
        markup[0]!,
      ),
      refusals: [{ reason: 'decode-failed', detail: markup[6]! }],
    });
    for (let index = 1; index <= 7; index += 1) {
      expect(html).not.toContain(`<${String(index)}>`);
    }
    expect(html).toContain('file&lt;1&gt;.ruleml');
    expect(html).toContain('<code>name&lt;2&gt;</code>');
    expect(html).toContain('<code>closure&lt;3&gt;</code>');
    expect(html).toContain('<code>act&lt;4&gt;</code>');
    expect(html).toContain('<code>var&lt;5&gt;</code>');
    expect(html).toContain('&quot;data&lt;6&gt;&quot;');
    expect(html).toContain('detail&lt;7&gt;');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: RulemlReading = { ...FULL, formatId: 'bad<x>' };
    expect(errorOf(() => renderRulemlPage(unsafe))).toBe(
      'portal refused the ruleml view: root.children[0].props.value',
    );
  });
});
