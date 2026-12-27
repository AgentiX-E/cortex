/**
 * Reader for the neutral `agent-trace` envelope v1, OTLP JSON traces and flat JSONL span lines.
 *
 * ## What a trace carries
 *
 * One agent run as a tree of spans: the root `invoke_agent`, then `chat` model calls,
 * `execute_tool` calls, `retrieval` steps and whatever else the runtime recorded, each with an id,
 * a parent, a name, start and end timestamps, a status and semantic attributes from the
 * OpenTelemetry GenAI conventions (`gen_ai.operation.name`, `gen_ai.request.model`,
 * `gen_ai.tool.name`, `gen_ai.usage.input_tokens`, `error.type`, ...). Three input shapes are
 * accepted:
 *
 * - the neutral envelope: `{ schemaVersion: 1, traceId, conversationId?, agent?, startedAt?,
 *   outcome?, spans: [...] }` with plain-object attributes and string statuses;
 * - OTLP JSON as exported by the OpenTelemetry SDK: `resourceSpans[].scopeSpans[].spans[]` with
 *   typed key/value attributes and numeric status codes;
 * - JSONL: one span object per line, in either of the two attribute shapes, with its own
 *   `traceId`.
 *
 * ## Privacy boundary: metadata only
 *
 * Prompt bodies, response bodies, system instructions and tool arguments/results are content, not
 * metadata. They are never copied into a span, its cells or its labels. Attributes whose key is a
 * known content key are counted and dropped, and the document reports the count as
 * `contentOmitted`; the raw text of each span stays inside its anchored chunk, so nothing is
 * silently rewritten. The OTel GenAI conventions apply the same default: metadata is recorded,
 * content needs explicit opt-in.
 *
 * ## What is refused by name
 *
 * Document-level defects (not a JSON object, unsupported `schemaVersion`, envelope without
 * `traceId` or `spans`, neither `spans` nor `resourceSpans`) throw {@link DerivedInputError} with
 * an `agent-trace:` prefix. Unit defects (a span that is not an object, lacks `spanId`, `name` or
 * — where no envelope supplies it — `traceId`, has a non-numeric timestamp, an end before its
 * start, an unknown status or an invalid status code) become `decode-failed` refusals naming the
 * span or line, and the remaining spans are still emitted.
 *
 * ## Positions
 *
 * Every returned offset is a UTF-16 index into the decoded text. A JSON span spans its JSON
 * object; a JSONL span spans its line (without the line terminator). The decoder converts them
 * to code-point spans with `codePointIndex`.
 */

import type { Refusal } from '../spi/contracts.js';
import { parseJsonDocument, type JsonNode } from '../text/json.js';
import { DerivedInputError, describeValue, isRecord, plainValue } from './support.js';

/** The three span outcomes the neutral model keeps. */
type TraceStatus = 'ok' | 'error' | 'unset';

/** One decoded span with its UTF-16 range in the source text. */
export type TraceSpan = {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly operation: string;
  readonly status: TraceStatus;
  readonly startUnixNano?: bigint;
  readonly endUnixNano?: bigint;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly model?: string;
  readonly agentName?: string;
  readonly toolName?: string;
  readonly errorType?: string;
  readonly start: number;
  readonly end: number;
};

/** The envelope-level header of a single-document trace, with its UTF-16 range. */
export type TraceHeader = {
  readonly traceId?: string;
  readonly conversationId?: string;
  readonly agent?: string;
  readonly startedAt?: string;
  readonly outcome?: string;
  readonly start: number;
  readonly end: number;
};

/** A decoded trace document: optional header, spans and unit refusals. */
export type TraceDocument = {
  readonly header?: TraceHeader;
  readonly spans: readonly TraceSpan[];
  readonly refusals: readonly Refusal[];
  readonly contentOmitted: number;
};

/**
 * Attribute keys that carry prompt, response, instruction or tool payloads rather than metadata.
 * Such attributes are counted and dropped; their text stays inside the anchored chunk only.
 */
