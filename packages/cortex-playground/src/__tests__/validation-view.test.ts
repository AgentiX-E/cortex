/**
 * The SHACL validation views: the closed summary tree, the escaped report page with the drawing,
 * results, focus census and unread predicates, and the refuse-to-print rule of the catalogue.
 */
import { describe, expect, it } from 'vitest';

import {
  batchValidationComponent,
  renderBatchValidationPage,
  renderValidationPage,
  validationComponent,
} from '../index.js';
import type { BatchValidationReading, ValidationReading, ValidationResultView } from '../index.js';

type AcceptedReading = Extract<ValidationReading, { ok: true }>;

function accepted(overrides: Partial<AcceptedReading> = {}): AcceptedReading {
  return {
    ok: true,
    tenant: 'portal',
    shapesFileName: 'shapes.ttl',
    dataFileName: 'data.ttl',
    shapesFormat: 'turtle',
    dataFormat: 'turtle',
    shapeCount: 3,
    ignored: [],
    conforms: true,
    results: [],
    focusCensus: [],
    ...overrides,
  };
}

const VIOLATION: ValidationResultView = {
  focus: 'http://example.org/alice',
  path: 'http://example.org/name',
  component: 'sh:MinCountConstraintComponent',
  severity: 'Violation',
  sourceShape: 'I<http://example.org/NameShape>',
  message: 'a person needs a name',
};

const WARNING: ValidationResultView = {
  focus: 'http://example.org/bob',
  value: '"abc"',
  component: 'sh:DatatypeConstraintComponent',
  severity: 'Warning',
  sourceShape: 'I<http://example.org/AgeShape>',
};

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

describe('validationComponent', () => {
  it('summarises formats, counts, the verdict and unread predicates', () => {
    expect(
      validationComponent(
        accepted({
          conforms: false,
          results: [VIOLATION],
          focusCensus: [
            { shape: 'I<http://example.org/PersonShape>', focus: 2 },
            { shape: 'I<http://example.org/NameShape>', focus: 1 },
          ],
          ignored: ['sh:expression (SHACL node expressions are not implemented) on x'],
        }),
      ),
    ).toEqual({
      kind: 'panel',
      props: { title: 'SHACL validation' },
      children: [
        { kind: 'metric', props: { label: 'shapes format', value: 'turtle' } },
        { kind: 'metric', props: { label: 'data format', value: 'turtle' } },
        { kind: 'metric', props: { label: 'shapes', value: '3' } },
        { kind: 'metric', props: { label: 'results', value: '1' } },
        { kind: 'metric', props: { label: 'focus nodes', value: '3' } },
        { kind: 'metric', props: { label: 'unread predicates', value: '1' } },
        { kind: 'badge', props: { text: '1 result(s)', tone: 'gap' } },
        { kind: 'badge', props: { text: '1 unread shape predicate(s)', tone: 'gap' } },
      ],
    });
  });

  it('shows the conforming verdict and a clean predicate badge', () => {
    const tree = validationComponent(accepted());
    expect(tree.children?.map((child) => child.props)).toEqual([
      { label: 'shapes format', value: 'turtle' },
      { label: 'data format', value: 'turtle' },
      { label: 'shapes', value: '3' },
      { label: 'results', value: '0' },
      { label: 'focus nodes', value: '0' },
      { label: 'unread predicates', value: '0' },
      { text: 'conforms', tone: 'product' },
      { text: 'every shape predicate read', tone: 'product' },
    ]);
  });

  it('counts the annotation rows a result carries', () => {
    const tree = validationComponent(
      accepted({
        conforms: false,
        results: [
          {
            ...VIOLATION,
            annotations: [
              { property: 'http://example.org/time', value: '"t"' },
              { property: 'http://example.org/note', value: '"n"' },
            ],
          },
        ],
      }),
    );
    expect(tree.children?.map((child) => child.props)).toEqual([
      { label: 'shapes format', value: 'turtle' },
      { label: 'data format', value: 'turtle' },
      { label: 'shapes', value: '3' },
      { label: 'results', value: '1' },
      { label: 'focus nodes', value: '0' },
      { label: 'unread predicates', value: '0' },
      { label: 'result annotations', value: '2' },
      { text: '1 result(s)', tone: 'gap' },
      { text: 'every shape predicate read', tone: 'product' },
    ]);
  });

  it('counts failed checks and flags that some checks could not run', () => {
    const tree = validationComponent(
      accepted({
        conforms: false,
        failures: ['sh:sparql on I<http://example.org/PersonShape>: boom', 'second'],
      }),
    );
    expect(tree.children?.map((child) => child.props)).toEqual([
      { label: 'shapes format', value: 'turtle' },
      { label: 'data format', value: 'turtle' },
      { label: 'shapes', value: '3' },
      { label: 'results', value: '0' },
      { label: 'focus nodes', value: '0' },
      { label: 'unread predicates', value: '0' },
      { label: 'failed checks', value: '2' },
      { text: '0 result(s)', tone: 'gap' },
      { text: '2 check(s) could not run', tone: 'gap' },
      { text: 'every shape predicate read', tone: 'product' },
    ]);
  });

  it('summarises a refused reading with one badge per refusal', () => {
    const refused = validationComponent({
      ok: false,
      shapesFileName: 's.ttl',
      dataFileName: 'd.ttl',
      refusals: [
        { reason: 'shapes: empty', detail: 's.ttl: no bytes' },
        { reason: 'data: no-detector', detail: 'd.ttl: unknown' },
      ],
    });
    expect(refused).toEqual({
      kind: 'panel',
      props: { title: 'SHACL validation' },
      children: [
        { kind: 'badge', props: { text: 'refused', tone: 'gap' } },
        { kind: 'badge', props: { text: 'refused: shapes: empty', tone: 'gap' } },
        { kind: 'badge', props: { text: 'refused: data: no-detector', tone: 'gap' } },
      ],
    });
    expect(
      validationComponent({
        ok: false,
        shapesFileName: 's.ttl',
        dataFileName: 'd.ttl',
        refusals: [],
      }).children?.map((child) => child.props),
    ).toEqual([{ text: 'refused', tone: 'gap' }]);
  });
});

