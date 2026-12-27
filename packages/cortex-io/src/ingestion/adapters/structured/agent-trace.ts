/**
 * Agent trace adapter (`agent-trace`): one `row` chunk per span and an optional `block` header
 * chunk for the envelope header, over the neutral envelope, OTLP JSON and JSONL span lines.
 *
 * ## What a trace carries as knowledge
 *
 * An agent run as a spanning tree: a root `invoke_agent`, then `chat`, `execute_tool`,
 * `retrieval` and other steps with ids, parents, timing, status and GenAI attributes. Each span
 * becomes a `row` chunk whose `cells` hold the step columns (`ordinal`, `traceId`, `spanId`,
 * `parentSpanId`, `operation`, `status`, `durationMs`) and whose `labels` hold the semantic
 * fields (`name`, `model`, `agent`, `toolName`, `errorType`, token counts, `orphan`). The header
 * chunk carries the trace-level summary: trace and span counts, error and orphan counts,
 * duration, token totals and the declared outcome.
 *
 * ## Privacy
 *
 * Content attributes (prompt/response bodies, system instructions, tool arguments and results)
 * are never copied into cells or labels; they are counted in `contentOmitted` and stay only in
 * the anchored span text. Every span and header chunk is labelled `contentLevel=metadata`.
 *
 * ## What is refused by name
 *
 * Malformed JSON, a non-object root, an unsupported `schemaVersion`, an envelope without
 * `traceId`/`spans`, and a document with neither `spans` nor `resourceSpans` are `decode-failed`
 * with a detail starting `agent-trace:`. Invalid spans or lines are refused individually beside
 * the spans that read; a document with no spans at all is `empty`.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  SourceBlob,
} from '../../spi/contracts.js';
import { utf8Text } from '../../text/codepoints.js';
import { codePointIndex } from '../../text/markup.js';
import { DerivedInputError, isRecord } from '../../derived/support.js';
import {
  parseTrace,
  spanDurationMillis,
  traceDurationMillis,
  type TraceDocument,
  type TraceHeader,
  type TraceSpan,
} from '../../derived/trace.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'agent-trace';
const VERSION = '1';
const EXTENSIONS = ['.agent-trace.json', '.agent-trace.jsonl', '.trace.json', '.trace.jsonl'];

function orphanSpanIds(spans: readonly TraceSpan[]): ReadonlySet<string> {
  const present = new Set(spans.map((span) => span.spanId));
  const orphans = new Set<string>();
  for (const span of spans) {
    if (span.parentSpanId !== undefined && !present.has(span.parentSpanId)) {
      orphans.add(span.spanId);
    }
  }
  return orphans;
}

function tokenTotal(
  spans: readonly TraceSpan[],
  key: 'inputTokens' | 'outputTokens',
): number | undefined {
  let total = 0;
  let found = false;
  for (const span of spans) {
    const value = span[key];
    if (value !== undefined) {
      total += value;
      found = true;
    }
  }
  return found ? total : undefined;
}

function headerLabels(document: TraceDocument): Record<string, string> {
  const header = document.header as TraceHeader;
  const spans = document.spans;
  const traceIds = new Set(spans.map((span) => span.traceId));
  const labels: Record<string, string> = {
    traceElement: 'header',
    spanCount: String(spans.length),
    traceCount: String(traceIds.size),
    errorCount: String(spans.filter((span) => span.status === 'error').length),
    orphanCount: String(orphanSpanIds(spans).size),
    contentLevel: 'metadata',
  };
  const traceId = header.traceId ?? (traceIds.size === 1 ? [...traceIds][0] : undefined);
  if (traceId !== undefined) labels.traceId = traceId;
  if (header.conversationId !== undefined) labels.conversationId = header.conversationId;
  if (header.agent !== undefined) labels.agent = header.agent;
  if (header.startedAt !== undefined) labels.startedAt = header.startedAt;
  if (header.outcome !== undefined) labels.outcome = header.outcome;
  const duration = traceDurationMillis(spans);
  if (duration !== undefined) labels.durationMs = duration;
  const inputTokens = tokenTotal(spans, 'inputTokens');
  if (inputTokens !== undefined) labels.inputTokens = String(inputTokens);
  const outputTokens = tokenTotal(spans, 'outputTokens');
  if (outputTokens !== undefined) labels.outputTokens = String(outputTokens);
  if (document.contentOmitted > 0) labels.contentOmitted = String(document.contentOmitted);
  return labels;
}

function spanLabels(span: TraceSpan, orphan: boolean): Record<string, string> {
  const labels: Record<string, string> = {
    traceElement: 'span',
    traceId: span.traceId,
    spanId: span.spanId,
    name: span.name,
    operation: span.operation,
    status: span.status,
    contentLevel: 'metadata',
  };
  if (span.parentSpanId !== undefined) labels.parentSpanId = span.parentSpanId;
  if (span.model !== undefined) labels.model = span.model;
  if (span.agentName !== undefined) labels.agent = span.agentName;
  if (span.toolName !== undefined) labels.toolName = span.toolName;
  if (span.errorType !== undefined) labels.errorType = span.errorType;
  if (span.inputTokens !== undefined) labels.inputTokens = String(span.inputTokens);
  if (span.outputTokens !== undefined) labels.outputTokens = String(span.outputTokens);
  const duration = spanDurationMillis(span);
  if (duration !== undefined) labels.durationMs = duration;
  if (orphan) labels.orphan = 'true';
  return labels;
}

function spanCells(span: TraceSpan, ordinal: number): Record<string, string> {
  return {
    ordinal: String(ordinal),
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: span.parentSpanId ?? '',
    operation: span.operation,
    status: span.status,
    durationMs: spanDurationMillis(span) ?? '',
  };
}

function chunksFrom(text: string, document: TraceDocument): NormalisedChunk[] {
  const cpAt = codePointIndex(text);
  const chunks: NormalisedChunk[] = [];
  if (document.header !== undefined) {
    const header = document.header;
    chunks.push({
      id: 'trace-header',
      kind: 'block',
      span: { start: cpAt[header.start] as number, end: cpAt[header.end] as number },
      text: text.slice(header.start, header.end),
      labels: headerLabels(document),
    });
  }
  const orphans = orphanSpanIds(document.spans);
  for (const [index, span] of document.spans.entries()) {
    chunks.push({
      id: `span-${index + 1}`,
      kind: 'row',
      span: { start: cpAt[span.start] as number, end: cpAt[span.end] as number },
      text: text.slice(span.start, span.end),
      cells: spanCells(span, index + 1),
      labels: spanLabels(span, orphans.has(span.spanId)),
    });
  }
  return chunks;
}

function looksLikeTraceJson(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('{')) return false;
  if (/"resourceSpans"\s*:/.test(trimmed)) return true;
  return /"spans"\s*:/.test(trimmed) && /"traceId"\s*:/.test(trimmed);
}

function looksLikeTraceJsonl(text: string): boolean {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(0, 3);
  if (lines.length === 0) return false;
  return lines.every((line) => {
    try {
      const parsed: unknown = JSON.parse(line);
      return (
        isRecord(parsed) && typeof parsed.spanId === 'string' && typeof parsed.name === 'string'
      );
    } catch {
      return false;
    }
  });
}

const detector: FormatDetector = {
  id: `${FORMAT_ID}-detector`,
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.96);
    const text = utf8Text(bytes);
    if (looksLikeTraceJsonl(text)) return accept(FORMAT_ID, VERSION, 0.96);
    if (looksLikeTraceJson(text)) return accept(FORMAT_ID, VERSION, 0.93);
    return mismatch(FORMAT_ID);
  },
};

function decodeAgentTrace(blob: SourceBlob): DecodeOutcome {
  const text = utf8Text(blob.bytes);
  if (text.trim() === '') {
    return { chunks: [], refusals: [refuse('empty', 'agent-trace source has no content')] };
  }
  let document: TraceDocument;
  try {
    document = parseTrace(text);
  } catch (error) {
    const detail =
      error instanceof DerivedInputError
        ? error.message
        : `agent-trace: invalid JSON: ${(error as Error).message}`;
    return { chunks: [], refusals: [refuse('decode-failed', detail)] };
  }
  if (document.spans.length === 0) {
    if (document.refusals.length === 0) {
      return { chunks: [], refusals: [refuse('empty', 'agent-trace source has no spans')] };
    }
    return { chunks: [], refusals: [...document.refusals] };
  }
  return { chunks: chunksFrom(text, document), refusals: [...document.refusals] };
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'stable-row-id'],
  decode: decodeAgentTrace,
};

/** The agent trace adapter, as registered in the built-in table. */
export const agentTraceAdapter: AdapterEntry = { detector, decoder };
