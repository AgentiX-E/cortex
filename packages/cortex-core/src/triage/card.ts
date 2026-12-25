/**
 * The card queue: where a deferred fact becomes a question instead of a decision.
 *
 * ## Why this exists at all
 *
 * Measured twice, on two corpora: the rule layer decides about a quarter of what it sees, and the
 * shared store is nearly empty without the queue. `[POC-7]` put a number on the second half --
 * 0.52% of the turns a real run showed the reader are shareable, so "shared knowledge is the
 * shareable part of the private stream" is false at this workload, and a shared fact has to be
 * produced by someone saying yes. This is the someone.
 *
 * ## The six rules from the design, and how each one is enforced rather than promised
 *
 * 1. **A credential never becomes a card.** It is not admitted either: `retention: 'never'` means
 *    `TriageWriter.admit` writes nothing, so there is no row to open a card from. Checked, not
 *    assumed -- the test asserts the string appears in neither store afterwards.
 * 2. **`dismissed` is terminal.** Accepting or editing one throws. A queue whose refusals can be
 *    reversed teaches people to ignore it.
 * 3. **Cards are exportable.** `toMarkdown` and `toJSON`, including dismissed ones: the export is
 *    the audit surface, and an export that hides the decisions is a brochure.
 * 4. **A stale fact does not answer.** `expire` marks the fact withdrawn and the read side filters
 *    it, so the rule is enforced where answers are assembled rather than in a checkbox.
 * 5. **An edit is a new sentence, so it gets a new verdict.** If the edit introduces something a
 *    rule protects, nothing is published -- and the edit is not stored either, because the card is
 *    exported and a secret typed into a rejected edit is still a secret.
 * 6. **A card is a question about a claim, not about anything that happened to be typed.** The queue
 *    asks about the assertions inside a turn and nothing else, so a yes can never publish a request.
 *    The count that made this a rule rather than a preference is in `claims.ts`: 87.2% of real user
 *    sentences are deferrals, and 73.6% of those contain a question mark.
 */

import type { FederatedStorage } from '../federation/federated-storage.js';
import type { VectorEraser } from '../cache/embedding-cache.js';
import { claimsIn } from './claims.js';
import {
  ERASURE_REASONS,
  ERASURE_TOKEN,
  ErasureLog,
  FACET_TABLES,
  erasureSurfaces,
  stringsIn,
  type ErasureSurface,
  erasureWarning,
  isErased,
  type TextEraser,
  type ErasureReason,
  type ErasureRecord,
} from './erasure.js';
import { contentGrounded } from './grounding.js';
import { type TriageProposal } from './proposer.js';
import { TriageError, type Admission, type TriageWriter } from './writer.js';

/**
 * Where a card is in its life.
 *
 * `dismissed` and `stale` are the two that need care; `forgotten` is the one that cannot be left
 * out. A card whose fact was erased is not a card with no text -- it is a row that has to stay
 * (so the export can count it) and has to carry nothing (so the erasure is true). Dropping the row
 * instead would make an erasure indistinguishable from a fact that was never said, which is the
 * reading an auditor most needs and would lose.
 */
export type CardState = 'proposed' | 'accepted' | 'edited' | 'dismissed' | 'stale' | 'forgotten';

/** A question about one fact: may this be shared? */
export type KnowledgeCard = {
  /**
   * The fact's id, not a second identifier.
   *
   * One identity means the card, the private row and the published row cannot drift apart, and it
   * means a support request can be answered from one string.
   */
  readonly id: string;
  /** What the user said, or what they edited it to. */
  readonly text: string;
  readonly state: CardState;
  /** One sentence a person can read. Never generated per view: it is stored with the card. */
  readonly reason: string;
  /** The rule that decided the scope, when one did. A card for a deferral has none. */
  readonly rule: string | null;
  /** Where the sentence came from, when the caller knew. */
  readonly origin?: { readonly sessionId: string; readonly turns: readonly string[] };
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly decidedAt?: number;
  /** When this fact stops counting as current. Set on accept/edit, cleared on refusal. */
  readonly decayAt?: number;
  /**
   * Set when an edit was refused, and why.
   *
   * The text that was refused is deliberately **not** kept: the export includes cards, and a
   * password typed into a rejected edit is still a password.
   */
  readonly refused?: { readonly rule: string; readonly policy: string; readonly at: number };
  /**
   * The sentence the person said, kept even after `text` becomes something else.
   *
   * ## Why this exists, and what found it
   *
   * The session demo published an atom and the paragraph it came from disappeared: `edit()` replaces
   * `text`, `promote()` deletes the private row, and nothing was left that said *what the person
   * originally said*. The export is the audit surface, and an audit surface that shows only the
   * agreed wording cannot answer the first question anyone asks about a disclosure -- "did they
   * really say that?".
   *
   * Set when the card is opened and never rewritten. Absent on a card stored before it existed, and
   * a reader treats absent as "same as `text`".
   */
  readonly sourceText?: string;
  /**
   * What a model offered to split this card into, and what the gates kept.
   *
   * Content, never verdict: attaching one publishes nothing, moves no row and rewrites no scope
   * field. The person's own sentence stays in `text` until they choose otherwise, because the card
   * is the record of what they said and a proposal is a suggestion about it.
   */
  readonly proposal?: TriageProposal;
};

