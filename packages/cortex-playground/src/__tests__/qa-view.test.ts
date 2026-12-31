import { describe, expect, it } from 'vitest';

import { askKnowledge, filterPassagesByVersion, qaComponent, renderQaPage } from '../index.js';
import type { ChunksReading, Passage, QaAnswer, QaOutcome } from '../index.js';

const PASSAGES: Passage[] = [
  { id: 'doc-1', text: 'a < b cache keeps vectors near the query' },
  { id: 'doc<2', text: 'vectors are rebuilt on start' },
];

describe('qaComponent', () => {
  it('summarises term, hit and citation counts with an answered badge and no text', () => {
    const answer = askKnowledge('cache vectors rebuild', PASSAGES);
    expect(qaComponent(answer)).toEqual({
      kind: 'panel',
      props: { title: 'Knowledge question' },
      children: [
        { kind: 'metric', props: { label: 'terms', value: '3' } },
        { kind: 'metric', props: { label: 'hits', value: '2' } },
        { kind: 'metric', props: { label: 'citations', value: '2' } },
        { kind: 'badge', props: { text: 'answered', tone: 'product' } },
      ],
    });
    expect(JSON.stringify(qaComponent(answer))).not.toContain('cache keeps');
  });

  it('names the outcome on the badge when no answer was found', () => {
    const answer = askKnowledge('missing term', [{ id: 'p', text: 'other words' }]);
    expect(qaComponent(answer)).toMatchObject({
      children: [
        { kind: 'metric', props: { label: 'terms', value: '2' } },
        { kind: 'metric', props: { label: 'hits', value: '0' } },
        { kind: 'metric', props: { label: 'citations', value: '0' } },
        { kind: 'badge', props: { text: 'no-match', tone: 'gap' } },
      ],
    });
  });
});

