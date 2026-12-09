/**
 * Cortex as a MemoryBench `Provider`.
 *
 * ## Where this file is placed, and why it imports upward
 *
 * MemoryBench resolves a provider by name from `src/providers/index.ts`, so this file lands at
 * `src/providers/cortex/index.ts` inside **their** tree and its imports are theirs:
 * `../../types/provider`, `../../types/unified`. That is also why it is not compiled in this repository:
 * the interfaces it must satisfy are not here, and a local copy would be a second definition of the one
 * thing under test. `.github/workflows/benchmark-memorybench.yml` clones their tree at a pinned SHA and
 * runs `tsc --noEmit` against it, which is the only check that means anything.
 *
 * ## What it does not do
 *
 * It stores nothing of its own and calls no model. The store is this repository's, behind
 * `tools/competitor-adapter/bridge.mjs` over `tools/competitor-sut/PROTOCOL.md`; the child answers
 * `manifest` / `reset` / `ingest` / `search`, and every one of those is a lexical or vector operation on
 * turns already in memory. `build: 'none'` in the bridge's manifest says so, and the workflow that runs
 * this file prices it accordingly: a smoke here costs ¥0.
 *
 * The answer and the judgement stay on their side. Supplying a `prompts.answerPrompt` would move this
 * repository's contract into the measured variable, and the only reading this adapter exists for is
 * *our store under their harness* -- one variable, theirs held fixed.
 *
 * ## The one mapping that is not mechanical
 *
 * Their `UnifiedSession` is `{ sessionId, messages: [{ role, content, timestamp? }] }`; the bridge takes
 * `{ id, at, turns: [{ role, content }] }`. `at` is milliseconds and the bridge has no use for a
 * half-known date, so an absent timestamp becomes epoch 0 -- which keeps the session **before** every
 * `asOf` rather than inventing a time that a temporal question would then rank against.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type {
  IndexingProgressCallback,
  IngestOptions,
  IngestResult,
  Provider,
  ProviderConfig,
  SearchOptions,
} from '../../types/provider';
import type { UnifiedSession } from '../../types/unified';

/** One request and its response, in the order the child answers them. */
type Exchange = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
};

const DEFAULTS = { limit: 10 } as const;

export class CortexProvider implements Provider {
  name = 'cortex';

  // The bridge is one process with one queue, so a higher number here would only queue inside this
  // process. Ingest is lower because a haystack is large and the child is single-threaded.
  concurrency = { default: 8, ingest: 4 };

  private child: ChildProcessWithoutNullStreams | null = null;
  private pending: Exchange[] = [];
  /** Whether the child's stdio currently holds this process's event loop open. */
  private held = true;

