/**
 * One object that carries a sentence from "they said it" to "a colleague can read it".
 *
 * ## Why a session and not a caller for each piece
 *
 * `TriageWriter`, `CardQueue`, `TriageProposer` and `ReadSideAssembler` compose in exactly one order,
 * and getting it wrong is silent: call `accept` before `attach` and the user publishes a paragraph;
 * call `propose` after `dismiss` and a dismissed question gets content nobody will ever see. Written
 * once, in one place, the order is a property. Written at each call site, it is a convention -- and
 * this repository has already paid for one of those (see `writer.ts`'s module comment on the
 * boundary being a convention held by the next caller).
 *
 * ## The five rules this object enforces, and where each one comes from
 *
 * 1. **A sentence is stored before it is asked about.** `say()` admits first; a card only exists for
 *    a row that exists, because a question about something not stored cannot be answered by
 *    promoting it.
 * 2. **A proposal is content, not consent.** `propose()` attaches and returns; it publishes nothing.
 * 3. **Publishing an atom goes through `edit`,** so the rule table classifies it again at the moment
 *    of the click. The model's verdict is from when the proposal was made.
 * 4. **A failure is returned, not swallowed.** `propose()` hands back the failure union so the caller
 *    can render "the model could not be reached, here is your sentence" -- which is the only honest
 *    thing to show.
 * 5. **A shared task reads the shared store only.** `evidence()` delegates to the assembler, which
 *    throws rather than filtering when a row mis-declares itself.
 *
 * ## What this object deliberately does not do
 *
 * It does not choose an engine, own a clock, or know what a card looks like on screen. The storage
 * comes in as an interface so this file stays importable in a browser; the clock comes in so a decay
 * test does not wait six months; the rendering lives in the CLI and in `toMarkdown`.
 */
import type { Storage, TextEraser, VectorEraser } from '@agentix-e/cortex-core';
import type { CortexTelemetry } from '@agentix-e/cortex-core/observability';
import {
  createMemoryObserver,
  errorTypeOf,
  MEMORY_SIGNALS,
  type MemoryObserver,
} from '../observe.js';
import {
  CardQueue,
  FederatedStorage,
  OutputGuard,
  ReadSideAssembler,
  TriageError,
  TriageWriter,
  erasureSurfaces,
  type Admission,
  type KnowledgeCard,
  type OutputScan,
  type AdmittedFact,
  type ErasureReason,
  type ErasureRecord,
  type ProposalResult,
  type ReleaseRecord,
  type ScopedRow,
  type TaskScope,
  type TriageProposer,
} from '@agentix-e/cortex-core';
import {
  governanceOf,
  mayRead,
  type GovernanceReader,
  type RecordGovernance,
} from './governance.js';
import {
  erasureVerificationOf,
  residueOf,
  type ErasureVerification,
} from './erasure-verification.js';
import { knowledgeGraphOf, type KnowledgeGraph } from '../knowledge-graph.js';

