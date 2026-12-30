import { describe, expect, it } from 'vitest';

import {
  emptyCardReplica,
  forgetCard,
  mergeCardReplicas,
  putCard,
  renderCardMergePage,
  renderCardsPage,
} from '../index.js';
import type { CardReplica } from '../index.js';
import { cardMergeComponent, cardsComponent } from '../cards-view.js';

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
    expect(html).toContain('<span class="pg-card-text">plain</span> <form class="pg-card-forget"');
    expect(html).not.toContain('pg-tags');
  });

  it('carries the write, forget and merge-preview forms without a script', () => {
    const html = renderCardsPage(replicaOf());
    expect(html).toContain('<form method="post" action="/cards" enctype="multipart/form-data">');
    expect(html).toContain('<input type="hidden" name="action" value="write">');
    expect(html).toContain('<input type="hidden" name="action" value="forget">');
    expect(html).toContain('<input type="hidden" name="id" value="note-1">');
    expect(html).not.toContain('<input type="hidden" name="id" value="note-2">');
    expect(html).toContain(
      '<form method="post" action="/cards/merge" enctype="multipart/form-data">',
    );
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<a href="/proposals">Proposals</a>');
    expect(html).not.toContain('<script');
  });

  it('prints the outcome notice of a write and of a first and repeated forget', () => {
    const replica = replicaOf();
    const saved = renderCardsPage(replica, {
      kind: 'notice',
      action: 'write',
      id: 'note-<1>',
      replay: false,
    });
    expect(saved).toContain('<p class="pg-notice">Saved card &quot;note-&lt;1&gt;&quot;.</p>');
    const forgot = renderCardsPage(replica, {
      kind: 'notice',
      action: 'forget',
      id: 'note-2',
      replay: false,
    });
    expect(forgot).toContain('<p class="pg-notice">Forgot card &quot;note-2&quot;.</p>');
    const replayed = renderCardsPage(replica, {
      kind: 'notice',
      action: 'forget',
      id: 'note-2',
      replay: true,
    });
    expect(replayed).toContain(
      '<p class="pg-notice">Card &quot;note-2&quot; was already forgotten.</p>',
    );
  });

  it('prints the named problems of a refused action', () => {
    const html = renderCardsPage(replicaOf(), {
      kind: 'problems',
      problems: [{ kind: 'bad-field', detail: 'text <must> be non-blank' }],
    });
    expect(html).toContain(
      '<section class="pg-panel pg-problems"><h2>Refused</h2><ul class="pg-refusals">' +
        '<li class="pg-refusal">bad-field: text &lt;must&gt; be non-blank</li></ul></section>',
    );
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const broken = { version: 1, replica: 'bad<x>', cards: [] } as CardReplica;
    expect(() => renderCardsPage(broken)).toThrow(
      /portal refused the card summary: root\.children\[0\]\.props\.value/,
    );
  });
});

function mergedPair(): ReturnType<typeof mergeCardReplicas> {
  let server = emptyCardReplica('portal');
  const first = putCard(
    server,
    { id: 'shared', text: 'server <edit>', tags: [] },
    '2026-12-26T01:00:00Z',
  );
  if (!first.ok) throw new Error('fixture write failed');
  server = first.replica;
  const second = putCard(
    server,
    { id: 'only-server', text: 'kept', tags: [] },
    '2026-12-26T01:01:00Z',
  );
  if (!second.ok) throw new Error('fixture write failed');
  server = second.replica;

  let browser = emptyCardReplica('browser');
  const third = putCard(
    browser,
    { id: 'shared', text: 'browser edit', tags: ['on-device'] },
    '2026-12-26T02:00:00Z',
  );
  if (!third.ok) throw new Error('fixture write failed');
  browser = third.replica;
  const fourth = putCard(
    browser,
    { id: 'only-browser', text: 'from device', tags: [] },
    '2026-12-26T02:01:00Z',
  );
  if (!fourth.ok) throw new Error('fixture write failed');
  browser = fourth.replica;
  const gone = forgetCard(browser, 'only-browser', '2026-12-26T02:02:00Z');
  if (!gone.ok) throw new Error('fixture forget failed');
  browser = gone.replica;
  const edited = putCard(
    browser,
    { id: 'shared', text: 'browser edit', tags: ['on-device'] },
    '2026-12-26T02:03:00Z',
  );
  if (!edited.ok) throw new Error('fixture write failed');
  browser = edited.replica;
  return mergeCardReplicas(server, browser);
}

