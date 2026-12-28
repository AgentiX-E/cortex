/**
 * The R2RML views: the closed summary tree with its lift badges, the escaped mapping page with
 * cards for each TriplesMap and the refuse-to-print rule when a hand-built reading cannot pass the
 * component catalogue.
 */
import { describe, expect, it } from 'vitest';

import { r2rmlComponent, renderR2rmlPage } from '../index.js';
import type { R2rmlLift, R2rmlReading, R2rmlTriplesMapView } from '../index.js';

const FULL_MAP: R2rmlTriplesMapView = {
  id: 'http://example.org/m',
  logicalTable: { kind: 'tableName', value: '"People"' },
  subject: { kind: 'template', value: 'p/{ID}', termType: 'IRI' },
  classes: ['http://example.org/Person'],
  graphs: [{ kind: 'constant-iri', value: 'http://example.org/g' }],
  predicateObjectMaps: [
    {
      predicates: [
        { kind: 'constant-iri', value: 'http://example.org/name' },
        { kind: 'column', value: '"P"' },
      ],
      objects: [
        {
          kind: 'column',
          value: '"Name"',
          language: 'en',
          datatype: 'http://example.org/dt',
          inverseExpression: '{ID}',
        },
        { ref: 'http://example.org/other', joins: [{ child: '"A"', parent: '"B"' }] },
        { ref: 'http://example.org/third', joins: [] },
      ],
      graphs: [{ kind: 'template', value: 'g/{ID}' }],
    },
  ],
};

const SQL_MAP: R2rmlTriplesMapView = {
  id: 'http://example.org/sql',
  logicalTable: {
    kind: 'sqlQuery',
    value: 'SELECT 1',
    sqlVersion: 'http://www.w3.org/ns/r2rml#SQL2008',
  },
  subject: { kind: 'column', value: '"ID"' },
  classes: [],
  graphs: [],
  predicateObjectMaps: [],
};

const SQL_NO_VERSION: R2rmlTriplesMapView = {
  ...SQL_MAP,
  id: 'http://example.org/sql2',
  logicalTable: { kind: 'sqlQuery', value: 'SELECT 2' },
};

const FULL_READING: Extract<R2rmlReading, { ok: true }> = {
  ok: true,
  fileName: 'map.r2rml.ttl',
  formatId: 'r2rml',
  base: 'http://example.org/base/',
  otherChunks: 1,
  refusals: [],
  triplesMaps: [FULL_MAP, SQL_MAP],
};

function propsOf(reading: R2rmlReading, lift?: R2rmlLift): unknown[] {
  return (r2rmlComponent(reading, lift).children ?? []).map((child) => child.props);
}

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