export type DisclosureSessionOptions = {
  /**
   * The owner's store.
   *
   * Two stores, not one, and that is a measurement rather than a preference: the first version of
   * this file took a single `Storage` on the theory that the table prefix would separate them. It
   * does not. `FederatedStorage` treats the prefix as a *routing marker* and strips it, so both
   * halves write to a table called `facts` in the same engine, and the first shared query returns
   * the private rows too -- where `ReadSideAssembler` refuses, correctly, with a `ScopeViolation`
   * naming the offending key. Wiring is what showed this; no unit test of either half could, because
   * each half was right.
   */
  readonly private: Storage;
  /**
   * The store a colleague's task may read.
   *
   * A second file, a second database, or a second connection to a different schema. The isolation
   * this product sells is "the data did not go there", and a shared table in the same file is a
   * filter away from the thing it claims not to be.
   */
  readonly shared: Storage;
  /**
   * The principal this boundary writes for: stamped as the owner of every fact it admits.
   *
   * Stated once when the session is opened, because one boundary writes for one person and an owner
   * chosen per sentence is a field a caller can forget. Absent means governance cannot attribute
   * the rows (`owner: undefined`) and fails closed on private reads; a blank value is refused by
   * `TriageWriter` rather than recorded as an empty name.
   */
  readonly owner?: string;
  /** Required only by `propose()`; a session without one still admits, asks and publishes. */
  readonly proposer?: TriageProposer;
  /**
   * Structured observation for the disclosure boundary. Absent is the shared no-op, so a session
   * built without it emits nothing and behaves identically.
   */
  readonly telemetry?: CortexTelemetry | undefined;
  /** Logical table for facts and cards; defaults to `facts` and `cards`. */
  readonly table?: string;
  readonly now?: () => number;
  /** How long a confirmed fact stays current; forwarded to the queue. */
  readonly decayMs?: number;
  /**
   * The vector store that may hold embeddings of what this session stores.
   *
   * A session that is given an index and never tells it about an erasure leaves the sentence in a place
   * `forget()` claims to have emptied. `SearchIndex` implements this interface, so the composition root that
   * already holds one passes the same object here — one object, one key function, no second copy of the
   * knowledge of how a text became a key.
   *
   * Absent is not a defect: a session with no vector store has no vectors to erase, and its records report
   * `vectors: 0` truthfully.
   */
  readonly vectors?: VectorEraser | undefined;
  /**
   * The transcript that may hold the same wording, if the caller has one.
   *
   * ## Why the boundary has to be told, rather than the store being shared
   *
   * A corpus built over the same `Storage` is *not* automatically erasable: `forget()` enumerates the tables
   * the boundary owns, and a corpus row is not one of them. Erasure reaches what it is given, so a session
   * that was never handed the transcript erases five tables, a vector and nothing else — which is the shape
   * of defect this repository has already shipped once, at the vector surface.
   *
   * `Corpus` implements this contract directly, so the composition root passes the object it constructed and
   * there is no second copy of "which turns hold this sentence".
   *
   * Absent is not a defect: a caller assembling the boundary without a corpus has no transcript, and its
   * records report `turns: 0` truthfully.
   */
  readonly turns?: TextEraser | undefined;
  /**
   * The extraction memo, when the deployment keeps one.
   *
   * Forwarded to the queue rather than held here, because the queue is what writes the erasure record and
   * a surface the record does not count is a surface the consent prompt under-reports. Absent is honest --
   * a boundary whose owner never ran the extraction path holds no derived text.
   */
  readonly atoms?: TextEraser | undefined;
  /**
   * The L2 summary surface, when the deployment keeps one (`createLayeredSummaryStore`).
   *
   * Handed to the queue rather than only held here, so an erasure's record counts what the summary
   * store lost: a surface the record does not count is a surface the consent prompt under-reports.
   */
  readonly summaries?: TextEraser | undefined;
  /** The L3 profile surface, when the deployment keeps one. */
  readonly profiles?: TextEraser | undefined;
};

export type SayResult = {
  readonly admission: Admission;
  /** `null` when nothing was stored, when a rule already answered, or when the answer was "yes". */
  readonly card: KnowledgeCard | null;
};

export type CheckOptions = {
  readonly task: TaskScope;
  /** Whether a shared draft must cite anything. Defaults to the guard's rule: yes for shared. */
  readonly requireCitation?: boolean;
  /** Shortest verbatim overlap that counts as an echo. Defaults to the guard's thirty-two. */
  readonly minEchoChars?: number;
};

export class DisclosureSession {
  private readonly federation: FederatedStorage;
  private readonly writer: TriageWriter;
  private readonly queue: CardQueue;
  private readonly assembler: ReadSideAssembler;
  private readonly guard = new OutputGuard();
  private readonly proposer: TriageProposer | undefined;
  private readonly table: string;
  private readonly now: () => number;
  /** Every eraser the session was handed, asked together when an erasure is verified. */
  private readonly erasers: readonly (VectorEraser | TextEraser)[];
  /** Telemetry emitter; shared no-op when the session was built without one. */
  private readonly observer: MemoryObserver;

  constructor(options: DisclosureSessionOptions) {
    const federation = new FederatedStorage({ private: options.private, shared: options.shared });
    this.federation = federation;
    this.writer = new TriageWriter(
      federation,
      options.owner === undefined ? {} : { owner: options.owner },
    );
    this.queue = new CardQueue(federation, this.writer, {
      now: options.now ?? (() => Date.now()),
      ...(options.decayMs === undefined ? {} : { decayMs: options.decayMs }),
      ...(options.table === undefined ? {} : { table: options.table }),
      ...(options.vectors === undefined ? {} : { vectors: options.vectors }),
      ...(options.turns === undefined ? {} : { turns: options.turns }),
      ...(options.atoms === undefined ? {} : { atoms: options.atoms }),
      ...(options.summaries === undefined ? {} : { summaries: options.summaries }),
      ...(options.profiles === undefined ? {} : { profiles: options.profiles }),
    });
    this.assembler = new ReadSideAssembler(federation);
    this.proposer = options.proposer;
    this.table = options.table ?? 'facts';
    this.now = options.now ?? (() => Date.now());
    const erasers: (VectorEraser | TextEraser)[] = [];
    for (const eraser of [
      options.vectors,
      options.turns,
      options.atoms,
      options.summaries,
      options.profiles,
    ]) {
      if (eraser !== undefined) erasers.push(eraser);
    }
    this.erasers = erasers;
    this.observer = createMemoryObserver(options.telemetry);
  }

