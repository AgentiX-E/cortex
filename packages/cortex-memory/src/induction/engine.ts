/**
 * The nightly induction engine (DCPM System 2): facts → schemas → intentions →
 * dual-space collision scan → core schemas, all written to an independent graph.
 *
 * Properties the engine is built to hold:
 *
 *   - **Injected clock.** `run({ now })` requires a finite epoch millisecond; there
 *     is no `Date.now()` in this module, so a replay with the same input and the
 *     same `now` produces the same bytes.
 *   - **Idempotent.** Schema ids are derived from their evidence ids, intention ids
 *     from the domain, core ids from member schema ids. Running twice on the same
 *     facts adds nothing the second time and reports the same totals.
 *   - **Read-only on System 1.** Facts retired by a supersedes receipt are skipped
 *     (`supersededFacts`); the engine never writes a fact back and never calls
 *     `consolidate`. Deleting an induced node cascades through its edges.
 *   - **No second retriever.** Nodes live in `InductionGraph`, never in the typed
 *     retrieval edge set that `expandTyped` walks.
 */
import type { CortexSpan, CortexTelemetry } from '@agentix-e/cortex-core/observability';
import { InductionGraph, type InductionNode } from './graph.js';
import { clusterTwoStage, dualSpaceCollisions, type CollisionCandidate } from './clusters.js';
import {
  createMemoryObserver,
  errorTypeOf,
  MEMORY_SIGNALS,
  type MemoryObserver,
} from '../observe.js';

/** One fact offered to the nightly engine. */
export type InductionFact = {
  readonly id: string;
  readonly domain: string;
  readonly text: string;
  /** Semantic embedding (the DBSCAN space and the semantic collision space). */
  readonly vector: readonly number[];
  /** Behavioural descriptor; defaults to `vector`. */
  readonly behavioral?: readonly number[];
};

/** Options for {@link NightlyInduction}. */
export type NightlyInductionOptions = {
  /** Graph to write to; defaults to a fresh one. */
  readonly graph?: InductionGraph;
  /** Coarse DBSCAN radius. Default 0.35. */
  readonly epsilon1?: number;
  /** Fine DBSCAN radius. Default 0.25. */
  readonly epsilon2?: number;
  /** DBSCAN min samples. Default 3. */
  readonly minSamples?: number;
  /** Behavioural collision threshold. Default 0.72. */
  readonly behavioralThreshold?: number;
  /** Semantic dissimilarity threshold. Default 0.40. */
  readonly semanticThreshold?: number;
  /** Structured observation; absent means the shared no-op and no span allocation. */
  readonly telemetry?: CortexTelemetry;
};

/** Input to one nightly run. */
export type InductionRunInput = {
  readonly facts: readonly InductionFact[];
  /** Injected epoch millisecond; required. */
  readonly now: number;
  /** Fact ids already retired by System 1 supersedes receipts. */
  readonly supersededFacts?: readonly string[];
};

/** Observable state of the engine. */
export type InductionCensus = {
  readonly schemas: number;
  readonly intentions: number;
  readonly coreSchemas: number;
  readonly collisions: number;
  readonly runs: number;
  readonly lastRunAt: number | null;
};

function centroid(vectors: readonly (readonly number[])[]): number[] {
  const dimensions = (vectors[0] as readonly number[]).length;
  const out = new Array<number>(dimensions).fill(0);
  for (const vector of vectors) {
    for (let dim = 0; dim < dimensions; dim += 1) {
      out[dim] = (out[dim] as number) + (vector[dim] as number) / vectors.length;
    }
  }
  return out;
}

function dominantDomain(facts: readonly InductionFact[]): string {
  const counts = new Map<string, number>();
  for (const fact of facts) counts.set(fact.domain, (counts.get(fact.domain) ?? 0) + 1);
  // Map keys are distinct, so the domain tie-break never compares equal keys.
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return (ranked[0] as [string, number])[0];
}