describe('renderValidationPage', () => {
  it('prints the conforming page with its drawing and no result list', () => {
    const html = renderValidationPage(accepted());
    expect(html).toContain(
      '<title>Cortex playground — SHACL validation report: shapes.ttl against data.ttl</title>',
    );
    expect(html).toContain('<h1>SHACL validation report</h1>');
    expect(html).toContain('<p class="pg-file">shapes: shapes.ttl · data: data.ttl</p>');
    expect(html).toContain('class="pg-panel"');
    expect(html).toContain('<figure class="pg-figure"><svg xmlns="http://www.w3.org/2000/svg"');
    expect(html).toContain(
      '<figcaption>Validation report: conforms; 3 shape(s) checked.</figcaption></figure>',
    );
    expect(html).toContain(
      '<p class="pg-empty">The data graph conforms: no result was reported.</p>',
    );
    expect(html).not.toContain('<h2>Results</h2>');
    expect(html).not.toContain('<h2>Focus census</h2>');
    expect(html).not.toContain('<h2>Unread shape predicates</h2>');
    expect(html).not.toContain('<script');
    expect(html).toContain('Content-Security-Policy');

    const withCensus = renderValidationPage(
      accepted({ focusCensus: [{ shape: 'I<http://example.org/PersonShape>', focus: 1 }] }),
    );
    expect(withCensus).toContain(
      '<h2>Focus census</h2><ul class="pg-census"><li class="pg-census-row">' +
        '<code>I&lt;http://example.org/PersonShape&gt;</code> ' +
        '<span class="pg-census-count">1 focus node(s)</span></li></ul>',
    );
  });

  it('prints every result field, the focus census and the unread shape predicates', () => {
    const html = renderValidationPage(
      accepted({
        conforms: false,
        results: [VIOLATION, WARNING],
        focusCensus: [{ shape: 'I<http://example.org/PersonShape>', focus: 1 }],
        ignored: ['sh:expression (SHACL node expressions are not implemented) on x'],
      }),
    );
    expect(html).toContain('<h2>Results</h2><ol class="pg-results">');
    expect(html).toContain(
      '<li class="pg-result"><div class="pg-result-meta">' +
        '<span class="pg-result-severity">Violation</span> ' +
        '<span class="pg-result-component">sh:MinCountConstraintComponent</span></div>' +
        '<div class="pg-result-focus">focus <code>http://example.org/alice</code></div>' +
        '<div class="pg-result-path">path <code>http://example.org/name</code></div>' +
        '<div class="pg-result-shape">shape <code>I&lt;http://example.org/NameShape&gt;</code></div>' +
        '<div class="pg-result-message">a person needs a name</div></li>',
    );
    expect(html).toContain(
      '<li class="pg-result"><div class="pg-result-meta">' +
        '<span class="pg-result-severity">Warning</span> ' +
        '<span class="pg-result-component">sh:DatatypeConstraintComponent</span></div>' +
        '<div class="pg-result-focus">focus <code>http://example.org/bob</code></div>' +
        '<div class="pg-result-value">value <code>&quot;abc&quot;</code></div>' +
        '<div class="pg-result-shape">shape <code>I&lt;http://example.org/AgeShape&gt;</code></div>' +
        '</li>',
    );
    expect(html).toContain(
      '<h2>Focus census</h2><ul class="pg-census"><li class="pg-census-row">' +
        '<code>I&lt;http://example.org/PersonShape&gt;</code> ' +
        '<span class="pg-census-count">1 focus node(s)</span></li></ul>',
    );
    expect(html).toContain(
      '<h2>Unread shape predicates</h2><ul class="pg-ignored">' +
        '<li class="pg-ignored-row"><code>sh:expression (SHACL node expressions are not implemented) on x</code></li></ul>',
    );
    expect(html).toContain(
      '<figcaption>Validation report: 2 result(s) across 2 focus node(s); 3 shape(s) checked. ' +
        '1 shape predicate(s) declared by the shapes graph were not read.</figcaption></figure>',
    );
    expect(html).not.toContain('The data graph conforms');
  });

  it('prints the annotation properties on a result row with escaping', () => {
    const html = renderValidationPage(
      accepted({
        conforms: false,
        results: [
          {
            ...VIOLATION,
            annotations: [
              {
                property: 'http://example.org/time',
                value: '"2026-01-01"^^http://www.w3.org/2001/XMLSchema#date',
              },
              { property: 'http://example.org/note', value: '<b>bold</b>' },
            ],
          },
        ],
      }),
    );
    expect(html).toContain(
      '<div class="pg-result-message">a person needs a name</div>' +
        '<div class="pg-result-annotation">annotation <code>http://example.org/time</code> ' +
        '<code>&quot;2026-01-01&quot;^^http://www.w3.org/2001/XMLSchema#date</code></div>' +
        '<div class="pg-result-annotation">annotation <code>http://example.org/note</code> ' +
        '<code>&lt;b&gt;bold&lt;/b&gt;</code></div></li>',
    );
  });

  it('prints the failed checks with escaping before the results and leaves the section out when none failed', () => {
    const html = renderValidationPage(
      accepted({
        conforms: false,
        results: [VIOLATION],
        failures: ['sh:sparql <bad>'],
      }),
    );
    expect(html).toContain(
      '<h2>Failed checks</h2><ul class="pg-failures">' +
        '<li class="pg-failure-row"><code>sh:sparql &lt;bad&gt;</code></li></ul>',
    );
    expect(html).not.toContain('sh:sparql <bad>');
    expect(html.indexOf('<h2>Failed checks</h2>')).toBeLessThan(html.indexOf('<h2>Results</h2>'));
    expect(html).toContain('1 check(s) could not be executed.');
    expect(renderValidationPage(accepted())).not.toContain('<h2>Failed checks</h2>');
  });

  it('prints a refused validation with its refusals and no drawing', () => {
    const html = renderValidationPage({
      ok: false,
      shapesFileName: 'empty.ttl',
      dataFileName: 'data.ttl',
      refusals: [{ reason: 'shapes: empty', detail: 'empty.ttl: empty.ttl has no bytes' }],
    });
    expect(html).toContain('<p class="pg-file">shapes: empty.ttl · data: data.ttl</p>');
    expect(html).toContain('<p class="pg-empty">The validation did not run.</p>');
    expect(html).toContain(
      '<li class="pg-refusal">shapes: empty: empty.ttl: empty.ttl has no bytes</li>',
    );
    expect(html).not.toContain('<figure');
  });

  it('escapes markup in every file name, result field, census row and ignored predicate', () => {
    const html = renderValidationPage({
      ok: true,
      tenant: 'portal',
      shapesFileName: 's<1>.ttl',
      dataFileName: 'd<2>.ttl',
      shapesFormat: 'turtle',
      dataFormat: 'turtle',
      shapeCount: 1,
      ignored: ['sh:x<3>'],
      conforms: false,
      results: [
        {
          focus: 'f<4>',
          path: 'p<5>',
          value: 'v<6>',
          component: 'c<7>',
          severity: 's<8>',
          sourceShape: 'h<9>',
          message: 'm<10>',
        },
      ],
      focusCensus: [{ shape: 'k<11>', focus: 1 }],
    });
    for (const raw of [
      's<1>.ttl',
      'd<2>.ttl',
      'sh:x<3>',
      '<4>',
      '<5>',
      '<6>',
      '<7>',
      '<8>',
      '<9>',
      '<10>',
      '<11>',
    ]) {
      expect(html).not.toContain(raw);
    }
    expect(html).toContain('s&lt;1&gt;.ttl');
    expect(html).toContain('d&lt;2&gt;.ttl');
    expect(html).toContain('sh:x&lt;3&gt;');
    expect(html).toContain('f&lt;4&gt;');
    expect(html).toContain('m&lt;10&gt;');
    expect(html).toContain('k&lt;11&gt;');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    expect(errorOf(() => renderValidationPage(accepted({ shapesFormat: 'bad<x>' })))).toBe(
      'portal refused the validation view: root.children[0].props.value',
    );
  });
});