export type CardQueueOptions = {
  /** Injected clock, so a decay test does not have to wait six months. */
  now?: () => number;
  /**
   * How long a confirmed fact stays current.
   *
   * A product default, not a measured one: nothing in this repository calibrates it, and the field
   * exists so that the value can be changed in one place when the FSRS work reaches it. Six months
   * is the shortest interval at which "is this still true?" is a question a person can answer
   * without feeling nagged.
   */
  decayMs?: number;
  /** Logical table for facts, matching `TriageWriter`. */
  table?: string;
  /**
   * The vector store that may hold embeddings of what this queue stores, if the caller has one.
   *
   * Absent is the honest default: a queue that was never given a store cannot reach one, and reporting an
   * erasure of zero is true. Present, `forget()` erases every string the erased rows held — see
   * `stringsIn` for why all of them rather than the field this file knows about.
   */
  vectors?: VectorEraser | undefined;
  /**
   * The transcript that may hold the same wording, if the caller has one.
   *
   * Separate from {@link vectors} because the two are different copies with different counts: a vector is
   * one sentence's image, a transcript turn is the sentence again in a conversation. Collapsing them into a
   * single eraser would make every consumer implement a union it cannot report on, and the record's two
   * numbers would become one.
   *
   * Absent is honest: a queue that was never given a transcript holds none, and reporting zero is true.
   */
  turns?: TextEraser | undefined;
  /**
   * The extraction memo, when this queue's owner keeps one.
   *
   * A third eraser rather than a second use of {@link turns}, and for the reason those two are separate
   * from each other: the counts have to stay separate. A turn is a sentence a person said; an atom is a
   * sentence a model derived from it. Folding them into one eraser would make `removed.turns` a sum of two
   * different quantities, and the record's job is to say how much of each surface went.
   *
   * Absent is honest: a queue whose owner never ran the extraction path holds no atoms, and reporting
   * zero is true.
   */
  atoms?: TextEraser | undefined;
  /**
   * L2 session summaries, when the deployment keeps a layered summary surface.
   *
   * A fourth eraser rather than a second use of {@link atoms}, for the same reason `turns` and `atoms`
   * are separate: the counts have to stay separate. A summary is derived from a session's turns, so a
   * wording that names a turn has to remove the summary that cites it.
   */
  summaries?: TextEraser | undefined;
  /** L3 profile slots, when the deployment keeps a layered profile surface. */
  profiles?: TextEraser | undefined;
};

const DEFAULT_DECAY_MS = 180 * 24 * 60 * 60 * 1000;

/**
 * The order the summary line counts states in: the life of a card, not the order they appeared.
 *
 * Emitting them in first-appearance order made the header of two identical exports differ
 * depending on which card happened to sort first, which is the kind of diff that makes people stop
 * comparing exports.
 */
const STATE_ORDER: readonly CardState[] = [
  'proposed',
  'accepted',
  'edited',
  'stale',
  'dismissed',
  // Last in the life of a card, and last in this list for the same reason: an erased card has no
  // state left to change into.
  'forgotten',
];

/**
 * Where cards live.
 *
 * One spelling, next to the type it holds. `FACET_TABLES.cards` is the name; this is the path, and the
 * reason the two are separate strings is that the store prefix is a routing marker rather than part of
 * the table's identity (`FederatedStorage` strips it). `erasure-surface` asserts that no other file in
 * the disclosure layer spells a `private/<table>` path by hand, because a hand-spelled copy of this
 * path is a table the erasure can miss.
 */
const CARDS = `private/${FACET_TABLES.cards}`;

/** The sentence a deferral gets. Stored, not composed at render time. */
const DEFER_REASON =
  'No rule recognised this sentence, so it is stored privately. Publishing it is your decision.';

export class CardQueue {
  private readonly federation: FederatedStorage;
  private readonly writer: TriageWriter;
  private readonly now: () => number;
  private readonly decayMs: number;
  private readonly table: string;
  /** The erase log, which is also the list of burned ids. */
  private readonly eraseLog: ErasureLog;
  /** The vector store this queue can erase, when the caller supplied one. */
  private readonly vectors: VectorEraser | undefined;
  /** The transcript this queue can erase, when the caller supplied one. */
  private readonly turns: TextEraser | undefined;
  private readonly atoms: TextEraser | undefined;
  private readonly summaries: TextEraser | undefined;
  private readonly profiles: TextEraser | undefined;

