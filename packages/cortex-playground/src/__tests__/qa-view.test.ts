import { describe, expect, it } from 'vitest';

import { askKnowledge, qaComponent, renderQaPage } from '../index.js';
import type { Passage, QaAnswer, QaOutcome } from '../index.js';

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
});
