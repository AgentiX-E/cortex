/**
 * Memory cards and the dual-store sync protocol between two replicas.
 *
 * ## What a card is
 *
 * A memory card is one piece of knowledge a person keeps on purpose: a short text, its tags, the
 * instant it was written and the instant it last changed. Forgetting a card leaves a tombstone --
 * `deleted: true` with the text and tags scrubbed -- so the removal can travel between replicas
 * without the forgotten words travelling with it.
 *
 * ## Why a version vector and a Lamport stamp together
 *
 * A single timestamp cannot tell "edited after seeing the other edit" from "edited concurrently on
 * another device"; clocks disagree and the browser clock is the least trustworthy one in the
 * system. Each card therefore carries a `seen` vector -- the last stamp counter it has incorporated
 * from every replica -- so one side **dominates** another only when every entry is at least as
 * large. Concurrent edits are reported rather than silently overwritten.
 *
 * The vector decides dominance; the `{counter, replica}` stamp gives a total order for the case the
 * caller chose to resolve, and for two concurrent edits the merge still picks one deterministic
 * winner so both replicas converge. Convergence is symmetric: `merge(a, b)` and `merge(b, a)` end
 * with byte-identical replicas.
 *
 * ## Delete wins a concurrent edit
 *
 * A concurrent tombstone beats a concurrent edit regardless of stamp, the remove-wins rule CRDT
 * sets adopt. A user who forgot a card on their phone while another device edited it must not find
 * the card resurrected by the merge -- a privacy guarantee is not a tie to break by clock.
 *
 * ## What this module does not do
 *
 * No I/O, no clock, no transport. The caller supplies the instant; the browser keeps its replica in
 * whatever storage it has; the server keeps its own (see `src/node/card-store.ts`) and the two
 * exchange snapshots through `POST /api/cards/sync`. The merge is a pure function of the two
 * snapshots, which is what lets a test assert convergence on a single call.
 */

import { canonicalJson } from '@agentix-e/cortex-core/ontology';

/** The replica snapshot version; a snapshot with another version is refused by name. */
export const CARD_REPLICA_VERSION = 1;

/** An id or replica name: letters, digits and the punctuation a store can round-trip unchanged. */
const CARD_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/** One edit stamp: the replica's logical counter and the replica that wrote it. */
export type CardStamp = {
  readonly counter: number;
  readonly replica: string;
};

/** A version vector: per replica, the last counter incorporated into the card. */
export type CardSeen = Readonly<Record<string, number>>;

/** One memory card. A tombstone has `deleted: true`, `text: ''` and no tags. */
export type MemoryCard = {
  readonly id: string;
  readonly text: string;
  readonly tags: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly stamp: CardStamp;
  readonly seen: CardSeen;
  readonly deleted: boolean;
};

/** One replica's whole card set, in id order. */
export type CardReplica = {
  readonly version: number;
  readonly replica: string;
  readonly cards: readonly MemoryCard[];
};

/** What a caller writes to create or replace a live card. */
export type CardDraft = {
  readonly id: string;
  readonly text: string;
  readonly tags: readonly string[];
};

/** Every way a card write or a sync can be refused. Closed. */
export type CardProblemKind = 'missing-field' | 'bad-field' | 'duplicate-id' | 'unknown-card';

/** One named problem. */
export type CardProblem = {
  readonly kind: CardProblemKind;
  readonly detail: string;
};

/** The outcome of writing a card: the new replica, or the reasons it was refused. */
export type CardWriteOutcome =
  | {
      readonly ok: true;
      readonly replay: boolean;
      readonly replica: CardReplica;
      readonly card: MemoryCard;
    }
  | { readonly ok: false; readonly problems: readonly CardProblem[] };

/** How a concurrent conflict was settled. Closed. */
export type ConflictResolution = 'delete-wins' | 'newer-stamp' | 'content-order';

/** One concurrent conflict the merge found, with both sides and the card it kept. */
export type CardConflict = {
  readonly id: string;
  readonly local: MemoryCard;
  readonly remote: MemoryCard;
  readonly winner: CardStamp;
  readonly resolution: ConflictResolution;
};

/** What one merge did, id by id. */
export type SyncReport = {
  readonly appliedToLocal: readonly string[];
  readonly appliedToRemote: readonly string[];
  readonly inSync: readonly string[];
  readonly conflicts: readonly CardConflict[];
};