  constructor(federation: FederatedStorage, writer: TriageWriter, options: CardQueueOptions = {}) {
    this.federation = federation;
    this.writer = writer;
    this.now = options.now ?? (() => Date.now());
    this.decayMs = options.decayMs ?? DEFAULT_DECAY_MS;
    this.table = options.table ?? 'facts';
    this.vectors = options.vectors;
    this.turns = options.turns;
    this.atoms = options.atoms;
    this.summaries = options.summaries;
    this.profiles = options.profiles;
    this.eraseLog = new ErasureLog(federation);
  }

  /**
   * Turn an admission into a card, or explain with `null` why it is not a question.
   *
   * `null` covers four different situations on purpose, and the caller has the admission in hand to
   * tell them apart: nothing was stored; a rule already answered the question; the answer was "yes"
   * and there is nothing to ask; or the turn contains **no claim** -- every sentence in it is a
   * question, a request or a fragment (see `claims.ts`).
   *
   * The fourth case is the one this method learned last, and it changed the card's text rather than
   * only its existence: a card now carries the claims inside the turn, not the turn. The reason is in
   * `claims.ts` and it is a publishing defect, not a tidiness one -- `accept` publishes this text, so
   * before the change a yes published "please continue, provide 10 additional examples" into the
   * organisation's knowledge. `sourceText` still holds the turn, so the export can answer "did they
   * say that?" and a claim that reads oddly can be traced to the paragraph it came out of.
   *
   * Idempotent by id: opening twice returns the first card rather than resetting a decided one.
   */
  async open(
    admission: Admission,
    options: { origin?: { sessionId: string; turns: readonly string[] } } = {},
  ): Promise<KnowledgeCard | null> {
    if (!admission.stored || admission.triage.scope !== 'defer') return null;

    const claims = claimsIn(admission.text);
    if (claims.length === 0) return null;

    const existing = await this.get(admission.id);
    if (existing !== undefined) return existing;

    const raised = this.now();
    const card: KnowledgeCard = {
      id: admission.id,
      text: claims.join(' '),
      sourceText: admission.text,
      state: 'proposed',
      reason:
        admission.triage.failure === undefined
          ? DEFER_REASON
          : // A classifier that could not run is a defect, and the card says so rather than
            // pretending the sentence was merely unremarkable. The user still gets to share it.
            `The rule layer could not classify this sentence (${admission.triage.failure}), so it ` +
            `is stored privately.`,
      rule: admission.triage.rule,
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      createdAt: raised,
      updatedAt: raised,
    };
    await this.put(card);
    return card;
  }

  /**
   * Record what a model offered for this card. Writes a card, not a fact.
   *
   * Three things this refuses, each of which is a way for generated text to get somewhere it should
   * not be:
   *
   * 1. **A decided card.** The content of a published fact is history; replacing it would rewrite
   *    what the person agreed to after they agreed to it.
   * 2. **An empty proposal.** A card that offers no statement is a question with no answer to give,
   *    and it renders as a broken row rather than as "the model had nothing".
   * 3. **A statement the person did not say.** The proposer already refuses these, so this is the
   *    second gate of two -- and it is the one that also covers a proposal assembled by hand, which
   *    is what a future caller will do the first time it wants to skip the model.
   *
   * Re-attaching replaces the previous proposal rather than merging it: two models' atoms in one
   * card is a card nobody reviewed.
   */
  async attach(id: string, proposal: TriageProposal): Promise<KnowledgeCard> {
    const card = await this.require(id);
    refuseForgotten(card);
    if (card.state !== 'proposed') {
      throw new TriageError(
        `card ${JSON.stringify(id)} is ${card.state}: a proposal is content for an open question, ` +
          `and a decided card's content is history`,
      );
    }
    if (proposal.facts.length === 0) {
      throw new TriageError(
        'an empty proposal is not a proposal: it would render as a card offering nothing, which ' +
          'reads as "the model found nothing to share" rather than as a failure',
      );
    }
    for (const fact of proposal.facts) {
      // The same function the proposer used, because this is the second enforcement point of one
      // contract: a queue that checked something else would either refuse every distilled atom or
      // accept one the proposer would have refused. Until step 21 this was `groundedIn`, a substring
      // test, and enforcing it here would have defeated any change to the prompt on its own.
      const grounding = contentGrounded(fact.text, card.text);
      if (!grounding.ok) {
        throw new TriageError(
          `the proposed fact ${JSON.stringify(fact.text.slice(0, 80))} is not grounded in the ` +
            `sentence it claims to come from (${grounding.problem}: ${grounding.detail})`,
        );
      }
    }

    const raised = this.now();
    const attached: KnowledgeCard = { ...card, proposal, updatedAt: raised };
    await this.put(attached);
    return attached;
  }

