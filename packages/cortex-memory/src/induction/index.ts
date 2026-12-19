/** Opt-in nightly induction (DCPM System 2 schema/intention/core-schema engine). */
export {
  InductionGraph,
  type InductionEdge,
  type InductionNode,
  type InductionNodeKind,
} from './graph.js';
export {
  clusterPoints,
  clusterTwoStage,
  dualSpaceCollisions,
  type ClusterOptions,
  type ClusterResult,
  type CollisionCandidate,
  type CollisionCluster,
  type CollisionOptions,
  type CollisionResult,
  type PointCluster,
  type VectorPoint,
} from './clusters.js';
export {
  NightlyInduction,
  type InductionCensus,
  type InductionFact,
  type InductionRunInput,
  type NightlyInductionOptions,
} from './engine.js';