const CONTENT_ATTRIBUTES = new Set([
  'gen_ai.input.messages',
  'gen_ai.output.messages',
  'gen_ai.request.messages',
  'gen_ai.response.messages',
  'gen_ai.system_instructions',
  'gen_ai.tool.call.arguments',
  'gen_ai.tool.call.result',
  'gen_ai.prompt',
  'gen_ai.completion',
  'gen_ai.content.prompt',
  'gen_ai.content.completion',
  'input.value',
  'output.value',
]);

/** Raise a unit-level defect caught while reading one span or line. */
function spanProblem(message: string): never {
  throw new Error(message);
}

type AttributeRead = { readonly attrs: Readonly<Record<string, string>>; readonly omitted: number };

type SpanContext = {
  readonly label: string;
  readonly defaultTraceId: string | undefined;
};

function otlpScalar(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.stringValue === 'string') return value.stringValue;
  if (typeof value.intValue === 'number' || typeof value.intValue === 'string') {
    return String(value.intValue);
  }
  if (typeof value.doubleValue === 'number') return String(value.doubleValue);
  if (typeof value.boolValue === 'boolean') return value.boolValue ? 'true' : 'false';
  return undefined;
}

function plainScalar(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

function readAttributes(raw: unknown, label: string): AttributeRead {
  const attrs: Record<string, string> = {};
  let omitted = 0;
  if (raw === undefined || raw === null) return { attrs, omitted };
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!isRecord(entry) || typeof entry.key !== 'string') continue;
      if (CONTENT_ATTRIBUTES.has(entry.key)) {
        omitted += 1;
        continue;
      }
      const scalar = otlpScalar(entry.value);
      if (scalar !== undefined) attrs[entry.key] = scalar;
    }
    return { attrs, omitted };
  }
  if (isRecord(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (CONTENT_ATTRIBUTES.has(key)) {
        omitted += 1;
        continue;
      }
      const scalar = plainScalar(value);
      if (scalar !== undefined) attrs[key] = scalar;
    }
    return { attrs, omitted };
  }
  spanProblem(`${label}: "attributes" must be an array or an object`);
}

function readStatus(raw: unknown, label: string): TraceStatus {
  if (raw === undefined || raw === null) return 'unset';
  if (typeof raw === 'string') {
    if (raw === 'ok' || raw === 'error' || raw === 'unset') return raw;
    spanProblem(`${label}: "status" must be "ok", "error" or "unset"`);
  }
  if (isRecord(raw)) {
    const code = raw.code;
    if (code === undefined || code === null || code === 0) return 'unset';
    if (code === 1) return 'ok';
    if (code === 2) return 'error';
    spanProblem(`${label}: invalid OTLP status code ${describeValue(code)}`);
  }
  spanProblem(`${label}: "status" must be a string or an object`);
}

function optionalSpanString(
  record: Record<string, unknown>,
  key: string,
  label: string,
): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') spanProblem(`${label}: "${key}" must be a string`);
  return value === '' ? undefined : value;
}

function optionalNanos(
  record: Record<string, unknown>,
  key: string,
  label: string,
): bigint | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^\d{1,30}$/.test(value)) return BigInt(value);
  spanProblem(`${label}: "${key}" must be a non-negative integer or a digit string`);
}

function tokenCount(attrs: Readonly<Record<string, string>>, key: string): number | undefined {
  const raw = attrs[key];
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  return Number(raw);
}