  /** Publish a fact and close its card. Idempotent once accepted. */
  async accept(id: string): Promise<KnowledgeCard> {
    const card = await this.require(id);
    refuseForgotten(card);
    if (card.state === 'accepted' || card.state === 'edited') return card;
    if (card.state === 'dismissed') {
      throw new TriageError(
        `card ${JSON.stringify(id)} was dismissed, and a dismissal is terminal: a queue whose ` +
          `refusals can be reversed teaches people to ignore it`,
      );
    }
    if (card.state === 'stale') {
      throw new TriageError(
        `card ${JSON.stringify(id)} is stale: refresh it first, so the decision is made about the ` +
          `current text rather than one that has already expired`,
      );
    }

    const raised = this.now();

    // A card whose text is shorter than the turn it came from carries a sentence that has never
    // been classified **on its own**, and a substring can trip a rule the whole turn did not. The
    // case is not hypothetical: an anchored rule (`^I have been diagnosed`) does not fire on
    // "I run a team of four. I have been diagnosed with ...", which is a deferral, and then fires on
    // the claim the gate extracted. Publishing on the strength of the turn's verdict would be
    // publishing a sentence the rule layer had not seen, so the text is re-classified first and a
    // refusal is reported on the card rather than softened into a publication.
    //
    // When nothing was cut, the row's text already carries the verdict that made it a deferral, and
    // re-classifying would be a second write with nothing to learn from it.
    if (card.text !== card.sourceText) {
      const verdict = await this.writer.revise(id, card.text, { table: this.table, now: raised });
      if (!verdict.stored) {
        const refused: KnowledgeCard = {
          ...card,
          updatedAt: raised,
          refused: { rule: verdict.withheld.rule, policy: verdict.withheld.policy, at: raised },
        };
        await this.put(refused);
        return refused;
      }
    }

    await this.writer.promote(id, { table: this.table, now: raised });
    const accepted: KnowledgeCard = {
      ...card,
      state: 'accepted',
      updatedAt: raised,
      decidedAt: raised,
      decayAt: raised + this.decayMs,
    };
    await this.put(accepted);
    return accepted;
  }

  /**
   * Replace the text and publish it, unless the new sentence trips a rule.
   *
   * The refusal path is the interesting one. An edit is a **new sentence**, so it is classified
   * again: a user who pastes an account number into a card about their week has produced something
   * the policy protects, and publishing it because "they confirmed the card" would be treating
   * consent to a summary as consent to a secret.
   *
   * On refusal nothing is published, the card keeps the text it had, and the refused string is not
   * stored anywhere -- see the module comment.
   */
  async edit(id: string, text: string): Promise<KnowledgeCard> {
    const card = await this.require(id);
    refuseForgotten(card);
    if (typeof text !== 'string' || text.trim() === '') {
      throw new TypeError('edit() needs a non-blank sentence');
    }
    if (card.state === 'dismissed') {
      throw new TriageError(`card ${JSON.stringify(id)} was dismissed, so it cannot be edited`);
    }
    if (card.state !== 'proposed') {
      throw new TriageError(
        `card ${JSON.stringify(id)} is ${card.state}: only a proposed card can be edited, because ` +
          `an edit is a new sentence and a published fact has already been classified`,
      );
    }

    const raised = this.now();
    // `revise()` writes only a sentence that may be published, so the refusal path is a no-op on
    // the stores rather than a write followed by a rollback. That distinction is the whole reason
    // it exists: a paste of an account number must not land in the private store on its way to
    // being rejected, because the private store is what the export reads.
    const verdict = await this.writer.revise(card.id, text, { table: this.table, now: raised });

    if (!verdict.stored) {
      const refused: KnowledgeCard = {
        ...card,
        updatedAt: raised,
        // Narrowed by the `!verdict.stored` branch: an admission that stored nothing always says
        // which rule refused, because the type says so.
        refused: { rule: verdict.withheld.rule, policy: verdict.withheld.policy, at: raised },
      };
      await this.put(refused);
      return refused;
    }

    // `shared` (a rule now agrees) and `defer` (the user's edit is consent) both publish. The
    // second is the one worth stating: a deferral has no rule to appeal to, so the confirmation
    // *is* the decision -- and it is recorded as `confirmedAt`, not as a rule firing.
    await this.writer.promote(id, { table: this.table, now: raised });
    const edited: KnowledgeCard = {
      ...card,
      text,
      state: 'edited',
      updatedAt: raised,
      decidedAt: raised,
      decayAt: raised + this.decayMs,
    };
    await this.put(edited);
    return edited;
  }

  /**
   * Every erasure record, oldest first.
   *
   * The second half of the export: `toMarkdown` shows what is left, this shows what is gone. A person
   * who erased something last month and wants to know it stayed erased reads this, and so does an
   * auditor asking for the deletion log.
   */
  async erasures(): Promise<ErasureRecord[]> {
    return this.eraseLog.list();
  }

  /** One erasure record, or `undefined`. Also the answer to "is this id burned". */
  async erasure(id: string): Promise<ErasureRecord | undefined> {
    return this.eraseLog.read(id);
  }