/** The two converged replicas and the report of how they got there. */
export type MergeOutcome = {
  readonly local: CardReplica;
  readonly remote: CardReplica;
  readonly report: SyncReport;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInstant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isCardId(value: unknown): value is string {
  return typeof value === 'string' && CARD_ID.test(value);
}

function isCounter(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** A replica with no cards. */
export function emptyCardReplica(replica: string): CardReplica {
  if (!isCardId(replica))
    throw new Error('a card replica needs a replica id matching [A-Za-z0-9][A-Za-z0-9._:-]*');
  return { version: CARD_REPLICA_VERSION, replica, cards: [] };
}

/** A card's canonical text: what equality, ordering and serialisation all read. */
function canonicalCard(card: MemoryCard): string {
  return canonicalJson({
    id: card.id,
    text: card.text,
    tags: card.tags,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    stamp: card.stamp,
    seen: card.seen,
    deleted: card.deleted,
  });
}

/** The user-visible content of a card: what "the same card" means across two replicas. */
function canonicalContent(card: MemoryCard): string {
  return canonicalJson({
    id: card.id,
    text: card.text,
    tags: card.tags,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    deleted: card.deleted,
  });
}

/**
 * Merge the metadata of two cards with identical content.
 *
 * The vectors join by per-replica maximum and the stamp keeps the larger side, so the merged card
 * is a symmetric function of its inputs: two devices that wrote the same words independently end
 * with one card that knows about both edits, and the next merge reports it in sync.
 */
function joinMeta(left: MemoryCard, right: MemoryCard): MemoryCard {
  const seen: Record<string, number> = { ...left.seen };
  for (const [key, counter] of Object.entries(right.seen)) {
    seen[key] = Math.max(seen[key] ?? 0, counter);
  }
  const stamp = compareStamps(left.stamp, right.stamp) >= 0 ? left.stamp : right.stamp;
  return Object.freeze({
    id: left.id,
    text: left.text,
    tags: left.tags,
    createdAt: left.createdAt,
    updatedAt: left.updatedAt,
    stamp,
    seen: Object.freeze(seen),
    deleted: left.deleted,
  });
}

/** A card as plain JSON, with its `seen` entries in sorted key order. */
function plainCard(card: MemoryCard): Record<string, unknown> {
  const seen: Record<string, number> = {};
  for (const key of Object.keys(card.seen).sort()) seen[key] = card.seen[key] as number;
  return {
    id: card.id,
    text: card.text,
    tags: card.tags,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    stamp: { counter: card.stamp.counter, replica: card.stamp.replica },
    seen,
    deleted: card.deleted,
  };
}

/** Serialise a replica as stable, pretty JSON ending in a newline. */
export function serialiseCardReplica(replica: CardReplica): string {
  return `${JSON.stringify(
    {
      version: replica.version,
      replica: replica.replica,
      cards: replica.cards.map(plainCard),
    },
    null,
    2,
  )}\n`;
}

function parseTags(value: unknown, where: string): readonly string[] {
  if (!Array.isArray(value)) throw new Error(`${where} tags must be an array of non-blank strings`);
  const tags: string[] = [];
  for (const tag of value) {
    if (!nonBlank(tag)) throw new Error(`${where} tags must be an array of non-blank strings`);
    if (tags.includes(tag)) throw new Error(`${where} tags must not repeat "${tag}"`);
    tags.push(tag);
  }
  return Object.freeze(tags);
}

function parseSeen(value: unknown, where: string): CardSeen {
  if (!isRecord(value)) throw new Error(`${where} seen must map replica ids to positive counters`);
  const entries = Object.entries(value);
  const seen: Record<string, number> = {};
  for (const [key, counter] of entries) {
    if (!isCardId(key) || !isCounter(counter)) {
      throw new Error(`${where} seen must map replica ids to positive counters`);
    }
    seen[key] = counter;
  }
  return Object.freeze(seen);
}

const CARD_FIELDS: readonly string[] = [
  'id',
  'text',
  'tags',
  'createdAt',
  'updatedAt',
  'stamp',
  'seen',
  'deleted',
];

function parseCard(value: unknown, where: string): MemoryCard {
  if (!isRecord(value)) throw new Error(`${where} must be an object`);
  for (const key of Object.keys(value)) {
    if (!CARD_FIELDS.includes(key)) throw new Error(`${where} has unexpected field "${key}"`);
  }
  const id = value['id'];
  if (!isCardId(id)) throw new Error(`${where} id must match [A-Za-z0-9][A-Za-z0-9._:-]*`);
  const deleted = value['deleted'];
  if (typeof deleted !== 'boolean') throw new Error(`${where} deleted must be a boolean`);
  const tags = parseTags(value['tags'], where);
  const rawText = value['text'];
  let text: string;
  if (deleted) {
    if (rawText !== '' || tags.length > 0) {
      throw new Error(`${where} is deleted but still carries text or tags`);
    }
    text = rawText;
  } else if (nonBlank(rawText)) {
    text = rawText;
  } else {
    throw new Error(`${where} text must be a non-blank string`);
  }
  const createdAt = value['createdAt'];
  if (!isInstant(createdAt)) throw new Error(`${where} createdAt must be an ISO-8601 instant`);
  const updatedAt = value['updatedAt'];
  if (!isInstant(updatedAt)) throw new Error(`${where} updatedAt must be an ISO-8601 instant`);
  const stamp = value['stamp'];
  if (!isRecord(stamp)) throw new Error(`${where} stamp must be an object`);
  for (const key of Object.keys(stamp)) {
    if (key !== 'counter' && key !== 'replica') {
      throw new Error(`${where} stamp has unexpected field "${key}"`);
    }
  }
  const counter = stamp['counter'];
  const writer = stamp['replica'];
  if (!isCounter(counter) || !isCardId(writer)) {
    throw new Error(`${where} stamp must hold a positive counter and a replica id`);
  }
  const seen = parseSeen(value['seen'], where);
  return Object.freeze({
    id,
    text,
    tags,
    createdAt,
    updatedAt,
    stamp: Object.freeze({ counter, replica: writer }),
    seen,
    deleted,
  });
}

/** Parse a replica snapshot that was already decoded from JSON. */
export function parseCardReplica(value: unknown): CardReplica {
  if (!isRecord(value)) throw new Error('a card replica must be an object');
  for (const key of Object.keys(value)) {
    if (key !== 'version' && key !== 'replica' && key !== 'cards') {
      throw new Error(`a card replica has unexpected field "${key}"`);
    }
  }
  if (value['version'] !== CARD_REPLICA_VERSION) {
    throw new Error(`a card replica must have version ${CARD_REPLICA_VERSION}`);
  }
  const replica = value['replica'];
  if (!isCardId(replica)) {
    throw new Error('a card replica needs a replica id matching [A-Za-z0-9][A-Za-z0-9._:-]*');
  }
  const raw = value['cards'];
  if (!Array.isArray(raw)) throw new Error('card replica cards must be an array');
  const cards: MemoryCard[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < raw.length; index += 1) {
    const card = parseCard(raw[index], `card ${index}`);
    if (ids.has(card.id)) throw new Error(`card replica repeats id "${card.id}"`);
    ids.add(card.id);
    cards.push(card);
  }
  cards.sort((left, right) => (left.id < right.id ? -1 : 1));
  return { version: CARD_REPLICA_VERSION, replica, cards };
}

/** Parse a replica snapshot from its JSON text. */
export function parseCardReplicaText(text: string): CardReplica {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('card replica is not valid JSON');
  }
  return parseCardReplica(value);
}

function inspectDraft(input: unknown): { draft?: CardDraft; problems: CardProblem[] } {
  if (!isRecord(input)) {
    return { problems: [{ kind: 'bad-field', detail: 'a card write must be an object' }] };
  }
  const problems: CardProblem[] = [];
  for (const key of Object.keys(input)) {
    if (key !== 'id' && key !== 'text' && key !== 'tags') {
      problems.push({ kind: 'bad-field', detail: `unexpected field "${key}"` });
    }
  }
  const id = input['id'];
  if (!isCardId(id)) {
    problems.push({ kind: 'bad-field', detail: 'id must match [A-Za-z0-9][A-Za-z0-9._:-]*' });
  }
  const text = input['text'];
  if (!nonBlank(text))
    problems.push({ kind: 'bad-field', detail: 'text must be a non-blank string' });
  let tags: readonly string[] = [];
  const rawTags = input['tags'];
  if (!Array.isArray(rawTags)) {
    problems.push({ kind: 'bad-field', detail: 'tags must be an array of non-blank strings' });
  } else {
    const collected: string[] = [];
    for (const tag of rawTags) {
      if (!nonBlank(tag)) {
        problems.push({ kind: 'bad-field', detail: 'tags must be an array of non-blank strings' });
        collected.length = 0;
        break;
      }
      if (collected.includes(tag)) {
        problems.push({ kind: 'bad-field', detail: `tags must not repeat "${tag}"` });
        collected.length = 0;
        break;
      }
      collected.push(tag);
    }
    tags = collected;
  }
  if (problems.length > 0) return { problems };
  return { draft: { id: id as string, text: text as string, tags }, problems };
}

/** The next logical counter of a replica: one above every counter its cards have seen. */
function nextCounter(cards: readonly MemoryCard[]): number {
  let highest = 0;
  for (const card of cards) {
    highest = Math.max(highest, card.stamp.counter);
    for (const counter of Object.values(card.seen)) highest = Math.max(highest, counter);
  }
  return highest + 1;
}

function without(cards: readonly MemoryCard[], id: string): MemoryCard[] {
  return cards.filter((card) => card.id !== id).slice();
}

function sorted(cards: readonly MemoryCard[]): readonly MemoryCard[] {
  return cards.slice().sort((left, right) => (left.id < right.id ? -1 : 1));
}

/**
 * Write a live card: create it, or replace the live one with the same id.
 *
 * The write bumps the replica's counter and records it in the card's `seen` vector under the
 * replica's own name. `createdAt` survives an edit; on a tombstone the write resurrects the card
 * with a fresh `updatedAt` and the original `createdAt`.
 */
export function putCard(replica: CardReplica, input: unknown, at: string): CardWriteOutcome {
  const { draft, problems } = inspectDraft(input);
  const found = problems.slice();
  if (!isInstant(at)) found.push({ kind: 'bad-field', detail: 'at must be an ISO-8601 instant' });
  if (draft === undefined || found.length > 0) return { ok: false, problems: found };
  const existing = replica.cards.find((card) => card.id === draft.id);
  const counter = nextCounter(replica.cards);
  const seen: Record<string, number> = { ...(existing?.seen ?? {}) };
  seen[replica.replica] = counter;
  const card: MemoryCard = Object.freeze({
    id: draft.id,
    text: draft.text,
    tags: Object.freeze(draft.tags.slice()),
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
    stamp: Object.freeze({ counter, replica: replica.replica }),
    seen: Object.freeze(seen),
    deleted: false,
  });
  const cards = sorted([...without(replica.cards, draft.id), card]);
  return {
    ok: true,
    replay: false,
    replica: Object.freeze({ version: CARD_REPLICA_VERSION, replica: replica.replica, cards }),
    card,
  };
}

/**
 * Forget a card: replace it with a tombstone whose text and tags are scrubbed.
 *
 * Forgetting an already forgotten card is a replay: the same replica object comes back unchanged,
 * so a retried request cannot bump a version or rewrite the tombstone's instant.
 */
export function forgetCard(replica: CardReplica, id: unknown, at: string): CardWriteOutcome {
  const problems: CardProblem[] = [];
  if (!isCardId(id)) {
    problems.push({
      kind: 'bad-field',
      detail: 'id must match [A-Za-z0-9][A-Za-z0-9._:-]*',
    });
  }
  if (!isInstant(at))
    problems.push({ kind: 'bad-field', detail: 'at must be an ISO-8601 instant' });
  if (problems.length > 0) return { ok: false, problems };
  const existing = replica.cards.find((card) => card.id === id);
  if (existing === undefined) {
    return { ok: false, problems: [{ kind: 'unknown-card', detail: `no card has id "${id}"` }] };
  }
  if (existing.deleted) return { ok: true, replay: true, replica, card: existing };
  const counter = nextCounter(replica.cards);
  const seen: Record<string, number> = { ...existing.seen };
  seen[replica.replica] = counter;
  const card: MemoryCard = Object.freeze({
    id: existing.id,
    text: '',
    tags: Object.freeze([]),
    createdAt: existing.createdAt,
    updatedAt: at,
    stamp: Object.freeze({ counter, replica: replica.replica }),
    seen: Object.freeze(seen),
    deleted: true,
  });
  const cards = sorted([...without(replica.cards, existing.id), card]);
  return {
    ok: true,
    replay: false,
    replica: Object.freeze({ version: CARD_REPLICA_VERSION, replica: replica.replica, cards }),
    card,
  };
}

/** Whether vector `left` is at least as new as `right` in every replica entry. */
function dominates(left: CardSeen, right: CardSeen): boolean {
  for (const [key, counter] of Object.entries(right)) {
    if ((left[key] ?? 0) < counter) return false;
  }
  return true;
}

function compareStamps(left: CardStamp, right: CardStamp): number {
  if (left.counter !== right.counter) return left.counter < right.counter ? -1 : 1;
  if (left.replica === right.replica) return 0;
  return left.replica < right.replica ? -1 : 1;
}

function settleConflict(
  local: MemoryCard,
  remote: MemoryCard,
): { readonly conflict: CardConflict; readonly card: MemoryCard } {
  let card: MemoryCard;
  let resolution: ConflictResolution;
  if (local.deleted !== remote.deleted) {
    card = local.deleted ? local : remote;
    resolution = 'delete-wins';
  } else {
    const order = compareStamps(local.stamp, remote.stamp);
    if (order !== 0) {
      card = order > 0 ? local : remote;
      resolution = 'newer-stamp';
    } else {
      // Two different contents under the identical stamp is a corrupt replica pair; pick the
      // lexicographically smaller canonical form so both sides still converge deterministically.
      card = canonicalCard(local) <= canonicalCard(remote) ? local : remote;
      resolution = 'content-order';
    }
  }
  return {
    conflict: { id: card.id, local, remote, winner: card.stamp, resolution },
    card,
  };
}

/** A replica whose cards equal `cards`, carrying the given replica name. */
function snapshot(replica: string, cards: readonly MemoryCard[]): CardReplica {
  return { version: CARD_REPLICA_VERSION, replica, cards: sorted(cards) };
}

/**
 * Merge two replicas: state-based convergence with conflicts reported.
 *
 * The arguments are symmetric in everything that decides a card; only the report names them
 * `local` and `remote`. `appliedToLocal` lists ids the local replica took from the remote one,
 * `appliedToRemote` lists ids the remote took from the local one, `inSync` lists ids both already
 * agreed on, and `conflicts` lists ids both had edited concurrently (including the resolution).
 *
 * Merging the same pair of replica names is refused: a replica cannot be its own peer, and an
 * identical name would let two different snapshots claim the same stamp.
 */
export function mergeCardReplicas(local: CardReplica, remote: CardReplica): MergeOutcome {
  if (local.replica === remote.replica) {
    throw new Error(`a merge needs two distinct replica ids, got "${local.replica}" on both sides`);
  }
  const localById = new Map(local.cards.map((card) => [card.id, card]));
  const remoteById = new Map(remote.cards.map((card) => [card.id, card]));
  const ids = [...new Set([...localById.keys(), ...remoteById.keys()])].sort();
  const appliedToLocal: string[] = [];
  const appliedToRemote: string[] = [];
  const inSync: string[] = [];
  const conflicts: CardConflict[] = [];
  const merged: MemoryCard[] = [];
  for (const id of ids) {
    const mine = localById.get(id);
    const theirs = remoteById.get(id);
    if (mine === undefined) {
      appliedToLocal.push(id);
      merged.push(theirs as MemoryCard);
      continue;
    }
    if (theirs === undefined) {
      appliedToRemote.push(id);
      merged.push(mine);
      continue;
    }
    if (canonicalContent(mine) === canonicalContent(theirs)) {
      inSync.push(id);
      merged.push(joinMeta(mine, theirs));
      continue;
    }
    const mineAhead = dominates(mine.seen, theirs.seen) && !dominates(theirs.seen, mine.seen);
    const theirsAhead = dominates(theirs.seen, mine.seen) && !dominates(mine.seen, theirs.seen);
    if (mineAhead) {
      appliedToRemote.push(id);
      merged.push(mine);
    } else if (theirsAhead) {
      appliedToLocal.push(id);
      merged.push(theirs);
    } else {
      const settled = settleConflict(mine, theirs);
      conflicts.push(settled.conflict);
      if (settled.card === mine) appliedToRemote.push(id);
      else appliedToLocal.push(id);
      merged.push(settled.card);
    }
  }
  return {
    local: snapshot(local.replica, merged),
    remote: snapshot(remote.replica, merged),
    report: {
      appliedToLocal: Object.freeze(appliedToLocal),
      appliedToRemote: Object.freeze(appliedToRemote),
      inSync: Object.freeze(inSync),
      conflicts: Object.freeze(conflicts),
    },
  };
}
