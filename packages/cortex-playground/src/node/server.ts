/**
 * The portal's HTTP surface: the capability map, the upload API, the memory-card replica and its
 * dual-store sync route, plus the two approval routes that carry AG-UI run events over the HTTP +
 * Server-Sent Events binding.
 *
 * ## What is carried, and what is not
 *
 * The AG-UI HTTP + SSE binding says the run input is a POST, the response is `text/event-stream`,
 * each SSE `data` payload is exactly one protocol event as JSON, frames end in LF, and the response
 * closes after the terminal event; input rejected before a run starts is an HTTP error status with
 * no stream. This module follows that binding for the event half: both approval routes answer with
 * `data: <event>\n\n` frames and nothing else, so a consumer ignores the fields this producer does
 * not send. The input half is the portal's own domain objects (`{interruptId, …}` and
 * `{decision, actor, reason}`) rather than a full `RunAgentInput`: the portal runs no model, so
 * `messages` and `tools` have nothing to say here. The AG-UI semantics that matter for a human
 * decision are all present: the pause run snapshots state and finishes with an interrupt, and a
 * decision is checked through `validateResume` before an approval token is sealed and recorded.
 *
 * ## Why the queue is on disk before the response
 *
 * A run that paused is only resumable if the ask outlives the process. `POST /api/approvals` writes
 * the pending entry before it streams the pause events, and a decision writes the resolved queue
 * before it streams the resumed run. A crash between write and response leaves a queue that is
 * further ahead than the caller saw — a retry of the same decision is a replay, never a second
 * record. The reverse order would let a client hold a token the server never stored.
 *
 * ## Why errors are status codes here
 *
 * A refusal before the run starts (bad JSON, missing field, an unknown id, an expired ask, a
 * conflicting decision) is an HTTP status with a JSON body: there is no run to carry a `RUN_ERROR`.
 * Errors after a stream opens never occur because every frame is written in one response.
 */

import {
  createObservabilityBuffer,
  filterSnapshot,
  type ObservabilityBuffer,
} from '../observability.js';
import {
  observabilityFilterOf,
  observabilityQueryOf,
  renderObservabilityPage,
} from '../observability-view.js';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { normalizeSessionId } from '@agentix-e/cortex-core';
import { parseNTriples } from '@agentix-e/cortex-core/ontology';
import type { JsPort } from '@agentix-e/cortex-core/ontology';
import type { ExportFormatInfo, GraphInput } from '@agentix-e/cortex-io';
import {
  createBuiltinRegistry,
  exportKnowledge,
  exportMetadata,
  negotiate,
} from '@agentix-e/cortex-io';
import { approvalInterrupt, pauseForApproval, resumeAmendment, validateResume } from '../agui.js';
import type { AguiEvent, JsonValue, ResolvedResume, ResumeInput } from '../agui.js';
import type { ApprovalDecision } from '../approval.js';
import {
  forgetCard,
  mergeCardReplicas,
  parseCardReplica,
  parseCardReplicaText,
  putCard,
} from '../cards.js';
import type { CardReplica, MemoryCard } from '../cards.js';
import type { CapabilityTile } from '../capability-map.js';
import { MAX_BATCH_FILES, batchConvert, batchConvertArchive, readBatch } from '../batch.js';
import {
  SPARQL_DATA_FORMATS,
  answerJson,
  sparqlOverText,
  sparqlQueryPort,
} from './sparql-engine.js';
import { createDefaultProposer } from './providers.js';
import type { SparqlDataFormat } from './sparql-engine.js';
import type { BatchConvertReading, BatchUpload } from '../batch.js';
import {
  renderBiopaxPage,
  renderRulemlPage,
  renderWikitextPage,
  renderDsnPage,
  renderCardsPage,
  renderCardMergePage,
  renderClifPage,
  renderOkfPage,
  renderRifPage,
  renderPortalPage,
  renderSwrlPage,
  renderR2rmlPage,
  renderShapesPage,
  renderUploadPage,
  renderRdf12FormPage,
  renderRdf12Page,
  renderValidationPage,
  renderInferencePage,
  renderChunksPage,
  renderProposalsPage,
  renderBatchPage,
  renderBatchConvertPage,
  renderBatchValidationPage,
  renderGraphEditPage,
  renderConsolidatePage,
  renderConsolidateSchedulePage,
  renderVocabularyPage,
  renderXtmPage,
  renderOpenUiFormPage,
  renderOpenUiPage,
  renderQaFormPage,
  renderQaPage,
  renderReasoningFormPage,
  renderReasoningPage,
  renderSparqlFormPage,
  renderSparqlPage,
  renderProactiveReplayFormPage,
  renderProactiveReplayPage,
  renderSessionsFormPage,
  renderSessionsPage,
} from '../portal.js';
import { replayProactive } from '../proactive-replay.js';
import type { ProactiveReplay } from '../proactive-replay.js';
import { readSessionPanel } from '../session-panel.js';
import type { SessionPanel } from '../session-panel.js';
import type { CardWorkspaceOutcome } from '../portal.js';
import { renderOpenUi } from '../openui.js';
import {
  renderConsolidateFormPage,
  renderBiopaxFormPage,
  renderRulemlFormPage,
  renderWikitextFormPage,
  renderDsnFormPage,
  renderClifFormPage,
  renderOkfFormPage,
  renderRifFormPage,
  renderR2rmlFormPage,
  renderSwrlFormPage,
  renderShapesFormPage,
  renderStudioErrorPage,
  renderStudioPage,
  renderVocabularyFormPage,
  renderValidationFormPage,
  renderInferenceFormPage,
  renderChunksFormPage,
  renderBatchFormPage,
  renderBatchConvertFormPage,
  renderBatchValidationFormPage,
  renderGraphEditFormPage,
  renderXtmFormPage,
} from '../studio.js';
import { askKnowledge, filterPassagesByVersion } from '../qa.js';
import type { Passage, QaVersionFilter } from '../qa.js';
import { reasonOntology } from '../reasoning.js';
import type { OntologyReasoning } from '../reasoning.js';
import { materializeR2rml, readR2rml, readR2rmlTables } from '../r2rml.js';
import type { R2rmlLift } from '../r2rml.js';
import { readOkf } from '../okf.js';
import { readRif } from '../rif.js';
import { readSwrl } from '../swrl.js';
import { readXtm } from '../xtm.js';
import { readClif } from '../clif.js';
import { readBiopax } from '../biopax.js';
import { readRuleml } from '../ruleml.js';
import { readWikitext } from '../wikitext.js';
import { readDsn } from '../dsn.js';
import { readInference } from '../inference.js';
import {
  isConsolidationSchedule,
  readConsolidation,
  readConsolidationSchedule,
} from '../consolidation.js';
import { readShapes } from '../shapes.js';
import { readVocabulary } from '../vocabulary.js';
import { readUpload } from '../upload.js';
import {
  mergedValidationArchiveOf,
  mergedValidationReportOf,
  readValidation,
  readValidationBatch,
  readValidationReport,
} from '../validation.js';
import type { MergedValidationArchive, MergedValidationReportExport } from '../validation.js';
import type { ValidationUpload } from '../validation.js';
import { readChunks } from '../chunks.js';
import type { ChunksReading } from '../chunks.js';
import { rdf12ReadingOf } from '../rdf12.js';
import { readOntologySource } from '../ontology-source.js';
import {
  decideProposalBook,
  proposalCard,
  proposalDigest,
  proposalOf,
  putProposal,
} from '../proposal.js';
import type { LlmProposer, Proposal, ProposalBook } from '../proposal.js';
import { graphEditHistoryOf, graphEditTextOf, readGraphEdit } from '../graph-edit.js';
import type { GraphEditStep, GraphEdits } from '../graph-edit.js';
import { convertUpload } from '../transfer.js';
import {
  assertPortalBinding,
  authenticatePortal,
  hasPortalScope,
  portalChallenge,
} from './auth.js';
import type { PortalAuth, PortalScope } from './auth.js';
import { createRateLimiter } from './limits.js';
import type { PortalLimits, RateLimiter } from './limits.js';
import { portalTenant } from '../tenant.js';
import { parseMultipart } from './multipart.js';
import type { MultipartPart, MultipartReading } from './multipart.js';
import { enqueueApproval, resolveApproval } from '../queue.js';
import type { CardStore } from './card-store.js';
import type { QueueStore } from './store.js';
import type { ProposalStore } from './proposal-store.js';

/**
 * What a portal server needs: the ledger tiles, the signing key, the queue store and a clock.
 * A card store is optional: without one the card routes answer 404 and the server is exactly the
 * approval portal it was before memory cards existed.
 */
export type PlaygroundServerOptions = {
  readonly tiles: readonly CapabilityTile[];
  readonly approvalKey: string;
  readonly store: QueueStore;
  readonly cards?: CardStore;
  /**
   * Optional HTTP Basic gate in front of every route: when present, every request must carry a
   * valid credential or is answered 401 with a challenge. Absent, the portal is open, which
   * `startPlaygroundServer` allows only on a loopback host.
   */
  readonly auth?: PortalAuth;
  /**
   * Optional per-caller rate limit over every route: `requests` admitted per `windowMs`, keyed
   * by the authenticated user (or the anonymous bucket when no gate is configured). A refused
   * request is answered 429 with `Retry-After`. Absent, no limit is applied.
   */
  readonly limits?: PortalLimits;
  /**
   * Optional host-injected limiter port. When given it replaces the per-process limiter built
   * from `limits`, so a host running several server processes can pass a limiter backed by shared
   * state and make the budget one across them; the portal ships no shared backend of its own.
   */
  readonly limiter?: RateLimiter;
  /**
   * Optional host-injected JavaScript runtime for SHACL-JS (`JsPort`). When given, the validation
   * and inference readings hand it to `validateShapes`/`executeRules`, so `sh:js` constraints,
   * custom targets and validators, JavaScript rules and `sh:JSFunction` declarations actually run;
   * absent, each of them reports the named `no JavaScript port is bound` failure and the portal
   * stays script-free. `./node/js-port.js` carries a `node:vm` reference to pass here.
   */
  readonly jsPort?: JsPort;
  /**
   * Optional proposal book: when present beside `cards`, the `/proposals` routes list the
   * proposer's proposals and record a human approve or deny; without it those routes answer 404.
   */
  readonly proposals?: ProposalStore;
  /**
   * Optional proposer port. Absent, the handler builds the default DeepSeek proposer from `env`
   * (`DEEPSEEK_API_KEY`, optional `DEEPSEEK_MODEL`/`DEEPSEEK_BASE_URL`); when neither is present
   * `GET /proposals` still lists the book and `POST /proposals` answers 503. Tests pass a
   * proposer or an empty `env` to pin the no-provider path.
   */
  readonly proposer?: LlmProposer;
  /** Environment read for the default host providers; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * Optional lifetime of one proposal in milliseconds. When given, a proposal admitted at `now()`
   * carries `expiresAt = now() + proposalTtlMs` and the approval ask opened with it carries the
   * same instant: a decision attempted at or after it is refused as `expired`, by the proposal
   * book and by the AG-UI resume check alike. Absent, proposals do not expire.
   */
  readonly proposalTtlMs?: number;
  /**
   * Optional bounded telemetry buffer behind `GET /observability` and `GET /api/observability`.
   * A host creates one with `createObservabilityBuffer` and passes its `telemetry` into its memory
   * or ingestion ports; absent, the page renders an empty buffer rather than failing.
   */
  readonly observability?: ObservabilityBuffer;
  /** Returns the current instant as an ISO-8601 string; defaults to the system clock. */
  readonly now?: () => string;
};

/** The options that choose where the server listens, on top of the portal's own. */
export type PlaygroundListenOptions = PlaygroundServerOptions & {
  /** TCP port; 0 asks the OS for an ephemeral port. */
  readonly port?: number;
  /** Interface to bind; defaults to the loopback address. */
  readonly host?: string;
};

/** A listening portal server. */
export type RunningPlayground = {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
};

/** The largest request body the server reads; larger bodies are refused before decoding. */
export const MAX_BODY_BYTES = 1024 * 1024;

const DECISION_ROUTE = /^\/api\/approvals\/([^/]+)\/decisions$/;
const PROPOSAL_DECISION_ROUTE = /^\/proposals\/([^/]+)\/decisions$/;
const PROPOSAL_API_DECISION_ROUTE = /^\/api\/proposals\/([^/]+)\/decisions$/;

/** Decode one path segment of a proposal route; invalid percent-encoding is a named 400. */
function proposalIdOf(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpProblem(400, 'proposal id is not valid percent-encoding');
  }
}

/** A refusal with the HTTP status it maps to. Anything else that escapes is a 500. */
class HttpProblem extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function sendHtml(res: ServerResponse, html: string): void {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
}

/** Stream one run's events as AG-UI SSE frames: one `data:` line per event, LF only, closed after. */
function sendEvents(res: ServerResponse, events: readonly AguiEvent[]): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
  });
  let body = '';
  for (const event of events) body += `data: ${JSON.stringify(event)}\n\n`;
  res.end(body);
}

/** True when the client accepts a per-file progress stream (`Accept: text/event-stream`). */
function wantsProgressStream(req: IncomingMessage): boolean {
  const accept = req.headers.accept ?? '';
  return accept
    .split(',')
    .some((part) => part.split(';')[0]?.trim().toLowerCase() === 'text/event-stream');
}