  /** Refuse a card. Terminal; idempotent once dismissed. */
  async dismiss(id: string): Promise<KnowledgeCard> {
    const card = await this.require(id);
    refuseForgotten(card);
    if (card.state === 'dismissed') return card;
    if (card.state !== 'proposed') {
      throw new TriageError(
        `card ${JSON.stringify(id)} is ${card.state}: withdrawing a published fact is a different ` +
          `operation, and this one would leave the shared copy in place`,
      );
    }

    const raised = this.now();
    const dismissed: KnowledgeCard = {
      ...card,
      state: 'dismissed',
      updatedAt: raised,
      decidedAt: raised,
    };
    await this.put(dismissed);
    return dismissed;
  }

  /**
   * Erase one fact and every copy of it this store holds. Permanent, idempotent, and burnable.
   *
   * ## Why this is the queue's method and not the writer's
   *
   * Because the card is a copy. `card.text`, `card.sourceText` and `card.proposal` each hold the
   * sentence, and `card.origin.turns` holds the paragraph around it -- so a fact-level delete leaves
   * the sentence readable in the export, which is the audit surface a person actually opens. The
   * measurement that made this concrete is AfterDeleteBench (`arXiv:2610.31366`): deleting the source
   * record while a derived copy survives let a single query recover the secret in **68%** of cases,
   * and retiring the source *and its recorded descendants* took that to zero. In this codebase the
   * descendants are recorded rather than inferred, so this method can retire all of them and say so.
   *
   * ## The order, and what a crash in the middle looks like
   *
   * 1. the record opens (`completedAt: null`),
   * 2. the fact rows go, in both stores,
   * 3. the release record loses its wording and keeps its override,
   * 4. the card becomes a tombstone,
   * 5. the record closes with the counts.
   *
   * A crash before 5 leaves a record that says the erasure did not finish and rows that are partly
   * gone -- visible, and retryable, because a second call re-runs 2-4 (each is idempotent) and closes
   * the record. The reverse order would produce a record claiming completion over rows that are
   * still there, which is a false statement about a secret; that is worse than an unfinished one.
   *
   * ## Idempotence, and the difference from a retry
   *
   * A completed record short-circuits: the second call returns the first record and the tombstone
   * rather than rewriting timestamps, because a retry after a lost response is not a second erasure
   * and an audit that counts two is an audit that cannot count. A second call on a *different* id, or
   * with the wrong token, is refused -- see below.
   *
   * @throws {TriageError} when `reason` is not one of the three, when the token is not typed, or when
   *   nothing is stored under that id -- a record over an id that never held anything would claim a
   *   deletion that never happened, and this product does not report those as success.
   */
  async forget(
    id: string,
    options: { acknowledge: string; reason: ErasureReason },
  ): Promise<{ record: ErasureRecord; card: KnowledgeCard | undefined }> {
    if (!ERASURE_REASONS.includes(options.reason)) {
      throw new TriageError(
        `erasure reason ${JSON.stringify(options.reason)} is not one of the three: a free-text reason ` +
          'is a field where a caller can paste the sentence it was asked to forget, so the record ' +
          `accepts only ${ERASURE_REASONS.join(', ')}`,
      );
    }

    const plan = await this.plan(id);
    // The token is checked after the plan, so the prompt can say what will be destroyed. A refusal
    // that only says "type the token" makes the caller consent to a size they cannot see.
    if (options.acknowledge !== ERASURE_TOKEN) throw new TriageError(erasureWarning(id, plan));

    const previous = await this.eraseLog.read(id);
    if (previous !== undefined && isErased(previous)) return { record: previous, card: plan.card };

    if (previous === undefined && plan.facts === 0 && plan.cards === 0 && plan.releases === 0) {
      throw new TriageError(
        `nothing is stored under ${JSON.stringify(id)}, so there is nothing to erase: an erasure ` +
          'record over an id that never held a row would claim a deletion that did not happen.',
      );
    }

    const at = this.now();
    const opened =
      previous ??
      (await this.eraseLog.begin({
        id,
        reason: options.reason,
        acknowledged: options.acknowledge,
        at,
      }));

    // The **record's** reason, not this call's. An interrupted erasure keeps the reason it was
    // opened with, so a retry that named a different one would leave a card row and the record
    // beside it giving two different answers to "why is this gone" -- and the row is the line a
    // person reads. Computed once rather than twice so the stored row and the returned one cannot
    // drift, which is the same defect one layer down.
    const erased = plan.card === undefined ? undefined : tombstoneOf(plan.card, at, opened.reason);
    const removed = await this.writer.eraseRows(id, { table: this.table, now: at });
    if (erased !== undefined) await this.put(erased);
    // The seventh surface, and the only one that is not a row. After the rows are gone and before the
    // record closes, so an interrupted erasure leaves a record that says so and a retry erases what is
    // left; the other order would close a record over a sentence that a store can still be asked about.
    // The eighth surface: the transcript holds the sentence again, under an identity this boundary never
    // sees, and it is erased by wording rather than by row. After the rows and beside the vectors, for the
    // same reason: an interrupted erasure must leave a record that says it was interrupted, so the record is
    // closed last and a retry erases what is left.
    const vectors = this.vectors?.forget(plan.texts) ?? 0;
    const turns = (await this.turns?.forget(plan.texts)) ?? 0;
    // The ninth surface, beside the transcript and for the same reason: an atom is derived from a turn,
    // so a turn that is gone while its paraphrase is still in a memo is an erasure that left a copy.
    const atoms = (await this.atoms?.forget(plan.texts)) ?? 0;
    // The tenth and eleventh surfaces: derived summaries and profiles, reachable from the turn by the
    // provenance the layer records carry. Beside the atoms for the same reason -- an interrupted erasure
    // must leave a record that says it was interrupted, so the record closes last.
    const summaries = (await this.summaries?.forget(plan.texts)) ?? 0;
    const profiles = (await this.profiles?.forget(plan.texts)) ?? 0;
    const record = await this.eraseLog.complete(
      opened,
      {
        facts: removed.facts,
        cards: plan.card === undefined ? 0 : 1,
        releases: removed.releases,
        vectors,
        turns,
        atoms,
        summaries,
        profiles,
      },
      at,
    );
    return { record, card: erased };
  }

