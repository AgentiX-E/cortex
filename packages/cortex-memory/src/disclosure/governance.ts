/**
 * Governance over stored facts: who owns a record, which version it is, and who may read it.
 *
 * ## What this answers that the boundary does not
 *
 * `DisclosureSession` answers where a row may live (`visibility`) and which store a task reads.
 * The competitor table names the other question against Memory Hub governance (TencentDB Agent
 * Memory / MemOS 2.0): who owns a record, which version it is, and who may read it. None of the
 * three is a second copy of the sentence; each is read from what the write path already recorded:
 *
 * - **owner** is stamped on the row at admission (`TriageWriterOptions.owner`, forwarded from
 *   `DisclosureSessionOptions.owner`) and never rewritten: a record does not change owner because
 *   it was confirmed or shared.
 * - **version** is the counter `TriageWriter` bumps on every stored change -- `admit` writes `1`,
 *   `revise`, `setStale`, `promote` and `release` write the next one, and a retry or a refused
 *   edit writes nothing. A row from before the field existed reads as version `1`.
 * - **permission** is derived by `mayRead` rather than stored: a private row is readable only by
 *   its owner on a private task; a shared row by any shared task and by its owner on either task;
 *   a private row with no recorded owner is denied -- fail closed, because no one can prove the
 *   grant when the store cannot say whose memory the row is.
 *
 * ## What it refuses
 *
 * It never returns the wording and never invents a field from a value of the wrong shape: a blank
 * or non-string owner is `undefined`, a version that is not a positive integer is `1`, and a value
 * that is not an object with a string id is not a row at all. When the same id appears twice --
 * the trace a promotion leaves when its delete fails -- the higher version wins, because that is
 * the newer write; on a tie the first row wins, which is the owner's copy the read side prefers.
 */

/**
 * One record's governance: who owns it, which version the store holds, where it lives, and whether
 * it still answers.
 *
 * `state` is `stale` for a confirmed fact withdrawn pending review (`TriageWriter.setStale`); an
 * erased id is not a record and does not appear -- its erasure record is the deletion log.
 */
export type RecordGovernance = {
  readonly id: string;
  readonly owner: string | undefined;
  readonly version: number;
  readonly scope: 'private' | 'shared';
  readonly state: 'live' | 'stale';
};

/** Who is asking: a named principal and the task scope they are acting on. */
export type GovernanceReader = {
  readonly principal: string;
  readonly task: 'private' | 'shared';
};

/**
 * The governed view of stored rows, sorted by id, one entry per record.
 *
 * The input is the raw values both stores returned, because governance reads records rather than
 * evidence: a stale row is filtered out of answers by the read side and must still be visible here.
 */
export function governanceOf(values: readonly unknown[]): readonly RecordGovernance[] {
  const byId = new Map<string, RecordGovernance>();
  for (const value of values) {
    if (typeof value !== 'object' || value === null) continue;
    const row = value as Record<string, unknown>;
    if (typeof row.id !== 'string') continue;
    const record = governanceRecord(row.id, row);
    const seen = byId.get(record.id);
    if (seen === undefined || record.version > seen.version) byId.set(record.id, record);
  }
  return [...byId.values()].sort((left, right) => (left.id < right.id ? -1 : 1));
}

/**
 * Whether a reader may see a governed record.
 *
 * This is the permission answer the boundary alone could not give: `ReadSideAssembler` knows which
 * store a task reads, not whose memory a private row is. A private row without a recorded owner is
 * denied to every reader; a shared row is readable by any shared task regardless of owner, because
 * publishing to the shared store is already a decision about other people reading it.
 */
export function mayRead(record: RecordGovernance, reader: GovernanceReader): boolean {
  if (record.scope === 'shared') {
    return (
      reader.task === 'shared' || (record.owner !== undefined && reader.principal === record.owner)
    );
  }
  return (
    record.owner !== undefined && reader.task === 'private' && reader.principal === record.owner
  );
}

/** Read the three governance fields off one stored row, defaulting anything unreadable honestly. */
function governanceRecord(id: string, row: Record<string, unknown>): RecordGovernance {
  const owner = typeof row.owner === 'string' && row.owner.trim() !== '' ? row.owner : undefined;
  const version =
    typeof row.version === 'number' && Number.isInteger(row.version) && row.version >= 1
      ? row.version
      : 1;
  return {
    id,
    owner,
    version,
    scope: row.visibility === 'shared' ? 'shared' : 'private',
    state: row.stale === true ? 'stale' : 'live',
  };
}