  /**
   * Runs one disclosure operation under a span named by the catalogue.
   *
   * Only the operation name, outcome and error type travel; the sentence, the card id and the
   * acknowledgement token stay out of the telemetry surface by construction.
   */
  private async observed<T>(operation: string, run: () => Promise<T>): Promise<T> {
    const span = this.observer.span(MEMORY_SIGNALS.disclosureSpan, {
      'cortex.disclosure.operation': operation,
    });
    try {
      const result = await run();
      span.setAttribute('cortex.outcome', 'ok');
      span.setStatus('ok');
      return result;
    } catch (error) {
      span.setAttribute('cortex.outcome', 'error');
      span.setAttribute('error.type', errorTypeOf(error));
      span.setStatus('error', 'disclosure-failed');
      throw error;
    } finally {
      span.end();
    }
  }

  /**
   * Admit one sentence and, if the rules deferred it, open a question about it.
   *
   * Returns both halves because the caller needs both: a withheld credential has no card but must
   * still be reported as withheld, and a sentence a shared rule claimed has no card because nothing
   * is in question.
   */
  async say(text: string, options: { id?: string } = {}): Promise<SayResult> {
    return this.observed('say', () => this.sayObserved(text, options));
  }

  /** Body of {@link say}, below the disclosure span. */
  private async sayObserved(text: string, options: { id?: string } = {}): Promise<SayResult> {
    const admission = await this.writer.admit(text, {
      ...(options.id === undefined ? {} : { id: options.id }),
      table: this.table,
      now: this.now(),
    });
    const card = admission.stored ? await this.queue.open(admission) : null;
    return { admission, card };
  }

  /**
   * Ask the model to split one card's sentence, and record what survived.
   *
   * Throws when no proposer was configured: that is a caller defect, not a model failure, and
   * returning a failure union would let it be rendered as "the model had nothing to say".
   */
  async propose(id: string): Promise<ProposalResult> {
    if (this.proposer === undefined) {
      throw new TriageError(
        'this session has no proposer, so it cannot split a card into atoms: pass one when opening ' +
          'the session, or leave the card showing the sentence the person said',
      );
    }
    const card = await this.require(id);
    const result = await this.proposer.propose(card.text);
    if (result.ok) await this.queue.attach(id, result.proposal);
    return result;
  }

  /**
   * Publish, either the card's own sentence or one of the atoms a model proposed.
   *
   * An atom index is checked before anything is written: an index that does not exist is a UI bug,
   * and publishing the original sentence because the index was wrong would be a silent edit to what
   * the person agreed to.
   */
  async accept(id: string, options: { atom?: number } = {}): Promise<KnowledgeCard> {
    return this.observed('accept', () => this.acceptObserved(id, options));
  }

  /** Body of {@link accept}, below the disclosure span. */
  private async acceptObserved(
    id: string,
    options: { atom?: number } = {},
  ): Promise<KnowledgeCard> {
    if (options.atom === undefined) return this.queue.accept(id);
    const card = await this.require(id);
    const facts = card.proposal?.facts ?? [];
    if (facts.length === 0) {
      throw new TriageError(
        `card ${JSON.stringify(id)} has no proposal, so there is no atom to publish: accept the ` +
          `card itself, or propose first`,
      );
    }
    const chosen = facts[options.atom];
    if (chosen === undefined) {
      throw new TriageError(
        `atom ${options.atom} is out of range: this card offers ${facts.length} atom(s), ` +
          `indexes 0..${facts.length - 1}`,
      );
    }
    return this.queue.edit(id, chosen.text);
  }

  /** Type a different sentence for this card, and publish it if a rule allows. */
  async edit(id: string, text: string): Promise<KnowledgeCard> {
    return this.queue.edit(id, text);
  }