  /**
   * What one erasure would delete, and the card it would tombstone.
   *
   * Read before the token check because the prompt has to name the size of the act: "2 fact rows"
   * tells a person the sentence had already crossed into the shared store, which is the difference
   * between erasing a private note and retracting something a colleague has read.
   */
  private async plan(id: string): Promise<{
    card: KnowledgeCard | undefined;
    facts: number;
    cards: number;
    releases: number;
    vectors: number;
    turns: number;
    atoms: number;
    summaries: number;
    profiles: number;
    texts: readonly string[];
  }> {
    const card = await this.get(id);
    // The list is read from `erasureSurfaces` rather than spelled here, so a surface added to the
    // erasure is a surface the prompt counts. A prompt that under-reported what it was about to
    // destroy would be asking for consent to something other than what happens.
    // Typed by the union rather than by `string`: a role this file misspells would otherwise be a
    // surface that is silently never counted, and the prompt would under-report the destruction.
    const held = new Set<ErasureSurface['role']>();
    const texts: string[] = [];
    for (const surface of erasureSurfaces(this.table)) {
      const row = await this.federation.get<unknown>(`${surface.scope}/${surface.name}`, id);
      if (row === undefined) continue;
      held.add(surface.role);
      stringsIn(row, texts);
    }
    // The card too, and for the reason the tombstone exists: `text`, `sourceText`, the proposal and the
    // origin turns are all copies, and any of them may be what a caller embedded.
    stringsIn(card, texts);
    return {
      card,
      facts: (held.has('private-facts') ? 1 : 0) + (held.has('shared-facts') ? 1 : 0),
      cards: card === undefined ? 0 : 1,
      releases: held.has('releases') ? 1 : 0,
      // Asked of the eraser rather than counted here: "how many vectors does this store hold for these
      // texts" is a question only the store can answer, and a promise in the consent prompt that the
      // store had nothing would be a number this file made up.
      vectors: this.vectors?.held(texts) ?? 0,
      turns: (await this.turns?.held(texts)) ?? 0,
      atoms: (await this.atoms?.held(texts)) ?? 0,
      summaries: (await this.summaries?.held(texts)) ?? 0,
      profiles: (await this.profiles?.held(texts)) ?? 0,
      texts,
    };
  }

  /**
   * Withdraw the facts whose confirmation has expired.
   *
   * Returns the cards that changed, so a caller can show "these five need a second look" without
   * recomputing the predicate. A fact is withdrawn at the read side as well, which is what makes
   * this a control rather than a reminder.
   */
  async expire(): Promise<KnowledgeCard[]> {
    const raised = this.now();
    const stale: KnowledgeCard[] = [];

    for (const card of await this.list()) {
      if (card.state !== 'accepted' && card.state !== 'edited') continue;
      // `card.decayAt === undefined` is not defensive noise: it is the row a previous release
      // wrote, before deadlines existed. Such a card is left alone rather than swept on sight --
      // the same call the read side makes about a missing `stale` flag, and for the same reason.
      if (card.decayAt === undefined || card.decayAt > raised) continue;

      await this.writer.setStale(card.id, true, { table: this.table, now: raised });
      const expired: KnowledgeCard = { ...card, state: 'stale', updatedAt: raised };
      await this.put(expired);
      stale.push(expired);
    }

    return stale;
  }