function firstPresent(
  attrs: Readonly<Record<string, string>>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = attrs[key];
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

function readSpan(
  raw: unknown,
  location: { readonly start: number; readonly end: number },
  context: SpanContext,
): { readonly span: TraceSpan; readonly omitted: number } {
  const label = context.label;
  if (!isRecord(raw)) spanProblem(`${label}: not an object`);
  const rawTraceId = raw.traceId;
  let traceId: string;
  if (
    rawTraceId === undefined ||
    rawTraceId === null ||
    (typeof rawTraceId === 'string' && rawTraceId.trim() === '')
  ) {
    if (context.defaultTraceId === undefined) {
      spanProblem(`${label}: missing required string "traceId"`);
    }
    traceId = context.defaultTraceId;
  } else if (typeof rawTraceId === 'string') {
    traceId = rawTraceId;
  } else {
    spanProblem(`${label}: "traceId" must be a non-empty string`);
  }
  const spanId = raw.spanId;
  if (typeof spanId !== 'string' || spanId.trim() === '') {
    const detail =
      spanId === undefined || spanId === null
        ? 'missing required string "spanId"'
        : '"spanId" must be a non-empty string';
    spanProblem(`${label}: ${detail}`);
  }
  const name = raw.name;
  if (typeof name !== 'string' || name.trim() === '') {
    const detail =
      name === undefined || name === null
        ? 'missing required string "name"'
        : '"name" must be a non-empty string';
    spanProblem(`${label}: ${detail}`);
  }
  const parentSpanId = optionalSpanString(raw, 'parentSpanId', label);
  const startUnixNano = optionalNanos(raw, 'startTimeUnixNano', label);
  const endUnixNano = optionalNanos(raw, 'endTimeUnixNano', label);
  if (startUnixNano !== undefined && endUnixNano !== undefined && endUnixNano < startUnixNano) {
    spanProblem(`${label}: "endTimeUnixNano" precedes "startTimeUnixNano"`);
  }
  const status = readStatus(raw.status, label);
  const { attrs, omitted } = readAttributes(raw.attributes, label);
  const operation = firstPresent(attrs, ['gen_ai.operation.name']) ?? name;
  const model = firstPresent(attrs, ['gen_ai.request.model', 'gen_ai.response.model']);
  const agentName = firstPresent(attrs, ['gen_ai.agent.name']);
  const toolName = firstPresent(attrs, ['gen_ai.tool.name']);
  const errorType = firstPresent(attrs, ['error.type']);
  const inputTokens = tokenCount(attrs, 'gen_ai.usage.input_tokens');
  const outputTokens = tokenCount(attrs, 'gen_ai.usage.output_tokens');
  const span: TraceSpan = {
    traceId,
    spanId,
    ...(parentSpanId === undefined ? {} : { parentSpanId }),
    name,
    operation,
    status,
    ...(startUnixNano === undefined ? {} : { startUnixNano }),
    ...(endUnixNano === undefined ? {} : { endUnixNano }),
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(model === undefined ? {} : { model }),
    ...(agentName === undefined ? {} : { agentName }),
    ...(toolName === undefined ? {} : { toolName }),
    ...(errorType === undefined ? {} : { errorType }),
    ...location,
  };
  return { span, omitted };
}

function refusalOf(detail: string): Refusal {
  return { reason: 'decode-failed', detail };
}

function envelopeHeaderString(members: Map<string, JsonNode>, key: string): string | undefined {
  const node = members.get(key);
  if (node === undefined) return undefined;
  if (node.kind !== 'string') {
    throw new DerivedInputError(`agent-trace: "${key}" must be a string`);
  }
  return node.value;
}

/** The envelope-shaped document: `spans[]` with an explicit `traceId` on the envelope. */
function parseEnvelopeDocument(
  root: Extract<JsonNode, { kind: 'object' }>,
  members: Map<string, JsonNode>,
  spansNode: JsonNode,
): TraceDocument {
  const version = members.get('schemaVersion');
  if (version !== undefined) {
    if (version.kind !== 'number' || version.value !== 1) {
      throw new DerivedInputError(
        `agent-trace: unsupported schemaVersion ${describeValue(plainValue(version))} (expected 1)`,
      );
    }
  }
  const traceId = envelopeHeaderString(members, 'traceId');
  if (traceId === undefined || traceId.trim() === '') {
    throw new DerivedInputError('agent-trace: envelope is missing "traceId"');
  }
  const conversationId = envelopeHeaderString(members, 'conversationId');
  const agent = envelopeHeaderString(members, 'agent');
  const startedAt = envelopeHeaderString(members, 'startedAt');
  const outcome = envelopeHeaderString(members, 'outcome');
  if (spansNode.kind !== 'array') {
    throw new DerivedInputError('agent-trace: "spans" must be an array');
  }
  let headerEnd = root.end;
  for (const member of root.members) {
    if (member.key === 'spans') {
      headerEnd = member.keyStart;
      break;
    }
  }
  const refusals: Refusal[] = [];
  const spans: TraceSpan[] = [];
  let contentOmitted = 0;
  for (const [index, item] of spansNode.items.entries()) {
    const label = `span ${index + 1}`;
    try {
      const read = readSpan(
        plainValue(item),
        { start: item.start, end: item.end },
        { label, defaultTraceId: traceId },
      );
      spans.push(read.span);
      contentOmitted += read.omitted;
    } catch (error) {
      refusals.push(refusalOf(`agent-trace: ${(error as Error).message}`));
    }
  }
  return {
    header: {
      traceId,
      ...(conversationId === undefined ? {} : { conversationId }),
      ...(agent === undefined ? {} : { agent }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(outcome === undefined ? {} : { outcome }),
      start: root.start,
      end: headerEnd,
    },
    spans,
    refusals,
    contentOmitted,
  };
}

/** The OTLP JSON document: `resourceSpans[].scopeSpans[].spans[]`. */
function parseOtlpDocument(
  root: Extract<JsonNode, { kind: 'object' }>,
  resourceSpansNode: JsonNode,
): TraceDocument {
  if (resourceSpansNode.kind !== 'array') {
    throw new DerivedInputError('agent-trace: "resourceSpans" must be an array');
  }
  let headerEnd = root.end;
  for (const member of root.members) {
    if (member.key === 'resourceSpans') {
      headerEnd = member.keyStart;
      break;
    }
  }
  const refusals: Refusal[] = [];
  const spans: TraceSpan[] = [];
  let contentOmitted = 0;
  let ordinal = 0;
  for (const [resourceIndex, resource] of resourceSpansNode.items.entries()) {
    const resourceLabel = `resourceSpans ${resourceIndex + 1}`;
    if (resource.kind !== 'object') {
      refusals.push(refusalOf(`agent-trace: ${resourceLabel}: not an object`));
      continue;
    }
    const resourceMembers = new Map<string, JsonNode>();
    for (const member of resource.members) resourceMembers.set(member.key, member.value);
    const scopeSpans = resourceMembers.get('scopeSpans');
    if (scopeSpans === undefined || scopeSpans.kind !== 'array') {
      refusals.push(refusalOf(`agent-trace: ${resourceLabel}: "scopeSpans" must be an array`));
      continue;
    }
    for (const [scopeIndex, scope] of scopeSpans.items.entries()) {
      const scopeLabel = `${resourceLabel}.scopeSpans ${scopeIndex + 1}`;
      if (scope.kind !== 'object') {
        refusals.push(refusalOf(`agent-trace: ${scopeLabel}: not an object`));
        continue;
      }
      const scopeMembers = new Map<string, JsonNode>();
      for (const member of scope.members) scopeMembers.set(member.key, member.value);
      const scopeSpanList = scopeMembers.get('spans');
      if (scopeSpanList === undefined || scopeSpanList.kind !== 'array') {
        refusals.push(refusalOf(`agent-trace: ${scopeLabel}: "spans" must be an array`));
        continue;
      }
      for (const item of scopeSpanList.items) {
        ordinal += 1;
        const label = `span ${ordinal}`;
        try {
          const read = readSpan(
            plainValue(item),
            { start: item.start, end: item.end },
            { label, defaultTraceId: undefined },
          );
          spans.push(read.span);
          contentOmitted += read.omitted;
        } catch (error) {
          refusals.push(refusalOf(`agent-trace: ${(error as Error).message}`));
        }
      }
    }
  }
  return {
    header: { start: root.start, end: headerEnd },
    spans,
    refusals,
    contentOmitted,
  };
}

/**
 * Read a single JSON document in either the neutral envelope or the OTLP JSON shape.
 *
 * Throws `JsonSyntaxError` for malformed JSON and {@link DerivedInputError} (`agent-trace:` prefix)
 * for a document-level defect; unit defects are returned as refusals beside the spans that read.
 */
function parseTraceJson(text: string): TraceDocument {
  const root = parseJsonDocument(text);
  if (root.kind !== 'object') {
    throw new DerivedInputError('agent-trace: the document must be a JSON object');
  }
  const members = new Map<string, JsonNode>();
  for (const member of root.members) members.set(member.key, member.value);
  const resourceSpans = members.get('resourceSpans');
  if (resourceSpans !== undefined) return parseOtlpDocument(root, resourceSpans);
  const spans = members.get('spans');
  if (spans !== undefined) return parseEnvelopeDocument(root, members, spans);
  throw new DerivedInputError('agent-trace: expected "spans" or "resourceSpans"');
}

/** Lines of a text with UTF-16 offsets; a trailing `\r` of a CRLF pair is excluded. */
function unitLines(text: string): {
  readonly index: number;
  readonly text: string;
  readonly start: number;
  readonly end: number;
}[] {
  const out: { index: number; text: string; start: number; end: number }[] = [];
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf('\n', start);
    const lineEnd = newline === -1 ? text.length : newline;
    const end = lineEnd > start && text.charCodeAt(lineEnd - 1) === 0x0d ? lineEnd - 1 : lineEnd;
    out.push({ index: out.length, text: text.slice(start, end), start, end });
    if (newline === -1) break;
    start = newline + 1;
  }
  return out;
}

/**
 * Read flat JSONL span lines: one span object per non-blank line, each carrying its own
 * `traceId`. Blank lines are skipped; a malformed or invalid line is refused by its line number.
 */
function parseTraceJsonl(text: string): TraceDocument {
  const refusals: Refusal[] = [];
  const spans: TraceSpan[] = [];
  let contentOmitted = 0;
  const lines = unitLines(text).filter((line) => line.text.trim() !== '');
  for (const line of lines) {
    const label = `line ${line.index + 1}`;
    let value: unknown;
    try {
      value = plainValue(parseJsonDocument(line.text));
    } catch {
      refusals.push(refusalOf(`agent-trace: ${label}: invalid JSON`));
      continue;
    }
    try {
      const read = readSpan(
        value,
        { start: line.start, end: line.end },
        { label, defaultTraceId: undefined },
      );
      spans.push(read.span);
      contentOmitted += read.omitted;
    } catch (error) {
      refusals.push(refusalOf(`agent-trace: ${(error as Error).message}`));
    }
  }
  return { spans, refusals, contentOmitted };
}

function tryParseLine(line: string): unknown {
  try {
    return plainValue(parseJsonDocument(line));
  } catch {
    return undefined;
  }
}

function looksLikeJsonl(text: string): boolean {
  const lines = unitLines(text)
    .map((line) => line.text)
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) return false;
  const first = tryParseLine(lines[0] as string);
  if (lines.length === 1) {
    return isRecord(first) && !('spans' in first) && !('resourceSpans' in first);
  }
  const records = lines.slice(0, 3).map(tryParseLine).filter(isRecord);
  return records.some(
    (record) =>
      !('spans' in record) &&
      !('resourceSpans' in record) &&
      ('spanId' in record || 'name' in record),
  );
}