function validateFacts(facts: readonly InductionFact[]): void {
  const seen = new Set<string>();
  for (const fact of facts) {
    if (fact.id.trim().length === 0) {
      throw new Error('induction: fact id must be a non-empty string');
    }
    if (seen.has(fact.id)) {
      throw new Error(`induction: duplicate fact id ${JSON.stringify(fact.id)}`);
    }
    seen.add(fact.id);
    if (fact.domain.trim().length === 0) {
      throw new Error('induction: fact domain must be a non-empty string');
    }
    if (fact.text.trim().length === 0) {
      throw new Error('induction: fact text must be a non-empty string');
    }
    if (fact.vector.length === 0) {
      throw new Error('induction: fact vector must be non-empty');
    }
  }
}

/** Nightly System 2 engine. */
export class NightlyInduction {
  readonly #graph: InductionGraph;
  readonly #observer: MemoryObserver;
  readonly #epsilon1: number;
  readonly #epsilon2: number;
  readonly #minSamples: number;
  readonly #behavioralThreshold: number;
  readonly #semanticThreshold: number;
  #runs = 0;
  #lastRunAt: number | null = null;
  #collisions = 0;

  constructor(options: NightlyInductionOptions = {}) {
    this.#graph = options.graph ?? new InductionGraph();
    this.#observer = createMemoryObserver(options.telemetry);
    this.#epsilon1 = options.epsilon1 === undefined ? 0.35 : options.epsilon1;
    this.#epsilon2 = options.epsilon2 === undefined ? 0.25 : options.epsilon2;
    const minSamples = options.minSamples === undefined ? 3 : options.minSamples;
    this.#minSamples = minSamples;
    this.#behavioralThreshold =
      options.behavioralThreshold === undefined ? 0.72 : options.behavioralThreshold;
    this.#semanticThreshold =
      options.semanticThreshold === undefined ? 0.4 : options.semanticThreshold;
    // Validate the numeric knobs once at construction through the same guards the
    // clustering functions use (a bad threshold should not wait for first run).
    if (!Number.isFinite(this.#epsilon1) || this.#epsilon1 <= 0) {
      throw new Error('induction: epsilon1 must be a finite positive number');
    }
    if (!Number.isFinite(this.#epsilon2) || this.#epsilon2 <= 0) {
      throw new Error('induction: epsilon2 must be a finite positive number');
    }
    if (!Number.isInteger(this.#minSamples) || this.#minSamples < 1) {
      throw new Error('induction: minSamples must be an integer >= 1');
    }
    if (
      !Number.isFinite(this.#behavioralThreshold) ||
      this.#behavioralThreshold <= 0 ||
      this.#behavioralThreshold > 1
    ) {
      throw new Error('induction: behavioralThreshold must be in (0, 1]');
    }
    if (
      !Number.isFinite(this.#semanticThreshold) ||
      this.#semanticThreshold < 0 ||
      this.#semanticThreshold >= 1
    ) {
      throw new Error('induction: semanticThreshold must be in [0, 1)');
    }
  }

  /** The graph this engine writes to. */
  graph(): InductionGraph {
    return this.#graph;
  }

  /** One nightly pass over `facts` at injected time `now`. */
  run(input: InductionRunInput): InductionCensus {
    const span = this.#observer.span(MEMORY_SIGNALS.consolidateSpan, {
      'cortex.items.in': input.facts.length,
    });
    try {
      const result = this.#runObserved(input, span);
      span.setAttribute('cortex.outcome', 'ok');
      span.setStatus('ok');
      return result;
    } catch (error) {
      span.setAttribute('cortex.outcome', 'error');
      span.setAttribute('error.type', errorTypeOf(error));
      span.setStatus('error', 'consolidate-failed');
      throw error;
    } finally {
      span.end();
    }
  }

  /** The body of {@link run}, below the `cortex.memory.consolidate` span. */
  #runObserved(input: InductionRunInput, span: CortexSpan): InductionCensus {
    if (!Number.isFinite(input.now)) {
      throw new Error('induction: now must be a finite epoch millisecond');
    }
    validateFacts(input.facts);
    const retired = new Set(input.supersededFacts ?? []);
    const active = input.facts.filter((fact) => !retired.has(fact.id));
    const now = input.now;
    this.#runs += 1;
    this.#lastRunAt = now;
    this.#collisions = 0;
    span.setAttribute('cortex.items.out', active.length);
    span.setAttribute('cortex.removed', input.facts.length - active.length);
    span.setAttribute('cortex.merged', 0);
    if (active.length === 0) return this.census();

    const clustered = clusterTwoStage(
      active.map((fact) => ({ id: fact.id, vector: fact.vector })),
      { epsilon1: this.#epsilon1, epsilon2: this.#epsilon2, minSamples: this.#minSamples },
    );
    span.setAttribute(
      'cortex.merged',
      clustered.clusters.reduce((total, cluster) => total + cluster.members.length - 1, 0),
    );
    const byId = new Map(active.map((fact) => [fact.id, fact]));
    const schemaFacts: {
      nodeId: string;
      domain: string;
      facts: InductionFact[];
    }[] = [];
    for (const cluster of clustered.clusters) {
      // Evidence ids are unique (validated), so ties cannot occur.
      const facts = cluster.members
        .map((id) => byId.get(id)!)
        .sort((a, b) => (a.id < b.id ? -1 : 1));
      const domain = dominantDomain(facts);
      const nodeId = `schema:${domain}:${facts.map((fact) => fact.id).join('+')}`;
      const node: InductionNode = {
        id: nodeId,
        kind: 'schema',
        text: `schema(${domain}): ${facts.map((fact) => fact.text).join(' / ')}`,
        domain,
        evidence: facts.map((fact) => fact.id),
        createdAt: now,
      };
      this.#graph.addNode(node);
      schemaFacts.push({ nodeId, domain, facts });
    }

    // Intentions: co-equal with schemas, one per domain that has a schema.
    const schemasByDomain = new Map<string, string[]>();
    for (const schema of schemaFacts) {
      if (!schemasByDomain.has(schema.domain)) schemasByDomain.set(schema.domain, []);
      schemasByDomain.get(schema.domain)!.push(schema.nodeId);
    }
    for (const [domain, schemaIds] of [...schemasByDomain.entries()].sort((a, b) =>
      a[0] < b[0] ? -1 : 1,
    )) {
      const sorted = [...schemaIds].sort();
      const intentionId = `intention:${domain}`;
      this.#graph.addNode({
        id: intentionId,
        kind: 'intention',
        text: `intention(${domain})`,
        domain,
        evidence: sorted,
        createdAt: now,
      });
      for (const schemaId of sorted) this.#graph.addEdge(schemaId, intentionId);
    }

    // Dual-space collision scan across domains on the schemas just induced.
    const candidates: CollisionCandidate[] = schemaFacts.map(({ nodeId, domain, facts }) => ({
      id: nodeId,
      domain,
      semantic: centroid(facts.map((fact) => fact.vector)),
      behavioral: centroid(facts.map((fact) => fact.behavioral ?? fact.vector)),
    }));
    const collisions = dualSpaceCollisions(candidates, {
      behavioralThreshold: this.#behavioralThreshold,
      semanticThreshold: this.#semanticThreshold,
    });
    this.#collisions = collisions.pairs;
    const evidenceBySchema = new Map(
      schemaFacts.map((schema) => [schema.nodeId, schema.facts.map((fact) => fact.id)]),
    );
    for (const cluster of collisions.clusters) {
      const sorted = [...cluster.members].sort();
      const coreId = `core:${sorted.join('+')}`;
      const evidence = [
        ...new Set(sorted.flatMap((schemaId) => evidenceBySchema.get(schemaId) as string[])),
      ].sort();
      this.#graph.addNode({
        id: coreId,
        kind: 'core-schema',
        text: `core(${sorted.join(' + ')})`,
        domain: 'cross-domain',
        evidence,
        createdAt: now,
      });
      for (const schemaId of sorted) this.#graph.addEdge(coreId, schemaId);
    }

    return this.census();
  }

  census(): InductionCensus {
    let schemas = 0;
    let intentions = 0;
    let coreSchemas = 0;
    for (const node of this.#graph.nodes()) {
      if (node.kind === 'schema') schemas += 1;
      else if (node.kind === 'intention') intentions += 1;
      else coreSchemas += 1;
    }
    return {
      schemas,
      intentions,
      coreSchemas,
      collisions: this.#collisions,
      runs: this.#runs,
      lastRunAt: this.#lastRunAt,
    };
  }
}