  /** Re-confirm a stale fact: it answers again, with a fresh interval. */
  async refresh(id: string): Promise<KnowledgeCard> {
    const card = await this.require(id);
    refuseForgotten(card);
    if (card.state !== 'stale') {
      throw new TriageError(
        `card ${JSON.stringify(id)} is ${card.state}: only a stale card needs refreshing`,
      );
    }

    const raised = this.now();
    await this.writer.setStale(card.id, false, { table: this.table, now: raised });
    const refreshed: KnowledgeCard = {
      ...card,
      state: 'accepted',
      updatedAt: raised,
      decidedAt: raised,
      decayAt: raised + this.decayMs,
    };
    await this.put(refreshed);
    return refreshed;
  }

  /** One card, or `undefined`. */
  async get(id: string): Promise<KnowledgeCard | undefined> {
    return this.federation.get<KnowledgeCard>(CARDS, id);
  }

  /** Every card, oldest first. Dismissed ones included: the export is the audit surface. */
  async list(): Promise<KnowledgeCard[]> {
    const cards = await this.federation.query<KnowledgeCard>(CARDS, {});
    return [...cards].sort((left, right) => {
      if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
      // A stable tie-break, because two cards admitted in the same millisecond would otherwise
      // swap places between two calls to `list()` and make every export a diff. No `0` arm: the
      // store cannot hold two rows under one key, so it would be unreachable code pretending to be
      // defensive.
      return left.id < right.id ? -1 : 1;
    });
  }

  /** The export a person reads. Markdown, because the alternative is a PDF nobody opens. */
  async toMarkdown(): Promise<string> {
    const cards = await this.list();
    // Keyed by the state union rather than built up from what was found: a state missing from this
    // object is a compile error, which is how `forgotten` announced itself when it was added. An
    // export that silently omitted a state would under-count the one thing it exists to show.
    const counts: Record<CardState, number> = {
      proposed: 0,
      accepted: 0,
      edited: 0,
      stale: 0,
      dismissed: 0,
      forgotten: 0,
    };
    for (const card of cards) counts[card.state] += 1;

    const summary = STATE_ORDER.filter((state) => counts[state] > 0).map(
      (state) => `${counts[state]} ${state}`,
    );

    // Two optional columns, each shown only when it carries something. A column that is empty for
    // every row teaches the reader to skip the right-hand side of the table, which is where the
    // audit lives.
    const showProposal = cards.some((card) => card.proposal !== undefined);
    // The source column appears only for a card whose wording changed -- an edit, or an accepted
    // atom. On a card nobody touched it would repeat the `text` column for every row.
    const showSource = cards.some(
      (card) => card.sourceText !== undefined && card.sourceText !== card.text,
    );
    const columns = [
      'id',
      'state',
      'reason',
      'text',
      ...(showSource ? ['source'] : []),
      ...(showProposal ? ['proposed'] : []),
    ];
    const header = `| ${columns.join(' | ')} |`;
    const divider = `|${columns.map(() => '---').join('|')}|`;

    const lines = [
      '# Knowledge cards',
      '',
      `${cards.length} card(s): ${summary.join(', ')}.`,
      '',
      header,
      divider,
      ...cards.map((card) => {
        const cells = [
          `\`${card.id}\``,
          card.state,
          escapeCell(card.reason),
          escapeCell(textCell(card)),
          ...(showSource ? [escapeCell(sourceCell(card))] : []),
          ...(showProposal ? [escapeCell(proposedCell(card))] : []),
        ];
        return `| ${cells.join(' | ')} |`;
      }),
    ];
    return `${lines.join('\n')}\n`;
  }

  /** The same content as data, for anything that is not a person reading a table. */
  async toJSON(): Promise<KnowledgeCard[]> {
    return this.list();
  }

  private async put(card: KnowledgeCard): Promise<void> {
    await this.federation.put(CARDS, card.id, card);
  }

  private async require(id: string): Promise<KnowledgeCard> {
    const card = await this.get(id);
    if (card === undefined) {
      throw new TriageError(`no card with id ${JSON.stringify(id)}`);
    }
    return card;
  }
}