/**
 * Open a progress stream: `text/event-stream`, no cache, one `data:` frame per event. Each frame
 * is written as it happens so a client sees a batch's files start and finish one by one.
 */
function openProgressStream(res: ServerResponse): (event: unknown) => void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders();
  return (event) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
}

/**
 * Answer one batch call as a per-file progress stream: forward every per-file event, then write
 * one terminal frame carrying the whole reading and close. The caller has already decided the
 * request asked for a stream and validated its inputs, so an error here is a caller bug.
 */
async function streamBatchProgress<T>(
  res: ServerResponse,
  run: (onProgress: (event: unknown) => void) => Promise<T>,
): Promise<void> {
  const send = openProgressStream(res);
  const reading = await run(send);
  send({ phase: 'complete', reading });
  res.end();
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(buffer);
  }
  if (tooLarge) throw new HttpProblem(413, `request body exceeds ${MAX_BODY_BYTES} bytes`);
  return Buffer.concat(chunks);
}

type StudioForm = {
  readonly fields: Readonly<Record<string, string>>;
  readonly file?: MultipartPart;
  readonly tables: readonly MultipartPart[];
};

/**
 * Read a studio form: every non-file field is trimmed UTF-8 text, the single `file` field keeps
 * bytes and repeated `tables` file fields are collected in order for the R2RML lift.
 */
async function readStudioForm(req: IncomingMessage): Promise<StudioForm> {
  const parsed: MultipartReading = parseMultipart(
    req.headers['content-type'],
    new Uint8Array(await readBody(req)),
  );
  if (!parsed.ok) throw new HttpProblem(400, `multipart/form-data refused: ${parsed.detail}`);
  const fields: Record<string, string> = {};
  const tables: MultipartPart[] = [];
  let file: MultipartPart | undefined;
  for (const part of parsed.parts) {
    if (part.name === 'file') {
      if (file !== undefined)
        throw new HttpProblem(400, 'the form carries more than one file field');
      file = part;
    } else if (part.name === 'tables') {
      tables.push(part);
    } else {
      fields[part.name] = new TextDecoder('utf-8').decode(part.bytes).trim();
    }
  }
  return { fields, tables, ...(file === undefined ? {} : { file }) };
}

function tableUploadOf(part: MultipartPart): { fileName: string; bytes: Uint8Array } {
  if (part.fileName === undefined || part.fileName.trim() === '') {
    throw new HttpProblem(400, 'a "tables" field needs a filename');
  }
  return { fileName: part.fileName, bytes: part.bytes };
}

function requireUploadFile(form: StudioForm): { fileName: string; bytes: Uint8Array } {
  if (form.file === undefined) throw new HttpProblem(400, 'the form needs a "file" field');
  if (form.file.fileName === undefined || form.file.fileName.trim() === '') {
    throw new HttpProblem(400, 'the "file" field needs a filename');
  }
  return { fileName: form.file.fileName, bytes: form.file.bytes };
}

/**
 * Read the two-file validation form: one multipart body carrying a `shapes` file and a `data`
 * file. Parts under other names (a text field a browser adds) are ignored; a repeated file part,
 * a part without a filename and a missing file are each refused by name.
 */
async function readValidationUploads(
  req: IncomingMessage,
  noun = 'validation',
): Promise<{
  shapes: { fileName: string; bytes: Uint8Array };
  data: { fileName: string; bytes: Uint8Array };
  format: string;
}> {
  const parsed: MultipartReading = parseMultipart(
    req.headers['content-type'],
    new Uint8Array(await readBody(req)),
  );
  if (!parsed.ok) throw new HttpProblem(400, `multipart/form-data refused: ${parsed.detail}`);
  const found = new Map<string, { fileName: string; bytes: Uint8Array }>();
  let format = '';
  for (const part of parsed.parts) {
    if (part.name === 'format') {
      format = new TextDecoder('utf-8').decode(part.bytes).trim();
      continue;
    }
    if (part.name !== 'shapes' && part.name !== 'data') continue;
    if (part.fileName === undefined || part.fileName.trim() === '') {
      throw new HttpProblem(400, `the "${part.name}" field needs a filename`);
    }
    if (found.has(part.name)) {
      throw new HttpProblem(400, `the form carries more than one "${part.name}" part`);
    }
    found.set(part.name, { fileName: part.fileName, bytes: part.bytes });
  }
  const shapes = found.get('shapes');
  const data = found.get('data');
  if (shapes === undefined || data === undefined) {
    throw new HttpProblem(400, `${noun} needs both a "shapes" file and a "data" file`);
  }
  return { shapes, data, format };
}

/**
 * Read the question form: a required `question` field, an optional `passages` text box, an
 * optional text `file` part, an optional `corpus` part in any format the built-in registry
 * decodes, an optional `corpus_version` label applied to every corpus chunk and an optional
 * `version` filter. A pasted line that starts with `id: ` (letters, digits, dash or underscore)
 * names its passage, `id@version: ` also labels its document version, and other non-blank pasted
 * lines are numbered `pasted-N` by their line position; non-blank file lines are numbered
 * `file-N` and may start with `@version: ` to label that line's version. Pasted passages come
 * before file passages, so the ranking input order is deterministic; a corpus is decoded by the
 * route and its chunks are appended last. An empty file input (a browser sends a blank filename
 * when nothing was chosen) is treated as absent for both file fields, and a blank `version` or
 * `corpus_version` field is absent.
 */
async function readQaForm(req: IncomingMessage): Promise<{
  question: string;
  passages: readonly Passage[];
  version?: string;
  corpusVersion?: string;
  corpus?: { fileName: string; bytes: Uint8Array };
}> {
  const parsed: MultipartReading = parseMultipart(
    req.headers['content-type'],
    new Uint8Array(await readBody(req)),
  );
  if (!parsed.ok) throw new HttpProblem(400, `multipart/form-data refused: ${parsed.detail}`);
  let question = '';
  let pasted = '';
  let version = '';
  let corpusVersion = '';
  let file: MultipartPart | undefined;
  let corpus: { fileName: string; bytes: Uint8Array } | undefined;
  for (const part of parsed.parts) {
    if (part.name === 'question') {
      question = new TextDecoder('utf-8').decode(part.bytes).trim();
    } else if (part.name === 'passages') {
      pasted = new TextDecoder('utf-8').decode(part.bytes);
    } else if (part.name === 'version') {
      version = new TextDecoder('utf-8').decode(part.bytes).trim();
    } else if (part.name === 'corpus_version') {
      corpusVersion = new TextDecoder('utf-8').decode(part.bytes).trim();
    } else if (part.name === 'file') {
      if (file !== undefined)
        throw new HttpProblem(400, 'the form carries more than one file field');
      if (part.fileName !== undefined && part.fileName.trim() !== '') file = part;
    } else if (part.name === 'corpus') {
      if (corpus !== undefined)
        throw new HttpProblem(400, 'the form carries more than one corpus field');
      if (part.fileName !== undefined && part.fileName.trim() !== '') {
        corpus = { fileName: part.fileName, bytes: part.bytes };
      }
    }
  }
  if (question === '') {
    throw new HttpProblem(400, 'the question form needs a non-blank "question" field');
  }
  const passages: Passage[] = [];
  const named = /^([A-Za-z0-9_-]+)(?:@([A-Za-z0-9._-]+))?:\s+(.*)$/;
  let line = 0;
  for (const raw of pasted.split(/\r?\n/)) {
    const text = raw.trim();
    if (text === '') continue;
    line += 1;
    const match = named.exec(text);
    if (match === null) {
      passages.push({ id: `pasted-${String(line)}`, text });
    } else {
      const label = match[2];
      passages.push({
        id: match[1] as string,
        text: (match[3] as string).trim(),
        ...(label === undefined ? {} : { version: label }),
      });
    }
  }
  if (file !== undefined) {
    const labeled = /^@([A-Za-z0-9._-]+):\s+(.*)$/;
    let index = 0;
    for (const raw of new TextDecoder('utf-8').decode(file.bytes).split(/\r?\n/)) {
      const text = raw.trim();
      if (text === '') continue;
      index += 1;
      const match = labeled.exec(text);
      if (match === null) {
        passages.push({ id: `file-${String(index)}`, text });
      } else {
        passages.push({
          id: `file-${String(index)}`,
          text: (match[2] as string).trim(),
          version: match[1] as string,
        });
      }
    }
  }
  return {
    question,
    passages,
    ...(version === '' ? {} : { version }),
    ...(corpusVersion === '' ? {} : { corpusVersion }),
    ...(corpus === undefined ? {} : { corpus }),
  };
}

/**
 * Decode one corpus part into passages: each non-blank chunk becomes `chunk:<chunk id>` with its
 * trimmed text and, when the form carries a `corpus_version`, that version label, so the answer's
 * citation names the chunk the decoder emitted. A source the registry cannot decode is a 400
 * naming the refusals rather than an empty answer.
 */
async function corpusPassages(
  corpus: { fileName: string; bytes: Uint8Array },
  tenant: string,
  version?: string,
): Promise<{ reading: ChunksReading; passages: readonly Passage[] }> {
  const reading = await readChunks(corpus.fileName, corpus.bytes, tenant);
  if (!reading.ok) {
    const detail = reading.refusals
      .map((refusal) => `${refusal.reason}: ${refusal.detail}`)
      .join('; ');
    throw new HttpProblem(400, `the corpus did not decode: ${detail}`);
  }
  const passages: Passage[] = [];
  for (const chunk of reading.chunks) {
    const text = chunk.text.trim();
    if (text === '') continue;
    passages.push({
      id: `chunk:${chunk.id}`,
      text,
      ...(version === undefined ? {} : { version }),
    });
  }
  return { reading, passages };
}

/**
 * Validate the JSON `passages` array of `/api/qa` and `/api/ask`: every item is an object with a
 * non-blank string id and a string text; an optional `version` must be a non-blank string.
 */
function jsonPassagesOf(offered: readonly unknown[]): Passage[] {
  const passages: Passage[] = [];
  for (const item of offered) {
    if (!isRecord(item)) {
      throw new HttpProblem(400, 'each passage needs a non-blank id and a string text');
    }
    const id = item['id'];
    const text = item['text'];
    const label = item['version'];
    if (typeof id !== 'string' || id.trim() === '' || typeof text !== 'string') {
      throw new HttpProblem(400, 'each passage needs a non-blank id and a string text');
    }
    if (label !== undefined && (typeof label !== 'string' || label.trim() === '')) {
      throw new HttpProblem(400, 'each passage version must be a non-blank string when present');
    }
    passages.push({
      id,
      text,
      ...(label === undefined ? {} : { version: label }),
    });
  }
  return passages;
}

/**
 * Read the optional JSON `version` filter of `/api/qa` and `/api/ask`: absent is no filter, a
 * non-blank string is the version to keep, anything else is a named 400.
 */
function versionFilterOf(body: Record<string, unknown>): string | undefined {
  const wanted = body['version'];
  if (wanted === undefined) return undefined;
  if (typeof wanted !== 'string' || wanted.trim() === '') {
    throw new HttpProblem(400, 'version must be a non-blank string');
  }
  return wanted;
}

/**
 * Read the reasoning form: a `document` JSON text box or an uploaded JSON `file`. Pasted text wins
 * when present; the chosen source is parsed here so a syntax error is a 400 naming the parse
 * problem rather than an unhandled failure. An empty file input is treated as absent.
 */
type ReasoningFormInput =
  | { readonly kind: 'document'; readonly document: unknown }
  | { readonly kind: 'ontology'; readonly fileName: string; readonly bytes: Uint8Array };

/**
 * Read the reasoning form: a `document` JSON box, an optional JSON `file` or an optional `ontology`
 * file in any RDF/OWL syntax the registry decodes. A JSON source and an ontology file in one post
 * are refused as ambiguous, a repeated `ontology` part is refused like a repeated `file`, and an
 * empty file input (a blank filename) is absent.
 */
async function readReasoningForm(req: IncomingMessage): Promise<ReasoningFormInput> {
  const parsed: MultipartReading = parseMultipart(
    req.headers['content-type'],
    new Uint8Array(await readBody(req)),
  );
  if (!parsed.ok) throw new HttpProblem(400, `multipart/form-data refused: ${parsed.detail}`);
  let pasted = '';
  let file: MultipartPart | undefined;
  let ontology: MultipartPart | undefined;
  for (const part of parsed.parts) {
    if (part.name === 'document') {
      pasted = new TextDecoder('utf-8').decode(part.bytes).trim();
    } else if (part.name === 'file') {
      if (file !== undefined)
        throw new HttpProblem(400, 'the form carries more than one file field');
      if (part.fileName !== undefined && part.fileName.trim() !== '') file = part;
    } else if (part.name === 'ontology') {
      if (ontology !== undefined)
        throw new HttpProblem(400, 'the form carries more than one ontology field');
      if (part.fileName !== undefined && part.fileName.trim() !== '') ontology = part;
    }
  }
  if (ontology !== undefined) {
    if (pasted !== '' || file !== undefined) {
      throw new HttpProblem(
        400,
        'the reasoning form takes either a JSON document or an ontology file, not both',
      );
    }
    return { kind: 'ontology', fileName: ontology.fileName as string, bytes: ontology.bytes };
  }
  const source =
    pasted !== ''
      ? pasted
      : file === undefined
        ? ''
        : new TextDecoder('utf-8').decode(file.bytes).trim();
  if (source === '') {
    throw new HttpProblem(400, 'the reasoning form needs a "document" field or a JSON "file"');
  }
  try {
    return { kind: 'document', document: JSON.parse(source) };
  } catch (error) {
    throw new HttpProblem(
      400,
      `the reasoning document is not valid JSON: ${(error as Error).message}`,
    );
  }
}