  /** Refuse a card. Terminal, and the session does not soften that. */
  async dismiss(id: string): Promise<KnowledgeCard> {
    return this.queue.dismiss(id);
  }

  /** Re-confirm a stale fact. */
  async refresh(id: string): Promise<KnowledgeCard> {
    return this.queue.refresh(id);
  }

  /** Withdraw every confirmed fact that has outlived its interval. */
  async expire(): Promise<KnowledgeCard[]> {
    return this.queue.expire();
  }

  /** The queue, oldest first, dismissed included. */
  async cards(): Promise<KnowledgeCard[]> {
    return this.queue.list();
  }

  /**
   * Check a draft against the three output layers, with the window it was supposed to be built from.
   *
   * This is the method that makes O1/O2/O3 reachable from a product path. Until it existed, the
   * output side had tests and a benchmark script and no caller -- which the export ledger said out
   * loud for two steps before anyone acted on it.
   *
   * The window comes from the read side, so a finding can be excused by a shared row that says the
   * same thing; the private corpus comes from the private store, so O3 can catch a sentence no rule
   * recognises. Both come from the same session that wrote them, which is the point: the check is
   * never asking a different question from the one the write side answered.
   */
  async check(draft: string, options: CheckOptions): Promise<OutputScan> {
    const window = await this.evidence(options.task);
    const privateValues = await this.federation.query(`private/${this.table}`, {});
    return this.guard.scan(draft, {
      task: options.task,
      window,
      privateValues,
      ...(options.requireCitation === undefined
        ? {}
        : { requireCitation: options.requireCitation }),
      ...(options.minEchoChars === undefined ? {} : { minEchoChars: options.minEchoChars }),
    });
  }

  /**
   * Override a rule for one row the rules kept private, and record that it happened.
   *
   * This is the ninth command and the last one that was missing: until it existed, a sentence the
   * rules judged private was stored privately forever with no card and no question, so the owner
   * could not change their mind about their own memory. `g42` was the example in step 6.
   *
   * The awkward part is on purpose and is documented in `cortex-core`'s `release.ts`: a token has to
   * be typed, the record is written before the row moves, and the record lives in its own table
   * inside the private store. `acknowledge` is passed through rather than defaulted -- a default
   * here would be a door that opens itself.
   */
  async release(
    id: string,
    options: { acknowledge: string },
  ): Promise<{ record: ReleaseRecord; fact: AdmittedFact }> {
    return this.observed('release', () =>
      this.writer.release(id, { acknowledge: options.acknowledge, table: this.table }),
    );
  }

  /**
   * Erase a sentence: the fact, the card, the release wording, the id, and its cached vectors.
   *
   * The one command on this object that destroys rather than moves, and the only one whose name a
   * person would use without being taught it. Delegated to the queue because the queue is what knows
   * the card is a copy -- see `CardQueue.forget`, which enumerates every field a tombstone drops, and
   * which now also tells the vector store (when one was supplied) about every string those rows held.
   * Until it did, this method emptied five surfaces and left a sixth holding a vector that answered
   * "was this sentence stored?" for the erased id.
   *
   * What it does not reach, stated here because the limitation belongs next to the capability rather
   * than in a footnote: a model that already read the sentence in a prompt, a provider's request log,
   * and any transcript the user pasted elsewhere. AfterDeleteBench separates reconstruction from
   * write-back and fresh-session recall for the same reason; this erases the store this process owns,
   * and claims nothing about weights.
   *
   * @throws {TriageError} when the token is not typed, when `reason` is not one of the three, or when
   *   nothing is stored under the id.
   */
  async forget(
    id: string,
    options: { acknowledge: string; reason: ErasureReason },
  ): Promise<{ record: ErasureRecord; card: KnowledgeCard | undefined }> {
    return this.observed('forget', () => this.queue.forget(id, options));
  }

  /** Every erasure record, oldest first: the deletion log, and it holds no wording. */
  async erasures(): Promise<ErasureRecord[]> {
    return this.queue.erasures();
  }

  /** One erasure record, or `undefined`. This is also the answer to "is this id burned". */
  async erasure(id: string): Promise<ErasureRecord | undefined> {
    return this.queue.erasure(id);
  }

  /** Every override, oldest first. The audit trail, and nothing else. */
  async releases(): Promise<ReleaseRecord[]> {
    return this.writer.releases();
  }