/**
 * Read a trace in whichever shape the text carries: a single JSON document (neutral envelope or
 * OTLP JSON) or JSONL span lines.
 */
export function parseTrace(text: string): TraceDocument {
  return looksLikeJsonl(text) ? parseTraceJsonl(text) : parseTraceJson(text);
}

/**
 * The span's duration in milliseconds rounded to three decimals, or `undefined` when either
 * timestamp is missing.
 */
export function spanDurationMillis(span: TraceSpan): string | undefined {
  if (span.startUnixNano === undefined || span.endUnixNano === undefined) return undefined;
  const millis = Number(span.endUnixNano - span.startUnixNano) / 1_000_000;
  return String(Math.round(millis * 1000) / 1000);
}

/**
 * The wall time covered by a span list: the earliest start to the latest end, in milliseconds
 * rounded to three decimals. `undefined` when no span carries both timestamps.
 */
export function traceDurationMillis(spans: readonly TraceSpan[]): string | undefined {
  let earliest: bigint | undefined;
  let latest: bigint | undefined;
  for (const span of spans) {
    if (
      span.startUnixNano !== undefined &&
      (earliest === undefined || span.startUnixNano < earliest)
    ) {
      earliest = span.startUnixNano;
    }
    if (span.endUnixNano !== undefined && (latest === undefined || span.endUnixNano > latest)) {
      latest = span.endUnixNano;
    }
  }
  if (earliest === undefined || latest === undefined || latest < earliest) return undefined;
  const millis = Number(latest - earliest) / 1_000_000;
  return String(Math.round(millis * 1000) / 1000);
}
