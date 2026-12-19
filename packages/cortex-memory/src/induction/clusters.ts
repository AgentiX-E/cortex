/**
 * Deterministic clustering and dual-space collision scan for System 2.
 *
 * Two-stage DBSCAN per domain mirrors DCPM's preprocessing phase (semantic coarse
 * cluster, then a tighter sub-cluster), and the cross-domain sweeper looks for
 * pairs whose **behavioural** descriptors are similar while their **semantic**
 * descriptors are dissimilar (the two thresholds are separate; a redundant pair is
 * similar in both spaces and is not a collision). Union-find groups colliding
 * schemas into clusters feeding core-schema induction.
 *
 * No embedding model is called here: points and vectors are supplied by the caller
 * so the same code runs in tests, in the browser worker and with any provider.
 */

/** A named vector point. */
export type VectorPoint = {
  readonly id: string;
  readonly vector: readonly number[];
};

/** Options for {@link clusterPoints}. */
export type ClusterOptions = {
  /** Neighbourhood radius (Euclidean). Finite > 0. */
  readonly epsilon: number;
  /** Minimum points in a neighbourhood. Integer >= 1. */
  readonly minSamples: number;
};

/** One cluster: id `cluster:<first member>` plus members in input order. */
export type PointCluster = {
  readonly id: string;
  readonly members: readonly string[];
};

/** Clustering outcome. */
export type ClusterResult = {
  readonly clusters: readonly PointCluster[];
  readonly noise: readonly string[];
};

/** A schema candidate with both descriptor spaces. */
export type CollisionCandidate = {
  readonly id: string;
  readonly domain: string;
  readonly semantic: readonly number[];
  readonly behavioral: readonly number[];
};

/** Options for {@link dualSpaceCollisions}. */
export type CollisionOptions = {
  /** Behavioural cosine above which two schemas collide. In (0, 1]; default 0.72. */
  readonly behavioralThreshold?: number;
  /** Semantic cosine below which two schemas are considered dissimilar. In [0, 1); default 0.40. */
  readonly semanticThreshold?: number;
};

/** One collision cluster with at least two domains. */
export type CollisionCluster = {
  readonly id: string;
  readonly members: readonly string[];
};

/** Collision scan result. */
export type CollisionResult = {
  readonly pairs: number;
  readonly clusters: readonly CollisionCluster[];
};

function validatePoints(points: readonly VectorPoint[]): number {
  const seen = new Set<string>();
  let dimensions = -1;
  for (const point of points) {
    if (point.id.trim().length === 0) {
      throw new Error('induction: point id must be a non-empty string');
    }
    if (seen.has(point.id)) {
      throw new Error(`induction: duplicate point id ${JSON.stringify(point.id)}`);
    }
    seen.add(point.id);
    if (point.vector.length === 0) {
      throw new Error(`induction: vector for ${point.id} must be non-empty`);
    }
    if (dimensions === -1) dimensions = point.vector.length;
    if (point.vector.length !== dimensions) {
      throw new Error('induction: all vectors must share one dimensionality');
    }
    for (const value of point.vector) {
      if (!Number.isFinite(value)) {
        throw new Error(`induction: vector for ${point.id} must be finite`);
      }
    }
  }
  return dimensions;
}

function distance(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const delta = (a[i] as number) - (b[i] as number);
    sum += delta * delta;
  }
  return Math.sqrt(sum);
}

function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] as number;
    const y = b[i] as number;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / Math.sqrt(na * nb);
}

/**
 * DBSCAN over `points` in input order. Deterministic: the iteration order is the
 * input order, so equal-distance neighbours are visited in the same order on every
 * run. Returns clusters and noise points (ids).
 */
export function clusterPoints(
  points: readonly VectorPoint[],
  options: ClusterOptions,
): ClusterResult {
  if (!Number.isFinite(options.epsilon) || options.epsilon <= 0) {
    throw new Error('induction: epsilon must be a finite positive number');
  }
  if (!Number.isInteger(options.minSamples) || options.minSamples < 1) {
    throw new Error('induction: minSamples must be an integer >= 1');
  }
  validatePoints(points);
  const n = points.length;
  const visited = new Array<boolean>(n).fill(false);
  const assignment = new Array<number>(n).fill(-1);
  const noiseFlag = new Array<boolean>(n).fill(false);
  const clusters: string[][] = [];

  const neighboursOf = (index: number): number[] => {
    const out: number[] = [];
    const origin = points[index]!.vector;
    for (let j = 0; j < n; j += 1) {
      if (distance(origin, points[j]!.vector) <= options.epsilon) out.push(j);
    }
    return out;
  };

  for (let i = 0; i < n; i += 1) {
    if (visited[i]) continue;
    visited[i] = true;
    const neighbours = neighboursOf(i);
    if (neighbours.length < options.minSamples) {
      noiseFlag[i] = true;
      continue;
    }
    const clusterIndex = clusters.length;
    const members: string[] = [];
    clusters.push(members);
    assignment[i] = clusterIndex;
    const queue = [...neighbours];
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const q = queue[cursor] as number;
      if (!visited[q]) {
        visited[q] = true;
        const qNeighbours = neighboursOf(q);
        if (qNeighbours.length >= options.minSamples) queue.push(...qNeighbours);
      }
      if (assignment[q] === -1) {
        assignment[q] = clusterIndex;
        noiseFlag[q] = false;
      }
    }
  }
  for (let i = 0; i < n; i += 1) {
    const cluster = assignment[i] as number;
    if (cluster >= 0) {
      clusters[cluster]!.push(points[i]!.id);
    }
  }
  const noise: string[] = [];
  for (let i = 0; i < n; i += 1) {
    if (assignment[i] === -1 && noiseFlag[i]) noise.push(points[i]!.id);
  }
  return {
    clusters: clusters.map((members) => ({ id: `cluster:${members[0]}`, members })),
    noise,
  };
}