describe('batchValidationComponent', () => {
  it('summarises the shapes and totals with one badge per data file position', () => {
    const tree = batchValidationComponent({
      ok: true,
      tenant: 'portal',
      shapesFileName: 'secret-shapes.ttl',
      shapesFormat: 'turtle',
      shapeCount: 3,
      ignored: [],
      files: [
        {
          ok: true,
          dataFileName: 'secret<1>.ttl',
          dataFormat: 'turtle',
          conforms: true,
          results: [],
          focusCensus: [],
          report: { conforms: true, results: [], focusCensus: {} },
        },
        {
          ok: true,
          dataFileName: 'secret<2>.ttl',
          dataFormat: 'turtle',
          conforms: false,
          results: [VIOLATION],
          focusCensus: [],
          report: { conforms: false, results: [], focusCensus: {} },
        },
        {
          ok: false,
          dataFileName: 'secret<3>.ttl',
          refusals: [{ reason: 'empty', detail: 'secret detail' }],
        },
      ],
      conformed: 1,
      refused: 1,
      results: 1,
    });
    expect(tree.kind).toBe('panel');
    const texts = (tree.children ?? []).map(
      (child) => (child.props ?? {})['text'] ?? (child.props ?? {})['value'],
    );
    expect(texts).toEqual([
      'turtle',
      '3',
      '3',
      '1',
      '1',
      '1',
      'file 1: conforms',
      'file 2: 1 result(s)',
      'file 3: refused',
    ]);
    expect(JSON.stringify(tree)).not.toContain('secret');
  });

  it('flags a data file whose checks could not run before its conformance badge', () => {
    const tree = batchValidationComponent({
      ok: true,
      tenant: 'portal',
      shapesFileName: 'shapes.ttl',
      shapesFormat: 'turtle',
      shapeCount: 1,
      ignored: [],
      files: [
        {
          ok: true,
          dataFileName: 'a.ttl',
          dataFormat: 'turtle',
          conforms: false,
          results: [VIOLATION],
          focusCensus: [],
          failures: ['sh:sparql on x: boom'],
          report: { conforms: false, results: [], focusCensus: {} },
        },
      ],
      conformed: 0,
      refused: 0,
      results: 1,
    });
    const texts = (tree.children ?? []).map(
      (child) => (child.props ?? {})['text'] ?? (child.props ?? {})['value'],
    );
    expect(texts.slice(6)).toEqual(['file 1: 1 failed check(s)']);
  });

  it('shows the refusal badges when the shapes graph failed the batch', () => {
    const tree = batchValidationComponent({
      ok: false,
      shapesFileName: 'shapes.ttl',
      refusals: [{ reason: 'shapes: empty', detail: 'shapes.ttl: turtle source has no triples' }],
    });
    const texts = (tree.children ?? []).map(
      (child) => (child.props ?? {})['text'] ?? (child.props ?? {})['value'],
    );
    expect(texts).toEqual(['refused', 'refused: shapes: empty']);
  });
});

