/**
 * The SWRL rule views: the closed summary tree, the escaped page with its readable atoms, and
 * its refuse-to-print rule when a hand-built reading cannot pass the component catalogue.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { renderSwrlPage, swrlComponent, swrlOf } from '../index.js';
import type { SwrlReading } from '../index.js';

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const SWRLB = 'http://www.w3.org/2003/11/swrlb#';

function chunk(labels: Record<string, string>): NormalisedChunk {
  return { id: 'c', kind: 'symbol', span: { start: 0, end: 1 }, text: 'x', labels };
}

type AcceptedReading = Extract<SwrlReading, { ok: true }>;

function readingOf(chunks: readonly NormalisedChunk[], fileName = 'rules.swrlx'): AcceptedReading {
  const projection = swrlOf(chunks);
  return {
    ok: true,
    fileName,
    formatId: 'swrl',
    ...projection,
    refusals: [],
  };
}

const V = (n: string) => ({ t: 'v', n });
const I = (v: string) => ({ t: 'i', v });
const D = (v: string, d: string, l?: string) =>
  l === undefined ? { t: 'd', v, d } : { t: 'd', v, d, l };

const HEAD = [
  { a: 'class', c: 'urn:Adult', x: V('x') },
  { a: 'different', args: [V('x'), I('urn:carol')] },
];
const BODY = [
  { a: 'class', c: 'urn:Person', x: V('x') },
  { a: 'range', c: 'urn:Number', x: V('n') },
  { a: 'object', p: 'urn:parentOf', x: V('x'), y: I('urn:bob') },
  { a: 'data', p: 'urn:age', x: V('x'), y: D('42', `${XSD}integer`) },
  { a: 'data', p: 'urn:label', x: V('x'), y: D('Ann', `${RDF}langString`, 'en') },
  { a: 'same', args: [V('x'), I('urn:bob')] },
  { a: 'builtin', b: `${SWRLB}greaterThan`, args: [V('n'), D('0', `${XSD}integer`)] },
];

const FULL = readingOf([
  chunk({
    swrlElement: 'rule',
    swrlIndex: '1',
    swrlSyntax: 'xml',
    swrlVariables: 'x n',
    swrlName: 'urn:rule-one',
    swrlHead: JSON.stringify(HEAD),
    swrlBody: JSON.stringify(BODY),
  }),
]);

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

describe('swrlComponent', () => {
  it('summarises the format, syntax, rules, atoms, named rules and other chunks', () => {
    const tree = swrlComponent({ ...FULL, otherChunks: 2 });
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'SWRL rules' },
      children: [
        { kind: 'metric', props: { label: 'format', value: 'swrl' } },
        { kind: 'metric', props: { label: 'syntax', value: 'xml' } },
        { kind: 'metric', props: { label: 'rules', value: '1' } },
        { kind: 'metric', props: { label: 'atoms', value: '9' } },
        { kind: 'metric', props: { label: 'named', value: '1' } },
        { kind: 'metric', props: { label: 'other chunks', value: '2' } },
        { kind: 'badge', props: { text: 'xml', tone: 'product' } },
        { kind: 'badge', props: { text: '1 rules', tone: 'product' } },
        { kind: 'badge', props: { text: '1 named', tone: 'product' } },
        { kind: 'badge', props: { text: 'no refusals', tone: 'product' } },
      ],
    });
  });

  it('flags an empty reading, an unnamed reading and refusals', () => {
    const empty = swrlComponent(readingOf([], 'none.swrl'));
    expect(empty.children?.map((child) => child.props)).toEqual([
      { label: 'format', value: 'swrl' },
      { label: 'syntax', value: 'none' },
      { label: 'rules', value: '0' },
      { label: 'atoms', value: '0' },
      { label: 'named', value: '0' },
      { label: 'other chunks', value: '0' },
      { text: 'no rules', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);

    const unnamed = readingOf([
      chunk({
        swrlElement: 'rule',
        swrlIndex: '1',
        swrlSyntax: 'rdf',
        swrlHead: JSON.stringify([{ a: 'class', c: 'urn:C', x: V('x') }]),
        swrlBody: JSON.stringify([{ a: 'class', c: 'urn:C', x: V('x') }]),
      }),
    ]);
    expect(swrlComponent(unnamed).children?.map((child) => child.props)).toEqual([
      { label: 'format', value: 'swrl' },
      { label: 'syntax', value: 'rdf' },
      { label: 'rules', value: '1' },
      { label: 'atoms', value: '2' },
      { label: 'named', value: '0' },
      { label: 'other chunks', value: '0' },
      { text: 'rdf', tone: 'product' },
      { text: '1 rules', tone: 'product' },
      { text: 'no refusals', tone: 'product' },
    ]);

    const refused = swrlComponent({
      ok: false,
      fileName: 'bad.swrl',
      refusals: [{ reason: 'decode-failed', detail: 'swrl: unrecognized SWRL syntax' }],
    });
    expect(refused.children?.map((child) => child.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'refused: decode-failed', tone: 'gap' },
    ]);

    const partial = swrlComponent({
      ...FULL,
      refusals: [{ reason: 'decode-failed', detail: 'swrl: unsafe variable ?y' }],
    });
    expect(partial.children?.at(-1)?.props).toEqual({
      text: 'refused: decode-failed',
      tone: 'gap',
    });
  });
});

describe('renderSwrlPage', () => {
  it('prints the summary and one card per rule with readable head and body atoms', () => {
    const html = renderSwrlPage(FULL);
    expect(html).toContain('<h1>SWRL rules</h1>');
    expect(html).toContain('<p class="pg-file">rules.swrlx</p>');
    expect(html).toContain('<h2>Rules</h2>');
    expect(html).toContain(
      '<h3 class="pg-swrl-title">Rule 1 <span class="pg-kind">urn:rule-one · ?x ?n</span></h3>',
    );
    expect(html).toContain(
      '<dt>head</dt><dd><code>&lt;urn:Adult&gt;(?x) ∧ differentFrom(?x, &lt;urn:carol&gt;)</code></dd>',
    );
    expect(html).toContain(
      '&lt;urn:Person&gt;(?x) ∧ &lt;urn:Number&gt;(?n) ∧ ' +
        '&lt;urn:parentOf&gt;(?x, &lt;urn:bob&gt;) ∧ ' +
        '&lt;urn:age&gt;(?x, 42) ∧ &lt;urn:label&gt;(?x, &quot;Ann&quot;@en) ∧ ' +
        'sameAs(?x, &lt;urn:bob&gt;) ∧ ' +
        '&lt;http://www.w3.org/2003/11/swrlb#greaterThan&gt;(?n, 0)',
    );
    expect(html).not.toContain('<script');
  });

  it('pretty-prints every literal datatype and a rule without a name or variables', () => {
    const html = renderSwrlPage(
      readingOf([
        chunk({
          swrlElement: 'rule',
          swrlIndex: '2',
          swrlSyntax: 'presentation',
          swrlHead: JSON.stringify([
            { a: 'class', c: 'urn:Out', x: I('urn:a') },
            {
              a: 'builtin',
              b: 'urn:eq',
              args: [
                D('1', `${XSD}integer`),
                D('2.5', `${XSD}decimal`),
                D('1e3', `${XSD}double`),
                D('true', `${XSD}boolean`),
                D('plain', `${XSD}string`),
                D('hi', `${RDF}langString`),
                D('tagged', `urn:custom`),
              ],
            },
          ]),
          swrlBody: JSON.stringify([]),
        }),
      ]),
    );
    expect(html).toContain('<h3 class="pg-swrl-title">Rule 2</h3>');
    expect(html).toContain(
      '&lt;urn:Out&gt;(&lt;urn:a&gt;) ∧ &lt;urn:eq&gt;(' +
        '1, 2.5, 1e3, true, &quot;plain&quot;, &quot;hi&quot;, ' +
        '&quot;tagged&quot;^^&lt;urn:custom&gt;)',
    );
    expect(html).toContain('<dt>body</dt><dd><code></code></dd>');
  });

  it('shows the empty state, refused uploads and remaining refusals', () => {
    const empty = renderSwrlPage(readingOf([], 'none.swrl'));
    expect(empty).toContain('No SWRL rule was decoded.');
    expect(empty).not.toContain('<h2>Rules</h2>');

    const refused = renderSwrlPage({
      ok: false,
      fileName: 'bad.swrl',
      refusals: [{ reason: 'decode-failed', detail: 'swrl: expected an atom at 0' }],
    });
    expect(refused).toContain('The file did not decode.');
    expect(refused).toContain(
      '<li class="pg-refusal">decode-failed: swrl: expected an atom at 0</li>',
    );

    const partial = renderSwrlPage({
      ...FULL,
      refusals: [{ reason: 'decode-failed', detail: 'swrl: unsafe variable ?y' }],
    });
    expect(partial).toContain('<h2>Rules</h2>');
    expect(partial).toContain(
      '<li class="pg-refusal">decode-failed: swrl: unsafe variable ?y</li>',
    );
  });

  it('escapes markup in every file, rule, atom, literal and refusal field', () => {
    const html = renderSwrlPage(
      readingOf(
        [
          chunk({
            swrlElement: 'rule',
            swrlIndex: '3',
            swrlSyntax: 'rdf',
            swrlVariables: 'x<6>',
            swrlName: 'name<7>',
            swrlHead: JSON.stringify([{ a: 'class', c: 'C<8>', x: V('x<6>') }]),
            swrlBody: JSON.stringify([
              { a: 'data', p: 'p<9>', x: V('x<6>'), y: D('v<10>', 'd<11>') },
              { a: 'builtin', b: 'b<12>', args: [D('lit<13>', `${XSD}string`)] },
            ]),
          }),
        ],
        'file<1>.swrl',
      ),
    );
    for (let index = 1; index <= 13; index += 1) {
      expect(html).not.toContain(`<${String(index)}>`);
    }
    expect(html).toContain('file&lt;1&gt;.swrl');
    expect(html).toContain('name&lt;7&gt; · ?x&lt;6&gt;');
    expect(html).toContain('&lt;C&lt;8&gt;&gt;(?x&lt;6&gt;)');
    expect(html).toContain(
      '&lt;p&lt;9&gt;&gt;(?x&lt;6&gt;, &quot;v&lt;10&gt;&quot;^^&lt;d&lt;11&gt;&gt;)',
    );
    expect(html).toContain('&lt;b&lt;12&gt;&gt;(&quot;lit&lt;13&gt;&quot;)');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: SwrlReading = { ...FULL, formatId: 'bad<x>' };
    expect(errorOf(() => renderSwrlPage(unsafe))).toBe(
      'portal refused the swrl view: root.children[0].props.value',
    );
  });
});
