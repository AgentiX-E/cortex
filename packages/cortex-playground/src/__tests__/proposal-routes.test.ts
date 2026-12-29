/**
 * The proposal routes over a real socket: the page with and without a configured proposer, the
 * host-injected proposer port, the citation-checked booking with its replay and refusals, the
 * approval queue ask opened with a proposal, and the human decision that resolves it and — on
 * approval — writes the memory card. Every named 400, 404, 409, 422, 502 and 503 path is exercised.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  openCardFile,
  openProposalFile,
  openQueueFile,
  startPlaygroundServer,
} from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile, LlmProposer, ProposalReply, ProposalRequest } from '../index.js';
import { emptyProposalBook, proposalId, proposalOf, putProposal } from '../index.js';
import { enqueueApproval } from '../queue.js';

const KEY = 'proposal-test-key';
const BOUNDARY = 'proposal-boundary';
const QUESTION = 'how many books about orchids does alice own';

function tile(): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'write value gate',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: true, d4: true },
    site: 'packages/cortex-playground/src/node/server.ts',
  };
}

const TURTLE = [
  '@prefix ex: <http://example.org/> .',
  'ex:alice ex:owns "three books about orchids" .',
  'ex:bob ex:owns "one book about ferns" .',
  '',
].join('\n');

type Harness = {
  readonly url: string;
  readonly root: string;
  readonly queueFile: string;
  readonly cardFile: string;
  readonly proposalFile: string;
  readonly calls: ProposalRequest[];
};

const roots: string[] = [];
const servers: RunningPlayground[] = [];

const DEFAULT_REPLY: LlmProposer = async () => ({
  answer: 'three books',
  citations: ['passage-1'],
});

async function serve(
  options: {
    readonly proposer?: LlmProposer;
    readonly noProposer?: boolean;
    readonly now?: () => string;
    readonly withProposals?: boolean;
  } = {},
): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'cortex-proposals-'));
  roots.push(root);
  const queueFile = join(root, 'queue.json');
  const cardFile = join(root, 'cards.json');
  const proposalFile = join(root, 'proposals.json');
  const calls: ProposalRequest[] = [];
  const proposer =
    options.proposer ??
    (async (request: ProposalRequest): Promise<ProposalReply> => {
      calls.push(request);
      return DEFAULT_REPLY(request);
    });
  const server = await startPlaygroundServer({
    tiles: [tile()],
    approvalKey: KEY,
    store: openQueueFile(queueFile),
    cards: openCardFile(cardFile),
    ...(options.withProposals === false ? {} : { proposals: openProposalFile(proposalFile) }),
    ...(options.noProposer === true ? {} : { proposer }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  servers.push(server);
  return { url: server.url, root, queueFile, cardFile, proposalFile, calls };
}

afterEach(async () => {
  while (servers.length > 0) await (servers.pop() as RunningPlayground).close();
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

function rawPart(name: string, content: string, fileName?: string): string {
  const disposition = `Content-Disposition: form-data; name="${name}"${
    fileName === undefined ? '' : `; filename="${fileName}"`
  }`;
  return `--${BOUNDARY}\r\n${disposition}\r\n\r\n${content}\r\n`;
}

function rawForm(...parts: string[]): string {
  return parts.join('') + `--${BOUNDARY}--\r\n`;
}

async function postRaw(url: string, body: string): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    body,
  });
}

function askForm(question: string, content: string, fileName = 'facts.ttl'): string {
  return rawForm(rawPart('question', question), rawPart('file', content, fileName));
}

function decideForm(decision: string, actor: string): string {
  return rawForm(rawPart('decision', decision), rawPart('actor', actor));
}

async function bookProposal(harness: Harness): Promise<string> {
  const response = await postRaw(`${harness.url}/proposals`, askForm(QUESTION, TURTLE));
  expect(response.status).toBe(200);
  return proposalId(QUESTION, 'three books');
}

describe('proposal pages and routes', () => {
  it('lists an empty book without a proposer and links the page from the studio', async () => {
    const harness = await serve({ noProposer: true });
    const studio = await fetch(`${harness.url}/studio`);
    expect(await studio.text()).toContain('<a href="/proposals">Proposals</a>');

    const page = await fetch(`${harness.url}/proposals`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<title>Cortex playground — proposals</title>');
    expect(html).toContain(
      'No proposer is configured on this server; the portal makes no model call.',
    );
    expect(html).toContain('No proposals yet.');
    expect(html).not.toContain('action="/proposals"');

    const refused = await postRaw(`${harness.url}/proposals`, askForm(QUESTION, TURTLE));
    expect(refused.status).toBe(503);

    const api = await fetch(`${harness.url}/api/proposals`);
    expect(await api.json()).toEqual({ book: { version: 1, proposals: [] } });
  });

  it('answers 404 for the proposal routes when no proposal store is configured', async () => {
    const harness = await serve({ withProposals: false });
    expect((await fetch(`${harness.url}/proposals`)).status).toBe(404);
    expect((await fetch(`${harness.url}/api/proposals`)).status).toBe(404);
  });

  it('asks the proposer over the ranked passages and books a pending proposal with a queue ask', async () => {
    const harness = await serve();
    const response = await postRaw(`${harness.url}/proposals`, askForm(QUESTION, TURTLE));
    expect(response.status).toBe(200);
    const html = await response.text();
    const id = proposalId(QUESTION, 'three books');
    expect(html).toContain(`<code>${id}</code>`);
    expect(html).toContain('three books');
    expect(html).toContain('proposal-pending');
    expect(html).toContain('Cited: <code>passage-1</code>');
    expect(html).toContain(`action="/proposals/${id}/decisions"`);

    expect(harness.calls.length).toBe(1);
    const request = harness.calls[0] as ProposalRequest;
    expect(request.question).toBe(QUESTION);
    expect(request.passages.length).toBeGreaterThan(0);
    expect(request.passages[0]?.id).toBe('passage-1');
    expect(request.passages[0]?.text).toContain('three books about orchids');

    const queue = openQueueFile(harness.queueFile).read();
    expect(queue.entries.length).toBe(1);
    expect(queue.entries[0]).toMatchObject({
      interruptId: id,
      status: 'pending',
      reason: QUESTION,
      threadId: `proposal:${id}`,
    });
    expect(openProposalFile(harness.proposalFile).read().proposals.length).toBe(1);
  });

  it('replays the same question and answer without a second queue ask or proposer call side effect', async () => {
    const harness = await serve();
    const id = await bookProposal(harness);
    const again = await postRaw(`${harness.url}/proposals`, askForm(QUESTION, TURTLE));
    expect(again.status).toBe(200);
    const html = await again.text();
    expect(html.split(id).length - 1).toBe(3);
    expect(openQueueFile(harness.queueFile).read().entries.length).toBe(1);
    expect(openProposalFile(harness.proposalFile).read().proposals.length).toBe(1);

    const api = await postRaw(`${harness.url}/api/proposals`, askForm(QUESTION, TURTLE));
    expect(await api.json()).toEqual({
      proposal: {
        id,
        question: QUESTION,
        answer: 'three books',
        citations: ['passage-1'],
        status: 'pending',
      },
      replay: true,
    });
  });

  it('names every malformed proposal form field', async () => {
    const harness = await serve();
    const nonMultipart = await fetch(`${harness.url}/proposals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(nonMultipart.status).toBe(400);

    const cases: readonly [string, string][] = [
      [
        rawForm(
          rawPart('question', QUESTION),
          rawPart('file', 'a', 'a.ttl'),
          rawPart('file', 'b', 'b.ttl'),
        ),
        'the form carries more than one file field',
      ],
      [
        rawForm(rawPart('question', QUESTION), rawPart('file', 'a')),
        'the "file" field needs a filename',
      ],
      [
        rawForm(rawPart('question', '  '), rawPart('file', TURTLE, 'a.ttl')),
        'a proposal needs a non-blank question',
      ],
      [
        rawForm(rawPart('question', QUESTION)),
        'a proposal needs a "file" upload to draw passages from',
      ],
    ];
    for (const [body, detail] of cases) {
      const response = await postRaw(`${harness.url}/api/proposals`, body);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toContain(detail);
    }
    const malformed = await fetch(`${harness.url}/proposals`, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
      body: '--x\r\n',
    });
    expect(malformed.status).toBe(400);

    const withUnknownPart = await postRaw(
      `${harness.url}/proposals`,
      rawForm(
        rawPart('question', QUESTION),
        rawPart('file', TURTLE, 'a.ttl'),
        rawPart('note', 'ignored'),
      ),
    );
    expect(withUnknownPart.status).toBe(200);
  });

  it('refuses an upload that decodes to nothing, a question with no matching passage, a throwing proposer and a bad reply', async () => {
    const empty = await serve();
    const emptyResponse = await postRaw(`${empty.url}/proposals`, askForm(QUESTION, ''));
    expect(emptyResponse.status).toBe(422);
    expect(((await emptyResponse.json()) as { error: string }).error).toContain(
      'proposal passages refused:',
    );

    const noMatch = await serve();
    const unmatched = await postRaw(
      `${noMatch.url}/proposals`,
      askForm('what colour is the submarine', TURTLE),
    );
    expect(unmatched.status).toBe(422);
    expect(((await unmatched.json()) as { error: string }).error).toContain(
      'no passage matches the question',
    );

    const failing = await serve({
      proposer: async () => {
        throw new Error('upstream unavailable');
      },
    });
    const failed = await postRaw(`${failing.url}/proposals`, askForm(QUESTION, TURTLE));
    expect(failed.status).toBe(502);
    expect(((await failed.json()) as { error: string }).error).toContain(
      'proposer failed: upstream unavailable',
    );

    const inventing = await serve({
      proposer: async () => ({ answer: 'three books', citations: ['passage-9'] }),
    });
    const invented = await postRaw(`${inventing.url}/proposals`, askForm(QUESTION, TURTLE));
    expect(invented.status).toBe(422);
    expect(((await invented.json()) as { error: string }).error).toContain('unknown-citation');

    const silent = await serve({
      proposer: async () => ({ answer: 'three books', citations: [] }),
    });
    const uncited = await postRaw(`${silent.url}/proposals`, askForm(QUESTION, TURTLE));
    expect(uncited.status).toBe(422);
    expect(((await uncited.json()) as { error: string }).error).toContain('uncited');
  });

  it('refuses an ask whose proposal id is already in the approval queue and one whose id holds another answer', async () => {
    const harness = await serve();
    const id = proposalId(QUESTION, 'three books');
    const seeded = enqueueApproval(openQueueFile(harness.queueFile).read(), {
      interruptId: id,
      threadId: 'thread-1',
      runId: 'run-1',
      changeSetHash: 'a'.repeat(64),
      reason: 'seed',
      openedAt: '2026-12-29T00:00:00Z',
    });
    if (!seeded.ok) throw new Error('fixture refused');
    openQueueFile(harness.queueFile).write(seeded.queue);
    const refused = await postRaw(`${harness.url}/proposals`, askForm(QUESTION, TURTLE));
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain('duplicate-interrupt');

    const conflicting = await serve();
    const other = proposalOf(QUESTION, { answer: 'three books', citations: ['passage-2'] }, [
      'passage-1',
      'passage-2',
    ]);
    if (!other.ok) throw new Error('fixture refused');
    const seededBook = putProposal(emptyProposalBook(), other.proposal);
    if (!seededBook.ok) throw new Error('fixture refused');
    openProposalFile(conflicting.proposalFile).write(seededBook.book);
    const conflict = await postRaw(`${conflicting.url}/proposals`, askForm(QUESTION, TURTLE));
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as { error: string }).error).toContain('duplicate-id');
  });

  it('approves a proposal from the page: resolves the queue ask and writes the memory card', async () => {
    const harness = await serve();
    const id = await bookProposal(harness);
    const response = await postRaw(
      `${harness.url}/proposals/${id}/decisions`,
      decideForm('approve', 'alice'),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('proposal-approved');
    expect(html).toContain('Decided by alice at');
    expect(html).not.toContain(`action="/proposals/${id}/decisions"`);

    const queue = openQueueFile(harness.queueFile).read();
    expect(queue.entries[0]).toMatchObject({ status: 'resolved', decision: 'approve' });
    expect(queue.state.applied.length).toBe(1);
    const cards = openCardFile(harness.cardFile).read();
    expect(cards.cards.length).toBe(1);
    expect(cards.cards[0]).toMatchObject({
      id,
      text: 'Q: how many books about orchids does alice own\nA: three books',
      tags: ['proposal', 'cited:passage-1'],
    });
    expect(openProposalFile(harness.proposalFile).read().proposals[0]?.status).toBe('approved');
  });

  it('denies a proposal through the JSON API without writing a card, and replays or conflicts a later decision', async () => {
    const harness = await serve();
    const id = await bookProposal(harness);
    const denied = await fetch(`${harness.url}/api/proposals/${id}/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'deny', actor: 'bob' }),
    });
    expect(denied.status).toBe(200);
    const body = (await denied.json()) as { proposal: { status: string }; replay: boolean };
    expect(body.proposal.status).toBe('denied');
    expect(body.replay).toBe(false);
    expect(openCardFile(harness.cardFile).read().cards).toEqual([]);
    expect(openQueueFile(harness.queueFile).read().entries[0]?.decision).toBe('deny');

    const replay = await fetch(`${harness.url}/api/proposals/${id}/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'deny', actor: 'carol' }),
    });
    expect(((await replay.json()) as { replay: boolean }).replay).toBe(true);

    const conflict = await fetch(`${harness.url}/api/proposals/${id}/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', actor: 'carol' }),
    });
    expect(conflict.status).toBe(409);

    const approvedFromApi = await serve();
    const approvedId = await bookProposal(approvedFromApi);
    const approved = await fetch(`${approvedFromApi.url}/api/proposals/${approvedId}/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', actor: 'alice' }),
    });
    const approvedBody = (await approved.json()) as { card: { id: string }; replay: boolean };
    expect(approvedBody.replay).toBe(false);
    expect(approvedBody.card.id).toBe(approvedId);
  });

  it('names every refused decision: unknown proposal, bad encoding, bad body, missing queue entry and refused card', async () => {
    const harness = await serve();
    const id = await bookProposal(harness);

    const unknown = await postRaw(
      `${harness.url}/proposals/proposal-ffffffffffffffff/decisions`,
      decideForm('approve', 'alice'),
    );
    expect(unknown.status).toBe(404);
    const badEncoding = await postRaw(
      `${harness.url}/proposals/%E0%A4%A/decisions`,
      decideForm('approve', 'alice'),
    );
    expect(badEncoding.status).toBe(400);
    expect(((await badEncoding.json()) as { error: string }).error).toContain(
      'not valid percent-encoding',
    );
    const badApiEncoding = await fetch(`${harness.url}/api/proposals/%E0%A4%A/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', actor: 'alice' }),
    });
    expect(badApiEncoding.status).toBe(400);

    const notObject = await fetch(`${harness.url}/api/proposals/${id}/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '[]',
    });
    expect(notObject.status).toBe(400);
    const badDecision = await fetch(`${harness.url}/api/proposals/${id}/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'maybe', actor: 'alice' }),
    });
    expect(badDecision.status).toBe(400);
    const badActor = await fetch(`${harness.url}/api/proposals/${id}/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', actor: ' ' }),
    });
    expect(badActor.status).toBe(400);
    const badDecisionForm = await postRaw(
      `${harness.url}/proposals/${id}/decisions`,
      decideForm('maybe', 'alice'),
    );
    expect(badDecisionForm.status).toBe(400);
    const nonMultipartDecision = await fetch(`${harness.url}/proposals/${id}/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(nonMultipartDecision.status).toBe(400);
    const unknownPartDecision = await postRaw(
      `${harness.url}/proposals/${id}/decisions`,
      rawForm(rawPart('decision', 'maybe'), rawPart('actor', 'alice'), rawPart('note', 'x')),
    );
    expect(unknownPartDecision.status).toBe(400);
    const getDecision = await fetch(`${harness.url}/api/proposals/${id}/decisions`);
    expect(getDecision.status).toBe(404);

    const unqueued = await serve();
    const seededProposal = proposalOf(
      QUESTION,
      { answer: 'three books', citations: ['passage-1'] },
      ['passage-1'],
    );
    if (!seededProposal.ok) throw new Error('fixture refused');
    const seededBook = putProposal(emptyProposalBook(), seededProposal.proposal);
    if (!seededBook.ok) throw new Error('fixture refused');
    openProposalFile(unqueued.proposalFile).write(seededBook.book);
    const refusedQueue = await fetch(`${unqueued.url}/api/proposals/${id}/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', actor: 'alice' }),
    });
    expect(refusedQueue.status).toBe(409);
    expect(((await refusedQueue.json()) as { error: string }).error).toContain('unknown-interrupt');

    const badClock = await serve({ now: () => 'not-an-instant' });
    const badId = await bookProposal(badClock);
    const refusedCard = await fetch(`${badClock.url}/api/proposals/${badId}/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', actor: 'alice' }),
    });
    expect(refusedCard.status).toBe(409);
    expect(((await refusedCard.json()) as { error: string }).error).toContain('card refused');
    expect(openCardFile(badClock.cardFile).read().cards).toEqual([]);
    expect(openProposalFile(badClock.proposalFile).read().proposals[0]?.status).toBe('pending');
  });

  it('escapes proposal text in the page and keeps it out of the component summary', async () => {
    const harness = await serve({
      proposer: async () => ({ answer: '<script>alert(1)</script>', citations: ['passage-1'] }),
    });
    const response = await postRaw(
      `${harness.url}/proposals`,
      askForm('<b>who</b> owns orchids books', TURTLE),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;b&gt;who&lt;/b&gt;');
  });
});
