/**
 * The Node-only entry of cortex-playground: the file-backed approval queue and card replica, and
 * the HTTP/SSE portal server.
 *
 * Kept apart from the root entry because the root is portable — it carries no `node:*` import, so a
 * browser bundle that only needs the component catalogue or the approval token never pulls in
 * `node:http` or `node:fs`. The durable approval queue is layered on the pure transitions in
 * `../queue.ts`, and the handler is exported apart from `startPlaygroundServer` so a host can mount
 * the routes in an HTTP server it already runs.
 */

export { parseMultipart } from './multipart.js';
export type { MultipartPart, MultipartReading } from './multipart.js';
export { openQueueFile } from './store.js';
export type { QueueStore } from './store.js';
export {
  DEFAULT_PORTAL_REALM,
  DEFAULT_PORTAL_SCOPES,
  assertPortalBinding,
  authenticatePortal,
  authorizePortal,
  hasPortalScope,
  portalChallenge,
} from './auth.js';
export type { PortalAuth, PortalCredential, PortalIdentity, PortalScope } from './auth.js';
export { createRateLimiter } from './limits.js';
export type { PortalLimits, RateLimitVerdict, RateLimiter } from './limits.js';
export { openCardFile } from './card-store.js';
export type { CardStore } from './card-store.js';
export { openProposalFile } from './proposal-store.js';
export type { ProposalStore } from './proposal-store.js';
export {
  MAX_BODY_BYTES,
  capabilityGraph,
  createPlaygroundHandler,
  resumeRefusalStatus,
  startPlaygroundServer,
} from './server.js';
export type {
  PlaygroundListenOptions,
  PlaygroundServerOptions,
  RunningPlayground,
} from './server.js';

export { createDefaultProposer } from './providers.js';
export { DEFAULT_JS_TIMEOUT_MS, createNodeJsPort } from './js-port.js';
export type { NodeJsPortOptions } from './js-port.js';
export { SPARQL_DATA_FORMATS, answerJson, sparqlOverText } from './sparql-engine.js';
export type { SparqlDataFormat } from './sparql-engine.js';