describe('cardMergeComponent', () => {
  it('reports the four merge counts without card text', () => {
    const tree = cardMergeComponent(mergedPair().report);
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'Merge report' },
      children: [
        { kind: 'metric', props: { label: 'applied to local', value: '2' } },
        { kind: 'metric', props: { label: 'applied to remote', value: '1' } },
        { kind: 'metric', props: { label: 'in sync', value: '0' } },
        { kind: 'metric', props: { label: 'conflicts', value: '1' } },
      ],
    });
    expect(JSON.stringify(tree)).not.toContain('server');
  });
});

describe('renderCardMergePage', () => {
  it('renders the report panel, the id lists, the conflict sides and the merged cards', () => {
    const merge = mergedPair();
    const html = renderCardMergePage(merge, 'browser<replica>.json');
    expect(html).toContain('<h1>Merge preview</h1>');
    expect(html).toContain('<p class="pg-file">browser&lt;replica&gt;.json</p>');
    expect(html).toContain('class="pg-panel"');
    expect(html).toContain(
      '<h2>Applied to local</h2><ul class="pg-merge-ids"><li><code>only-browser</code></li>' +
        '<li><code>shared</code></li></ul>',
    );
    expect(html).toContain(
      '<h2>Applied to remote</h2><ul class="pg-merge-ids"><li><code>only-server</code></li></ul>',
    );
    expect(html).toContain('<h2>Conflicts</h2><ul class="pg-conflicts"><li class="pg-conflict">');
    expect(html).toContain('<span class="pg-conflict-resolution">newer-stamp</span>');
    expect(html).toContain('<span class="pg-conflict-winner">winner 4@browser</span>');
    expect(html).toContain('<span class="pg-conflict-local">local: server &lt;edit&gt;</span>');
    expect(html).toContain('<span class="pg-conflict-remote">remote: browser edit</span>');
    expect(html).toContain('<h2>Merged cards</h2><ul class="pg-cards">');
    expect(html).not.toContain('class="pg-card-forget"');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('server <edit>');
  });

  it('renders empty id lists, no conflict and an empty merged replica', () => {
    const merge = mergeCardReplicas(emptyCardReplica('portal'), emptyCardReplica('browser'));
    const html = renderCardMergePage(merge, 'empty.json');
    expect(html).toContain('<h2>In sync</h2><p class="pg-empty">None.</p>');
    expect(html).toContain('<h2>Conflicts</h2><p class="pg-empty">No concurrent conflict.</p>');
    expect(html).toContain('<p class="pg-empty">The merged replica has no cards.</p>');
    expect(html).not.toContain('class="pg-conflicts"');
  });

  it('prints a forgotten winner as forgotten and refuses a bad report', () => {
    let server = emptyCardReplica('portal');
    const written = putCard(server, { id: 'gone', text: 'text', tags: [] }, '2026-12-26T01:00:00Z');
    if (!written.ok) throw new Error('fixture write failed');
    server = written.replica;
    let browser = emptyCardReplica('browser');
    const made = putCard(browser, { id: 'gone', text: 'text', tags: [] }, '2026-12-26T01:00:00Z');
    if (!made.ok) throw new Error('fixture write failed');
    const gone = forgetCard(made.replica, 'gone', '2026-12-26T02:00:00Z');
    if (!gone.ok) throw new Error('fixture forget failed');
    browser = gone.replica;
    const merge = mergeCardReplicas(server, browser);
    expect(merge.report.conflicts[0]?.resolution).toBe('delete-wins');
    const html = renderCardMergePage(merge, 'browser.json');
    expect(html).toContain('<span class="pg-conflict-resolution">delete-wins</span>');
    expect(html).toContain('<span class="pg-conflict-local">local: text</span>');
    expect(html).toContain('<span class="pg-conflict-remote">remote: forgotten</span>');
    const broken = {
      ...merge,
      report: { ...merge.report, appliedToLocal: { length: 'bad<x>' } },
    } as unknown as typeof merge;
    expect(() => renderCardMergePage(broken, 'x.json')).toThrow(
      'portal refused the merge report: root.children[0].props.value',
    );
  });
});