describe('r2rmlComponent', () => {
  it('summarises format, counts and clean refusals without a lift', () => {
    expect(r2rmlComponent(FULL_READING)).toEqual({
      kind: 'panel',
      props: { title: 'R2RML mapping' },
      children: [
        { kind: 'metric', props: { label: 'format', value: 'r2rml' } },
        { kind: 'metric', props: { label: 'triple maps', value: '2' } },
        { kind: 'metric', props: { label: 'predicate-object maps', value: '1' } },
        { kind: 'metric', props: { label: 'referencing objects', value: '2' } },
        { kind: 'metric', props: { label: 'graph maps', value: '2' } },
        { kind: 'metric', props: { label: 'sql queries', value: '1' } },
        { kind: 'metric', props: { label: 'other chunks', value: '1' } },
        { kind: 'badge', props: { text: 'sql query', tone: 'gap' } },
        { kind: 'badge', props: { text: 'no refusals', tone: 'product' } },
      ],
    });
  });

  it('adds triples, skipped metrics and badges for each lift outcome', () => {
    const lifted = propsOf(FULL_READING, {
      ok: true,
      triples: ['<http://example.org/s> <http://example.org/p> "o" .'],
      skipped: [],
    });
    expect(lifted).toContainEqual({ label: 'triples', value: '1' });
    expect(lifted).toContainEqual({ label: 'skipped maps', value: '0' });
    expect(lifted).toContainEqual({ text: 'lifted', tone: 'product' });

    const noTables = propsOf(FULL_READING, {
      ok: true,
      triples: [],
      skipped: [
        { triplesMap: 'http://example.org/m', reason: 'no table named "People" was supplied' },
      ],
    });
    expect(noTables).toContainEqual({ label: 'triples', value: '0' });
    expect(noTables).toContainEqual({ label: 'skipped maps', value: '1' });
    expect(noTables).toContainEqual({ text: 'no tables', tone: 'gap' });
    expect(noTables).not.toContainEqual({ text: 'lifted', tone: 'product' });

    const silent = propsOf(FULL_READING, {
      ok: true,
      triples: [],
      skipped: [{ triplesMap: 'http://example.org/sql', reason: 'sqlQuery is not lifted' }],
    });
    expect(silent).toContainEqual({ text: 'sql query', tone: 'gap' });
    expect(silent).not.toContainEqual({ text: 'no tables', tone: 'gap' });
    expect(silent).not.toContainEqual({ text: 'lifted', tone: 'product' });

    const refusedLift = propsOf(FULL_READING, {
      ok: false,
      reason: 'the reading did not decode',
    });
    expect(refusedLift).toContainEqual({ label: 'triples', value: '0' });
    expect(refusedLift).toContainEqual({ label: 'skipped maps', value: '0' });
    expect(refusedLift).toContainEqual({ text: 'lift refused', tone: 'gap' });
  });

  it('flags an empty mapping and reports decoder refusals', () => {
    const empty = propsOf({
      ok: true,
      fileName: 'empty.r2rml.ttl',
      formatId: 'r2rml',
      otherChunks: 0,
      refusals: [],
      triplesMaps: [],
    });
    expect(empty).toContainEqual({ text: 'no triple maps', tone: 'gap' });
    expect(empty).not.toContainEqual({ text: 'sql query', tone: 'gap' });
    const partial = propsOf({
      ...FULL_READING,
      refusals: [{ reason: 'decode-failed', detail: 'r2rml: a statement failed' }],
    });
    expect(partial).toContainEqual({ text: 'refused: decode-failed', tone: 'gap' });
    expect(partial).not.toContainEqual({ text: 'no refusals', tone: 'product' });
    const refused = r2rmlComponent({
      ok: false,
      fileName: 'bad.r2rml.ttl',
      refusals: [{ reason: 'empty', detail: 'r2rml source has no content' }],
    });
    expect(refused).toEqual({
      kind: 'panel',
      props: { title: 'R2RML mapping' },
      children: [
        { kind: 'badge', props: { text: 'refused', tone: 'gap' } },
        { kind: 'badge', props: { text: 'refused: empty', tone: 'gap' } },
      ],
    });
    const silent = r2rmlComponent({ ok: false, fileName: 'bad.r2rml.ttl', refusals: [] });
    expect(silent.children?.map((child) => child.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);
  });
});

describe('renderR2rmlPage', () => {
  it('renders the cards, the base IRI, lifted triples and skip reasons', () => {
    const html = renderR2rmlPage(FULL_READING, {
      ok: true,
      triples: ['<http://example.org/s> <http://example.org/p> "o" .'],
      skipped: [{ triplesMap: 'http://example.org/sql', reason: 'sqlQuery is not lifted' }],
    });
    expect(html).toContain('<h1>R2RML mapping</h1>');
    expect(html).toContain('<p class="pg-file">map.r2rml.ttl</p>');
    expect(html).toContain(
      '<p class="pg-r2rml-meta">base <code>http://example.org/base/</code></p>',
    );
    expect(html).toContain('class="pg-panel"');
    expect(html).toContain('Content-Security-Policy');
    expect(html).not.toContain('<script');
    expect(html).toContain('<section class="pg-r2rml-card">');
    expect(html).toContain('<h2 class="pg-r2rml-title">http://example.org/m</h2>');
    expect(html).toContain('<dt>logical table</dt><dd>table &quot;People&quot;</dd>');
    expect(html).toContain('<dt>subject</dt><dd><code>template p/{ID} as IRI</code></dd>');
    expect(html).toContain('<dt>class</dt><dd>http://example.org/Person</dd>');
    expect(html).toContain('<dt>graphs</dt><dd>constant-iri http://example.org/g</dd>');
    expect(html).toContain(
      '<li>constant-iri http://example.org/name, column &quot;P&quot; → ' +
        'column &quot;Name&quot; language en datatype http://example.org/dt inverse {ID}, ' +
        'ref http://example.org/other on &quot;A&quot; = &quot;B&quot;, ref http://example.org/third ' +
        '<span class="pg-kind">in template g/{ID}</span></li>',
    );
    expect(html).toContain('<h2 class="pg-r2rml-title">http://example.org/sql</h2>');
    expect(html).toContain(
      '<dt>logical table</dt><dd>sql query SELECT 1 (http://www.w3.org/ns/r2rml#SQL2008)</dd>',
    );
    expect(html).toContain('<dt>subject</dt><dd><code>column &quot;ID&quot;</code></dd>');
    expect(html).toContain('<h2>Lift</h2>');
    expect(html).toContain('<h3>Triples</h3>');
    expect(html).toContain(
      '<li><code>&lt;http://example.org/s&gt; &lt;http://example.org/p&gt; &quot;o&quot; .</code></li>',
    );
    expect(html).toContain('<h3>Skipped triple maps</h3>');
    expect(html).toContain('<li><code>http://example.org/sql</code>: sqlQuery is not lifted</li>');
  });

  it('prints a SQL query without a version and omits empty optional card sections', () => {
    const html = renderR2rmlPage({
      ok: true,
      fileName: 'plain.ttl',
      formatId: 'r2rml',
      otherChunks: 0,
      refusals: [],
      triplesMaps: [SQL_NO_VERSION],
    });
    expect(html).toContain('<dt>logical table</dt><dd>sql query SELECT 2</dd>');
    expect(html).not.toContain('<dt>class</dt>');
    expect(html).not.toContain('<dt>graphs</dt>');
    expect(html).not.toContain('<dt>predicate-object maps</dt>');
    expect(html).not.toContain('class="pg-r2rml-meta"');
    expect(html).not.toContain('<h2>Lift</h2>');
  });

  it('renders the lift states, the empty state and refused uploads', () => {
    const emptyLift = renderR2rmlPage(FULL_READING, { ok: true, triples: [], skipped: [] });
    expect(emptyLift).toContain('No triples were lifted.');
    expect(emptyLift).not.toContain('Skipped triple maps');

    const refusedLift = renderR2rmlPage(FULL_READING, {
      ok: false,
      reason: 'the reading did not decode',
    });
    expect(refusedLift).toContain('<p class="pg-warning">the reading did not decode</p>');

    const empty = renderR2rmlPage({
      ok: true,
      fileName: 'plain.ttl',
      formatId: 'r2rml',
      otherChunks: 2,
      refusals: [],
      triplesMaps: [],
    });
    expect(empty).toContain('No R2RML triple map was decoded.');
    expect(empty).not.toContain('<section class="pg-r2rml-card">');

    const refused = renderR2rmlPage({
      ok: false,
      fileName: 'bad.ttl',
      refusals: [{ reason: 'empty', detail: 'r2rml source has no <content>' }],
    });
    expect(refused).toContain('The file did not decode.');
    expect(refused).toContain(
      '<li class="pg-refusal">empty: r2rml source has no &lt;content&gt;</li>',
    );

    const partial = renderR2rmlPage({
      ...FULL_READING,
      refusals: [{ reason: 'decode-failed', detail: 'r2rml: a statement failed' }],
    });
    expect(partial).toContain('<section class="pg-r2rml-card">');
    expect(partial).toContain(
      '<li class="pg-refusal">decode-failed: r2rml: a statement failed</li>',
    );
  });

  it('escapes markup in every mapping field, the base, the lift and the file name', () => {
    const html = renderR2rmlPage(
      {
        ok: true,
        fileName: 'f<1>.ttl',
        formatId: 'r2rml',
        base: 'base<2>',
        otherChunks: 0,
        refusals: [{ reason: 'decode-failed', detail: 'd<3>' }],
        triplesMaps: [
          {
            id: 'id<4>',
            logicalTable: { kind: 'tableName', value: 'tab<5>' },
            subject: {
              kind: 'template',
              value: 'sub<6>',
              termType: 'IRI',
              language: 'en',
              datatype: 'dt<7>',
              inverseExpression: 'inv<8>',
            },
            classes: ['cls<9>'],
            graphs: [{ kind: 'constant-iri', value: 'gr<10>' }],
            predicateObjectMaps: [
              {
                predicates: [{ kind: 'column', value: 'pr<11>' }],
                objects: [
                  {
                    kind: 'column',
                    value: 'ob<12>',
                    language: 'en',
                    datatype: 'dt<13>',
                    inverseExpression: 'iv<14>',
                  },
                  { ref: 'rf<15>', joins: [{ child: 'ch<16>', parent: 'pa<17>' }] },
                ],
                graphs: [{ kind: 'template', value: 'gg<18>' }],
              },
            ],
          },
        ],
      },
      {
        ok: true,
        triples: ['t<19>'],
        skipped: [{ triplesMap: 'sm<20>', reason: 'rs<21>' }],
      },
    );
    for (let index = 1; index <= 21; index += 1) {
      expect(html).not.toContain(`<${String(index)}>`);
    }
    expect(html).toContain('f&lt;1&gt;.ttl');
    expect(html).toContain('<code>base&lt;2&gt;</code>');
    expect(html).toContain('id&lt;4&gt;');
    expect(html).toContain('tab&lt;5&gt;');
    expect(html).toContain(
      'sub&lt;6&gt; as IRI language en datatype dt&lt;7&gt; inverse inv&lt;8&gt;',
    );
    expect(html).toContain('cls&lt;9&gt;');
    expect(html).toContain('gr&lt;10&gt;');
    expect(html).toContain('pr&lt;11&gt;');
    expect(html).toContain('ob&lt;12&gt;');
    expect(html).toContain('rf&lt;15&gt; on ch&lt;16&gt; = pa&lt;17&gt;');
    expect(html).toContain('in template gg&lt;18&gt;');
    expect(html).toContain('t&lt;19&gt;');
    expect(html).toContain('<code>sm&lt;20&gt;</code>: rs&lt;21&gt;');

    const warning = renderR2rmlPage(FULL_READING, { ok: false, reason: 'bad<22>' });
    expect(warning).not.toContain('<22>');
    expect(warning).toContain('bad&lt;22&gt;');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: R2rmlReading = { ...FULL_READING, formatId: 'bad<x>' };
    expect(errorOf(() => renderR2rmlPage(unsafe))).toBe(
      'portal refused the r2rml view: root.children[0].props.value',
    );
  });
});
