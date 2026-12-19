/** Opt-in co-evolution loop (CoEvo-Mem-style alternating router/memory updates). */
export {
  AlternatingSchedule,
  type AlternatingScheduleCensus,
  type AlternatingScheduleOptions,
  type CoevolutionPhase,
} from './schedule.js';
export {
  GatedResidualRouter,
  type GatedResidualRouterOptions,
  type RouterCensus,
  type RouterUpdate,
} from './router.js';
export {
  propagateRelationCredit,
  type CreditGraphEdge,
  type RelationCreditOptions,
  type RelationKind,
} from './credit.js';
export {
  CoEvoLoop,
  type CoEvoCensus,
  type CoEvoLoopOptions,
  type ObserveQueryInput,
  type QueryReceipt,
  type SettleInput,
  type SettlementReadout,
} from './loop.js';
