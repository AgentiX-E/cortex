import { describe, expect, it } from 'vitest';

import { emptyCardReplica, forgetCard, putCard, renderCardsPage } from '../index.js';
import type { CardReplica } from '../index.js';
import { cardsComponent } from '../cards-view.js';

function replicaOf(): CardReplica {
  let replica = emptyCardReplica('browser');
  const first = putCard(
    replica,
    { id: 'note-1', text: 'a < b & "quoted"', tags: ['work', 'i<3'] },
    '2026-12-26T00:00:00Z',
  );
  if (!first.ok) throw new Error('fixture write failed');
  replica = first.replica;
  const second = putCard(replica, { id: 'note-2', text: 'keep', tags: [] }, '2026-12-26T00:01:00Z');
  if (!second.ok) throw new Error('fixture write failed');
  replica = second.replica;
  const forgotten = forgetCard(replica, 'note-2', '2026-12-26T00:02:00Z');
  if (!forgotten.ok) throw new Error('fixture forget failed');
  return forgotten.replica;
}

describe('cardsComponent', () => {
  it('summarises replicas, cards, active and forgotten counts without card text', () => {
    const tree = cardsComponent(replicaOf());
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'Memory cards' },
      children: [
        { kind: 'metric', props: { label: 'replica', value: 'browser' } },
        { kind: 'metric', props: { label: 'cards', value: '2' } },
        { kind: 'metric', props: { label: 'active', value: '1' } },
        { kind: 'metric', props: { label: 'forgotten', value: '1' } },
      ],
    });
    expect(JSON.stringify(tree)).not.toContain('quoted');
  });
});

describe('renderCardsPage', () => {
  it('renders the summary panel and escapes card text and tags', () => {
    const html = renderCardsPage(replicaOf());
    expect(html).toContain('<h1>Memory cards</h1>');
    expect(html).toContain('class="pg-panel"');
    expect(html).toContain('a &lt; b &amp; &quot;quoted&quot;');
    expect(html).toContain('#work');
    expect(html).toContain('#i&lt;3');
    expect(html).toContain(
      '<li class="pg-card pg-card-forgotten"><code>note-2</code> <span>forgotten</span></li>',
    );
    expect(html.indexOf('note-1')).toBeLessThan(html.indexOf('note-2'));
    expect(html).not.toContain('<script');
    expect(html).not.toContain('a < b');
  });

  it('renders a card without tags and an empty replica message', () => {
    let replica = emptyCardReplica('solo');
    expect(renderCardsPage(replica)).toContain('No memory cards yet.');
    const written = putCard(
      replica,
      { id: 'only', text: 'plain', tags: [] },
      '2026-12-26T00:00:00Z',
    );
    if (!written.ok) throw new Error('fixture write failed');
    replica = written.replica;
    const html = renderCardsPage(replica);
    expect(html).toContain('<span class="pg-card-text">plain</span></li>');
    expect(html).not.toContain('pg-tags');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const broken = { version: 1, replica: 'bad<x>', cards: [] } as CardReplica;
    expect(() => renderCardsPage(broken)).toThrow(
      /portal refused the card summary: root\.children\[0\]\.props\.value/,
    );
  });
});