/**
 * Two-stage clustering: a coarse pass at `epsilon1`, then a tighter pass at
 * `epsilon2` inside each coarse cluster. Points that fall out of every fine
 * cluster are reported as noise.
 */
export function clusterTwoStage(
  points: readonly VectorPoint[],
  options: {
    readonly epsilon1: number;
    readonly epsilon2: number;
    readonly minSamples: number;
  },
): ClusterResult {
  const first = clusterPoints(points, {
    epsilon: options.epsilon1,
    minSamples: options.minSamples,
  });
  const byId = new Map(points.map((point) => [point.id, point]));
  const clusters: PointCluster[] = [];
  const noise: string[] = [...first.noise];
  for (const cluster of first.clusters) {
    const members = cluster.members.map((id) => byId.get(id)!);
    const refined = clusterPoints(members, {
      epsilon: options.epsilon2,
      minSamples: options.minSamples,
    });
    clusters.push(...refined.clusters);
    noise.push(...refined.noise);
  }
  return { clusters, noise };
}

/**
 * Dual-space collision scan: pairs in different domains with
 * `cos(behavioral) > behavioralThreshold` and `cos(semantic) < semanticThreshold`
 * are collided; union-find aggregates the pairs; clusters with fewer than two
 * distinct domains are dropped.
 */
export function dualSpaceCollisions(
  candidates: readonly CollisionCandidate[],
  options: CollisionOptions = {},
): CollisionResult {
  const behavioralThreshold =
    options.behavioralThreshold === undefined ? 0.72 : options.behavioralThreshold;
  if (
    !Number.isFinite(behavioralThreshold) ||
    behavioralThreshold <= 0 ||
    behavioralThreshold > 1
  ) {
    throw new Error('induction: behavioralThreshold must be in (0, 1]');
  }
  const semanticThreshold =
    options.semanticThreshold === undefined ? 0.4 : options.semanticThreshold;
  if (!Number.isFinite(semanticThreshold) || semanticThreshold < 0 || semanticThreshold >= 1) {
    throw new Error('induction: semanticThreshold must be in [0, 1)');
  }
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (candidate.id.trim().length === 0 || candidate.domain.trim().length === 0) {
      throw new Error('induction: candidate id and domain must be non-empty');
    }
    if (seen.has(candidate.id)) {
      throw new Error(`induction: duplicate candidate id ${JSON.stringify(candidate.id)}`);
    }
    seen.add(candidate.id);
    if (candidate.semantic.length === 0 || candidate.behavioral.length === 0) {
      throw new Error('induction: candidate vectors must be non-empty');
    }
    if (
      candidate.semantic.length !== (candidates[0] as CollisionCandidate).semantic.length ||
      candidate.behavioral.length !== (candidates[0] as CollisionCandidate).behavioral.length
    ) {
      throw new Error('induction: candidate vectors must share one dimensionality per space');
    }
    for (const value of [...candidate.semantic, ...candidate.behavioral]) {
      if (!Number.isFinite(value)) {
        throw new Error('induction: candidate vectors must be finite');
      }
    }
  }
  const parent = candidates.map((_, index) => index);
  const find = (index: number): number => {
    let cursor = index;
    while (parent[cursor] !== cursor) {
      parent[cursor] = parent[parent[cursor] as number] as number;
      cursor = parent[cursor] as number;
    }
    return cursor;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  let pairs = 0;
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const a = candidates[i] as CollisionCandidate;
      const b = candidates[j] as CollisionCandidate;
      if (a.domain === b.domain) continue;
      if (
        cosine(a.behavioral, b.behavioral) > behavioralThreshold &&
        cosine(a.semantic, b.semantic) < semanticThreshold
      ) {
        pairs += 1;
        union(i, j);
      }
    }
  }
  const groups = new Map<number, CollisionCandidate[]>();
  for (let i = 0; i < candidates.length; i += 1) {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(candidates[i] as CollisionCandidate);
  }
  const clusters: CollisionCluster[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const ids = members.map((member) => member.id);
    clusters.push({ id: `collision:${ids.join('+')}`, members: ids });
  }
  return { pairs, clusters };
}
