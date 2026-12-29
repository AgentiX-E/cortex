/**
 * The XTM topic map views: the closed summary tree, the escaped page with readable topics and
 * associations, and its refuse-to-print rule when a hand-built reading cannot pass the component
 * catalogue.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { renderXtmPage, xtmComponent, xtmOf } from '../index.js';
import type { XtmReading } from '../index.js';

const XSD = 'http://www.w3.org/2001/XMLSchema#';

function chunk(labels: Record<string, string>): NormalisedChunk {
  return { id: 'c', kind: 'symbol', span: { start: 0, end: 1 }, text: 'x', labels };
}

const R = (k: string, v: string) => ({ k, v });

type AcceptedReading = Extract<XtmReading, { ok: true }>;

function readingOf(chunks: readonly NormalisedChunk[], fileName = 'map.xtm'): AcceptedReading {
  const projection = xtmOf(chunks);
  return {
    ok: true,
    fileName,
    formatId: 'xtm',
    ...projection,
    refusals: [],
  };
}

const NAME_FULL = {
  value: 'Alpha',
  types: [R('topic', '#nt')],
  scope: [R('si', 'urn:ns')],
  variants: [
    {
      value: 'v',
      datatype: `${XSD}string`,
      scope: [R('sl', 'urn:vs')],
    },
  ],
};
const NAME_PLAIN = { value: 'Beta', types: [], scope: [], variants: [] };
const OCC_FULL = {
  value: 'occ',
  datatype: 'urn:od',
  types: [R('topic', '#ot')],
  scope: [R('topic', '#os')],
};
const OCC_PLAIN = {
  value: 'plain',
  datatype: `${XSD}string`,
  types: [R('si', 'urn:ot')],
  scope: [],
};

const FULL = readingOf([
  chunk({
    xtmElement: 'topicMap',
    xtmVersion: '2.1',
    xtmItemIdentities: JSON.stringify(['urn:tm']),
    xtmMergeMaps: JSON.stringify(['urn:mr']),
  }),
  chunk({
    xtmElement: 'topic',
    xtmIndex: '1',
    xtmId: 't',
    xtmItemIdentities: JSON.stringify(['urn:iid']),
    xtmSubjectIdentifiers: JSON.stringify(['urn:si']),
    xtmSubjectLocators: JSON.stringify(['urn:sl']),
    xtmTypes: JSON.stringify([R('topic', '#ty')]),
    xtmNames: JSON.stringify([NAME_FULL, NAME_PLAIN]),
    xtmOccurrences: JSON.stringify([OCC_FULL, OCC_PLAIN]),
  }),
  chunk({ xtmElement: 'topic', xtmIndex: '2' }),
  chunk({
    xtmElement: 'association',
    xtmIndex: '1',
    xtmTypes: JSON.stringify([R('topic', '#at'), R('sl', 'urn:atype')]),
    xtmScope: JSON.stringify([R('topic', '#as')]),
    xtmRoles: JSON.stringify([
      {
        types: [R('topic', '#rt'), R('si', 'urn:rsi')],
        player: R('sl', 'urn:p'),
      },
    ]),
  }),
  chunk({
    xtmElement: 'association',
    xtmIndex: '2',
    xtmTypes: JSON.stringify([R('topic', '#at2')]),
    xtmRoles: JSON.stringify([{ types: [R('topic', '#rt2')], player: R('si', 'urn:p2') }]),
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

describe('xtmComponent', () => {
  it('summarises the format, version, constructs and other chunks', () => {
    const tree = xtmComponent(FULL);
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'XTM topic map' },
      children: [
        { kind: 'metric', props: { label: 'format', value: 'xtm' } },
        { kind: 'metric', props: { label: 'version', value: '2.1' } },
        { kind: 'metric', props: { label: 'topics', value: '2' } },
        { kind: 'metric', props: { label: 'associations', value: '2' } },
        { kind: 'metric', props: { label: 'names', value: '2' } },
        { kind: 'metric', props: { label: 'occurrences', value: '2' } },
        { kind: 'metric', props: { label: 'roles', value: '2' } },
        { kind: 'metric', props: { label: 'other chunks', value: '0' } },
        { kind: 'badge', props: { text: '2.1', tone: 'product' } },
        { kind: 'badge', props: { text: '2 topics', tone: 'product' } },
        { kind: 'badge', props: { text: '2 associations', tone: 'product' } },
        { kind: 'badge', props: { text: 'no refusals', tone: 'product' } },
      ],
    });
  });

  it('flags an empty reading and refused or partially refused readings', () => {
    expect(xtmComponent(readingOf([], 'none.xtm')).children?.map((child) => child.props)).toEqual([
      { label: 'format', value: 'xtm' },
      { label: 'version', value: 'none' },
      { label: 'topics', value: '0' },
      { label: 'associations', value: '0' },
      { label: 'names', value: '0' },
      { label: 'occurrences', value: '0' },
      { label: 'roles', value: '0' },
      { label: 'other chunks', value: '0' },
      { text: 'no topics', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);

    const refused = xtmComponent({
      ok: false,
      fileName: 'bad.xtm',
      refusals: [{ reason: 'decode-failed', detail: 'xtm: topic has no identity' }],
    });
    expect(refused.children?.map((child) => child.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'refused: decode-failed', tone: 'gap' },
    ]);

    const partial = xtmComponent({
      ...FULL,
      otherChunks: 3,
      refusals: [{ reason: 'decode-failed', detail: 'xtm: bad' }],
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

describe('renderXtmPage', () => {
  it('prints the summary and one card per topic and association with readable fields', () => {
    const html = renderXtmPage(FULL);
    expect(html).toContain('<h1>XTM topic map</h1>');
    expect(html).toContain('<p class="pg-file">map.xtm</p>');
    expect(html).toContain('<h2>Topic map</h2>');
    expect(html).toContain('<dt>item identities</dt><dd><code>urn:tm</code></dd>');
    expect(html).toContain('<dt>merge maps</dt><dd><code>urn:mr</code></dd>');
    expect(html).toContain('<h2>Topics</h2>');
    expect(html).toContain('Topic 1 <span class="pg-kind">id t</span>');
    expect(html).toContain('<h3 class="pg-xtm-title">Topic 2</h3>');
    expect(html).toContain('<dt>item identities</dt><dd><code>urn:iid</code></dd>');
    expect(html).toContain('<dt>subject identifiers</dt><dd><code>urn:si</code></dd>');
    expect(html).toContain('<dt>subject locators</dt><dd><code>urn:sl</code></dd>');
    expect(html).toContain('<dt>types</dt><dd>&lt;#ty&gt;</dd>');
    expect(html).toContain(
      '<li>&quot;Alpha&quot; (type: &lt;#nt&gt;; scope: subject identifier &lt;urn:ns&gt;)',
    );
    expect(html).toContain(
      '<ul class="pg-xtm-variants"><li>&quot;v&quot; (http://www.w3.org/2001/XMLSchema#string) ' +
        '[subject locator &lt;urn:vs&gt;]</li></ul>',
    );
    expect(html).toContain('<li>&quot;Beta&quot;</li>');
    expect(html).toContain(
      '<li>&quot;occ&quot; (datatype: urn:od; type: &lt;#ot&gt;; scope: &lt;#os&gt;)</li>',
    );
    expect(html).toContain(
      '<li>&quot;plain&quot; (datatype: http://www.w3.org/2001/XMLSchema#string; ' +
        'type: subject identifier &lt;urn:ot&gt;)</li>',
    );
    expect(html).toContain('<h2>Associations</h2>');
    expect(html).toContain('<h3 class="pg-xtm-title">Association 1</h3>');
    expect(html).toContain('<dt>types</dt><dd>&lt;#at&gt;, subject locator &lt;urn:atype&gt;</dd>');
    expect(html).toContain('<dt>scope</dt><dd>&lt;#as&gt;</dd>');
    expect(html).toContain(
      '<li>&lt;#rt&gt;, subject identifier &lt;urn:rsi&gt; → subject locator &lt;urn:p&gt;</li>',
    );
    expect(html).toContain('<h3 class="pg-xtm-title">Association 2</h3>');
    expect(html).toContain('<li>&lt;#rt2&gt; → subject identifier &lt;urn:p2&gt;</li>');
    expect(html.match(/<dt>scope<\/dt>/g)).toHaveLength(1);
    expect(html).not.toContain('<script');
    expect(html).toContain('<figure class="pg-figure"><svg xmlns="http://www.w3.org/2000/svg"');
    expect(html).toContain(
      '<figcaption>Topic map: 2 of 2 topic(s) and 0 of 2 association(s) drawn. ' +
        '2 element(s) not drawn (caps: 24 topics, 24 associations). ' +
        '2 role(s) name a topic this drawing does not carry.</figcaption></figure>',
    );
  });

  it('shows empty states for a document without topics or associations', () => {
    const empty = renderXtmPage(readingOf([], 'none.xtm'));
    expect(empty).toContain('No topic was decoded.');
    expect(empty).toContain('No association was decoded.');
    expect(empty).not.toContain('<h2>Topic map</h2>');
    expect(empty).not.toContain('<h2>Topics</h2>');
    expect(empty).not.toContain('<h2>Associations</h2>');
    expect(empty).not.toContain('<figure');

    const docOnly = renderXtmPage(
      readingOf([
        chunk({
          xtmElement: 'topicMap',
          xtmVersion: '2.0',
          xtmItemIdentities: JSON.stringify(['urn:tm']),
        }),
      ]),
    );
    expect(docOnly).toContain('<h2>Topic map</h2>');
    expect(docOnly).toContain('<dt>item identities</dt><dd><code>urn:tm</code></dd>');
    expect(docOnly).not.toContain('<dt>merge maps</dt>');
    expect(docOnly).toContain('No topic was decoded.');
    expect(docOnly).toContain('No association was decoded.');
  });

  it('shows refused uploads and remaining refusals', () => {
    const refused = renderXtmPage({
      ok: false,
      fileName: 'bad.xtm',
      refusals: [{ reason: 'decode-failed', detail: 'xtm: topic has no identity' }],
    });
    expect(refused).toContain('The file did not decode.');
    expect(refused).toContain(
      '<li class="pg-refusal">decode-failed: xtm: topic has no identity</li>',
    );

    const partial = renderXtmPage({
      ...FULL,
      refusals: [{ reason: 'decode-failed', detail: 'xtm: bad' }],
    });
    expect(partial).toContain('<h2>Topics</h2>');
    expect(partial).toContain('<li class="pg-refusal">decode-failed: xtm: bad</li>');
  });

  it('escapes markup in every file, identity, type, name, variant, occurrence, role and refusal field', () => {
    const markup = [
      'file<1>.xtm',
      'urn:tm<2>',
      'urn:mr<3>',
      'id<4>',
      'urn:iid<5>',
      'urn:si<6>',
      'urn:sl<7>',
      '#ty<8>',
      'N<9>',
      '#nt<10>',
      'urn:ns<11>',
      'v<12>',
      'urn:dt<13>',
      'urn:vs<14>',
      'occ<15>',
      'urn:od<16>',
      '#ot<17>',
      '#os<18>',
      '#at<19>',
      '#as<20>',
      '#rt<21>',
      '#p<22>',
      'detail<23>',
    ];
    const html = renderXtmPage({
      ...readingOf(
        [
          chunk({
            xtmElement: 'topicMap',
            xtmVersion: '2.0',
            xtmItemIdentities: JSON.stringify([markup[1]!]),
            xtmMergeMaps: JSON.stringify([markup[2]!]),
          }),
          chunk({
            xtmElement: 'topic',
            xtmIndex: '1',
            xtmId: markup[3]!,
            xtmItemIdentities: JSON.stringify([markup[4]!]),
            xtmSubjectIdentifiers: JSON.stringify([markup[5]!]),
            xtmSubjectLocators: JSON.stringify([markup[6]!]),
            xtmTypes: JSON.stringify([R('topic', markup[7]!)]),
            xtmNames: JSON.stringify([
              {
                value: markup[8]!,
                types: [R('topic', markup[9]!)],
                scope: [R('si', markup[10]!)],
                variants: [
                  {
                    value: markup[11]!,
                    datatype: markup[12]!,
                    scope: [R('sl', markup[13]!)],
                  },
                ],
              },
            ]),
            xtmOccurrences: JSON.stringify([
              {
                value: markup[14]!,
                datatype: markup[15]!,
                types: [R('topic', markup[16]!)],
                scope: [R('topic', markup[17]!)],
              },
            ]),
          }),
          chunk({
            xtmElement: 'association',
            xtmIndex: '1',
            xtmTypes: JSON.stringify([R('topic', markup[18]!)]),
            xtmScope: JSON.stringify([R('topic', markup[19]!)]),
            xtmRoles: JSON.stringify([
              { types: [R('topic', markup[20]!)], player: R('topic', markup[21]!) },
            ]),
          }),
        ],
        markup[0]!,
      ),
      refusals: [{ reason: 'decode-failed', detail: markup[22]! }],
    });
    for (let index = 1; index <= 23; index += 1) {
      expect(html).not.toContain(`<${String(index)}>`);
    }
    expect(html).toContain('file&lt;1&gt;.xtm');
    expect(html).toContain('id id&lt;4&gt;');
    expect(html).toContain('&lt;#ty&lt;8&gt;&gt;');
    expect(html).toContain('&quot;N&lt;9&gt;&quot;');
    expect(html).toContain('&quot;v&lt;12&gt;&quot; (urn:dt&lt;13&gt;)');
    expect(html).toContain('detail&lt;23&gt;');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: XtmReading = { ...FULL, formatId: 'bad<x>' };
    expect(errorOf(() => renderXtmPage(unsafe))).toBe(
      'portal refused the xtm view: root.children[0].props.value',
    );
  });
});