/**
 * Read a batch upload: one multipart body carrying one or more `file` parts. Parts under other
 * names are ignored; a part without a filename, a body with no `file` part and a body past
 * {@link MAX_BATCH_FILES} are each refused by name.
 */
async function readBatchUploads(req: IncomingMessage): Promise<readonly BatchUpload[]> {
  const parsed: MultipartReading = parseMultipart(
    req.headers['content-type'],
    new Uint8Array(await readBody(req)),
  );
  if (!parsed.ok) throw new HttpProblem(400, `multipart/form-data refused: ${parsed.detail}`);
  const files: BatchUpload[] = [];
  for (const part of parsed.parts) {
    if (part.name !== 'file') continue;
    if (part.fileName === undefined || part.fileName.trim() === '') {
      throw new HttpProblem(400, 'the "file" field needs a filename');
    }
    files.push({ fileName: part.fileName, bytes: part.bytes });
  }
  if (files.length === 0) {
    throw new HttpProblem(400, 'the form needs at least one "file" field');
  }
  if (files.length > MAX_BATCH_FILES) {
    throw new HttpProblem(400, `batch carries more than ${String(MAX_BATCH_FILES)} files`);
  }
  return files;
}

type BatchConvertForm = {
  readonly files: readonly BatchUpload[];
  readonly format: string;
  readonly variant: string;
  readonly archive: '' | 'zip';
};

/**
 * Read a batch convert form: one or more `file` parts, a `format` field, an optional `variant` and
 * an optional `archive` flag (`zip` asks for the converted files as one archive download; any other
 * value is a named 400).
 * The batch reader's named 400s apply to the files (a non-multipart body, a file part without a
 * filename, no file and past the cap), plus a missing `format` field. Other fields are ignored.
 */
async function readBatchConvertForm(req: IncomingMessage): Promise<BatchConvertForm> {
  const parsed: MultipartReading = parseMultipart(
    req.headers['content-type'],
    new Uint8Array(await readBody(req)),
  );
  if (!parsed.ok) throw new HttpProblem(400, `multipart/form-data refused: ${parsed.detail}`);
  const files: BatchUpload[] = [];
  let format = '';
  let variant = '';
  let archive: '' | 'zip' = '';
  for (const part of parsed.parts) {
    if (part.name === 'format') {
      format = new TextDecoder('utf-8').decode(part.bytes).trim();
      continue;
    }
    if (part.name === 'variant') {
      variant = new TextDecoder('utf-8').decode(part.bytes).trim();
      continue;
    }
    if (part.name === 'archive') {
      const value = new TextDecoder('utf-8').decode(part.bytes).trim();
      if (value !== '' && value !== 'zip') throw new HttpProblem(400, 'archive must be "zip"');
      archive = value;
      continue;
    }
    if (part.name !== 'file') continue;
    if (part.fileName === undefined || part.fileName.trim() === '') {
      throw new HttpProblem(400, 'the "file" field needs a filename');
    }
    files.push({ fileName: part.fileName, bytes: part.bytes });
  }
  if (files.length === 0) {
    throw new HttpProblem(400, 'the form needs at least one "file" field');
  }
  if (files.length > MAX_BATCH_FILES) {
    throw new HttpProblem(400, `batch carries more than ${String(MAX_BATCH_FILES)} files`);
  }
  if (format === '') {
    throw new HttpProblem(400, 'batch convert needs a "format" field');
  }
  return { files, format, variant, archive };
}

/**
 * Resolve the requested export row and variant against the export catalog before any file is
 * read. An unknown format or an undeclared variant is a named 400.
 */
function resolveBatchConvert(form: BatchConvertForm): {
  readonly format: ExportFormatInfo['format'];
  readonly variant: string;
} {
  const row = EXPORT_ROWS.get(form.format);
  if (row === undefined) {
    throw new HttpProblem(400, `format "${form.format}" is not exported by cortex-io`);
  }
  const variant = form.variant === '' ? row.variants[0] : form.variant;
  if (!row.variants.includes(variant)) {
    throw new HttpProblem(
      400,
      `format "${row.format}" has no variant "${variant}" (known: ${row.variants.join(', ')})`,
    );
  }
  return { format: row.format, variant };
}

/**
 * Resolve the requested export row and variant against the export catalog and convert the batch.
 * An unknown format or an undeclared variant is a named 400 before any file is read.
 */
async function convertBatchRequest(
  form: BatchConvertForm,
  tenant: string,
): Promise<BatchConvertReading> {
  const target = resolveBatchConvert(form);
  return batchConvert(form.files, target.format, { variant: target.variant, tenant });
}

/**
 * Answer a batch conversion as one ZIP archive download: a reading with no converted file has no
 * archive and answers 422 naming that, every converted file is a stored member named from its
 * upload.
 */
function sendBatchArchive(res: ServerResponse, reading: BatchConvertReading): void {
  if (reading.converted === 0)
    throw new HttpProblem(422, 'the batch has no converted file to archive');
  const archive = batchConvertArchive(reading);
  res.writeHead(200, {
    'content-type': 'application/zip',
    'content-disposition': `attachment; filename="batch-${reading.format}.zip"`,
    'content-length': String(archive.length),
    'x-cortex-export-format': reading.format,
    'x-cortex-export-variant': reading.variant,
  });
  res.end(archive);
}

/** The archive request may come from the form's checkbox or the JSON route's query parameter. */
function wantsArchive(url: URL, form: BatchConvertForm): boolean {
  const flag = url.searchParams.get('archive');
  if (flag === null) return form.archive === 'zip';
  if (flag !== 'zip') throw new HttpProblem(400, 'archive must be "zip"');
  return true;
}

type BatchValidationForm = {
  readonly shapes: ValidationUpload;
  readonly data: readonly ValidationUpload[];
  readonly format: string;
};

/**
 * Read a batch validation form: one `shapes` file and one or more `data` files. Parts under other
 * names are ignored; a part without a filename, a duplicate `shapes` part, a missing `shapes`
 * file, no `data` file and more than {@link MAX_BATCH_FILES} data files are each refused by name.
 */
/**
 * Read the SPARQL workbench form: `query`, optional `data` and `format` (`turtle` by default).
 * A missing or blank query is refused; an unknown format is refused by name rather than guessed.
 */
function replayThreshold(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new HttpProblem(400, `${name} must be a number between 0 and 1`);
  }
  return value;
}

function replayLines(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

function proactiveReplayOf(fields: Readonly<Record<string, string>>): ProactiveReplay {
  const sessionRaw = (fields['session'] ?? '').trim();
  let sessionId: string;
  try {
    sessionId = normalizeSessionId(sessionRaw === '' ? 'replay' : sessionRaw);
  } catch (error) {
    throw new HttpProblem(400, `session id refused: ${(error as Error).message}`);
  }
  const loopTexts = replayLines(fields['loops']);
  const observationTexts = replayLines(fields['observations']);
  if (loopTexts.length === 0) {
    throw new HttpProblem(400, 'the proactive replay form needs at least one open loop line');
  }
  if (observationTexts.length === 0) {
    throw new HttpProblem(400, 'the proactive replay form needs at least one observation line');
  }
  return replayProactive({
    sessionId,
    loopTexts,
    observationTexts,
    threshold: replayThreshold(fields['threshold'], 0.5, 'threshold'),
    overlapThreshold: replayThreshold(fields['overlap'], 0.4, 'overlap'),
  });
}

function sessionPanelOf(fields: Readonly<Record<string, string>>): SessionPanel {
  const result = readSessionPanel({
    sessionId: fields['session'] ?? '',
    turnsText: fields['turns'] ?? '',
    loopsText: fields['loops'] ?? '',
    evidenceText: fields['evidence'] ?? '',
    degraded: fields['degraded'] === '1',
  });
  if (!result.ok) throw new HttpProblem(400, result.reason);
  return result.panel;
}

function sparqlFormOf(fields: Readonly<Record<string, string>>): {
  readonly query: string;
  readonly data: string;
  readonly format: SparqlDataFormat;
} {
  const query = fields['query'] ?? '';
  if (query.trim() === '') throw new HttpProblem(400, 'the SPARQL form needs a non-blank "query"');
  const format =
    fields['format'] === undefined || fields['format'] === '' ? 'turtle' : fields['format'];
  if (!(SPARQL_DATA_FORMATS as readonly string[]).includes(format)) {
    throw new HttpProblem(400, `format must be one of ${SPARQL_DATA_FORMATS.join(', ')}`);
  }
  return { query, data: fields['data'] ?? '', format: format as SparqlDataFormat };
}

async function readBatchValidationForm(req: IncomingMessage): Promise<BatchValidationForm> {
  const parsed: MultipartReading = parseMultipart(
    req.headers['content-type'],
    new Uint8Array(await readBody(req)),
  );
  if (!parsed.ok) throw new HttpProblem(400, `multipart/form-data refused: ${parsed.detail}`);
  let shapes: ValidationUpload | undefined;
  const data: ValidationUpload[] = [];
  let format = '';
  for (const part of parsed.parts) {
    if (part.name === 'format') {
      format = new TextDecoder('utf-8').decode(part.bytes).trim();
      continue;
    }
    if (part.name !== 'shapes' && part.name !== 'data') continue;
    if (part.fileName === undefined || part.fileName.trim() === '') {
      throw new HttpProblem(400, `the "${part.name}" field needs a filename`);
    }
    if (part.name === 'shapes') {
      if (shapes !== undefined) {
        throw new HttpProblem(400, 'the form carries more than one "shapes" part');
      }
      shapes = { fileName: part.fileName, bytes: part.bytes };
      continue;
    }
    data.push({ fileName: part.fileName, bytes: part.bytes });
  }
  if (shapes === undefined) {
    throw new HttpProblem(400, 'batch validation needs a "shapes" file');
  }
  if (data.length === 0) {
    throw new HttpProblem(400, 'batch validation needs at least one "data" file');
  }
  if (data.length > MAX_BATCH_FILES) {
    throw new HttpProblem(
      400,
      `batch validation carries more than ${String(MAX_BATCH_FILES)} data files`,
    );
  }
  return { shapes, data, format };
}

type GraphEditForm = {
  readonly file?: { readonly fileName: string; readonly bytes: Uint8Array };
  readonly graph: string;
  readonly edits: GraphEdits;
  readonly format: string;
  readonly history: readonly GraphEditStep[];
};

/**
 * Read the graph editor form: either one `file` upload or a `graph` text field (the hidden carrier
 * of the result graph), plus repeated `remove` row numbers, an `add` textarea of N-Triples, an
 * optional `history` JSON carrier and an optional `format` (`html` or `turtle`). A non-multipart
 * body, a duplicate file or history part, a file part without a filename, neither a file nor a
 * graph field, a malformed history, a row number that is not a positive integer and an unknown
 * format are each refused by name.
 */
async function readGraphEditForm(req: IncomingMessage): Promise<GraphEditForm> {
  const parsed: MultipartReading = parseMultipart(
    req.headers['content-type'],
    new Uint8Array(await readBody(req)),
  );
  if (!parsed.ok) throw new HttpProblem(400, `multipart/form-data refused: ${parsed.detail}`);
  let file: { fileName: string; bytes: Uint8Array } | undefined;
  let graph: string | undefined;
  let add = '';
  let format = '';
  let historyText: string | undefined;
  const removeRows: number[] = [];
  for (const part of parsed.parts) {
    if (part.name === 'file') {
      if (file !== undefined) {
        throw new HttpProblem(400, 'the form carries more than one file field');
      }
      if (part.fileName === undefined || part.fileName.trim() === '') {
        throw new HttpProblem(400, 'the "file" field needs a filename');
      }
      file = { fileName: part.fileName, bytes: part.bytes };
    } else if (part.name === 'graph') {
      graph = new TextDecoder('utf-8').decode(part.bytes);
    } else if (part.name === 'add') {
      add = new TextDecoder('utf-8').decode(part.bytes);
    } else if (part.name === 'format') {
      format = new TextDecoder('utf-8').decode(part.bytes).trim();
    } else if (part.name === 'history') {
      if (historyText !== undefined) {
        throw new HttpProblem(400, 'the form carries more than one history field');
      }
      historyText = new TextDecoder('utf-8').decode(part.bytes);
    } else if (part.name === 'remove') {
      const text = new TextDecoder('utf-8').decode(part.bytes).trim();
      if (text === '') continue;
      if (!/^[1-9][0-9]*$/.test(text)) {
        throw new HttpProblem(400, `graph edit row "${text}" is not a positive integer`);
      }
      removeRows.push(Number(text));
    }
  }
  if (file === undefined && graph === undefined) {
    throw new HttpProblem(400, 'graph edit needs a "file" upload or a "graph" field');
  }
  if (format !== '' && format !== 'html' && format !== 'turtle') {
    throw new HttpProblem(400, `graph edit format "${format}" is not html or turtle`);
  }
  let history: readonly GraphEditStep[];
  try {
    history = graphEditHistoryOf(historyText ?? '');
  } catch (error: unknown) {
    throw new HttpProblem(400, `graph edit history refused: ${(error as Error).message}`);
  }
  return {
    ...(file === undefined ? {} : { file }),
    graph: graph ?? '',
    edits: { removeRows, addTriples: add.trim() === '' ? [] : [add] },
    format,
    history,
  };
}

type ProposalForm = {
  readonly question: string;
  readonly file: { readonly fileName: string; readonly bytes: Uint8Array };
};

type DecisionForm = {
  readonly decision: string;
  readonly actor: string;
  readonly answer?: string;
  readonly citations?: string;
};

/** Split the comma-separated citations field of a decision form into passage ids. */
function parseCitationList(text: string): string[] {
  const ids: string[] = [];
  for (const piece of text.split(',')) {
    const id = piece.trim();
    if (id !== '') ids.push(id);
  }
  return ids;
}

/**
 * The edit a multipart decision form requests: absent when the form names neither field, else the
 * trimmed answer and the parsed citation list. A blank answer is passed on as `''`, which the
 * decision transition refuses as a `bad-field` rather than the reader silently dropping it.
 */
function formEdit(form: DecisionForm): unknown {
  if (form.answer === undefined && form.citations === undefined) return undefined;
  return {
    ...(form.answer === undefined ? {} : { answer: form.answer }),
    ...(form.citations === undefined ? {} : { citations: parseCitationList(form.citations) }),
  };
}

/**
 * The edit a JSON decision body requests: the `answer` and `citations` fields when either is
 * present, passed through untyped so the decision transition reports a bad shape by name.
 */
function bodyEdit(body: Readonly<Record<string, unknown>>): unknown {
  if (body['answer'] === undefined && body['citations'] === undefined) return undefined;
  return {
    ...(body['answer'] === undefined ? {} : { answer: body['answer'] }),
    ...(body['citations'] === undefined ? {} : { citations: body['citations'] }),
  };
}

/**
 * Read one multipart form: a `question` text field and one `file` upload. A non-multipart body,
 * a duplicate file part, a file part without a filename, a missing file, and a blank question are
 * each a named 400; unknown fields are ignored.
 */
async function readProposalForm(req: IncomingMessage): Promise<ProposalForm> {
  const parsed: MultipartReading = parseMultipart(
    req.headers['content-type'],
    new Uint8Array(await readBody(req)),
  );
  if (!parsed.ok) throw new HttpProblem(400, `multipart/form-data refused: ${parsed.detail}`);
  let question = '';
  let file: { fileName: string; bytes: Uint8Array } | undefined;
  for (const part of parsed.parts) {
    if (part.name === 'question') {
      question = new TextDecoder('utf-8').decode(part.bytes);
    } else if (part.name === 'file') {
      if (file !== undefined) {
        throw new HttpProblem(400, 'the form carries more than one file field');
      }
      if (part.fileName === undefined || part.fileName.trim() === '') {
        throw new HttpProblem(400, 'the "file" field needs a filename');
      }
      file = { fileName: part.fileName, bytes: part.bytes };
    }
  }
  if (question.trim() === '') {
    throw new HttpProblem(400, 'a proposal needs a non-blank question');
  }
  if (file === undefined) {
    throw new HttpProblem(400, 'a proposal needs a "file" upload to draw passages from');
  }
  return { question: question.trim(), file };
}

/**
 * Read one multipart proposal decision form: the `decision` select, the `actor` text field and the
 * optional `answer` and `citations` fields of an approval edit. Unknown fields are ignored; an
 * empty field reaches the transition, which names it.
 */
async function readDecisionForm(req: IncomingMessage): Promise<DecisionForm> {
  const parsed: MultipartReading = parseMultipart(
    req.headers['content-type'],
    new Uint8Array(await readBody(req)),
  );
  if (!parsed.ok) throw new HttpProblem(400, `multipart/form-data refused: ${parsed.detail}`);
  let decision = '';
  let actor = '';
  let answer: string | undefined;
  let citations: string | undefined;
  for (const part of parsed.parts) {
    if (part.name === 'decision') {
      decision = new TextDecoder('utf-8').decode(part.bytes).trim();
    } else if (part.name === 'actor') {
      actor = new TextDecoder('utf-8').decode(part.bytes).trim();
    } else if (part.name === 'answer') {
      answer = new TextDecoder('utf-8').decode(part.bytes).trim();
    } else if (part.name === 'citations') {
      citations = new TextDecoder('utf-8').decode(part.bytes);
    }
  }
  return {
    decision,
    actor,
    ...(answer === undefined ? {} : { answer }),
    ...(citations === undefined ? {} : { citations }),
  };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const body = await readBody(req);
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw new HttpProblem(400, 'request body is not valid JSON');
  }
}