  /** What a task of this scope may read. The assembler enforces the boundary, not this method. */
  async evidence(task: TaskScope): Promise<ScopedRow[]> {
    return this.assembler.assemble({ task, table: this.table });
  }

  /** The export a person reads. */
  async export(): Promise<string> {
    return this.queue.toMarkdown();
  }

  /**
   * Who owns each stored fact, which version it is, and where it lives.
   *
   * Reads the two stores directly rather than `evidence()`: governance is about records, not about
   * evidence, so a stale row must still appear here and say that it is stale, and a record that
   * sits in both stores after a partial promotion is one entry at its higher version.
   */
  async governance(): Promise<readonly RecordGovernance[]> {
    const privates = await this.federation.query<unknown>(`private/${this.table}`, {});
    const shared = await this.federation.query<unknown>(`shared/${this.table}`, {});
    return governanceOf([...privates, ...shared]);
  }

  /**
   * Whether a reader may see the record under `id`; `false` when no such record is stored.
   *
   * The permission question a person asks about a disclosure -- may this colleague's task read it --
   * answered from the record's owner and scope. An erased id is not a record, so it is `false` for
   * the same reason an unknown id is.
   */
  async canRead(id: string, reader: GovernanceReader): Promise<boolean> {
    const record = (await this.governance()).find((candidate) => candidate.id === id);
    return record !== undefined && mayRead(record, reader);
  }

  /**
   * The typed reading of the records this boundary holds: one unit per stored statement, and the
   * links the sentences' own connectives license.
   *
   * Reads the two stores directly, like `governance()`: an erased id is not a record and is absent,
   * a row that sits in both stores after a partial promotion is one statement, and a stale row is
   * still a record. The admission instant each row carries becomes its frame's `at`, so a statement
   * the sentence never dated opens a `time-anchor` rather than being dated silently. Zero model
   * calls: the split, the type and the polarity are tables over the sentence's words, and the spans
   * are recomputed from the two strings.
   */
  async knowledge(): Promise<KnowledgeGraph> {
    const privates = await this.federation.query<unknown>(`private/${this.table}`, {});
    const shared = await this.federation.query<unknown>(`shared/${this.table}`, {});
    return knowledgeGraphOf([...privates, ...shared]);
  }

  /**
   * Whether an erasure held: the receipt asked, and the stores and erasers asked again.
   *
   * `forget()`'s record is the claim the erasure made while it ran; this is the independent reading
   * a person or an auditor takes afterwards. The record answers `state`; the fact rows still stored
   * under the id in either store are counted now; and when `text` is offered, every row of the
   * declared surfaces (`erasureSurfaces`) and every attached eraser (`vectors`, `turns`, `atoms`,
   * `summaries`, `profiles`)
   * is asked how many copies of that wording it still holds. `clean` is true only when all three
   * agree -- so a correctly closed record beside a cache the boundary was never handed reports a
   * copy, not a clean store.
   *
   * A surface the session was not given is not checked, and the wording is the caller's to supply
   * because the record deliberately carries none (nor a digest of it). Offer the wording as it was
   * stored: rows match any substring of it, while an eraser is addressed by the exact text it keyed
   * on and a fragment can miss the entry a whole sentence finds. Without `text` the verdict is
   * structural and leaves `copies` out.
   */
  async verifyErasure(id: string, options: { text?: string } = {}): Promise<ErasureVerification> {
    const record = await this.queue.erasure(id);
    let facts = 0;
    for (const scope of ['private', 'shared'] as const) {
      if ((await this.federation.get<unknown>(`${scope}/${this.table}`, id)) !== undefined) {
        facts += 1;
      }
    }
    let copies: number | undefined;
    if (options.text !== undefined) {
      let found = 0;
      for (const surface of erasureSurfaces(this.table)) {
        const rows = await this.federation.query<unknown>(`${surface.scope}/${surface.name}`, {});
        found += residueOf(rows, options.text);
      }
      for (const eraser of this.erasers) found += await eraser.held([options.text]);
      copies = found;
    }
    return erasureVerificationOf({
      id,
      record,
      facts,
      ...(copies === undefined ? {} : { copies }),
    });
  }

  private async require(id: string): Promise<KnowledgeCard> {
    const card = await this.queue.get(id);
    if (card === undefined) throw new TriageError(`no card with id ${JSON.stringify(id)}`);
    return card;
  }
}
