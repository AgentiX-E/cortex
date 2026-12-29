/**
 * The DSN views: the closed summary tree, the escaped page with section and parameter cards that
 * never prints a credential, and its refuse-to-print rule when a hand-built reading cannot pass
 * the component catalogue.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { dsnComponent, dsnOf, renderDsnPage } from '../index.js';
import type { DsnReading } from '../index.js';

function chunk(id: string, labels: Record<string, string>): NormalisedChunk {
  return { id, kind: 'symbol', span: { start: 0, end: 1 }, text: 'x', labels };
}

type AcceptedReading = Extract<DsnReading, { ok: true }>;

function readingOf(chunks: readonly NormalisedChunk[], fileName = 'conn.dsn'): AcceptedReading {
  const projection = dsnOf(chunks);
  return {
    ok: true,
    fileName,
    formatId: 'dsn',
    ...projection,
    refusals: [],
  };
}

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

const FULL_CHUNKS = [
  chunk('section-1', { dsnElement: 'section', dsnSection: 'Warehouse' }),
  chunk('param-1', {
    dsnElement: 'parameter',
    dsnForm: 'ini',
    dsnKey: 'Driver',
    dsnCategory: 'driver',
    dsnValue: '{PostgreSQL}',
    dsnSection: 'Warehouse',
  }),
  chunk('param-2', {
    dsnElement: 'parameter',
    dsnForm: 'string',
    dsnKey: 'Pwd',
    dsnCategory: 'credential',
    dsnSecret: 'present',
  }),
  chunk('param-3', {
    dsnElement: 'parameter',
    dsnForm: 'uri',
    dsnKey: 'empty',
    dsnCategory: 'option',
    dsnValue: '',
  }),
];

const FULL = readingOf(FULL_CHUNKS);

describe('dsnComponent', () => {
  it('summarises the format, counts, forms and withheld credentials', () => {
    const tree = dsnComponent(FULL);
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'DSN' },
      children: [
        { kind: 'metric', props: { label: 'format', value: 'dsn' } },
        { kind: 'metric', props: { label: 'sections', value: '1' } },
        { kind: 'metric', props: { label: 'parameters', value: '3' } },
        { kind: 'metric', props: { label: 'credentials', value: '1' } },
        { kind: 'metric', props: { label: 'other chunks', value: '0' } },
        { kind: 'badge', props: { text: 'uri', tone: 'product' } },
        { kind: 'badge', props: { text: 'string', tone: 'product' } },
        { kind: 'badge', props: { text: 'ini', tone: 'product' } },
        { kind: 'badge', props: { text: '3 parameters', tone: 'product' } },
        { kind: 'badge', props: { text: '1 credentials withheld', tone: 'product' } },
        { kind: 'badge', props: { text: 'no refusals', tone: 'product' } },
      ],
    });
  });

  it('flags an empty reading and refused or partially refused readings', () => {
    expect(dsnComponent(readingOf([], 'none.dsn')).children?.map((child) => child.props)).toEqual([
      { label: 'format', value: 'dsn' },
      { label: 'sections', value: '0' },
      { label: 'parameters', value: '0' },
      { label: 'credentials', value: '0' },
      { label: 'other chunks', value: '0' },
      { text: 'no parameters', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);

    const refused = dsnComponent({
      ok: false,
      fileName: 'bad.dsn',
      refusals: [{ reason: 'decode-failed', detail: 'dsn: not a data source descriptor' }],
    });
    expect(refused.children?.map((child) => child.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'refused: decode-failed', tone: 'gap' },
    ]);

    const partial = dsnComponent({
      ...FULL,
      otherChunks: 3,
      refusals: [{ reason: 'decode-failed', detail: 'dsn: bad' }],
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

describe('renderDsnPage', () => {
  it('prints the summary, sections and parameter cards with credentials withheld', () => {
    const html = renderDsnPage(FULL);
    expect(html).toContain('<h1>DSN descriptor</h1>');
    expect(html).toContain('<p class="pg-file">conn.dsn</p>');
    expect(html).toContain('<h2>Sections</h2>');
    expect(html).toContain('<li>#1 <code>Warehouse</code></li>');
    expect(html).toContain('<h2>Parameters</h2>');
    expect(html).toContain(
      '<h3 class="pg-dsn-title">Parameter 1 <span class="pg-kind">driver</span></h3>',
    );
    expect(html).toContain('<dt>form</dt><dd><code>ini</code></dd>');
    expect(html).toContain('<dt>key</dt><dd><code>Driver</code></dd>');
    expect(html).toContain('<dt>category</dt><dd><code>driver</code></dd>');
    expect(html).toContain('<dt>value</dt><dd><code>{PostgreSQL}</code></dd>');
    expect(html).toContain('<dt>section</dt><dd><code>Warehouse</code></dd>');
    expect(html).toContain('<dt>value</dt><dd><code>present</code> (withheld)</dd>');
    expect(html).toContain('<dt>value</dt><dd><code></code></dd>');
    expect(html).not.toContain('<script');
  });

  it('shows the empty state for a reading without parameters and omits absent sections', () => {
    const empty = renderDsnPage(readingOf([], 'none.dsn'));
    expect(empty).toContain('No DSN parameter was decoded.');
    expect(empty).not.toContain('<h2>Sections</h2>');
    expect(empty).not.toContain('<h2>Parameters</h2>');

    const onlyParameters = renderDsnPage(
      readingOf([
        chunk('param-1', {
          dsnElement: 'parameter',
          dsnForm: 'string',
          dsnKey: 'Server',
          dsnCategory: 'location',
          dsnValue: 'db.example.org',
        }),
      ]),
    );
    expect(onlyParameters).not.toContain('<h2>Sections</h2>');
    expect(onlyParameters).toContain('<h2>Parameters</h2>');
  });

  it('shows refused uploads and remaining refusals', () => {
    const refused = renderDsnPage({
      ok: false,
      fileName: 'bad.dsn',
      refusals: [{ reason: 'decode-failed', detail: 'dsn: not a data source descriptor' }],
    });
    expect(refused).toContain('The file did not decode.');
    expect(refused).toContain(
      '<li class="pg-refusal">decode-failed: dsn: not a data source descriptor</li>',
    );

    const partial = renderDsnPage({
      ...FULL,
      refusals: [{ reason: 'decode-failed', detail: 'dsn: bad' }],
    });
    expect(partial).toContain('<h2>Parameters</h2>');
    expect(partial).toContain('<li class="pg-refusal">decode-failed: dsn: bad</li>');
  });

  it('escapes markup in every file, section, key, value and refusal field', () => {
    const markup = ['file<1>.dsn', 'Section<2>', 'Key<3>', 'Value<4>', 'detail<5>'];
    const html = renderDsnPage({
      ...readingOf(
        [
          chunk('section-1', { dsnElement: 'section', dsnSection: markup[1]! }),
          chunk('param-1', {
            dsnElement: 'parameter',
            dsnForm: 'ini',
            dsnKey: markup[2]!,
            dsnCategory: 'option',
            dsnValue: markup[3]!,
            dsnSection: markup[1]!,
          }),
        ],
        markup[0]!,
      ),
      refusals: [{ reason: 'decode-failed', detail: markup[4]! }],
    });
    for (let index = 1; index <= 5; index += 1) {
      expect(html).not.toContain(`<${String(index)}>`);
    }
    expect(html).toContain('file&lt;1&gt;.dsn');
    expect(html).toContain('<code>Section&lt;2&gt;</code>');
    expect(html).toContain('<code>Key&lt;3&gt;</code>');
    expect(html).toContain('<code>Value&lt;4&gt;</code>');
    expect(html).toContain('detail&lt;5&gt;');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: DsnReading = { ...FULL, formatId: 'bad<x>' };
    expect(errorOf(() => renderDsnPage(unsafe))).toBe(
      'portal refused the dsn view: root.children[0].props.value',
    );
  });
});