  async initialize(_config: ProviderConfig): Promise<void> {
    if (this.child !== null) return;
    const bridge =
      process.env.CORTEX_BRIDGE ??
      join(dirname(fileURLToPath(import.meta.url)), 'cortex_bridge.mjs');
    const child = spawn(process.execPath, [resolve(bridge)], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;

    createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY }).on(
      'line',
      (line) => {
        const waiting = this.pending.shift();
        if (waiting === undefined) return;
        try {
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(line) as Record<string, unknown>;
          } catch (error) {
            waiting.reject(new Error(`bridge answered a line that is not JSON: ${String(error)}`));
            return;
          }
          if (parsed.ok !== true) {
            waiting.reject(
              new Error(String(parsed.error ?? 'the bridge refused without a reason')),
            );
            return;
          }
          waiting.resolve(parsed);
        } finally {
          // Last answer out means nothing is waiting on the child, and a child with open pipes is a handle
          // that keeps this process alive. Released here rather than in `close()` because their `Provider`
          // interface has no close: the harness holds one provider for a whole run and exits when the run
          // ends, so the only code that can notice "the run is over" is this one.
          if (this.pending.length === 0) this.hold(false);
        }
      },
    );
    child.on('exit', (code) => {
      const waiting = this.pending;
      this.pending = [];
      this.child = null;
      this.held = false;
      for (const exchange of waiting) {
        exchange.reject(new Error(`the bridge exited with code ${String(code)} before answering`));
      }
    });

    const manifest = await this.send({ op: 'manifest' });
    const notes = typeof manifest.notes === 'string' ? manifest.notes : '';
    if (!notes.includes('retrieval only')) {
      throw new Error(
        `this bridge does not describe itself as retrieval-only (notes: ${JSON.stringify(notes)}). A store ` +
          'that answers would make the run a measurement of two systems sharing a judge.',
      );
    }
  }

  async ingest(sessions: UnifiedSession[], options: IngestOptions): Promise<IngestResult> {
    const payload = sessions.map((session) => {
      const turns = (session.messages ?? []).map((message) => ({
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: typeof message.content === 'string' ? message.content : '',
      }));
      if (turns.length === 0 || turns.some((turn) => turn.content === '')) {
        throw new Error(`session ${session.sessionId} has no content to ingest`);
      }
      // The date is on the **session** in every benchmark that has one: LoCoMo writes `metadata.date` and its
      // messages carry no `timestamp` at all, while LongMemEval puts the stamp on the message. Reading only
      // the message made every LoCoMo session claim epoch 0, the prompt then rendered `timestamp: 0`, and the
      // reader answered "since the memory timestamp is 0 ..." -- `temporal: 0/2` in the first reading.
      const sessionDate = session.metadata?.date;
      const stamp =
        typeof sessionDate === 'string'
          ? sessionDate
          : session.messages?.find((message) => message.timestamp !== undefined)?.timestamp;
      const parsed = stamp === undefined ? Number.NaN : Date.parse(stamp);
      return {
        id: session.sessionId,
        // An unknown date stays epoch 0: it keeps the session before every `asOf` rather than inventing a time
        // that a temporal question would then rank against. It is the last resort, not the first field read.
        at: Number.isNaN(parsed) ? 0 : parsed,
        turns,
      };
    });

    const report = await this.send({
      op: 'ingest',
      sessions: payload,
      containerTag: options.containerTag,
    });
    // `accepted`, not `sessions`. The latter is what the store holds now -- one per distinct id, never one
    // per call -- so comparing it with this batch's size agrees on the first call and is short on every call
    // after it. The harness ingests a session at a time across four callers, so that failure landed at the
    // second session of every question and read as slowness for two rounds.
    const accepted = typeof report.accepted === 'number' ? report.accepted : Number.NaN;
    if (accepted !== payload.length) {
      throw new Error(
        `the bridge accepted ${String(accepted)} of ${String(payload.length)} session(s)`,
      );
    }
    // The bridge names no per-document ids because it has no per-document store: one corpus per container.
    // The session ids are the documents it was given, in order.
    return { documentIds: payload.map((session) => session.id) };
  }

  async awaitIndexing(
    result: IngestResult,
    _containerTag: string,
    onProgress?: IndexingProgressCallback,
  ): Promise<void> {
    // Nothing indexes asynchronously on this side: the child built its corpus during `ingest`.
    onProgress?.({
      completedIds: result.documentIds,
      failedIds: [],
      total: result.documentIds.length,
    });
  }

  async search(query: string, options: SearchOptions): Promise<Array<Record<string, unknown>>> {
    const limit = options.limit ?? DEFAULTS.limit;
    const asOf = (options as { asOf?: unknown }).asOf;
    const answer = await this.send({
      op: 'search',
      query,
      limit,
      ...(options.threshold === undefined ? {} : { threshold: options.threshold }),
      // Forwarded when the caller supplies it, read through a widening cast because their `SearchOptions` has
      // no `asOf` today: this is dead in their pipeline and alive in this repository's protocol, and a caller
      // that does pass one gets the store's point-in-time filter instead of a silent full-history answer.
      ...(typeof asOf === 'number' ? { asOf } : {}),
    });
    const hits = Array.isArray(answer.hits) ? answer.hits : [];
    // `{ content, score }` is the shape their own local providers return (`filesystem`, `rag`), so the
    // default answer prompt renders this without a provider-specific prompt.
    return hits.map((hit) => {
      const record = hit as { text?: unknown; score?: unknown; at?: unknown };
      return {
        content: typeof record.text === 'string' ? record.text : '',
        ...(typeof record.score === 'number' ? { score: record.score } : {}),
        ...(typeof record.at === 'number' ? { at: record.at } : {}),
      };
    });
  }

  async clear(_containerTag: string): Promise<void> {
    await this.send({ op: 'reset' });
  }

  /**
   * Stop the bridge. Not part of their `Provider` interface, and it does not need to be: their harness holds one
   * provider for the length of a run and exits when the run ends, so nothing there ever asks a provider to close.
   *
   * This exists because a spawned child keeps the parent's event loop open, and that is not a theory: the driver
   * that first ran this adapter against the bridge printed every expected line and then sat there until it was
   * killed, because the child was still alive. A smoke that ends with `smoke passed` and never exits is a job
   * that reaches its timeout and reports the opposite of what the file printed.
   *
   * The bridge answers `shutdown` with `{ok: true, then: 'exit'}` and breaks its own loop, so the acknowledgement
   * is the last thing it writes and the child is gone by the time this resolves.
   */
  async close(): Promise<void> {
    if (this.child === null) return;
    // A failure here is not worth a throw: the exit handler already rejected anything in flight, and the only
    // thing left to do is let the handle go.
    await this.send({ op: 'shutdown' }).catch(() => undefined);
  }

  /**
   * Whether the child's stdio holds the event loop.
   *
   * A spawned child with `pipe` stdio is a live handle: the harness can finish every phase, write its report
   * and print its score, and the process will still be running because this child is still there. Measured:
   * a driver printed `{"docs":1,"hits":1}` and was still alive at forty seconds.
   *
   * `ref` before a write and `unref` after the last answer is what makes the process exit when the harness
   * has nothing left to ask, without ever releasing a request that is still in flight.
   */
  private hold(held: boolean): void {
    const child = this.child;
    if (child === null || this.held === held) return;
    this.held = held;
    const handles = [child, child.stdin, child.stdout, child.stderr] as unknown as Array<{
      ref?: () => void;
      unref?: () => void;
    }>;
    for (const handle of handles) {
      if (held) handle.ref?.();
      else handle.unref?.();
    }
  }

  private send(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    const child = this.child;
    if (child === null) throw new Error('provider is not initialized');
    return new Promise((resolvePromise, rejectPromise) => {
      this.hold(true);
      this.pending.push({ resolve: resolvePromise, reject: rejectPromise });
      child.stdin.write(`${JSON.stringify(request)}\n`);
    });
  }
}

export default CortexProvider;