describe('renderBatchValidationPage', () => {
  function batchReading(): BatchValidationReading {
    return {
      ok: true,
      tenant: 'portal',
      shapesFileName: 's<1>.ttl',
      shapesFormat: 'turtle',
      shapeCount: 3,
      ignored: [],
      files: [
        {
          ok: true,
          dataFileName: 'a<1>.ttl',
          dataFormat: 'turtle',
          conforms: true,
          results: [],
          focusCensus: [],
          report: { conforms: true, results: [], focusCensus: {} },
        },
        {
          ok: true,
          dataFileName: 'b<2>.ttl',
          dataFormat: 'ntriples',
          conforms: false,
          results: [VIOLATION],
          focusCensus: [],
          report: { conforms: false, results: [], focusCensus: {} },
        },
        {
          ok: false,
          dataFileName: 'c<3>.ttl',
          refusals: [{ reason: 'empty', detail: 'c.ttl: turtle source has no triples' }],
        },
      ],
      conformed: 1,
      refused: 1,
      results: 1,
    };
  }

  it('prints the shapes line, one row per data file and the results in a details block', () => {
    const html = renderBatchValidationPage(batchReading());
    expect(html).toContain('<h1>Batch validation</h1>');
    expect(html).toContain('shapes: s&lt;1&gt;.ttl · 3 shape(s) against 3 data file(s)');
    expect(html).toContain('a&lt;1&gt;.ttl');
    expect(html).not.toContain('a<1>.ttl');
    expect(html).toContain('<span class="pg-badge">conforms</span>');
    expect(html).toContain('<span class="pg-badge">1 result(s)</span>');
    expect(html).toContain('<summary>results</summary>');
    expect(html).toContain('MinCountConstraintComponent');
    expect(html).toContain('<span class="pg-badge">refused</span>');
    expect(html).toContain('empty: c.ttl: turtle source has no triples');
    expect(html).not.toContain('<script');
  });

  it('names a data file failed check count and prints its failure rows with escaping', () => {
    const html = renderBatchValidationPage({
      ok: true,
      tenant: 'portal',
      shapesFileName: 'shapes.ttl',
      shapesFormat: 'turtle',
      shapeCount: 1,
      ignored: [],
      files: [
        {
          ok: true,
          dataFileName: 'a.ttl',
          dataFormat: 'turtle',
          conforms: false,
          results: [],
          focusCensus: [],
          failures: ['sh:sparql <boom>'],
          report: { conforms: false, results: [], focusCensus: {} },
        },
      ],
      conformed: 0,
      refused: 0,
      results: 0,
    });
    expect(html).toContain('<span class="pg-badge">1 failed check(s)</span>');
    expect(html).toContain(
      '<ul class="pg-failures"><li class="pg-failure-row"><code>sh:sparql &lt;boom&gt;</code></li></ul>',
    );
    expect(html).not.toContain('sh:sparql <boom>');
  });

  it('prints the refusals when the shapes upload failed the batch', () => {
    const html = renderBatchValidationPage({
      ok: false,
      shapesFileName: 's<1>.ttl',
      refusals: [{ reason: 'shapes: empty', detail: 's.ttl: turtle source has no triples' }],
    });
    expect(html).toContain('shapes: s&lt;1&gt;.ttl');
    expect(html).toContain('The batch validation did not run.');
    expect(html).toContain('shapes: empty: s.ttl: turtle source has no triples');
    expect(html).not.toContain('<ol class="pg-batch">');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe = { ...batchReading(), shapesFormat: 'bad<x>' } as BatchValidationReading;
    expect(() => renderBatchValidationPage(unsafe)).toThrow(
      'portal refused the batch validation view: root.children[0].props.value',
    );
  });
});