/** A table cell cannot carry a pipe or a newline; the text is the user's, so both are possible. */
function escapeCell(text: string): string {
  // Backslashes first: escaping a pipe into `\|` after an existing backslash would make `\\|`,
  // which a Markdown table reads as a literal backslash followed by an unescaped cell separator.
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * The card's wording, with the erased case marked rather than left blank.
 *
 * An empty cell would read as "this card is about nothing", and the whole point of keeping the row is
 * that it is a card about something that has been removed. An em dash is the smallest mark that
 * distinguishes the two in a table nobody reads twice.
 */
function textCell(card: KnowledgeCard): string {
  return card.state === 'forgotten' ? '—' : card.text;
}

/** The wording the person used, or nothing when it is what the card already shows. */
function sourceCell(card: KnowledgeCard): string {
  if (card.sourceText === undefined || card.sourceText === card.text) return '';
  return card.sourceText;
}

/**
 * The atoms a card offers, with the withheld count beside them.
 *
 * The count is printed even when it is zero, because "0 withheld" is a reading and an empty cell is
 * not: a reviewer comparing two exports needs to see that the second one rejected six statements.
 */
function proposedCell(card: KnowledgeCard): string {
  if (card.proposal === undefined) return '';
  const atoms = card.proposal.facts.map((fact) => fact.text).join('; ');
  return `${atoms} (${card.proposal.withheld.length} withheld)`;
}

/**
 * The sentence a tombstone carries, one per erasure reason.
 *
 * ## Why this is a table and not one sentence
 *
 * It was one sentence — "Erased at the owner's request" — and `forget` accepts three reasons. So an
 * erasure logged as `correction` printed a row claiming the owner had asked to be forgotten, and a
 * retention sweep printed the same. The erasure *record* carried the true reason the whole time; the
 * card row, which is the line a person reads in the export, carried a false one. Two records of one
 * act disagreeing is worse than either being terse.
 *
 * `Record<ErasureReason, string>` rather than a lookup with a fallback: a fourth reason becomes a
 * compile error here, which is the same device that caught `forgotten` when the state union grew.
 *
 * ## What each sentence may say, and what none of them may
 *
 * They name the **act**, never the content: no wording, no topic, no count of what was said. The
 * reason is the one thing about an erasure an auditor needs and the one thing that cannot be
 * reconstructed into a secret.
 */
const TOMBSTONE_REASONS: Readonly<Record<ErasureReason, string>> = {
  'user-request': "Erased at the owner's request. No wording is kept, and the id is burned.",
  correction: 'Erased as a correction. No wording is kept, and the id is burned.',
  'retention-policy':
    'Erased under the retention policy. No wording is kept, and the id is burned.',
};

/**
 * What an erased card keeps, and what it must not.
 *
 * Kept: `id` (the record and the tombstone have to be about the same thing), `state`, `reason`
 * (the erasure's own sentence -- one of three fixed texts, never the caller's, see
 * `TOMBSTONE_REASONS`), `rule` (a rule id, which says *what kind* of thing was erased without saying
 * what it said), `createdAt`, `decidedAt` and `updatedAt` (the timeline of a decision whose content
 * is gone).
 *
 * **Not** kept, and each one is a copy of the sentence or of the paragraph around it:
 *
 * - `text` -- the claim, which is what a person asked to forget;
 * - `sourceText` -- the turn it came out of;
 * - `proposal.facts[].text` -- atoms a model offered, i.e. rewrites of the same sentence;
 * - `origin.turns[]` -- **the surrounding sentences**, which is the one a "keep the metadata"
 *   tombstone would keep and which is exactly the reconstruction channel AfterDeleteBench measures:
 *   the secret need not survive verbatim if the parts around it do;
 * - `refused` -- a rule id and a policy sentence, harmless, but it belongs to a decision about
 *   wording that no longer exists, and an audit that shows a refusal for a card with no text is a
 *   record nobody can check;
 * - `decayAt` -- a deadline for re-confirming a fact that will not come back.
 *
 * **What the tombstone cannot say, on purpose.** It cannot say what the card was *about* beyond the
 * rule that claimed it: `rule === null` is all that survives of a deferral, and two erased cards
 * claimed by the same rule are indistinguishable in the export. That is the price of the list above,
 * not an oversight -- every candidate field ("the topic was X", a short summary, the sentence length)
 * is a reconstruction channel, and AfterDeleteBench's control is exactly the product that kept them.
 * The loss is stated here and in the manual rather than left for a reader to discover by comparing
 * two exports and concluding that one of them is broken.
 *
 * `text` is `''` rather than absent so `KnowledgeCard` keeps one shape: a tombstone that needed a
 * second type would make every reader branch on the state before it could read a field, and the
 * export -- the surface this exists for -- is one loop over one type.
 */
function tombstoneOf(card: KnowledgeCard, at: number, reason: ErasureReason): KnowledgeCard {
  return {
    id: card.id,
    text: '',
    state: 'forgotten',
    reason: TOMBSTONE_REASONS[reason],
    rule: card.rule,
    createdAt: card.createdAt,
    updatedAt: at,
    ...(card.decidedAt === undefined ? {} : { decidedAt: card.decidedAt }),
  };
}

/**
 * Refuse any change to an erased card.
 *
 * Called by every mutator rather than by `require()`, because `get`/`list`/`toMarkdown` must return
 * the tombstone -- the export has to be able to count it -- and only the five methods that would
 * write are wrong for it. The message is one sentence because the state is one fact: there is no
 * wording left to publish, edit, decline or refresh.
 */
function refuseForgotten(card: KnowledgeCard): void {
  if (card.state === 'forgotten') {
    throw new TriageError(
      `card ${JSON.stringify(card.id)} was erased: it holds no wording, so there is nothing to ` +
        'publish, edit, decline or refresh. Erasure is terminal for the id as well as the row.',
    );
  }
}