type CardForm = {
  readonly action: 'write' | 'forget';
  readonly id: string;
  readonly text: string;
  readonly tags: readonly string[];
};

/** Split a tags field on commas and whitespace; an empty field is no tag at all. */
function tagsOf(text: string): readonly string[] {
  return text.split(/[,\s]+/).filter((tag) => tag !== '');
}

/**
 * Read one memory-card workspace form: the `action` field (`write` or `forget`), the card `id`,
 * the card `text` and the comma-or-space separated `tags` of a write. Every field is trimmed UTF-8
 * text; an unknown part is ignored. A non-multipart body and an action other than `write` or
 * `forget` are each refused by name; a repeated tag reaches `putCard`, which names it.
 */
async function readCardForm(req: IncomingMessage): Promise<CardForm> {
  const parsed: MultipartReading = parseMultipart(
    req.headers['content-type'],
    new Uint8Array(await readBody(req)),
  );
  if (!parsed.ok) throw new HttpProblem(400, `multipart/form-data refused: ${parsed.detail}`);
  let action = '';
  let id = '';
  let text = '';
  let tags = '';
  for (const part of parsed.parts) {
    const value = new TextDecoder('utf-8').decode(part.bytes).trim();
    if (part.name === 'action') action = value;
    else if (part.name === 'id') id = value;
    else if (part.name === 'text') text = value;
    else if (part.name === 'tags') tags = value;
  }
  if (action !== 'write' && action !== 'forget') {
    throw new HttpProblem(400, 'a card form needs action "write" or "forget"');
  }
  return { action, id, text, tags: action === 'write' ? tagsOf(tags) : [] };
}

function problemText(
  problems: readonly { readonly kind: string; readonly detail: string }[],
): string {
  return problems.map((one) => `${one.kind}: ${one.detail}`).join('; ');
}

/**
 * The HTTP status for a `validateResume` refusal reached through the decision route.
 *
 * An expired ask is `410 Gone`: the resource existed and is no longer answerable. Every other
 * refusal kind the resume contract can name is a malformed request (`400`). The mapping is exported
 * so a host mounting these routes in its own server answers with the same statuses.
 */
export function resumeRefusalStatus(kind: string): number {
  return kind === 'expired' ? 410 : 400;
}

/** The fields of the paused ask a resumed decision reports over the AG-UI stream. */
type ResumedAsk = {
  readonly threadId: string;
  readonly runId: string;
  readonly changeSetHash: string;
  readonly interruptId: string;
};

/**
 * The event stream of one resumed decision: start, the recorded step, a snapshot of what was
 * decided and the success that closes the resumed run.
 *
 * The snapshot carries the amendment when the person approved an edited answer, so an AG-UI
 * client sees the content that was actually approved rather than only that something was. An
 * unamended decision carries no `amendment` key at all, which keeps the plain approve/deny stream
 * byte-for-byte what it was before amendments existed.
 */
function resumedEvents(outcome: {
  readonly ask: ResumedAsk;
  readonly decision: ApprovalDecision;
  readonly replay: boolean;
  readonly applied: number;
  readonly amendment?: {
    readonly answer: string;
    readonly citations: readonly string[];
  };
}): readonly AguiEvent[] {
  const runId = `${outcome.ask.runId}-resume`;
  const amendment =
    outcome.amendment === undefined
      ? undefined
      : {
          answer: outcome.amendment.answer,
          citations: [...outcome.amendment.citations],
        };
  return [
    { type: 'RUN_STARTED', threadId: outcome.ask.threadId, runId },
    { type: 'STEP_STARTED', stepName: 'record-approval' },
    { type: 'STEP_FINISHED', stepName: 'record-approval' },
    {
      type: 'STATE_SNAPSHOT',
      snapshot: {
        changeSetHash: outcome.ask.changeSetHash,
        approvalId: outcome.ask.interruptId,
        decision: outcome.decision,
        replay: outcome.replay,
        applied: outcome.applied,
        ...(amendment === undefined ? {} : { amendment }),
      },
    },
    {
      type: 'RUN_FINISHED',
      threadId: outcome.ask.threadId,
      runId,
      outcome: { type: 'success' },
    },
  ];
}

/** The IRI namespace and vocabulary the capability-map export writes. */
const CAPABILITY_IRI = 'https://cortex.local/capability/';
const CAPABILITY_VOCAB = 'https://cortex.local/vocab#';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDFS_NS = 'http://www.w3.org/2000/01/rdf-schema#';
const RDFS_LABEL = `${RDFS_NS}label`;
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const XSD_BOOLEAN = 'http://www.w3.org/2001/XMLSchema#boolean';

type GraphQuad = GraphInput['quads'][number];

/**
 * Project the portal's capability tiles into one RDF graph.
 *
 * Every tile becomes one `cx:Capability` resource: its label, state, gate flag, the four ledger
 * checks and the source site. The graph is the same data the portal page draws, in a form the
 * export package can serialise as Turtle, RDF/XML, JSON-LD, OWL or N-Triples.
 */
export function capabilityGraph(tiles: readonly CapabilityTile[]): GraphInput {
  const iriTerm = (value: string): GraphQuad['s'] => ({ kind: 'iri', value });
  const text = (value: string): GraphQuad['o'] => ({
    kind: 'literal',
    value,
    datatype: XSD_STRING,
  });
  const bool = (value: boolean): GraphQuad['o'] => ({
    kind: 'literal',
    value: value ? 'true' : 'false',
    datatype: XSD_BOOLEAN,
  });
  const quads: GraphQuad[] = [];
  for (const tile of tiles) {
    const subject = iriTerm(`${CAPABILITY_IRI}${encodeURIComponent(tile.id)}`);
    const add = (predicate: string, object: GraphQuad['o']): void => {
      quads.push({ s: subject, p: iriTerm(predicate), o: object });
    };
    add(RDF_TYPE, iriTerm(`${CAPABILITY_VOCAB}Capability`));
    add(RDFS_LABEL, text(tile.label));
    add(`${CAPABILITY_VOCAB}state`, text(tile.state));
    add(`${CAPABILITY_VOCAB}gated`, bool(tile.gated));
    add(`${CAPABILITY_VOCAB}d1`, bool(tile.checks.d1));
    add(`${CAPABILITY_VOCAB}d2`, bool(tile.checks.d2));
    add(`${CAPABILITY_VOCAB}d3`, bool(tile.checks.d3));
    add(`${CAPABILITY_VOCAB}d4`, bool(tile.checks.d4));
    add(`${CAPABILITY_VOCAB}site`, text(tile.site));
  }
  return {
    kind: 'graph',
    quads,
    prefixes: { cx: CAPABILITY_VOCAB, rdfs: RDFS_NS },
  };
}

const EXPORT_ROWS = new Map<string, ExportFormatInfo>(
  exportMetadata().map((row) => [row.format, row]),
);

/** Pick the requested export format, or negotiate one from the Accept header. */
function resolveExport(
  url: URL,
  accept: string | undefined,
): { row: ExportFormatInfo; variant: string } {
  const requested = url.searchParams.get('format');
  let requestedRow: ExportFormatInfo | undefined;
  if (requested === null) {
    const negotiated = negotiate(accept ?? '*/*', { kind: 'graph' });
    if (negotiated === undefined) {
      throw new HttpProblem(406, 'no export format matches the Accept header');
    }
    requestedRow = EXPORT_ROWS.get(negotiated.format) as ExportFormatInfo;
  } else {
    requestedRow = EXPORT_ROWS.get(requested);
    if (requestedRow === undefined) {
      throw new HttpProblem(400, `format "${requested}" is not exported by cortex-io`);
    }
  }
  if (!requestedRow.inputKinds.includes('graph')) {
    throw new HttpProblem(
      400,
      `format "${requestedRow.format}" needs the "${requestedRow.inputKinds.join('/')}" input kind, the capability map produces a graph`,
    );
  }
  const requestedVariant = url.searchParams.get('variant') ?? requestedRow.variants[0];
  if (!requestedRow.variants.includes(requestedVariant as string)) {
    throw new HttpProblem(
      400,
      `format "${requestedRow.format}" has no variant "${requestedVariant}" (known: ${requestedRow.variants.join(', ')})`,
    );
  }
  return { row: requestedRow, variant: requestedVariant as string };
}

