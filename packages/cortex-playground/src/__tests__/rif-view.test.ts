/**
 * The RIF rule views: the closed summary tree, the escaped page with its pretty-printed terms and
 * formulas, and its refuse-to-print rule when a hand-built reading cannot pass the component
 * catalogue.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { renderRifPage, rifComponent, rifOf } from '../index.js';
import type { RifReading } from '../index.js';

const RIF = 'http://www.w3.org/2007/rif#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

function chunk(labels: Record<string, string>): NormalisedChunk {
  return { id: 'c', kind: 'symbol', span: { start: 0, end: 1 }, text: 'x', labels };
}

type AcceptedReading = Extract<RifReading, { ok: true }>;

function readingOf(chunks: readonly NormalisedChunk[], fileName = 'rules.rifps'): AcceptedReading {
  const projection = rifOf(chunks);
  return {
    ok: true,
    fileName,
    formatId: 'rif',
    ...projection,
    refusals: [],
  };
}

const CONST = (v: string, d: string) => ({ t: 'c', v, d });
const VAR = (n: string) => ({ t: 'v', n });

const FULL = readingOf([
  chunk({
    rifElement: 'directives',
    rifSyntax: 'presentation',
    rifPrefixes: JSON.stringify([
      { name: 'ex', iri: 'http://example.org/#' },
      { name: 'xs', iri: XSD },
    ]),
    rifBase: 'http://example.org/base/',
    rifImports: JSON.stringify([
      { location: 'http://example.org/a' },
      { location: 'http://example.org/b', profile: 'http://example.org/p' },
    ]),
  }),
  chunk({
    rifElement: 'rule',
    rifIndex: '1',
    rifQuantifier: 'forall',
    rifVariables: 'x y',
    rifSyntax: 'presentation',
    rifHead: JSON.stringify({
      k: 'frame',
      o: CONST('http://example.org/#rule1', `${RIF}iri`),
      s: [[CONST('name', `${RIF}local`), CONST('r', `${XSD}string`)]],
    }),
    rifBody: JSON.stringify({
      k: 'and',
      p: [
        {
          k: 'atom',
          op: CONST('http://example.org/#q', `${RIF}iri`),
          a: [VAR('x')],
        },
        { k: 'eq', l: VAR('y'), r: CONST('12.5', `${XSD}decimal`) },
      ],
    }),
  }),
  chunk({
    rifElement: 'fact',
    rifIndex: '2',
    rifQuantifier: 'exists',
    rifVariables: 'z',
    rifSyntax: 'presentation',
    rifFormula: JSON.stringify({
      k: 'or',
      p: [
        { k: 'member', o: VAR('z'), c: CONST('c', `${RIF}local`) },
        {
          k: 'ext',
          op: CONST('http://www.w3.org/2007/rif-builtin-predicate#contains', `${RIF}iri`),
          a: [
            CONST('abc', `${XSD}string`),
            {
              t: 'l',
              i: [
                CONST('b', `${XSD}string`),
                {
                  t: 'call',
                  op: CONST('http://www.w3.org/2007/rif-builtin-function#concat', `${RIF}iri`),
                  a: [CONST('hi@en', `${RDF}PlainLiteral`)],
                },
              ],
            },
          ],
        },
      ],
    }),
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

describe('rifComponent', () => {
  it('summarises format, syntax, counts and clean refusals', () => {
    expect(rifComponent(FULL)).toEqual({
      kind: 'panel',
      props: { title: 'RIF rules' },
      children: [
        { kind: 'metric', props: { label: 'format', value: 'rif' } },
        { kind: 'metric', props: { label: 'syntax', value: 'presentation' } },
        { kind: 'metric', props: { label: 'prefixes', value: '2' } },
        { kind: 'metric', props: { label: 'imports', value: '2' } },
        { kind: 'metric', props: { label: 'sentences', value: '2' } },
        { kind: 'metric', props: { label: 'rules', value: '1' } },
        { kind: 'metric', props: { label: 'facts', value: '1' } },
        { kind: 'metric', props: { label: 'quantified', value: '2' } },
        { kind: 'metric', props: { label: 'other chunks', value: '0' } },
        { kind: 'badge', props: { text: 'presentation', tone: 'product' } },
        { kind: 'badge', props: { text: '2 quantified', tone: 'product' } },
        { kind: 'badge', props: { text: '2 imports', tone: 'product' } },
        { kind: 'badge', props: { text: 'no refusals', tone: 'product' } },
      ],
    });
  });

  it('flags an unquantified reading, an empty reading and decoder refusals', () => {
    const plain = readingOf([
      chunk({
        rifElement: 'fact',
        rifIndex: '1',
        rifQuantifier: 'none',
        rifSyntax: 'xml',
        rifFormula: JSON.stringify({ k: 'atom', op: CONST('p', `${RIF}local`), a: [] }),
      }),
    ]);
    const tree = rifComponent({ ...plain, otherChunks: 3 });
    expect(tree.children?.map((child) => child.props)).toEqual([
      { label: 'format', value: 'rif' },
      { label: 'syntax', value: 'xml' },
      { label: 'prefixes', value: '0' },
      { label: 'imports', value: '0' },
      { label: 'sentences', value: '1' },
      { label: 'rules', value: '0' },
      { label: 'facts', value: '1' },
      { label: 'quantified', value: '0' },
      { label: 'other chunks', value: '3' },
      { text: 'xml', tone: 'product' },
      { text: 'no quantifiers', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);

    const empty = rifComponent(readingOf([], 'imports.rifps'));
    expect(empty.children?.map((child) => child.props)).toEqual([
      { label: 'format', value: 'rif' },
      { label: 'syntax', value: 'none' },
      { label: 'prefixes', value: '0' },
      { label: 'imports', value: '0' },
      { label: 'sentences', value: '0' },
      { label: 'rules', value: '0' },
      { label: 'facts', value: '0' },
      { label: 'quantified', value: '0' },
      { label: 'other chunks', value: '0' },
      { text: 'no sentences', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);

    const refused = rifComponent({
      ok: false,
      fileName: 'bad.rifps',
      refusals: [{ reason: 'decode-failed', detail: 'rif: Document needs a Group' }],
    });
    expect(refused.children?.map((child) => child.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'refused: decode-failed', tone: 'gap' },
    ]);

    const partial = rifComponent({
      ...FULL,
      refusals: [{ reason: 'decode-failed', detail: 'rif: rule 1 is not safe' }],
    });
    expect(partial.children?.at(-1)?.props).toEqual({
      text: 'refused: decode-failed',
      tone: 'gap',
    });
  });
});

describe('renderRifPage', () => {
  it('prints the summary, prefixes, base, imports, rule card and fact card', () => {
    const html = renderRifPage(FULL);
    expect(html).toContain('<h1>RIF rules</h1>');
    expect(html).toContain('<p class="pg-file">rules.rifps</p>');
    expect(html).toContain('<h2>Prefixes</h2>');
    expect(html).toContain('<td><code>ex</code></td><td><code>http://example.org/#</code></td>');
    expect(html).toContain('<p class="pg-rif-meta">base <code>http://example.org/base/</code></p>');
    expect(html).toContain('<h2>Imports</h2>');
    expect(html).toContain('<li><code>http://example.org/a</code></li>');
    expect(html).toContain(
      '<li><code>http://example.org/b</code> <span class="pg-kind">http://example.org/p</span></li>',
    );
    expect(html).toContain('<h2>Rules</h2>');
    expect(html).toContain('<h3>Rule 1 <span class="pg-kind">forall ?x ?y</span></h3>');
    expect(html).toContain(
      '<dt>head</dt><dd><code>&lt;http://example.org/#rule1&gt;' +
        '[_name -&gt; &quot;r&quot;]</code></dd>',
    );
    expect(html).toContain(
      '<dt>body</dt><dd><code>And(&lt;http://example.org/#q&gt;(?x), ?y = 12.5)</code></dd>',
    );
    expect(html).toContain('<h2>Facts</h2>');
    expect(html).toContain('<h3>Fact 2 <span class="pg-kind">exists ?z</span></h3>');
    expect(html).toContain(
      '<dt>formula</dt><dd><code>Or(?z # _c, ' +
        'External(&lt;http://www.w3.org/2007/rif-builtin-predicate#contains&gt;(' +
        '&quot;abc&quot;, List(&quot;b&quot;, ' +
        '&lt;http://www.w3.org/2007/rif-builtin-function#concat&gt;(&quot;hi&quot;@en)))))' +
        '</code></dd>',
    );
    expect(html).not.toContain('<script');
  });

  it('pretty-prints every constant datatype, term and formula form', () => {
    const formula = {
      k: 'implies',
      h: {
        k: 'forall',
        v: ['a', 'b'],
        f: {
          k: 'exists',
          v: ['c'],
          f: {
            k: 'frame',
            o: {
              t: 'call',
              op: CONST('http://example.org/g', `${RIF}iri`),
              a: [
                CONST('http://example.org/i', `${RIF}iri`),
                CONST('local', `${RIF}local`),
                CONST('text', `${XSD}string`),
                CONST('1', `${XSD}integer`),
                CONST('2.5', `${XSD}double`),
                CONST('salut@fr', `${RDF}PlainLiteral`),
                CONST('plain', `${RDF}PlainLiteral`),
                CONST('@lead', `${RDF}PlainLiteral`),
                CONST('trail@', `${RDF}PlainLiteral`),
                CONST('token', `${XSD}token`),
              ],
            },
            s: [[VAR('a'), { t: 'l', i: [] }]],
          },
        },
      },
      b: {
        k: 'or',
        p: [
          { k: 'member', o: VAR('a'), c: VAR('b') },
          { k: 'atom', op: CONST('p', `${RIF}local`), a: [] },
        ],
      },
    };
    const html = renderRifPage(
      readingOf([
        chunk({
          rifElement: 'fact',
          rifIndex: '1',
          rifQuantifier: 'none',
          rifSyntax: 'xml',
          rifFormula: JSON.stringify(formula),
        }),
      ]),
    );
    expect(html).toContain(
      '(Forall ?a ?b (Exists ?c (&lt;http://example.org/g&gt;(&lt;http://example.org/i&gt;, ' +
        '_local, &quot;text&quot;, 1, 2.5, &quot;salut&quot;@fr, &quot;plain&quot;, ' +
        '&quot;@lead&quot;, &quot;trail@&quot;, ' +
        '&quot;token&quot;^^&lt;http://www.w3.org/2001/XMLSchema#token&gt;)' +
        '[?a -&gt; List()])) :- Or(?a # ?b, _p()))',
    );
  });

  it('keeps And, Or, External, frame and atom forms when nested in rules', () => {
    const html = renderRifPage(
      readingOf([
        chunk({
          rifElement: 'rule',
          rifIndex: '3',
          rifQuantifier: 'none',
          rifSyntax: 'xml',
          rifHead: JSON.stringify({ k: 'atom', op: CONST('h', `${RIF}local`), a: [] }),
          rifBody: JSON.stringify({
            k: 'and',
            p: [
              {
                k: 'ext',
                op: CONST('e', `${RIF}local`),
                a: [{ t: 'l', i: [CONST('x', `${XSD}string`)] }],
              },
              { k: 'or', p: [] },
            ],
          }),
        }),
      ]),
    );
    expect(html).toContain('<h3>Rule 3</h3>');
    expect(html).toContain('<dt>head</dt><dd><code>_h()</code></dd>');
    expect(html).toContain(
      '<dt>body</dt><dd><code>And(External(_e(List(&quot;x&quot;))), Or())</code></dd>',
    );
  });

  it('shows directive-only and empty states and refusal lists', () => {
    const importOnly = readingOf(
      [
        chunk({
          rifElement: 'directives',
          rifSyntax: 'presentation',
          rifBase: 'http://example.org/',
          rifImports: JSON.stringify([{ location: 'http://example.org/import' }]),
        }),
      ],
      'import.rifps',
    );
    const html = renderRifPage(importOnly);
    expect(html).toContain('<h1>RIF rules</h1>');
    expect(html).toContain('base <code>http://example.org/</code>');
    expect(html).toContain('<li><code>http://example.org/import</code></li>');
    expect(html).toContain('No RIF sentence was decoded.');
    expect(html).not.toContain('<h2>Rules</h2>');
    expect(html).not.toContain('<h2>Facts</h2>');
    expect(html).not.toContain('<h2>Prefixes</h2>');

    const refused = renderRifPage({
      ok: false,
      fileName: 'bad.rifps',
      refusals: [{ reason: 'decode-failed', detail: 'rif: unexpected ")" at code point 7' }],
    });
    expect(refused).toContain('The file did not decode.');
    expect(refused).toContain(
      '<li class="pg-refusal">decode-failed: rif: unexpected &quot;)&quot; at code point 7</li>',
    );

    const partial = renderRifPage({
      ...FULL,
      refusals: [{ reason: 'decode-failed', detail: 'rif: rule 3 is not safe' }],
    });
    expect(partial).toContain('<h2>Rules</h2>');
    expect(partial).toContain('<li class="pg-refusal">decode-failed: rif: rule 3 is not safe</li>');
  });

  it('escapes markup in every file, directive, variable, formula and refusal field', () => {
    const html = renderRifPage(
      readingOf(
        [
          chunk({
            rifElement: 'directives',
            rifSyntax: 'presentation',
            rifPrefixes: JSON.stringify([{ name: 'p<1>', iri: 'http://ex/<2>' }]),
            rifBase: 'http://ex/<3>',
            rifImports: JSON.stringify([{ location: 'http://ex/<4>', profile: 'http://ex/<5>' }]),
          }),
          chunk({
            rifElement: 'rule',
            rifIndex: '4',
            rifQuantifier: 'forall',
            rifVariables: 'x<6>',
            rifSyntax: 'presentation',
            rifHead: JSON.stringify({
              k: 'atom',
              op: CONST('h<7>', `${RIF}local`),
              a: [VAR('x<6>')],
            }),
            rifBody: JSON.stringify({
              k: 'eq',
              l: CONST('<8>', `${XSD}string`),
              r: CONST('b<9>c', `${XSD}token`),
            }),
          }),
        ],
        'file<10>.rifps',
      ),
    );
    for (let index = 1; index <= 10; index += 1) {
      expect(html).not.toContain(`<${String(index)}>`);
    }
    expect(html).toContain('file&lt;10&gt;.rifps');
    expect(html).toContain('<code>p&lt;1&gt;</code>');
    expect(html).toContain('http://ex/&lt;2&gt;');
    expect(html).toContain('base <code>http://ex/&lt;3&gt;</code>');
    expect(html).toContain('http://ex/&lt;4&gt;');
    expect(html).toContain('http://ex/&lt;5&gt;');
    expect(html).toContain('forall ?x&lt;6&gt;');
    expect(html).toContain('_h&lt;7&gt;(?x&lt;6&gt;)');
    expect(html).toContain(
      '&quot;&lt;8&gt;&quot; = &quot;b&lt;9&gt;c&quot;^^&lt;http://www.w3.org/2001/XMLSchema#token&gt;',
    );
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: RifReading = { ...FULL, formatId: 'bad<x>' };
    expect(errorOf(() => renderRifPage(unsafe))).toBe(
      'portal refused the rif view: root.children[0].props.value',
    );
  });
});
