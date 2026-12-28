/**
 * The Common Logic views: the closed summary tree, the escaped page with readable text, modules
 * and sentences, and its refuse-to-print rule when a hand-built reading cannot pass the component
 * catalogue.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { clifComponent, clifOf, renderClifPage } from '../index.js';
import type { ClifReading } from '../index.js';

function chunk(labels: Record<string, string>): NormalisedChunk {
  return { id: 'c', kind: 'symbol', span: { start: 0, end: 1 }, text: 'x', labels };
}

function labelsOf(base: Record<string, string | undefined>): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return labels;
}

type AcceptedReading = Extract<ClifReading, { ok: true }>;

function readingOf(chunks: readonly NormalisedChunk[], fileName = 'rules.clif'): AcceptedReading {
  const projection = clifOf(chunks);
  return {
    ok: true,
    fileName,
    formatId: 'clif',
    ...projection,
    refusals: [],
  };
}

function sentence(formula: unknown, extra: Record<string, string | undefined> = {}) {
  return chunk(
    labelsOf({
      clifElement: 'sentence',
      clifIndex: '1',
      clifSyntax: 'clif',
      clifFormula: JSON.stringify(formula),
      ...extra,
    }),
  );
}

const VAR = { t: 'v', n: 'x' };
const NAME = { t: 'n', v: 'Cat' };
const STR = { t: 's', v: 'hi "there"' };
const LIT = { t: 'l', v: '42' };
const APP0 = { t: 'a', f: { t: 'n', v: 'now' }, a: [] };
const APP2 = { t: 'a', f: { t: 's', v: 'f' }, a: [VAR, NAME] };
const ATOM0 = { k: 'atom', p: { t: 'n', v: 'rain' }, a: [] };
const ATOM2 = { k: 'atom', p: { t: 'n', v: 'P' }, a: [VAR, APP2] };
const EQ = { k: 'eq', l: VAR, r: LIT };
const NOT = { k: 'not', f: EQ };
const AND0 = { k: 'and', f: [] };
const AND = { k: 'and', f: [ATOM0, NOT] };
const OR = { k: 'or', f: [ATOM2] };
const IMPLIES = {
  k: 'implies',
  a: { k: 'atom', p: { t: 'n', v: 'Cat' }, a: [VAR] },
  b: { k: 'atom', p: { t: 'n', v: 'Animal' }, a: [VAR] },
};
const IFF = { k: 'iff', a: ATOM0, b: EQ };
const FORALL = {
  k: 'forall',
  v: [{ n: 'x' }, { n: 'y', c: NAME }],
  f: ATOM0,
};
const STR_ATOM = { k: 'atom', p: { t: 's', v: 'held' }, a: [STR] };
const EXISTS = { k: 'exists', v: [{ n: 'z', c: APP0 }], f: STR_ATOM };

const FULL = readingOf([
  chunk(
    labelsOf({
      clifElement: 'text',
      clifSyntax: 'clif',
      clifName: 'shapes',
      clifImports: JSON.stringify(['urn:base']),
    }),
  ),
  chunk(
    labelsOf({
      clifElement: 'module',
      clifSyntax: 'clif',
      clifName: 'ring',
      clifImports: JSON.stringify(['urn:ring']),
    }),
  ),
  chunk(
    labelsOf({
      clifElement: 'module',
      clifSyntax: 'clif',
      clifName: 'magma',
    }),
  ),
  sentence(ATOM0, { clifIndex: '1', clifVariables: 'x y', clifModule: 'ring' }),
  sentence(ATOM2, { clifIndex: '2' }),
  sentence(STR_ATOM, { clifIndex: '3' }),
  sentence(EQ, { clifIndex: '4' }),
  sentence(NOT, { clifIndex: '5' }),
  sentence(AND0, { clifIndex: '6' }),
  sentence(AND, { clifIndex: '7' }),
  sentence(OR, { clifIndex: '8' }),
  sentence(IMPLIES, { clifIndex: '9' }),
  sentence(IFF, { clifIndex: '10' }),
  sentence(FORALL, { clifIndex: '11' }),
  sentence(EXISTS, { clifIndex: '12' }),
]);

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

describe('clifComponent', () => {
  it('summarises the format, dialect, constructs and other chunks', () => {
    const tree = clifComponent(FULL);
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'Common Logic' },
      children: [
        { kind: 'metric', props: { label: 'format', value: 'clif' } },
        { kind: 'metric', props: { label: 'syntax', value: 'clif' } },
        { kind: 'metric', props: { label: 'modules', value: '2' } },
        { kind: 'metric', props: { label: 'sentences', value: '12' } },
        { kind: 'metric', props: { label: 'variables', value: '2' } },
        { kind: 'metric', props: { label: 'other chunks', value: '0' } },
        { kind: 'badge', props: { text: 'clif', tone: 'product' } },
        { kind: 'badge', props: { text: '12 sentences', tone: 'product' } },
        { kind: 'badge', props: { text: '2 modules', tone: 'product' } },
        { kind: 'badge', props: { text: 'no refusals', tone: 'product' } },
      ],
    });
  });

  it('flags an empty reading and refused or partially refused readings', () => {
    expect(clifComponent(readingOf([], 'none.clif')).children?.map((child) => child.props)).toEqual(
      [
        { label: 'format', value: 'clif' },
        { label: 'syntax', value: 'none' },
        { label: 'modules', value: '0' },
        { label: 'sentences', value: '0' },
        { label: 'variables', value: '0' },
        { label: 'other chunks', value: '0' },
        { text: 'no sentences', tone: 'gap' },
        { text: 'no refusals', tone: 'product' },
      ],
    );

    const refused = clifComponent({
      ok: false,
      fileName: 'bad.clif',
      refusals: [{ reason: 'decode-failed', detail: 'clif: bad' }],
    });
    expect(refused.children?.map((child) => child.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'refused: decode-failed', tone: 'gap' },
    ]);

    const partial = clifComponent({
      ...FULL,
      otherChunks: 3,
      refusals: [{ reason: 'decode-failed', detail: 'clif: bad' }],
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

describe('renderClifPage', () => {
  it('prints the summary, text, modules and every sentence formula', () => {
    const html = renderClifPage(FULL);
    expect(html).toContain('<h1>Common Logic</h1>');
    expect(html).toContain('<p class="pg-file">rules.clif</p>');
    expect(html).toContain('<h2>Text</h2>');
    expect(html).toContain('<dt>name</dt><dd><code>shapes</code></dd>');
    expect(html).toContain('<dt>imports</dt><dd><code>urn:base</code></dd>');
    expect(html).toContain('<h2>Modules</h2>');
    expect(html).toContain('<li class="pg-clif-module"><code>ring</code>');
    expect(html).toContain('<dt>imports</dt><dd><code>urn:ring</code></dd>');
    expect(html).toContain('<li class="pg-clif-module"><code>magma</code></li>');
    expect(html).toContain('<h2>Sentences</h2>');
    expect(html).toContain('<h3 class="pg-clif-title">Sentence 1</h3>');
    expect(html).toContain('<dt>module</dt><dd><code>ring</code></dd>');
    expect(html).toContain('<dt>variables</dt><dd><code>x</code>, <code>y</code></dd>');
    expect(html).toContain('<dt>formula</dt><dd><code>(rain)</code></dd>');
    expect(html).toContain('<code>(P ?x (&quot;f&quot; ?x Cat))</code>');
    expect(html).toContain('<code>(&quot;held&quot; &quot;hi \\&quot;there\\&quot;&quot;)</code>');
    expect(html).toContain('<code>(= ?x 42)</code>');
    expect(html).toContain('<code>(not (= ?x 42))</code>');
    expect(html).toContain('<code>(and)</code>');
    expect(html).toContain('<code>(and (rain) (not (= ?x 42)))</code>');
    expect(html).toContain('<code>(or (P ?x (&quot;f&quot; ?x Cat)))</code>');
    expect(html).toContain('<code>(implies (Cat ?x) (Animal ?x))</code>');
    expect(html).toContain('<code>(iff (rain) (= ?x 42))</code>');
    expect(html).toContain('<code>(forall (x (y Cat)) (rain))</code>');
    expect(html).toContain(
      '<code>(exists ((z (now))) (&quot;held&quot; &quot;hi \\&quot;there\\&quot;&quot;))</code>',
    );
    expect(html).not.toContain('<script');
  });

  it('shows empty states for a document without text, modules or sentences', () => {
    const empty = renderClifPage(readingOf([], 'none.clif'));
    expect(empty).toContain('No sentence was decoded.');
    expect(empty).not.toContain('<h2>Text</h2>');
    expect(empty).not.toContain('<h2>Modules</h2>');
    expect(empty).not.toContain('<h2>Sentences</h2>');

    const textOnly = renderClifPage(
      readingOf([chunk(labelsOf({ clifElement: 'text', clifSyntax: 'kif', clifName: 'T' }))]),
    );
    expect(textOnly).toContain('<h2>Text</h2>');
    expect(textOnly).toContain('<dt>name</dt><dd><code>T</code></dd>');
    expect(textOnly).not.toContain('<dt>imports</dt>');
    expect(textOnly).toContain('No sentence was decoded.');
  });

  it('shows imports without a name on the text section', () => {
    const html = renderClifPage(
      readingOf([
        chunk(
          labelsOf({
            clifElement: 'text',
            clifSyntax: 'clif',
            clifImports: JSON.stringify(['urn:a', 'urn:b']),
          }),
        ),
      ]),
    );
    expect(html).toContain('<dt>imports</dt><dd><code>urn:a</code>, <code>urn:b</code></dd>');
    expect(html).not.toContain('<dt>name</dt>');
  });

  it('shows refused uploads and remaining refusals', () => {
    const refused = renderClifPage({
      ok: false,
      fileName: 'bad.clif',
      refusals: [{ reason: 'decode-failed', detail: 'clif: bad' }],
    });
    expect(refused).toContain('The file did not decode.');
    expect(refused).toContain('<li class="pg-refusal">decode-failed: clif: bad</li>');

    const partial = renderClifPage({
      ...FULL,
      refusals: [{ reason: 'decode-failed', detail: 'clif: bad' }],
    });
    expect(partial).toContain('<h2>Sentences</h2>');
    expect(partial).toContain('<li class="pg-refusal">decode-failed: clif: bad</li>');
  });

  it('escapes markup in every file, name, import, module, variable and refusal field', () => {
    const markup = [
      'file<1>.clif',
      'name<2>',
      'urn:imp<3>',
      'mod<4>',
      'urn:mimp<5>',
      'var<6>',
      'detail<7>',
    ];
    const html = renderClifPage({
      ...readingOf(
        [
          chunk(
            labelsOf({
              clifElement: 'text',
              clifSyntax: 'clif',
              clifName: markup[1]!,
              clifImports: JSON.stringify([markup[2]!]),
            }),
          ),
          chunk(
            labelsOf({
              clifElement: 'module',
              clifSyntax: 'clif',
              clifName: markup[3]!,
              clifImports: JSON.stringify([markup[4]!]),
            }),
          ),
          sentence(STR_ATOM, {
            clifIndex: '1',
            clifVariables: markup[5]!,
            clifModule: markup[3]!,
          }),
        ],
        markup[0]!,
      ),
      refusals: [{ reason: 'decode-failed', detail: markup[6]! }],
    });
    for (let index = 1; index <= 7; index += 1) {
      expect(html).not.toContain(`<${String(index)}>`);
    }
    expect(html).toContain('file&lt;1&gt;.clif');
    expect(html).toContain('<code>name&lt;2&gt;</code>');
    expect(html).toContain('<code>urn:imp&lt;3&gt;</code>');
    expect(html).toContain('<code>mod&lt;4&gt;</code>');
    expect(html).toContain('<code>urn:mimp&lt;5&gt;</code>');
    expect(html).toContain('<code>var&lt;6&gt;</code>');
    expect(html).toContain('detail&lt;7&gt;');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: ClifReading = { ...FULL, formatId: 'bad<x>' };
    expect(errorOf(() => renderClifPage(unsafe))).toBe(
      'portal refused the clif view: root.children[0].props.value',
    );
  });
});