describe('renderQaPage', () => {
  it('renders the panel, escaped question, answer and ranked hits', () => {
    const answer = askKnowledge('cache vectors', PASSAGES);
    const html = renderQaPage(answer);
    expect(html).toContain('<h1>Knowledge question</h1>');
    expect(html).toContain('class="pg-panel"');
    expect(html).toContain('a &lt; b cache keeps vectors near the query');
    expect(html).toContain('<p class="pg-answer">');
    expect(html).toContain('<li class="pg-hit"><code>doc-1</code>');
    expect(html).toContain('<code>doc&lt;2</code>');
    expect(html).toContain('score 2');
    expect(html).toContain('<span class="pg-terms">cache, vectors</span>');
    expect(html).toContain('Content-Security-Policy');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('a < b cache');
  });

  it('escapes a question that carries markup and reports no match without a hits list', () => {
    const answer = askKnowledge('q <tag> & nothing', [{ id: 'p', text: 'unrelated' }]);
    const html = renderQaPage(answer);
    expect(html).toContain('q &lt;tag&gt; &amp; nothing');
    expect(html).toContain('No passage matched the question.');
    expect(html).not.toContain('class="pg-hits"');
    expect(html).not.toContain('<tag>');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const broken = {
      question: 'q',
      terms: [],
      outcome: 'bad<x>' as QaOutcome,
      answer: null,
      citations: [],
      hits: [],
    } as QaAnswer;
    expect(() => renderQaPage(broken)).toThrow(
      /portal refused the question view: root\.children\[3\]\.props\.text/,
    );
  });

  it('prints the citations and names an empty passage source', () => {
    const answered = renderQaPage(askKnowledge('cache vectors', PASSAGES));
    expect(answered).toContain(
      '<p class="pg-citations">Citations: <code>doc-1</code>, <code>doc&lt;2</code></p>',
    );
    const empty = askKnowledge('cache vectors', []);
    expect(empty.outcome).toBe('no-passages');
    expect(renderQaPage(empty)).toContain('No passage was offered for this question.');
  });

  it('draws the cited passage with the answer sentence marked and omits the panel without one', () => {
    const passages: Passage[] = [
      {
        id: 'doc-9',
        text: 'Intro sentence. The cache keeps vectors near the query. Tail <tag>.',
      },
    ];
    const answer = askKnowledge('cache vectors', passages);
    const html = renderQaPage(answer, undefined, passages);
    expect(html).toContain('<section class="pg-evidence">');
    expect(html).toContain('<p class="pg-evidence-id"><code>doc-9</code></p>');
    expect(html).toContain(
      'Intro sentence. <mark class="pg-evidence-mark">The cache keeps vectors near the query.</mark> Tail &lt;tag&gt;.',
    );
    expect(html.indexOf('class="pg-citations"')).toBeLessThan(html.indexOf('class="pg-evidence"'));
    expect(html.indexOf('class="pg-evidence"')).toBeLessThan(html.indexOf('class="pg-hits"'));

    // No passage list, no cited passage, no answer and a sentence absent from the passage each
    // leave the panel out instead of drawing it around a guess.
    expect(renderQaPage(answer)).not.toContain('class="pg-evidence"');
    const unmatched = renderQaPage(answer, undefined, [{ id: 'other', text: 'elsewhere' }]);
    expect(unmatched).not.toContain('class="pg-evidence"');
    const absent = renderQaPage(
      { ...answer, answer: 'a sentence that is not there' },
      undefined,
      passages,
    );
    expect(absent).not.toContain('class="pg-evidence"');
    const none = renderQaPage(askKnowledge('nothing here', []), undefined, passages);
    expect(none).not.toContain('class="pg-evidence"');
  });

  it('draws a decoded corpus above the question and refuses a corpus view the catalogue refuses', () => {
    const corpus: ChunksReading = {
      ok: true,
      fileName: 'guide.md',
      tenant: 'portal',
      formatId: 'markdown',
      formatVersion: '1.0.0',
      sourceHash: 'a'.repeat(64),
      anchors: 1,
      chunks: [
        {
          id: 'section-0',
          kind: 'block',
          start: 0,
          end: 20,
          text: 'The cache keeps hot entries.',
          labels: [{ key: 'heading', value: 'Cache' }],
          cells: [],
        },
      ],
      refusals: [],
    };
    const html = renderQaPage(askKnowledge('cache entries', PASSAGES), corpus);
    expect(html).toContain('<section class="pg-corpus">');
    expect(html).toContain('<h2>Chunks</h2>');
    expect(html).toContain('markdown');
    expect(html.indexOf('pg-corpus')).toBeLessThan(html.indexOf('pg-question'));

    const broken: ChunksReading = {
      ok: false,
      fileName: 'x.bin',
      refusals: Array.from({ length: 70 }, (_, index) => ({
        reason: 'unsupported',
        detail: `row ${String(index)}`,
      })),
    };
    expect(() => renderQaPage(askKnowledge('cache entries', PASSAGES), broken)).toThrow(
      /portal refused the corpus view: root\.children/,
    );
  });

  it('prints the version filter line and names a filter that kept nothing', () => {
    const passages: Passage[] = [
      { id: 'spec-v2', text: 'The cache keeps vectors near the query.', version: 'v2' },
      { id: 'spec-v1', text: 'The cache dropped vectors long ago.', version: 'v1' },
    ];
    const filtered = filterPassagesByVersion(passages, 'v2');
    const html = renderQaPage(
      askKnowledge('cache vectors', filtered.passages),
      undefined,
      filtered.passages,
      filtered.filter,
    );
    expect(html).toContain(
      '<p class="pg-version">Version filter: <code>v2</code> (1 of 2 passages kept)</p>',
    );
    expect(html.indexOf('class="pg-version"')).toBeLessThan(html.indexOf('class="pg-question"'));
    expect(html).toContain('<p class="pg-evidence-id"><code>spec-v2</code></p>');
    expect(html).not.toContain('spec-v1');

    const empty = filterPassagesByVersion(passages, 'v<m>');
    const noneHtml = renderQaPage(
      askKnowledge('cache vectors', empty.passages),
      undefined,
      empty.passages,
      empty.filter,
    );
    expect(noneHtml).toContain('Version filter: <code>v&lt;m&gt;</code> (0 of 2 passages kept)');
    expect(noneHtml).toContain('No passage carries version <code>v&lt;m&gt;</code>.');
    expect(noneHtml).not.toContain('No passage was offered for this question.');
  });
});
