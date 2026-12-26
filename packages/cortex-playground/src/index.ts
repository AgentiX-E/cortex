/**
 * cortex-playground — the portal over cortex ingestion and the kernel.
 *
 * Three surfaces, all pure and all validated by name: the closed component catalogue that refuses
 * anything a generated view is not allowed to draw, the capability map that copies each capability
 * ledger row into one tile, and the approval token whose replay is idempotent.
 */

export {
  BADGE_TONES,
  COMPONENT_CATALOGUE,
  COMPONENT_KINDS,
  escapeHtml,
  renderComponent,
  validateComponent,
} from './components.js';
export type {
  BadgeTone,
  ComponentKind,
  ComponentRefusal,
  ComponentRefusalKind,
  ComponentSpec,
  ComponentVerdict,
  PropSpec,
  PropType,
  RenderOutcome,
  TreeNode,
} from './components.js';

export {
  CAPABILITY_STATES,
  capabilityMapComponent,
  capabilityTile,
  capabilityTiles,
} from './capability-map.js';
export type { CapabilityState, CapabilityTile, LedgerRow } from './capability-map.js';

export {
  APPROVAL_DECISIONS,
  APPROVAL_KIND,
  EMPTY_APPROVAL_STATE,
  applyApproval,
  signApproval,
  verifyApprovalToken,
} from './approval.js';
export type {
  ApprovalDecision,
  ApprovalOutcome,
  ApprovalPayload,
  ApprovalProblem,
  ApprovalProblemKind,
  ApprovalRecord,
  ApprovalRequest,
  ApprovalState,
  ApprovalToken,
  ApprovalVerification,
} from './approval.js';

export { renderPortalPage } from './portal.js';
export type { PortalPage } from './portal.js';