/**
 * Build the request handler for one portal.
 *
 * The handler is returned separately from listening so a host can mount it in its own HTTP server
 * or test it over a real socket with `startPlaygroundServer`.
 */
export function createPlaygroundHandler(
  options: PlaygroundServerOptions,
): (req: IncomingMessage, res: ServerResponse) => void {
  const {
    tiles,
    approvalKey,
    store: queueStore,
    cards: cardStore,
    proposals: proposalStore,
    proposer: injectedProposer,
    auth,
    limits,
    limiter: injectedLimiter,
    jsPort,
  } = options;
  const limiter = injectedLimiter ?? (limits === undefined ? undefined : createRateLimiter(limits));
  const proposer = injectedProposer ?? createDefaultProposer(options.env ?? process.env);
  const now = options.now ?? (() => new Date().toISOString());
  const proposalTtlMs = options.proposalTtlMs;
  const observability = options.observability ?? createObservabilityBuffer();
  if (proposalTtlMs !== undefined && (!Number.isFinite(proposalTtlMs) || proposalTtlMs <= 0)) {
    throw new Error('proposalTtlMs must be a positive number of milliseconds');
  }

  /**
   * Ask the configured proposer one question over an upload's chunks.
   *
   * The chunks become passages with positional ids, the extractive reader ranks them and only the
   * ranked hits are handed to the proposer, so a reply can only cite passages the reader already
   * chose. The proposal is admitted into the book and, on first admission, an approval ask with
   * the proposal id is opened in the queue; a re-asked question whose answer repeats is a replay
   * that writes nothing.
   */
  const propose = async (
    form: ProposalForm,
    tenant: string,
    store: QueueStore,
    bookStore: ProposalStore,
  ): Promise<{
    readonly book: ProposalBook;
    readonly proposal: Proposal;
    readonly replay: boolean;
  }> => {
    if (proposer === undefined) {
      throw new HttpProblem(503, 'no proposer is configured on this server');
    }
    const reading = await readChunks(form.file.fileName, form.file.bytes, tenant);
    if (!reading.ok) {
      const detail = reading.refusals
        .map((refusal) => `${refusal.reason}: ${refusal.detail}`)
        .join('; ');
      throw new HttpProblem(422, `proposal passages refused: ${detail}`);
    }
    const passages: Passage[] = reading.chunks.map((row, index) => ({
      id: `passage-${String(index + 1)}`,
      text: row.text,
    }));
    // `ingest` refuses an empty bundle, so an accepted reading always carries at least one chunk.
    const answer = askKnowledge(form.question, passages);
    if (answer.hits.length === 0) {
      throw new HttpProblem(422, 'proposal refused: no passage matches the question');
    }
    const selected = answer.hits.flatMap((hit) =>
      passages.filter((passage) => passage.id === hit.id),
    );
    let reply: unknown;
    try {
      reply = await proposer({ question: form.question, passages: selected });
    } catch (error) {
      throw new HttpProblem(502, `proposer failed: ${(error as Error).message}`);
    }
    const expiresAt =
      proposalTtlMs === undefined
        ? undefined
        : new Date(Date.parse(now()) + proposalTtlMs).toISOString();
    const outcome = proposalOf(
      form.question,
      reply,
      selected.map((passage) => passage.id),
      expiresAt === undefined ? undefined : { expiresAt },
    );
    if (!outcome.ok) {
      throw new HttpProblem(422, `proposal refused: ${problemText(outcome.problems)}`);
    }
    const admitted = putProposal(bookStore.read(), outcome.proposal);
    if (!admitted.ok) {
      throw new HttpProblem(409, `proposal refused: ${problemText(admitted.problems)}`);
    }
    if (!admitted.replay) {
      const asked = enqueueApproval(store.read(), {
        interruptId: admitted.proposal.id,
        threadId: `proposal:${admitted.proposal.id}`,
        runId: `proposal:${admitted.proposal.id}`,
        changeSetHash: proposalDigest(admitted.proposal),
        reason: admitted.proposal.question,
        openedAt: now(),
        ...(expiresAt === undefined ? {} : { expiresAt }),
      });
      if (!asked.ok) {
        throw new HttpProblem(409, `approval ask refused: ${problemText(asked.problems)}`);
      }
      bookStore.write(admitted.book);
      store.write(asked.queue);
    }
    return { book: admitted.book, proposal: admitted.proposal, replay: admitted.replay };
  };

  /**
   * Record one human decision over a proposal: the proposal first, then the approval queue entry
   * opened with it, then — only on approval — the memory card the proposal stands for. Every
   * transition is computed before the first write, so a refusal writes nothing. `edit` is the
   * optional approval edit (an amended answer and/or citations); a field-shaped edit refusal is
   * a 400, a content refusal (`uncited`, `unknown-citation`) or conflict a 409.
   */
  const decide = (
    id: string,
    decision: unknown,
    actor: unknown,
    edit: unknown,
    store: QueueStore,
    bookStore: ProposalStore,
    cards: CardStore,
  ): {
    readonly book: ProposalBook;
    readonly proposal: Proposal;
    readonly replay: boolean;
    readonly card?: MemoryCard;
  } => {
    if (decision !== 'approve' && decision !== 'deny') {
      throw new HttpProblem(400, 'decision must be approve or deny');
    }
    if (typeof actor !== 'string' || actor.trim() === '') {
      throw new HttpProblem(400, 'actor must be a non-blank string');
    }
    const at = now();
    const decided = decideProposalBook(bookStore.read(), id, decision, actor, at, edit);
    if (!decided.ok) {
      const kinds = decided.problems.map((one) => one.kind);
      const status = kinds.includes('unknown-proposal')
        ? 404
        : kinds.includes('bad-field')
          ? 400
          : kinds.includes('expired')
            ? 410
            : 409;
      throw new HttpProblem(status, `decision refused: ${problemText(decided.problems)}`);
    }
    if (decided.replay) return { book: decided.book, proposal: decided.proposal, replay: true };
    const resolved = resolveApproval(
      store.read(),
      {
        interruptId: id,
        decision,
        actor,
        reason: decided.proposal.question,
        at,
      },
      approvalKey,
    );
    if (!resolved.ok) {
      throw new HttpProblem(409, `approval decision refused: ${problemText(resolved.problems)}`);
    }
    let card: MemoryCard | undefined;
    let replica: CardReplica | undefined;
    if (decision === 'approve') {
      const written = putCard(cards.read(), proposalCard(decided.proposal), at);
      if (!written.ok) {
        throw new HttpProblem(409, `card refused: ${problemText(written.problems)}`);
      }
      card = written.card;
      replica = written.replica;
    }
    bookStore.write(decided.book);
    store.write(resolved.queue);
    if (replica !== undefined) cards.write(replica);
    return {
      book: decided.book,
      proposal: decided.proposal,
      replay: false,
      ...(card === undefined ? {} : { card }),
    };
  };

  const page = renderPortalPage({
    title: 'Cortex playground',
    tiles,
    notes: [
      'Local portal for cortex-playground: the capability map, upload readings and durable human approvals.',
    ],
  });

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method as string;
    const url = new URL(req.url as string, 'http://127.0.0.1');
    const path = url.pathname;

    const identity =
      auth === undefined ? undefined : authenticatePortal(auth, req.headers.authorization);
    if (auth !== undefined && identity === undefined) {
      res.writeHead(401, {
        'content-type': 'application/json; charset=utf-8',
        'www-authenticate': portalChallenge(auth),
      });
      res.end(JSON.stringify({ error: 'authentication required' }));
      return;
    }
    const decisionRoute =
      DECISION_ROUTE.test(path) ||
      PROPOSAL_DECISION_ROUTE.test(path) ||
      PROPOSAL_API_DECISION_ROUTE.test(path);
    const required: PortalScope =
      method === 'GET' || method === 'HEAD' ? 'read' : decisionRoute ? 'decide' : 'write';
    if (identity !== undefined && !hasPortalScope(identity, required)) {
      sendJson(res, 403, { error: `the credential lacks the "${required}" scope` });
      return;
    }
    if (limiter !== undefined) {
      const verdict = limiter(identity === undefined ? 'anonymous' : identity.user);
      if (!verdict.allowed) {
        res.writeHead(429, {
          'content-type': 'application/json; charset=utf-8',
          'retry-after': String(verdict.retryAfterSeconds),
        });
        res.end(JSON.stringify({ error: 'rate limit exceeded' }));
        return;
      }
    }
    const tenant = portalTenant(identity?.tenant);
    const canDecide = identity === undefined || hasPortalScope(identity, 'decide');
    const store = queueStore.forTenant(tenant);
    const cards = cardStore === undefined ? undefined : cardStore.forTenant(tenant);
    const proposals =
      proposalStore === undefined || cards === undefined
        ? undefined
        : proposalStore.forTenant(tenant);
    if (method === 'GET' && path === '/') {
      sendHtml(res, page);
      return;
    }
    if (method === 'GET' && path === '/studio') {
      sendHtml(res, renderStudioPage());
      return;
    }
    if (method === 'GET' && path === '/observability') {
      const snapshot = observability.snapshot();
      const query = observabilityQueryOf(url.searchParams);
      sendHtml(
        res,
        renderObservabilityPage(
          snapshot,
          filterSnapshot(snapshot, observabilityFilterOf(query)),
          query,
        ),
      );
      return;
    }
    if (method === 'GET' && path === '/api/observability') {
      sendJson(res, 200, observability.snapshot());
      return;
    }
    if (method === 'POST' && path === '/upload') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderUploadPage(await readUpload(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/batch') {
      sendHtml(res, renderBatchFormPage());
      return;
    }
    if (method === 'POST' && path === '/batch') {
      const files = await readBatchUploads(req);
      if (wantsProgressStream(req)) {
        await streamBatchProgress(res, (onProgress) => readBatch(files, tenant, onProgress));
        return;
      }
      sendHtml(res, renderBatchPage(await readBatch(files, tenant)));
      return;
    }
    if (method === 'GET' && path === '/batch-convert') {
      sendHtml(res, renderBatchConvertFormPage());
      return;
    }
    if (method === 'POST' && path === '/batch-convert') {
      const form = await readBatchConvertForm(req);
      const archive = wantsArchive(url, form);
      if (wantsProgressStream(req)) {
        if (archive) {
          throw new HttpProblem(400, 'a progress stream cannot be combined with an archive');
        }
        const target = resolveBatchConvert(form);
        await streamBatchProgress(res, (onProgress) =>
          batchConvert(form.files, target.format, {
            variant: target.variant,
            tenant,
            onProgress,
          }),
        );
        return;
      }
      const reading = await convertBatchRequest(form, tenant);
      if (archive) {
        sendBatchArchive(res, reading);
        return;
      }
      sendHtml(res, renderBatchConvertPage(reading));
      return;
    }
    if (method === 'GET' && path === '/batch-validate') {
      sendHtml(res, renderBatchValidationFormPage());
      return;
    }
    if (method === 'POST' && path === '/batch-validate') {
      const form = await readBatchValidationForm(req);
      if (wantsProgressStream(req)) {
        if (form.format !== '') {
          throw new HttpProblem(400, 'a progress stream cannot be combined with a "format" export');
        }
        await streamBatchProgress(res, (onProgress) =>
          readValidationBatch(form.shapes, form.data, tenant, sparqlQueryPort, jsPort, onProgress),
        );
        return;
      }
      if (form.format === 'json') {
        const reading = await readValidationBatch(
          form.shapes,
          form.data,
          tenant,
          sparqlQueryPort,
          jsPort,
        );
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': 'attachment; filename="batch-validation.json"',
        });
        res.end(JSON.stringify({ batchValidation: reading }));
        return;
      }
      if (form.format === 'turtle' || form.format === 'jsonld') {
        const reading = await readValidationBatch(
          form.shapes,
          form.data,
          tenant,
          sparqlQueryPort,
          jsPort,
        );
        const report: MergedValidationReportExport = mergedValidationReportOf(reading, form.format);
        if (!report.ok) {
          const detail =
            report.reason === 'shapes-refused'
              ? report.refusals.map((refusal) => `${refusal.reason}: ${refusal.detail}`).join('; ')
              : 'no data file was validated';
          throw new HttpProblem(422, `batch validation report refused: ${detail}`);
        }
        res.writeHead(200, {
          'content-type': report.mediaType,
          'content-disposition': `attachment; filename="${report.fileName}"`,
          'x-cortex-export-format': report.format,
        });
        res.end(report.text);
        return;
      }
      if (form.format === 'zip') {
        const reading = await readValidationBatch(
          form.shapes,
          form.data,
          tenant,
          sparqlQueryPort,
          jsPort,
        );
        const archive: MergedValidationArchive = mergedValidationArchiveOf(reading);
        if (!archive.ok) {
          const detail =
            archive.reason === 'shapes-refused'
              ? archive.refusals.map((refusal) => `${refusal.reason}: ${refusal.detail}`).join('; ')
              : 'no data file was validated';
          throw new HttpProblem(422, `batch validation archive refused: ${detail}`);
        }
        res.writeHead(200, {
          'content-type': 'application/zip',
          'content-disposition': `attachment; filename="${archive.fileName}"`,
          'content-length': String(archive.bytes.length),
        });
        res.end(archive.bytes);
        return;
      }
      if (form.format !== '') {
        throw new HttpProblem(400, 'format must be "json", "turtle", "jsonld" or "zip"');
      }
      sendHtml(
        res,
        renderBatchValidationPage(
          await readValidationBatch(form.shapes, form.data, tenant, sparqlQueryPort, jsPort),
        ),
      );
      return;
    }
    if (method === 'GET' && path === '/sparql') {
      sendHtml(res, renderSparqlFormPage());
      return;
    }
    if (method === 'POST' && path === '/sparql') {
      const form = await readStudioForm(req);
      const sparql = sparqlFormOf(form.fields);
      const outcome = sparqlOverText(sparql.query, sparql.data, sparql.format);
      sendHtml(res, renderSparqlPage(outcome));
      return;
    }
    if (method === 'GET' && path === '/proactive') {
      sendHtml(res, renderProactiveReplayFormPage());
      return;
    }
    if (method === 'POST' && path === '/proactive') {
      const form = await readStudioForm(req);
      sendHtml(res, renderProactiveReplayPage(proactiveReplayOf(form.fields)));
      return;
    }
    if (method === 'GET' && path === '/sessions') {
      sendHtml(res, renderSessionsFormPage());
      return;
    }
    if (method === 'POST' && path === '/sessions') {
      const form = await readStudioForm(req);
      sendHtml(res, renderSessionsPage(sessionPanelOf(form.fields)));
      return;
    }
    if (method === 'GET' && path === '/openui') {
      sendHtml(res, renderOpenUiFormPage());
      return;
    }
    if (method === 'POST' && path === '/openui') {
      const form = await readStudioForm(req);
      const source = form.fields['source'] ?? '';
      if (source.trim() === '')
        throw new HttpProblem(400, 'the OpenUI form needs a non-blank "source"');
      sendHtml(res, renderOpenUiPage(renderOpenUi(source)));
      return;
    }
    if (method === 'GET' && path === '/chunks') {
      sendHtml(res, renderChunksFormPage());
      return;
    }
    if (method === 'POST' && path === '/chunks') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderChunksPage(await readChunks(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/rdf12') {
      sendHtml(res, renderRdf12FormPage());
      return;
    }
    if (method === 'POST' && path === '/rdf12') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderRdf12Page(await rdf12ReadingOf(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/consolidate') {
      sendHtml(res, renderConsolidateFormPage());
      return;
    }
    if (method === 'POST' && path === '/consolidate') {
      const form = await readStudioForm(req);
      const file = requireUploadFile(form);
      const asJson = form.fields['format'] === 'json';
      if (isConsolidationSchedule(file.bytes)) {
        const schedule = readConsolidationSchedule(file.fileName, file.bytes, tenant);
        if (asJson) {
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'content-disposition': 'attachment; filename="consolidate-schedule.json"',
          });
          res.end(JSON.stringify({ schedule }));
          return;
        }
        sendHtml(res, renderConsolidateSchedulePage(schedule));
        return;
      }
      const reading = readConsolidation(file.fileName, file.bytes, tenant);
      if (asJson) {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': 'attachment; filename="consolidate.json"',
        });
        res.end(JSON.stringify({ consolidation: reading }));
        return;
      }
      sendHtml(res, renderConsolidatePage(reading));
      return;
    }
    if (method === 'POST' && path === '/convert') {
      const form = await readStudioForm(req);
      const file = requireUploadFile(form);
      const converted = await convertUpload(file.fileName, file.bytes, tenant);
      const refused = (detail: string): void => {
        res.writeHead(422, { 'content-type': 'text/html; charset=utf-8' });
        res.end(renderStudioErrorPage(detail));
      };
      if (!converted.ok) {
        const detail = converted.refusals
          .map((refusal) => `${refusal.reason}: ${refusal.detail}`)
          .join('; ');
        refused(`convert refused: ${detail}`);
        return;
      }
      const requestedFormat = form.fields['format'] ?? '';
      let row: ExportFormatInfo;
      if (requestedFormat !== '') {
        const found = EXPORT_ROWS.get(requestedFormat);
        if (found === undefined) {
          refused(`format "${requestedFormat}" is not exported by cortex-io`);
          return;
        }
        row = found;
      } else {
        const accept = form.fields['format'] === undefined ? (req.headers.accept ?? '*/*') : '*/*';
        const negotiated = negotiate(accept, { kind: converted.kind });
        if (negotiated === undefined) {
          refused(
            `no export format matches the Accept header for the converted ${converted.kind} input`,
          );
          return;
        }
        row = EXPORT_ROWS.get(negotiated.format) as ExportFormatInfo;
      }
      if (!row.inputKinds.includes(converted.kind)) {
        refused(
          `format "${row.format}" needs the "${row.inputKinds.join('/')}" input kind, the upload converted to "${converted.kind}"`,
        );
        return;
      }
      const variantField = form.fields['variant'];
      const requestedVariant =
        variantField === undefined || variantField === '' ? row.variants[0] : variantField;
      if (!row.variants.includes(requestedVariant as string)) {
        refused(
          `format "${row.format}" has no variant "${requestedVariant}" (known: ${row.variants.join(', ')})`,
        );
        return;
      }
      const artifact = exportKnowledge(converted.input, row.format, {
        variant: requestedVariant as string,
      });
      res.writeHead(200, {
        'content-type': artifact.mediaType,
        'content-disposition': `inline; filename="converted.${artifact.extension}"`,
        'x-cortex-export-format': artifact.format,
        'x-cortex-export-variant': artifact.variant,
        'x-cortex-export-source': converted.formatId,
      });
      res.end(artifact.text);
      return;
    }
    if (method === 'GET' && path === '/vocabulary') {
      sendHtml(res, renderVocabularyFormPage());
      return;
    }
    if (method === 'POST' && path === '/vocabulary') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderVocabularyPage(await readVocabulary(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/shapes') {
      sendHtml(res, renderShapesFormPage());
      return;
    }
    if (method === 'POST' && path === '/shapes') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderShapesPage(await readShapes(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/okf') {
      sendHtml(res, renderOkfFormPage());
      return;
    }
    if (method === 'POST' && path === '/okf') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderOkfPage(await readOkf(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/rif') {
      sendHtml(res, renderRifFormPage());
      return;
    }
    if (method === 'POST' && path === '/rif') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderRifPage(await readRif(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/swrl') {
      sendHtml(res, renderSwrlFormPage());
      return;
    }
    if (method === 'POST' && path === '/swrl') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderSwrlPage(await readSwrl(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/xtm') {
      sendHtml(res, renderXtmFormPage());
      return;
    }
    if (method === 'POST' && path === '/xtm') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderXtmPage(await readXtm(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/clif') {
      sendHtml(res, renderClifFormPage());
      return;
    }
    if (method === 'POST' && path === '/clif') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderClifPage(await readClif(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/biopax') {
      sendHtml(res, renderBiopaxFormPage());
      return;
    }
    if (method === 'POST' && path === '/biopax') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderBiopaxPage(await readBiopax(file.fileName, file.bytes, tenant)));
      return;
    }

    if (method === 'GET' && path === '/ruleml') {
      sendHtml(res, renderRulemlFormPage());
      return;
    }
    if (method === 'POST' && path === '/ruleml') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderRulemlPage(await readRuleml(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/wikitext') {
      sendHtml(res, renderWikitextFormPage());
      return;
    }
    if (method === 'POST' && path === '/wikitext') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderWikitextPage(await readWikitext(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/dsn') {
      sendHtml(res, renderDsnFormPage());
      return;
    }
    if (method === 'POST' && path === '/dsn') {
      const file = requireUploadFile(await readStudioForm(req));
      sendHtml(res, renderDsnPage(await readDsn(file.fileName, file.bytes, tenant)));
      return;
    }
    if (method === 'GET' && path === '/r2rml') {
      sendHtml(res, renderR2rmlFormPage());
      return;
    }
    if (method === 'POST' && path === '/r2rml') {
      const form = await readStudioForm(req);
      const file = requireUploadFile(form);
      const reading = await readR2rml(file.fileName, file.bytes, tenant);
      let lift: R2rmlLift | undefined;
      if (form.tables.length > 0) {
        const tables = await readR2rmlTables(form.tables.map(tableUploadOf), tenant);
        if (!tables.ok) {
          const detail = tables.refusals
            .map((refusal) => `${refusal.reason}: ${refusal.detail}`)
            .join('; ');
          throw new HttpProblem(400, `r2rml table upload refused: ${detail}`);
        }
        lift = materializeR2rml(reading, tables.tables);
      }
      sendHtml(res, renderR2rmlPage(reading, lift));
      return;
    }
    if (method === 'GET' && path === '/graph-edit') {
      sendHtml(res, renderGraphEditFormPage());
      return;
    }
    if (method === 'POST' && path === '/graph-edit') {
      const form = await readGraphEditForm(req);
      const reading =
        form.file !== undefined
          ? await readGraphEdit(form.file, form.edits, tenant, form.history)
          : graphEditTextOf(form.graph, form.edits, tenant, form.history);
      if (form.format === 'turtle') {
        if (!reading.ok) {
          const detail = reading.refusals
            .map((refusal) => `${refusal.reason}: ${refusal.detail}`)
            .join('; ');
          throw new HttpProblem(422, `graph edit refused: ${detail}`);
        }
        const graph: GraphInput = { kind: 'graph', quads: parseNTriples(reading.resultText) };
        const artifact = exportKnowledge(graph, 'turtle');
        res.writeHead(200, {
          'content-type': artifact.mediaType,
          'content-disposition': 'attachment; filename="graph-edit.ttl"',
          'x-cortex-export-format': artifact.format,
        });
        res.end(artifact.text);
        return;
      }
      sendHtml(res, renderGraphEditPage(reading));
      return;
    }
    if (method === 'GET' && path === '/validate') {
      sendHtml(res, renderValidationFormPage());
      return;
    }
    if (method === 'POST' && path === '/validate') {
      const files = await readValidationUploads(req);
      if (files.format === 'json') {
        const reading = await readValidation(
          files.shapes,
          files.data,
          tenant,
          sparqlQueryPort,
          jsPort,
        );
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': 'attachment; filename="validation-report.json"',
        });
        res.end(JSON.stringify({ validation: reading }));
        return;
      }
      if (files.format === 'turtle' || files.format === 'jsonld') {
        const report = await readValidationReport(
          files.shapes,
          files.data,
          files.format,
          tenant,
          sparqlQueryPort,
          jsPort,
        );
        if (!report.ok) {
          const detail = report.refusals
            .map((refusal) => `${refusal.reason}: ${refusal.detail}`)
            .join('; ');
          throw new HttpProblem(422, `validation report refused: ${detail}`);
        }
        res.writeHead(200, {
          'content-type': report.mediaType,
          'content-disposition': `attachment; filename="${report.fileName}"`,
          'x-cortex-export-format': report.format,
        });
        res.end(report.text);
        return;
      }
      const reading = await readValidation(
        files.shapes,
        files.data,
        tenant,
        sparqlQueryPort,
        jsPort,
      );
      sendHtml(res, renderValidationPage(reading));
      return;
    }
    if (method === 'GET' && path === '/infer') {
      sendHtml(res, renderInferenceFormPage());
      return;
    }
    if (method === 'POST' && path === '/infer') {
      const files = await readValidationUploads(req, 'inference');
      const reading = await readInference(
        files.shapes,
        files.data,
        tenant,
        sparqlQueryPort,
        jsPort,
      );
      if (files.format === 'json') {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': 'attachment; filename="inference.json"',
        });
        res.end(JSON.stringify({ inference: reading }));
        return;
      }
      sendHtml(res, renderInferencePage(reading));
      return;
    }
    if (method === 'GET' && path === '/qa') {
      sendHtml(res, renderQaFormPage());
      return;
    }
    if (method === 'POST' && path === '/qa') {
      const form = await readQaForm(req);
      const passages: Passage[] = [...form.passages];
      let corpus: ChunksReading | undefined;
      if (form.corpus !== undefined) {
        const decoded = await corpusPassages(form.corpus, tenant, form.corpusVersion);
        passages.push(...decoded.passages);
        corpus = decoded.reading;
      }
      let kept: readonly Passage[] = passages;
      let version: QaVersionFilter | undefined;
      if (form.version !== undefined) {
        const filtered = filterPassagesByVersion(passages, form.version);
        kept = filtered.passages;
        version = filtered.filter;
      }
      sendHtml(res, renderQaPage(askKnowledge(form.question, kept), corpus, kept, version));
      return;
    }
    if (method === 'GET' && path === '/reasoning') {
      sendHtml(res, renderReasoningFormPage());
      return;
    }
    if (method === 'POST' && path === '/reasoning') {
      const form = await readReasoningForm(req);
      let reasoning: OntologyReasoning;
      if (form.kind === 'document') {
        try {
          reasoning = reasonOntology(form.document);
        } catch (error) {
          throw new HttpProblem(400, (error as Error).message);
        }
        sendHtml(res, renderReasoningPage(reasoning));
        return;
      }
      const imported = await readOntologySource(form.fileName, form.bytes, tenant);
      if (!imported.ok) {
        throw new HttpProblem(
          400,
          `the ontology was refused: ${imported.refusals
            .map((refusal) => `${refusal.reason}: ${refusal.detail}`)
            .join('; ')}`,
        );
      }
      try {
        reasoning = reasonOntology(imported.document);
      } catch (error) {
        throw new HttpProblem(400, (error as Error).message);
      }
      sendHtml(res, renderReasoningPage(reasoning, imported));
      return;
    }
    if (method === 'GET' && path === '/api/capabilities') {
      sendJson(res, 200, { tiles });
      return;
    }
    if (method === 'GET' && path === '/api/formats') {
      sendJson(res, 200, { formats: createBuiltinRegistry().capabilities() });
      return;
    }
    if (method === 'POST' && path === '/api/upload') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'upload needs a non-blank name query parameter');
      }
      const bytes = new Uint8Array(await readBody(req));
      const reading = await readUpload(name, bytes, tenant);
      sendJson(res, 200, { reading });
      return;
    }
    if (method === 'POST' && path === '/api/batch') {
      const files = await readBatchUploads(req);
      if (wantsProgressStream(req)) {
        await streamBatchProgress(res, (onProgress) => readBatch(files, tenant, onProgress));
        return;
      }
      sendJson(res, 200, { batch: await readBatch(files, tenant) });
      return;
    }
    if (method === 'POST' && path === '/api/batch-convert') {
      const form = await readBatchConvertForm(req);
      const archive = wantsArchive(url, form);
      if (wantsProgressStream(req)) {
        if (archive) {
          throw new HttpProblem(400, 'a progress stream cannot be combined with an archive');
        }
        const target = resolveBatchConvert(form);
        await streamBatchProgress(res, (onProgress) =>
          batchConvert(form.files, target.format, {
            variant: target.variant,
            tenant,
            onProgress,
          }),
        );
        return;
      }
      const reading = await convertBatchRequest(form, tenant);
      if (archive) {
        sendBatchArchive(res, reading);
        return;
      }
      sendJson(res, 200, { batchConvert: reading });
      return;
    }
    if (method === 'POST' && path === '/api/batch-validate') {
      const form = await readBatchValidationForm(req);
      if (wantsProgressStream(req)) {
        await streamBatchProgress(res, (onProgress) =>
          readValidationBatch(form.shapes, form.data, tenant, sparqlQueryPort, jsPort, onProgress),
        );
        return;
      }
      sendJson(res, 200, {
        batchValidation: await readValidationBatch(
          form.shapes,
          form.data,
          tenant,
          sparqlQueryPort,
          jsPort,
        ),
      });
      return;
    }
    if (method === 'POST' && path === '/api/sparql') {
      const body = await readJson(req);
      if (!isRecord(body)) throw new HttpProblem(400, 'a SPARQL request must be a JSON object');
      const query = body['query'];
      if (typeof query !== 'string' || query.trim() === '') {
        throw new HttpProblem(400, 'query must be a non-blank string');
      }
      const data = body['data'];
      if (data !== undefined && typeof data !== 'string') {
        throw new HttpProblem(400, 'data must be a string when present');
      }
      const formatValue = body['format'];
      if (formatValue !== undefined && typeof formatValue !== 'string') {
        throw new HttpProblem(400, 'format must be a string when present');
      }
      const format = formatValue === undefined || formatValue === '' ? 'turtle' : formatValue;
      if (!(SPARQL_DATA_FORMATS as readonly string[]).includes(format)) {
        throw new HttpProblem(400, `format must be one of ${SPARQL_DATA_FORMATS.join(', ')}`);
      }
      const maxRows = body['maxRows'];
      if (
        maxRows !== undefined &&
        (typeof maxRows !== 'number' || !Number.isInteger(maxRows) || maxRows <= 0)
      ) {
        throw new HttpProblem(400, 'maxRows must be a positive integer when present');
      }
      const outcome = sparqlOverText(
        query,
        data ?? '',
        format as SparqlDataFormat,
        maxRows as number | undefined,
      );
      if (!outcome.ok) {
        throw new HttpProblem(400, `sparql refused (${outcome.code}): ${outcome.detail}`);
      }
      sendJson(res, 200, { sparql: answerJson(outcome) });
      return;
    }
    if (method === 'POST' && path === '/api/graph-edit') {
      const form = await readGraphEditForm(req);
      const reading =
        form.file !== undefined
          ? await readGraphEdit(form.file, form.edits, tenant, form.history)
          : graphEditTextOf(form.graph, form.edits, tenant, form.history);
      sendJson(res, 200, { edit: reading });
      return;
    }
    if (method === 'POST' && path === '/api/chunks') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'chunks needs a non-blank name query parameter');
      }
      const bytes = new Uint8Array(await readBody(req));
      const reading = await readChunks(name, bytes, tenant);
      sendJson(res, 200, { reading });
      return;
    }
    if (method === 'POST' && path === '/api/consolidate') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'consolidate needs a non-blank name query parameter');
      }
      const bytes = new Uint8Array(await readBody(req));
      if (isConsolidationSchedule(bytes)) {
        sendJson(res, 200, { schedule: readConsolidationSchedule(name, bytes, tenant) });
        return;
      }
      sendJson(res, 200, { consolidation: readConsolidation(name, bytes, tenant) });
      return;
    }
    if (method === 'POST' && path === '/api/qa') {
      const body = await readJson(req);
      if (!isRecord(body)) throw new HttpProblem(400, 'a question must be a JSON object');
      const question = body['question'];
      if (typeof question !== 'string') {
        throw new HttpProblem(400, 'question must be a string');
      }
      const offered = body['passages'];
      if (!Array.isArray(offered)) {
        throw new HttpProblem(400, 'passages must be an array');
      }
      const passages = jsonPassagesOf(offered);
      const wanted = versionFilterOf(body);
      if (wanted === undefined) {
        sendJson(res, 200, { answer: askKnowledge(question, passages) });
      } else {
        const filtered = filterPassagesByVersion(passages, wanted);
        sendJson(res, 200, {
          answer: askKnowledge(question, filtered.passages),
          filter: filtered.filter,
        });
      }
      return;
    }
    if (method === 'POST' && path === '/api/ask') {
      const body = await readJson(req);
      if (!isRecord(body)) throw new HttpProblem(400, 'an ask request must be a JSON object');
      const question = body['question'];
      if (typeof question !== 'string' || question.trim() === '') {
        throw new HttpProblem(400, 'question must be a non-blank string');
      }
      const offered = body['passages'];
      if (!Array.isArray(offered)) throw new HttpProblem(400, 'passages must be an array');
      const offeredPassages = jsonPassagesOf(offered);
      const wanted = versionFilterOf(body);
      const passages =
        wanted === undefined
          ? offeredPassages
          : filterPassagesByVersion(offeredPassages, wanted).passages;
      const rawHistory = body['history'];
      const history: { role: 'user' | 'assistant'; content: string }[] = [];
      if (rawHistory !== undefined) {
        if (!Array.isArray(rawHistory)) throw new HttpProblem(400, 'history must be an array');
        for (const turn of rawHistory) {
          if (
            !isRecord(turn) ||
            (turn['role'] !== 'user' && turn['role'] !== 'assistant') ||
            typeof turn['content'] !== 'string'
          ) {
            throw new HttpProblem(400, 'each history turn needs role user|assistant and content');
          }
          history.push({ role: turn['role'], content: turn['content'] });
        }
      }
      if (proposer === undefined) {
        throw new HttpProblem(503, 'no proposer is configured on this server');
      }
      const ranked = askKnowledge(question, passages);
      if (ranked.hits.length === 0) {
        throw new HttpProblem(422, 'ask refused: no passage matches the question');
      }
      const selected = ranked.hits.flatMap((hit) =>
        passages.filter((passage) => passage.id === hit.id),
      );
      let reply: unknown;
      try {
        reply = await proposer({ question, passages: selected, history });
      } catch (error) {
        throw new HttpProblem(502, `proposer failed: ${(error as Error).message}`);
      }
      const outcome = proposalOf(
        question,
        reply,
        selected.map((passage) => passage.id),
      );
      if (!outcome.ok) {
        throw new HttpProblem(
          422,
          `answer refused: ${outcome.problems.map((problem) => `${problem.kind}: ${problem.detail}`).join('; ')}`,
        );
      }
      const turns = [
        ...history,
        { role: 'user' as const, content: question },
        { role: 'assistant' as const, content: outcome.proposal.answer },
      ];
      sendJson(res, 200, {
        ask: {
          question,
          answer: outcome.proposal.answer,
          citations: outcome.proposal.citations,
          history: turns,
        },
      });
      return;
    }
    if (method === 'POST' && path === '/api/vocabulary') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'vocabulary needs a non-blank name query parameter');
      }
      const reading = await readVocabulary(name, new Uint8Array(await readBody(req)), tenant);
      sendJson(res, 200, { vocabulary: reading });
      return;
    }
    if (method === 'POST' && path === '/api/shapes') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'shapes needs a non-blank name query parameter');
      }
      const reading = await readShapes(name, new Uint8Array(await readBody(req)), tenant);
      sendJson(res, 200, { shapes: reading });
      return;
    }
    if (method === 'POST' && path === '/api/okf') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'okf needs a non-blank name query parameter');
      }
      const reading = await readOkf(name, new Uint8Array(await readBody(req)), tenant);
      sendJson(res, 200, { okf: reading });
      return;
    }
    if (method === 'POST' && path === '/api/rif') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'rif needs a non-blank name query parameter');
      }
      const reading = await readRif(name, new Uint8Array(await readBody(req)), tenant);
      sendJson(res, 200, { rif: reading });
      return;
    }
    if (method === 'POST' && path === '/api/swrl') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'swrl needs a non-blank name query parameter');
      }
      const reading = await readSwrl(name, new Uint8Array(await readBody(req)), tenant);
      sendJson(res, 200, { swrl: reading });
      return;
    }
    if (method === 'POST' && path === '/api/xtm') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'xtm needs a non-blank name query parameter');
      }
      const reading = await readXtm(name, new Uint8Array(await readBody(req)), tenant);
      sendJson(res, 200, { xtm: reading });
      return;
    }
    if (method === 'POST' && path === '/api/clif') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'clif needs a non-blank name query parameter');
      }
      const reading = await readClif(name, new Uint8Array(await readBody(req)), tenant);
      sendJson(res, 200, { clif: reading });
      return;
    }
    if (method === 'POST' && path === '/api/biopax') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'biopax needs a non-blank name query parameter');
      }
      const reading = await readBiopax(name, new Uint8Array(await readBody(req)), tenant);
      sendJson(res, 200, { biopax: reading });
      return;
    }

    if (method === 'POST' && path === '/api/ruleml') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'ruleml needs a non-blank name query parameter');
      }
      const reading = await readRuleml(name, new Uint8Array(await readBody(req)), tenant);
      sendJson(res, 200, { ruleml: reading });
      return;
    }
    if (method === 'POST' && path === '/api/wikitext') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'wikitext needs a non-blank name query parameter');
      }
      const reading = await readWikitext(name, new Uint8Array(await readBody(req)), tenant);
      sendJson(res, 200, { wikitext: reading });
      return;
    }
    if (method === 'POST' && path === '/api/dsn') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'dsn needs a non-blank name query parameter');
      }
      const reading = await readDsn(name, new Uint8Array(await readBody(req)), tenant);
      sendJson(res, 200, { dsn: reading });
      return;
    }
    if (method === 'POST' && path === '/api/validate') {
      const files = await readValidationUploads(req);
      const validation = await readValidation(
        files.shapes,
        files.data,
        tenant,
        sparqlQueryPort,
        jsPort,
      );
      sendJson(res, 200, { validation });
      return;
    }
    if (method === 'POST' && path === '/api/infer') {
      const files = await readValidationUploads(req, 'inference');
      const inference = await readInference(
        files.shapes,
        files.data,
        tenant,
        sparqlQueryPort,
        jsPort,
      );
      sendJson(res, 200, { inference });
      return;
    }
    if (method === 'POST' && path === '/api/r2rml') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'r2rml needs a non-blank name query parameter');
      }
      const reading = await readR2rml(name, new Uint8Array(await readBody(req)), tenant);
      sendJson(res, 200, { r2rml: reading });
      return;
    }
    if (method === 'POST' && path === '/api/reasoning') {
      const body = await readJson(req);
      if (!isRecord(body)) throw new HttpProblem(400, 'a reasoning request must be a JSON object');
      let reasoning: OntologyReasoning;
      try {
        reasoning = reasonOntology(body['document']);
      } catch (error) {
        throw new HttpProblem(400, (error as Error).message);
      }
      sendJson(res, 200, { reasoning });
      return;
    }
    if (method === 'POST' && path === '/api/convert') {
      const name = url.searchParams.get('name');
      if (name === null || name.trim() === '') {
        throw new HttpProblem(400, 'convert needs a non-blank name query parameter');
      }
      const converted = await convertUpload(name, new Uint8Array(await readBody(req)), tenant);
      if (!converted.ok) {
        const detail = converted.refusals
          .map((refusal) => `${refusal.reason}: ${refusal.detail}`)
          .join('; ');
        throw new HttpProblem(422, `convert refused: ${detail}`);
      }
      const requestedFormat = url.searchParams.get('format');
      let row: ExportFormatInfo;
      if (requestedFormat === null) {
        const negotiated = negotiate(req.headers.accept ?? '*/*', { kind: converted.kind });
        if (negotiated === undefined) {
          throw new HttpProblem(
            406,
            `no export format matches the Accept header for the converted ${converted.kind} input`,
          );
        }
        row = EXPORT_ROWS.get(negotiated.format) as ExportFormatInfo;
      } else {
        const found = EXPORT_ROWS.get(requestedFormat);
        if (found === undefined) {
          throw new HttpProblem(400, `format "${requestedFormat}" is not exported by cortex-io`);
        }
        row = found;
      }
      if (!row.inputKinds.includes(converted.kind)) {
        throw new HttpProblem(
          400,
          `format "${row.format}" needs the "${row.inputKinds.join('/')}" input kind, the upload converted to "${converted.kind}"`,
        );
      }
      const requestedVariant = url.searchParams.get('variant') ?? row.variants[0];
      if (!row.variants.includes(requestedVariant as string)) {
        throw new HttpProblem(
          400,
          `format "${row.format}" has no variant "${requestedVariant}" (known: ${row.variants.join(', ')})`,
        );
      }
      const artifact = exportKnowledge(converted.input, row.format, {
        variant: requestedVariant as string,
      });
      res.writeHead(200, {
        'content-type': artifact.mediaType,
        'content-disposition': `inline; filename="converted.${artifact.extension}"`,
        'x-cortex-export-format': artifact.format,
        'x-cortex-export-variant': artifact.variant,
        'x-cortex-export-source': converted.formatId,
      });
      res.end(artifact.text);
      return;
    }
    if (method === 'GET' && path === '/api/export') {
      const chosen = resolveExport(url, req.headers.accept);
      const artifact = exportKnowledge(capabilityGraph(tiles), chosen.row.format, {
        variant: chosen.variant,
      });
      res.writeHead(200, {
        'content-type': artifact.mediaType,
        'content-disposition': `inline; filename="${artifact.entry}"`,
        'x-cortex-export-format': artifact.format,
        'x-cortex-export-variant': artifact.variant,
      });
      res.end(artifact.text);
      return;
    }
    if (cards !== undefined) {
      if (method === 'GET' && path === '/cards') {
        sendHtml(res, renderCardsPage(cards.read()));
        return;
      }
      if (method === 'POST' && path === '/cards') {
        const form = await readCardForm(req);
        const answer = (status: number, outcome: CardWorkspaceOutcome): void => {
          res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
          res.end(renderCardsPage(cards.read(), outcome));
        };
        if (form.action === 'write') {
          const written = putCard(
            cards.read(),
            { id: form.id, text: form.text, tags: form.tags },
            now(),
          );
          if (!written.ok) {
            answer(422, { kind: 'problems', problems: written.problems });
            return;
          }
          cards.write(written.replica);
          answer(200, { kind: 'notice', action: 'write', id: written.card.id, replay: false });
          return;
        }
        const forgotten = forgetCard(cards.read(), form.id, now());
        if (!forgotten.ok) {
          answer(422, { kind: 'problems', problems: forgotten.problems });
          return;
        }
        cards.write(forgotten.replica);
        answer(200, {
          kind: 'notice',
          action: 'forget',
          id: forgotten.card.id,
          replay: forgotten.replay,
        });
        return;
      }
      if (method === 'POST' && path === '/cards/merge') {
        const file = requireUploadFile(await readStudioForm(req));
        const refused = (detail: string): void => {
          res.writeHead(422, { 'content-type': 'text/html; charset=utf-8' });
          res.end(
            renderCardsPage(cards.read(), {
              kind: 'problems',
              problems: [{ kind: 'bad-field', detail }],
            }),
          );
        };
        let incoming: CardReplica;
        try {
          incoming = parseCardReplicaText(new TextDecoder('utf-8').decode(file.bytes));
        } catch (error: unknown) {
          refused((error as Error).message);
          return;
        }
        const current = cards.read();
        if (incoming.replica === current.replica) {
          refused(`replica "${incoming.replica}" is this server's own replica id`);
          return;
        }
        sendHtml(res, renderCardMergePage(mergeCardReplicas(current, incoming), file.fileName));
        return;
      }
      if (method === 'GET' && path === '/api/cards') {
        sendJson(res, 200, { replica: cards.read() });
        return;
      }
      if (method === 'POST' && path === '/api/cards') {
        const body = await readJson(req);
        const written = putCard(cards.read(), body, now());
        if (!written.ok) {
          throw new HttpProblem(400, `card refused: ${problemText(written.problems)}`);
        }
        cards.write(written.replica);
        sendJson(res, 200, { replica: written.replica, card: written.card });
        return;
      }
      if (method === 'POST' && path === '/api/cards/forget') {
        const body = await readJson(req);
        const id = isRecord(body) ? body['id'] : undefined;
        const forgotten = forgetCard(cards.read(), id, now());
        if (!forgotten.ok) {
          const unknown = forgotten.problems.some((one) => one.kind === 'unknown-card');
          throw new HttpProblem(
            unknown ? 404 : 400,
            `forget refused: ${problemText(forgotten.problems)}`,
          );
        }
        cards.write(forgotten.replica);
        sendJson(res, 200, {
          replica: forgotten.replica,
          card: forgotten.card,
          replay: forgotten.replay,
        });
        return;
      }
      if (method === 'POST' && path === '/api/cards/sync') {
        const body = await readJson(req);
        let incoming: CardReplica;
        try {
          incoming = parseCardReplica(body);
        } catch (error) {
          throw new HttpProblem(400, `sync refused: ${(error as Error).message}`);
        }
        const current = cards.read();
        if (incoming.replica === current.replica) {
          throw new HttpProblem(
            400,
            `sync refused: replica "${incoming.replica}" is this server's own replica id`,
          );
        }
        const merged = mergeCardReplicas(current, incoming);
        cards.write(merged.local);
        sendJson(res, 200, { server: merged.local, client: merged.remote, report: merged.report });
        return;
      }
    }
    if (proposals !== undefined && cards !== undefined) {
      if (method === 'GET' && path === '/proposals') {
        sendHtml(
          res,
          renderProposalsPage(proposals.read(), proposer !== undefined, canDecide, now()),
        );
        return;
      }
      if (method === 'GET' && path === '/api/proposals') {
        sendJson(res, 200, { book: proposals.read() });
        return;
      }
      if (method === 'POST' && path === '/proposals') {
        const form = await readProposalForm(req);
        const asked = await propose(form, tenant, store, proposals);
        sendHtml(res, renderProposalsPage(asked.book, true, canDecide, now()));
        return;
      }
      if (method === 'POST' && path === '/api/proposals') {
        const form = await readProposalForm(req);
        const asked = await propose(form, tenant, store, proposals);
        sendJson(res, 200, { proposal: asked.proposal, replay: asked.replay });
        return;
      }
      const htmlDecision = PROPOSAL_DECISION_ROUTE.exec(path);
      if (method === 'POST' && htmlDecision !== null) {
        const id = proposalIdOf(htmlDecision[1] as string);
        const form = await readDecisionForm(req);
        const decided = decide(
          id,
          form.decision,
          form.actor,
          formEdit(form),
          store,
          proposals,
          cards,
        );
        sendHtml(res, renderProposalsPage(decided.book, proposer !== undefined, canDecide, now()));
        return;
      }
      const apiDecision = PROPOSAL_API_DECISION_ROUTE.exec(path);
      if (method === 'POST' && apiDecision !== null) {
        const id = proposalIdOf(apiDecision[1] as string);
        const body = await readJson(req);
        if (!isRecord(body)) throw new HttpProblem(400, 'a decision must be a JSON object');
        const decided = decide(
          id,
          body['decision'],
          body['actor'],
          bodyEdit(body),
          store,
          proposals,
          cards,
        );
        sendJson(res, 200, {
          proposal: decided.proposal,
          replay: decided.replay,
          ...(decided.card === undefined ? {} : { card: decided.card }),
        });
        return;
      }
    }
    if (method === 'GET' && path === '/api/approvals') {
      const queue = store.read();
      sendJson(res, 200, { entries: queue.entries });
      return;
    }
    if (method === 'POST' && path === '/api/approvals') {
      const body = await readJson(req);
      const queue = store.read();
      const asked = enqueueApproval(queue, body);
      if (!asked.ok)
        throw new HttpProblem(400, `approval ask refused: ${problemText(asked.problems)}`);
      store.write(asked.queue);
      const entry = asked.entry;
      const events = pauseForApproval({
        threadId: entry.threadId,
        runId: entry.runId,
        state: { changeSetHash: entry.changeSetHash, approvalId: entry.interruptId },
        prompt: {
          id: entry.interruptId,
          changeSetHash: entry.changeSetHash,
          reason: entry.reason,
        },
        ...(entry.expiresAt === undefined ? {} : { expiresAt: entry.expiresAt }),
      });
      sendEvents(res, events);
      return;
    }
    const decisionMatch = DECISION_ROUTE.exec(path);
    if (method === 'POST' && decisionMatch !== null) {
      let id: string;
      try {
        id = decodeURIComponent(decisionMatch[1] as string);
      } catch {
        throw new HttpProblem(400, 'approval id is not valid percent-encoding');
      }
      const body = await readJson(req);
      if (!isRecord(body)) throw new HttpProblem(400, 'a decision must be a JSON object');
      const chosen = body['decision'];
      if (chosen !== 'approve' && chosen !== 'deny') {
        throw new HttpProblem(400, 'decision must be approve or deny');
      }
      const actor = body['actor'];
      if (typeof actor !== 'string' || actor.trim() === '') {
        throw new HttpProblem(400, 'actor must be a non-blank string');
      }
      const reason = body['reason'];
      if (typeof reason !== 'string' || reason.trim() === '') {
        throw new HttpProblem(400, 'reason must be a non-blank string');
      }
      const amendment = body['amendment'];
      const queue = store.read();
      const entry = queue.entries.find((one) => one.interruptId === id);
      if (entry === undefined) throw new HttpProblem(404, `no approval has id "${id}"`);
      const decision: ApprovalDecision = chosen;
      const bound =
        proposals !== undefined &&
        cards !== undefined &&
        entry.threadId === `proposal:${entry.interruptId}`;
      if (amendment !== undefined && !bound) {
        throw new HttpProblem(409, 'amendment refused: the approval is not bound to a proposal');
      }
      let edit: unknown = amendment;
      if (entry.status === 'pending') {
        const interrupt = approvalInterrupt(
          { id: entry.interruptId, changeSetHash: entry.changeSetHash, reason: entry.reason },
          entry.expiresAt === undefined ? undefined : { expiresAt: entry.expiresAt },
        );
        const resume: ResumeInput = {
          threadId: entry.threadId,
          resume: [
            {
              interruptId: entry.interruptId,
              status: 'resolved',
              payload: {
                approved: decision === 'approve',
                ...(amendment === undefined ? {} : { amendment: amendment as JsonValue }),
              },
            },
          ],
        };
        const checked = validateResume(
          resume,
          { threadId: entry.threadId, interrupts: [interrupt] },
          now(),
        );
        if (!checked.ok) {
          const first = checked.problems[0] as { readonly kind: string; readonly detail: string };
          throw new HttpProblem(
            resumeRefusalStatus(first.kind),
            `resume refused: ${first.kind}: ${first.detail}`,
          );
        }
        edit = resumeAmendment(checked.entries[0] as ResolvedResume);
      }
      if (bound) {
        const decided = decide(id, decision, actor, edit, store, proposals, cards);
        const amended = decided.proposal.amendment;
        sendEvents(
          res,
          resumedEvents({
            ask: entry,
            decision,
            replay: decided.replay,
            applied: store.read().state.applied.length,
            ...(amended === undefined
              ? {}
              : { amendment: { answer: amended.answer, citations: amended.citations } }),
          }),
        );
        return;
      }
      const resolved = resolveApproval(
        queue,
        { interruptId: id, decision, actor, reason, at: now() },
        approvalKey,
      );
      if (!resolved.ok) {
        throw new HttpProblem(409, `decision refused: ${problemText(resolved.problems)}`);
      }
      store.write(resolved.queue);
      sendEvents(
        res,
        resumedEvents({
          ask: entry,
          decision: resolved.decision,
          replay: resolved.replay,
          applied: resolved.queue.state.applied.length,
        }),
      );
      return;
    }
    throw new HttpProblem(404, `no route for ${method} ${path}`);
  };

  return (req, res) => {
    handle(req, res).catch((error: unknown) => {
      const failure = error as Error;
      const status = failure instanceof HttpProblem ? failure.status : 500;
      sendJson(res, status, { error: failure.message });
    });
  };
}

/**
 * Listen on a real socket and return its URL.
 *
 * Port 0 (the default) asks the OS for an ephemeral port, which is what a test or a local tool
 * wants; `close()` closes keep-alive connections first so a client that pooled one cannot hold the
 * process open.
 */
export async function startPlaygroundServer(
  options: PlaygroundListenOptions,
): Promise<RunningPlayground> {
  const port = options.port ?? 0;
  const host = options.host ?? '127.0.0.1';
  assertPortalBinding(host, options.auth);
  const server = createServer(createPlaygroundHandler(options));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://${host}:${address.port}`,
    port: address.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
