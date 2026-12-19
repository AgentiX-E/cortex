/**
 * The independent graph `𝒢` for DCPM-style nightly induction.
 *
 * It is deliberately separate from the typed retrieval edges and from
 * `MemoryGraph`: `expandTyped` refuses to traverse `supersedes` edges because the
 * older fact is not current, and the same rule forbids quietly attaching schema or
 * intention nodes to the retrieval edge set. A node removed here is removed with
 * its incident edges (cascade), so a deletion is verifiable in-degree as well as
 * out-degree.
 */

/** The three node kinds DCPM's System 2 produces. */
export type InductionNodeKind = 'schema' | 'intention' | 'core-schema';

/** One induced node. */
export type InductionNode = {
  readonly id: string;
  readonly kind: InductionNodeKind;
  readonly text: string;
  readonly domain: string;
  readonly evidence: readonly string[];
  readonly createdAt: number;
};

/** One undirected edge in the induction graph. */
export type InductionEdge = {
  readonly from: string;
  readonly to: string;
};

function requireText(name: string, value: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`induction: ${name} must be a non-empty string`);
  }
}

/** Node/edge store for induced (System 2) knowledge. Deterministic, no I/O. */
export class InductionGraph {
  readonly #nodes = new Map<string, InductionNode>();
  readonly #edges: InductionEdge[] = [];
  readonly #edgeKeys = new Set<string>();

  /**
   * Insert a node. Returns `true` when inserted and `false` when an identical node
   * already exists (idempotent re-run). A differing payload for an existing id is
   * an error rather than a silent overwrite.
   */
  addNode(node: InductionNode): boolean {
    requireText('node id', node.id);
    requireText('node text', node.text);
    requireText('node domain', node.domain);
    if (node.kind !== 'schema' && node.kind !== 'intention' && node.kind !== 'core-schema') {
      throw new Error(`induction: unknown node kind ${JSON.stringify(node.kind)}`);
    }
    if (!Number.isFinite(node.createdAt)) {
      throw new Error('induction: node createdAt must be finite');
    }
    for (const id of node.evidence) requireText('evidence id', id);
    const existing = this.#nodes.get(node.id);
    if (existing !== undefined) {
      // `createdAt` records when the knowledge was first induced; a later nightly
      // run over the same evidence must be a no-op rather than a conflict.
      const same =
        existing.kind === node.kind &&
        existing.text === node.text &&
        existing.domain === node.domain &&
        existing.evidence.length === node.evidence.length &&
        existing.evidence.every((value, index) => value === node.evidence[index]);
      if (!same) {
        throw new Error(
          `induction: node ${JSON.stringify(node.id)} already exists with a different payload`,
        );
      }
      return false;
    }
    this.#nodes.set(node.id, {
      id: node.id,
      kind: node.kind,
      text: node.text,
      domain: node.domain,
      evidence: [...node.evidence],
      createdAt: node.createdAt,
    });
    return true;
  }

  /** Add an undirected edge. Self-loops and duplicates are refused (`false`). */
  addEdge(from: string, to: string): boolean {
    if (!this.#nodes.has(from)) {
      throw new Error(`induction: edge endpoint ${JSON.stringify(from)} is unknown`);
    }
    if (!this.#nodes.has(to)) {
      throw new Error(`induction: edge endpoint ${JSON.stringify(to)} is unknown`);
    }
    if (from === to) return false;
    const key = from < to ? `${from}\u0000${to}` : `${to}\u0000${from}`;
    if (this.#edgeKeys.has(key)) return false;
    this.#edgeKeys.add(key);
    this.#edges.push({ from, to });
    return true;
  }

  has(id: string): boolean {
    return this.#nodes.has(id);
  }

  node(id: string): InductionNode | undefined {
    const found = this.#nodes.get(id);
    if (found === undefined) return undefined;
    return { ...found, evidence: [...found.evidence] };
  }

  nodes(): readonly InductionNode[] {
    return [...this.#nodes.values()].map((node) => ({
      ...node,
      evidence: [...node.evidence],
    }));
  }

  edges(): readonly InductionEdge[] {
    return this.#edges.map((edge) => ({ ...edge }));
  }

  /** Remove a node and every incident edge. Returns the number of edges removed. */
  deleteNode(id: string): number {
    if (!this.#nodes.has(id)) return 0;
    this.#nodes.delete(id);
    const kept: InductionEdge[] = [];
    let removed = 0;
    for (const edge of this.#edges) {
      if (edge.from === id || edge.to === id) {
        removed += 1;
        const key =
          edge.from < edge.to ? `${edge.from}\u0000${edge.to}` : `${edge.to}\u0000${edge.from}`;
        this.#edgeKeys.delete(key);
      } else {
        kept.push(edge);
      }
    }
    this.#edges.length = 0;
    this.#edges.push(...kept);
    return removed;
  }

  size(): number {
    return this.#nodes.size;
  }

  edgeCount(): number {
    return this.#edges.length;
  }
}
