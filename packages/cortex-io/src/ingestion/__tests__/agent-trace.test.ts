/**
 * The `agent-trace` reader and adapter: envelope/OTLP/JSONL shapes, span validation and refusals,
 * metadata-only privacy, anchored chunks, header summaries, probes and built-in selection.
 */
import { describe, expect, it } from 'vitest';
import { agentTraceAdapter } from '../adapters/structured/agent-trace.js';
import {
  parseTrace,
  spanDurationMillis,
  traceDurationMillis,
  type TraceSpan,
} from '../derived/trace.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';
import { sliceCodePoints } from '../text/codepoints.js';
import type { DecodeOutcome, IngestionPorts, SourceBlob } from '../spi/contracts.js';

const utf8 = new TextEncoder();
const detector = agentTraceAdapter.detector!;
const decoder = agentTraceAdapter.decoder!;

function blobOf(text: string, uri = 'http://ex/run.agent-trace.json'): SourceBlob {
  return { ref: { uri, tenant: 'T', workspace: 'W' }, bytes: utf8.encode(text) };
}

function decode(text: string, uri?: string): DecodeOutcome {
  return decoder.decode(blobOf(text, uri), { sourceHash: 'h', graph: 'g' });
}

function expectSpansMatchText(outcome: DecodeOutcome, text: string): void {
  for (const chunk of outcome.chunks) {
    expect(chunk.text).toBe(sliceCodePoints(text, chunk.span.start, chunk.span.end));
  }
}

const ENVELOPE = JSON.stringify({
  schemaVersion: 1,
  traceId: 'trace-1',
  conversationId: 'conv-1',
  agent: 'qa-agent',
  startedAt: '2026-12-27T00:00:00Z',
  outcome: 'success',
  spans: [
    {
      spanId: 'span-root',
      name: 'invoke_agent',
      startTimeUnixNano: '1000000000',
      endTimeUnixNano: '2500000000',
      status: 'ok',
      attributes: {
        'gen_ai.operation.name': 'invoke_agent',
        'gen_ai.agent.name': 'qa-agent',
      },
    },
    {
      traceId: 'trace-1',
      spanId: 'span-child',
      parentSpanId: 'span-root',
      name: 'chat completion',
      startTimeUnixNano: 1100000000,
      endTimeUnixNano: 2100000000,
      status: 'error',
      attributes: {
        'gen_ai.operation.name': 'chat',
        'gen_ai.request.model': 'deepseek-chat',
        'gen_ai.usage.input_tokens': 10,
        'gen_ai.usage.output_tokens': 5,
        'error.type': 'timeout',
        'gen_ai.input.messages': 'do not copy this prompt',
      },
    },
    {
      spanId: 'span-tool',
      parentSpanId: 'missing-parent',
      name: 'tool step',
      attributes: {
        'gen_ai.request.model': '',
        'gen_ai.response.model': 'deepseek-reasoner',
        'gen_ai.tool.name': 'search',
      },
    },
    {
      traceId: 'trace-2',
      spanId: 'span-plain',
      parentSpanId: '',
      name: 'plain step',
      attributes: {
        'gen_ai.usage.input_tokens': 7,
        'some.flag': true,
        nested: { a: 1 },
        'gen_ai.tool.call.arguments': '{"q":1}',
      },
    },
  ],
});

const MINIMAL_ENVELOPE = '{"traceId":"t1","spans":[{"spanId":"s1","name":"step"}]}';

function spanOf(overrides: Partial<TraceSpan>): TraceSpan {
  return {
    traceId: 't',
    spanId: 's',
    name: 'n',
    operation: 'n',
    status: 'unset',
    start: 0,
    end: 0,
    ...overrides,
  };
}

describe('agent-trace JSON reader', () => {
  it('reads an envelope with header, spans, attributes and positions', () => {
    const document = parseTrace(ENVELOPE);
    expect(document.refusals).toEqual([]);
    expect(document.contentOmitted).toBe(2);
    expect(document.header).toEqual({
      traceId: 'trace-1',
      conversationId: 'conv-1',
      agent: 'qa-agent',
      startedAt: '2026-12-27T00:00:00Z',
      outcome: 'success',
      start: 0,
      end: ENVELOPE.indexOf('"spans"'),
    });
    expect(document.spans).toHaveLength(4);
    const [root, child, tool, plain] = document.spans;
    expect(root).toMatchObject({
      traceId: 'trace-1',
      spanId: 'span-root',
      name: 'invoke_agent',
      operation: 'invoke_agent',
      status: 'ok',
      startUnixNano: 1000000000n,
      endUnixNano: 2500000000n,
      agentName: 'qa-agent',
    });
    expect(root!.parentSpanId).toBeUndefined();
    expect(root!.model).toBeUndefined();
    expect(ENVELOPE.slice(root!.start, root!.end)).toContain('"spanId":"span-root"');
    expect(child).toMatchObject({
      traceId: 'trace-1',
      spanId: 'span-child',
      parentSpanId: 'span-root',
      name: 'chat completion',
      operation: 'chat',
      status: 'error',
      model: 'deepseek-chat',
      inputTokens: 10,
      outputTokens: 5,
      errorType: 'timeout',
      startUnixNano: 1100000000n,
      endUnixNano: 2100000000n,
    });
    expect(tool).toMatchObject({
      traceId: 'trace-1',
      spanId: 'span-tool',
      parentSpanId: 'missing-parent',
      name: 'tool step',
      operation: 'tool step',
      status: 'unset',
      model: 'deepseek-reasoner',
      toolName: 'search',
    });
    expect(tool!.startUnixNano).toBeUndefined();
    expect(tool!.inputTokens).toBeUndefined();
    expect(plain).toMatchObject({
      traceId: 'trace-2',
      spanId: 'span-plain',
      name: 'plain step',
      operation: 'plain step',
      status: 'unset',
      inputTokens: 7,
    });
    expect(plain!.parentSpanId).toBeUndefined();
    expect(plain!.outputTokens).toBeUndefined();
  });

  it('reads a minimal envelope without schemaVersion or header optionals', () => {
    const document = parseTrace(MINIMAL_ENVELOPE);
    expect(document.refusals).toEqual([]);
    expect(document.contentOmitted).toBe(0);
    expect(document.header).toEqual({
      traceId: 't1',
      start: 0,
      end: MINIMAL_ENVELOPE.indexOf('"spans"'),
    });
    expect(document.spans[0]).toMatchObject({
      traceId: 't1',
      spanId: 's1',
      name: 'step',
      operation: 'step',
      status: 'unset',
    });
  });

  it('refuses document-level envelope defects with an agent-trace: message', () => {
    expect(() => parseTrace('[]')).toThrow('agent-trace: the document must be a JSON object');
    expect(() => parseTrace('{"schemaVersion":2,"traceId":"t","spans":[]}')).toThrow(
      'agent-trace: unsupported schemaVersion 2 (expected 1)',
    );
    expect(() => parseTrace('{"schemaVersion":"1","traceId":"t","spans":[]}')).toThrow(
      'agent-trace: unsupported schemaVersion "1" (expected 1)',
    );
    expect(() => parseTrace('{"spans":[]}')).toThrow('agent-trace: envelope is missing "traceId"');
    expect(() => parseTrace('{"traceId":"   ","spans":[]}')).toThrow(
      'agent-trace: envelope is missing "traceId"',
    );
    expect(() => parseTrace('{"traceId":5,"spans":[]}')).toThrow(
      'agent-trace: "traceId" must be a string',
    );
    expect(() => parseTrace('{"traceId":"t","conversationId":5,"spans":[]}')).toThrow(
      'agent-trace: "conversationId" must be a string',
    );
    expect(() => parseTrace('{"traceId":"t","spans":{}}')).toThrow(
      'agent-trace: "spans" must be an array',
    );
    expect(() => parseTrace('{\n  "traceId": "t"\n}')).toThrow(
      'agent-trace: expected "spans" or "resourceSpans"',
    );
    expect(() => parseTrace('{"traceId":"t",')).toThrow(/at offset/);
  });

  it('refuses invalid spans individually and keeps the valid ones', () => {
    const text = JSON.stringify({
      traceId: 't-1',
      spans: [
        { spanId: 's-ok', name: 'fine' },
        5,
        { name: 'no-id' },
        { spanId: 5, name: 'x' },
        { spanId: null, name: 'x' },
        { spanId: '   ', name: 'x' },
        { spanId: 's', name: 5 },
        { spanId: 's', name: '   ' },
        { spanId: 's' },
        { spanId: 's', name: 'x', traceId: 5 },
        { spanId: 's', name: 'x', traceId: null },
        { spanId: 's', name: 'x', traceId: '   ' },
        { spanId: 'own', name: 'x', traceId: 't-2' },
        { spanId: 's', name: 'x', parentSpanId: 5 },
        { spanId: 's', name: 'x', parentSpanId: '' },
        { spanId: 's', name: 'x', startTimeUnixNano: -1 },
        { spanId: 's', name: 'x', startTimeUnixNano: 1.5 },
        { spanId: 's', name: 'x', startTimeUnixNano: true },
        { spanId: 's', name: 'x', startTimeUnixNano: '1234567890123456789012345678901' },
        { spanId: 's', name: 'x', startTimeUnixNano: '10', endTimeUnixNano: '9' },
        { spanId: 's', name: 'x', startTimeUnixNano: null },
        { spanId: 's', name: 'x', status: 'done' },
        { spanId: 's', name: 'x', status: 5 },
        { spanId: 's', name: 'x', status: { code: 3 } },
        { spanId: 's', name: 'x', status: { code: 0 } },
        { spanId: 's', name: 'x', status: { code: null } },
        { spanId: 's', name: 'x', status: { code: 1 } },
        { spanId: 's', name: 'x', status: { code: 2 } },
        { spanId: 's', name: 'x', status: { code: '2' } },
        { spanId: 's', name: 'x', status: {} },
        { spanId: 's', name: 'x', status: null },
        { spanId: 's', name: 'x', attributes: 'nope' },
        { spanId: 's', name: 'x', attributes: null },
        {
          spanId: 'attr',
          name: 'x',
          attributes: [
            1,
            { key: 5, value: { stringValue: 'x' } },
            { key: 'gen_ai.input.messages', value: { stringValue: 'secret' } },
            { key: 'gen_ai.request.model', value: { stringValue: 'm1' } },
            { key: 'gen_ai.usage.input_tokens', value: { intValue: '12' } },
            { key: 'gen_ai.usage.output_tokens', value: { intValue: 4 } },
            { key: 'x.double', value: { doubleValue: 1.5 } },
            { key: 'x.bool', value: { boolValue: true } },
            { key: 'x.bool2', value: { boolValue: false } },
            { key: 'x.unknown', value: { arrayValue: { values: [] } } },
            { key: 'x.missing', value: 5 },
          ],
        },
        {
          spanId: 'plain',
          name: 'x',
          attributes: {
            'gen_ai.usage.output_tokens': 9,
            'some.flag': true,
            nested: { a: 1 },
            'gen_ai.tool.call.arguments': '{"q":1}',
          },
        },
        { spanId: 'bad-token', name: 'x', attributes: { 'gen_ai.usage.input_tokens': '12a' } },
      ],
    });
    const document = parseTrace(text);
    expect(document.spans.map((span) => span.spanId)).toEqual([
      's-ok',
      's',
      's',
      'own',
      's',
      's',
      's',
      's',
      's',
      's',
      's',
      's',
      's',
      'attr',
      'plain',
      'bad-token',
    ]);
    expect(document.contentOmitted).toBe(2);
    const details = document.refusals.map((refusal) => refusal.detail);
    expect(details).toHaveLength(20);
    expect(details).toContain('agent-trace: span 2: not an object');
    expect(details).toContain('agent-trace: span 3: missing required string "spanId"');
    expect(details).toContain('agent-trace: span 4: "spanId" must be a non-empty string');
    expect(details).toContain('agent-trace: span 5: missing required string "spanId"');
    expect(details).toContain('agent-trace: span 6: "spanId" must be a non-empty string');
    expect(details).toContain('agent-trace: span 7: "name" must be a non-empty string');
    expect(details).toContain('agent-trace: span 8: "name" must be a non-empty string');
    expect(details).toContain('agent-trace: span 9: missing required string "name"');
    expect(details).toContain('agent-trace: span 10: "traceId" must be a non-empty string');
    expect(details).toContain('agent-trace: span 14: "parentSpanId" must be a string');
    expect(details).toContain(
      'agent-trace: span 16: "startTimeUnixNano" must be a non-negative integer or a digit string',
    );
    expect(details).toContain(
      'agent-trace: span 17: "startTimeUnixNano" must be a non-negative integer or a digit string',
    );
    expect(details).toContain(
      'agent-trace: span 18: "startTimeUnixNano" must be a non-negative integer or a digit string',
    );
    expect(details).toContain(
      'agent-trace: span 19: "startTimeUnixNano" must be a non-negative integer or a digit string',
    );
    expect(details).toContain(
      'agent-trace: span 20: "endTimeUnixNano" precedes "startTimeUnixNano"',
    );
    expect(details).toContain('agent-trace: span 22: "status" must be "ok", "error" or "unset"');
    expect(details).toContain('agent-trace: span 23: "status" must be a string or an object');
    expect(details).toContain('agent-trace: span 24: invalid OTLP status code 3');
    expect(details).toContain('agent-trace: span 29: invalid OTLP status code "2"');
    expect(details).toContain('agent-trace: span 32: "attributes" must be an array or an object');
    const byId = (id: string) => document.spans.filter((span) => span.spanId === id);
    expect(byId('own')[0]!.traceId).toBe('t-2');
    expect(byId('s').map((span) => span.status)).toEqual([
      'unset',
      'unset',
      'unset',
      'unset',
      'unset',
      'unset',
      'ok',
      'error',
      'unset',
      'unset',
      'unset',
    ]);
    expect(byId('s')[0]!.traceId).toBe('t-1');
    const attr = byId('attr')[0]!;
    expect(attr).toMatchObject({
      model: 'm1',
      inputTokens: 12,
      outputTokens: 4,
    });
    const plain = byId('plain')[0]!;
    expect(plain).toMatchObject({ outputTokens: 9 });
    expect(plain.inputTokens).toBeUndefined();
    expect(byId('bad-token')[0]!.inputTokens).toBeUndefined();
    expect(document.refusals.every((refusal) => refusal.reason === 'decode-failed')).toBe(true);
  });
});

describe('agent-trace OTLP reader', () => {
  it('reads nested resource and scope containers and refuses malformed ones', () => {
    const text = JSON.stringify(
      {
        meta: { any: true },
        resourceSpans: [
          5,
          { scopeSpans: 'x' },
          {},
          {
            scopeSpans: [
              7,
              { spans: 'x' },
              {
                spans: [
                  {
                    traceId: 't1',
                    spanId: 's1',
                    name: 'root',
                    startTimeUnixNano: '100',
                    endTimeUnixNano: '200',
                    status: { code: 1 },
                    attributes: [
                      { key: 'gen_ai.operation.name', value: { stringValue: 'invoke_agent' } },
                    ],
                  },
                  { traceId: 't1', name: 'no-span-id' },
                ],
              },
              {
                spans: [
                  {
                    traceId: 't1',
                    spanId: 's2',
                    parentSpanId: 's1',
                    name: 'child',
                    status: { code: 2 },
                    attributes: [{ key: 'gen_ai.tool.name', value: { stringValue: 'search' } }],
                  },
                ],
              },
            ],
          },
        ],
      },
      null,
      2,
    );
    const document = parseTrace(text);
    expect(document.header).toEqual({
      start: 0,
      end: text.indexOf('"resourceSpans"'),
    });
    expect(document.contentOmitted).toBe(0);
    expect(document.spans).toHaveLength(2);
    expect(document.spans[0]).toMatchObject({
      traceId: 't1',
      spanId: 's1',
      name: 'root',
      operation: 'invoke_agent',
      status: 'ok',
      startUnixNano: 100n,
      endUnixNano: 200n,
    });
    expect(document.spans[1]).toMatchObject({
      traceId: 't1',
      spanId: 's2',
      parentSpanId: 's1',
      name: 'child',
      operation: 'child',
      status: 'error',
      toolName: 'search',
    });
    expect(document.refusals.map((refusal) => refusal.detail)).toEqual([
      'agent-trace: resourceSpans 1: not an object',
      'agent-trace: resourceSpans 2: "scopeSpans" must be an array',
      'agent-trace: resourceSpans 3: "scopeSpans" must be an array',
      'agent-trace: resourceSpans 4.scopeSpans 1: not an object',
      'agent-trace: resourceSpans 4.scopeSpans 2: "spans" must be an array',
      'agent-trace: span 2: missing required string "spanId"',
    ]);
  });

  it('prefers resourceSpans over a sibling spans member and validates the array type', () => {
    const text = JSON.stringify({
      resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: 't', spanId: 's', name: 'n' }] }] }],
      spans: [{ spanId: 'ignored', name: 'x' }],
    });
    const document = parseTrace(text);
    expect(document.spans.map((span) => span.spanId)).toEqual(['s']);
    expect(() => parseTrace('{"resourceSpans":{}}')).toThrow(
      'agent-trace: "resourceSpans" must be an array',
    );
    const empty = parseTrace('{"resourceSpans":[]}');
    expect(empty.spans).toEqual([]);
    expect(empty.refusals).toEqual([]);
    expect(empty.header).toEqual({
      start: 0,
      end: '{"resourceSpans":[]}'.indexOf('"resourceSpans"'),
    });
  });
});

describe('agent-trace JSONL reader', () => {
  it('reads flat span lines, skips blank lines and keeps line positions', () => {
    const lines = [
      JSON.stringify({
        traceId: 't1',
        spanId: 's1',
        name: 'root',
        startTimeUnixNano: '1000000',
        endTimeUnixNano: '3000000',
        status: 'ok',
      }),
      '',
      '   ',
      '{"traceId":"t1",',
      JSON.stringify({ spanId: 'no-trace', name: 'x' }),
      JSON.stringify({
        traceId: 't1',
        spanId: 's2',
        parentSpanId: 's1',
        name: 'child',
        status: { code: 2 },
        attributes: [
          { key: 'gen_ai.operation.name', value: { stringValue: 'chat' } },
          { key: 'gen_ai.tool.call.arguments', value: { stringValue: '{}' } },
        ],
      }),
      JSON.stringify({
        traceId: 't2',
        spanId: 's3',
        name: 'other',
        startTimeUnixNano: 4000000,
        endTimeUnixNano: 5000000,
      }),
    ];
    const text = lines.join('\r\n');
    const document = parseTrace(text);
    expect(document.header).toBeUndefined();
    expect(document.contentOmitted).toBe(1);
    expect(document.spans.map((span) => span.spanId)).toEqual(['s1', 's2', 's3']);
    expect(document.spans[0]).toMatchObject({
      traceId: 't1',
      status: 'ok',
      startUnixNano: 1000000n,
      endUnixNano: 3000000n,
    });
    expect(document.spans[1]).toMatchObject({
      traceId: 't1',
      parentSpanId: 's1',
      operation: 'chat',
      status: 'error',
    });
    expect(document.spans[2]).toMatchObject({
      traceId: 't2',
      status: 'unset',
      startUnixNano: 4000000n,
      endUnixNano: 5000000n,
    });
    expect(document.refusals.map((refusal) => refusal.detail)).toEqual([
      'agent-trace: line 4: invalid JSON',
      'agent-trace: line 5: missing required string "traceId"',
    ]);
    expect(document.spans[0]!.start).toBe(0);
    expect(document.spans[0]!.end).toBe(lines[0]!.length);
  });

  it('drops a trailing newline and keeps the last line position exact', () => {
    const line = '{"traceId":"t","spanId":"s","name":"n"}';
    const document = parseTrace(`${line}\n`);
    expect(document.spans).toHaveLength(1);
    expect(document.spans[0]!.end).toBe(line.length);
  });
});

describe('agent-trace shape detection', () => {
  it('chooses JSON or JSONL from the text shape', () => {
    expect(parseTrace('{"traceId":"t","spans":[]}').header).toBeDefined();
    const single = parseTrace('{"traceId":"t","spanId":"s","name":"n"}');
    expect(single.header).toBeUndefined();
    expect(single.spans).toHaveLength(1);
    const missingTrace = parseTrace('{"spanId":"s","name":"n"}');
    expect(missingTrace.refusals.map((refusal) => refusal.detail)).toEqual([
      'agent-trace: line 1: missing required string "traceId"',
    ]);
    const multi = parseTrace(`${JSON.stringify({ traceId: 't', spanId: 's', name: 'n' })}\n`);
    expect(multi.spans).toHaveLength(1);
    const pretty = parseTrace(JSON.stringify({ traceId: 't', spans: [] }, null, 2));
    expect(pretty.header).toBeDefined();
    const firstBroken = parseTrace('not json\n{"traceId":"t","spanId":"s","name":"n"}\n');
    expect(firstBroken.spans).toHaveLength(1);
    expect(firstBroken.refusals.map((refusal) => refusal.detail)).toEqual([
      'agent-trace: line 1: invalid JSON',
    ]);
    expect(() => parseTrace('   ')).toThrow(/at offset/);
    expect(() => parseTrace('[1,2]')).toThrow('agent-trace: the document must be a JSON object');
    expect(() => parseTrace('{')).toThrow(/at offset/);
    expect(() => parseTrace('{"spans":[]}\n{"spans":[]}')).toThrow(/at offset/);
    expect(() => parseTrace('{"a":1}\n{"b":2}')).toThrow(/at offset/);
    expect(() => parseTrace('[1]\n[2]')).toThrow(/at offset/);
  });
});

describe('agent-trace durations', () => {
  it('computes span and trace durations in milliseconds', () => {
    expect(spanDurationMillis(spanOf({}))).toBeUndefined();
    expect(spanDurationMillis(spanOf({ startUnixNano: 1n }))).toBeUndefined();
    expect(spanDurationMillis(spanOf({ endUnixNano: 1n }))).toBeUndefined();
    expect(spanDurationMillis(spanOf({ startUnixNano: 1000000n, endUnixNano: 2500000n }))).toBe(
      '1.5',
    );
    expect(spanDurationMillis(spanOf({ startUnixNano: 1000n, endUnixNano: 2000n }))).toBe('0.001');
    expect(traceDurationMillis([])).toBeUndefined();
    expect(traceDurationMillis([spanOf({ startUnixNano: 5n })])).toBeUndefined();
    expect(
      traceDurationMillis([spanOf({ startUnixNano: 5000000n }), spanOf({ endUnixNano: 1000000n })]),
    ).toBeUndefined();
    expect(
      traceDurationMillis([
        spanOf({ startUnixNano: 5000000n, endUnixNano: 9000000n }),
        spanOf({ startUnixNano: 2000000n, endUnixNano: 3000000n }),
        spanOf({ startUnixNano: 8000000n, endUnixNano: 4000000n }),
        spanOf({}),
      ]),
    ).toBe('7');
  });
});

describe('agent-trace adapter', () => {
  it('emits a header block and one row chunk per span with cells and labels', () => {
    const outcome = decode(ENVELOPE);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'trace-header',
      'span-1',
      'span-2',
      'span-3',
      'span-4',
    ]);
    const [header, root, child, tool, plain] = outcome.chunks;
    expect(header!.kind).toBe('block');
    expect(header!.labels).toEqual({
      traceElement: 'header',
      spanCount: '4',
      traceCount: '2',
      errorCount: '1',
      orphanCount: '1',
      contentLevel: 'metadata',
      traceId: 'trace-1',
      conversationId: 'conv-1',
      agent: 'qa-agent',
      startedAt: '2026-12-27T00:00:00Z',
      outcome: 'success',
      durationMs: '1500',
      inputTokens: '17',
      outputTokens: '5',
      contentOmitted: '2',
    });
    expect(root!.kind).toBe('row');
    expect(root!.cells).toEqual({
      ordinal: '1',
      traceId: 'trace-1',
      spanId: 'span-root',
      parentSpanId: '',
      operation: 'invoke_agent',
      status: 'ok',
      durationMs: '1500',
    });
    expect(root!.labels).toEqual({
      traceElement: 'span',
      traceId: 'trace-1',
      spanId: 'span-root',
      name: 'invoke_agent',
      operation: 'invoke_agent',
      status: 'ok',
      contentLevel: 'metadata',
      agent: 'qa-agent',
      durationMs: '1500',
    });
    expect(child!.cells).toEqual({
      ordinal: '2',
      traceId: 'trace-1',
      spanId: 'span-child',
      parentSpanId: 'span-root',
      operation: 'chat',
      status: 'error',
      durationMs: '1000',
    });
    expect(child!.labels).toEqual({
      traceElement: 'span',
      traceId: 'trace-1',
      spanId: 'span-child',
      name: 'chat completion',
      operation: 'chat',
      status: 'error',
      contentLevel: 'metadata',
      parentSpanId: 'span-root',
      model: 'deepseek-chat',
      errorType: 'timeout',
      inputTokens: '10',
      outputTokens: '5',
      durationMs: '1000',
    });
    expect(tool!.cells).toEqual({
      ordinal: '3',
      traceId: 'trace-1',
      spanId: 'span-tool',
      parentSpanId: 'missing-parent',
      operation: 'tool step',
      status: 'unset',
      durationMs: '',
    });
    expect(tool!.labels).toEqual({
      traceElement: 'span',
      traceId: 'trace-1',
      spanId: 'span-tool',
      name: 'tool step',
      operation: 'tool step',
      status: 'unset',
      contentLevel: 'metadata',
      parentSpanId: 'missing-parent',
      model: 'deepseek-reasoner',
      toolName: 'search',
      orphan: 'true',
    });
    expect(plain!.cells).toEqual({
      ordinal: '4',
      traceId: 'trace-2',
      spanId: 'span-plain',
      parentSpanId: '',
      operation: 'plain step',
      status: 'unset',
      durationMs: '',
    });
    expect(plain!.labels).toEqual({
      traceElement: 'span',
      traceId: 'trace-2',
      spanId: 'span-plain',
      name: 'plain step',
      operation: 'plain step',
      status: 'unset',
      contentLevel: 'metadata',
      inputTokens: '7',
    });
    for (const chunk of outcome.chunks) {
      const semantic = JSON.stringify([chunk.labels ?? {}, chunk.cells ?? {}]);
      expect(semantic).not.toContain('do not copy this prompt');
      expect(semantic).not.toContain('gen_ai.input.messages');
      expect(semantic).not.toContain('gen_ai.tool.call.arguments');
    }
    expectSpansMatchText(outcome, ENVELOPE);
  });

  it('omits optional header and span labels when the data lacks them', () => {
    const outcome = decode(MINIMAL_ENVELOPE);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['trace-header', 'span-1']);
    expect(outcome.chunks[0]!.labels).toEqual({
      traceElement: 'header',
      spanCount: '1',
      traceCount: '1',
      errorCount: '0',
      orphanCount: '0',
      contentLevel: 'metadata',
      traceId: 't1',
    });
    expect(outcome.chunks[1]!.labels).toEqual({
      traceElement: 'span',
      traceId: 't1',
      spanId: 's1',
      name: 'step',
      operation: 'step',
      status: 'unset',
      contentLevel: 'metadata',
    });
    expect(outcome.chunks[1]!.cells).toEqual({
      ordinal: '1',
      traceId: 't1',
      spanId: 's1',
      parentSpanId: '',
      operation: 'step',
      status: 'unset',
      durationMs: '',
    });
    expectSpansMatchText(outcome, MINIMAL_ENVELOPE);
  });

  it('derives the header traceId from OTLP spans only when a single trace is present', () => {
    const single = JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [{ spans: [{ traceId: 't1', spanId: 's1', name: 'root' }] }],
        },
      ],
    });
    const singleOutcome = decode(single);
    expect(singleOutcome.chunks).toHaveLength(2);
    expect(singleOutcome.chunks[0]!.labels!.traceId).toBe('t1');
    expect(singleOutcome.chunks[0]!.labels).toMatchObject({
      spanCount: '1',
      traceCount: '1',
      errorCount: '0',
      orphanCount: '0',
    });
    const multiple = JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                { traceId: 't1', spanId: 'a', name: 'one' },
                { traceId: 't2', spanId: 'b', name: 'two' },
              ],
            },
          ],
        },
      ],
    });
    const multipleOutcome = decode(multiple);
    expect(multipleOutcome.chunks[0]!.labels!.traceCount).toBe('2');
    expect(multipleOutcome.chunks[0]!.labels!.traceId).toBeUndefined();
    expect(multipleOutcome.chunks[0]!.labels!.spanCount).toBe('2');
  });

  it('emits no header chunk for JSONL input', () => {
    const line = JSON.stringify({ traceId: 't', spanId: 's', name: 'n', status: 'ok' });
    const outcome = decode(`${line}\n`);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['span-1']);
    expect(outcome.chunks[0]!.kind).toBe('row');
    expect(outcome.chunks[0]!.labels).toEqual({
      traceElement: 'span',
      traceId: 't',
      spanId: 's',
      name: 'n',
      operation: 'n',
      status: 'ok',
      contentLevel: 'metadata',
    });
    expectSpansMatchText(outcome, `${line}\n`);
  });

  it('keeps code-point spans exact around astral characters', () => {
    const text = JSON.stringify({
      traceId: 't',
      spans: [{ spanId: 's', name: '𝒜 step 🚀' }],
    });
    const outcome = decode(text);
    const spanChunk = outcome.chunks[1]!;
    expect(spanChunk.text).toContain('𝒜 step 🚀');
    expect(spanChunk.span.end - spanChunk.span.start).toBe([...spanChunk.text].length);
    expectSpansMatchText(outcome, text);
  });

  it('returns refusals beside the spans that read and refuses unit-free documents', () => {
    const mixed = JSON.stringify({
      traceId: 't',
      spans: [{ spanId: 'ok', name: 'fine' }, { name: 'bad' }],
    });
    const outcome = decode(mixed);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['trace-header', 'span-1']);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: 'agent-trace: span 2: missing required string "spanId"' },
    ]);
    expectSpansMatchText(outcome, mixed);
    expect(decode('   ')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'agent-trace source has no content' }],
    });
    const malformed = decode('{"traceId":');
    expect(malformed.chunks).toEqual([]);
    expect(malformed.refusals[0]!.detail).toMatch(/^agent-trace: invalid JSON: /);
    const wrongShape = decode('{"traceId":"t","spans":{}}');
    expect(wrongShape.refusals).toEqual([
      { reason: 'decode-failed', detail: 'agent-trace: "spans" must be an array' },
    ]);
    expect(decode('{"traceId":"t","spans":[]}')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'agent-trace source has no spans' }],
    });
    const partial = decode('{"traceId":"t","spans":[{},{"spanId":"s","name":"n"}]}');
    expect(partial.chunks.map((chunk) => chunk.id)).toEqual(['trace-header', 'span-1']);
    expect(partial.refusals).toEqual([
      { reason: 'decode-failed', detail: 'agent-trace: span 1: missing required string "spanId"' },
    ]);
    expect(decode('{"traceId":"t","spans":[{}]}')).toEqual({
      chunks: [],
      refusals: [
        {
          reason: 'decode-failed',
          detail: 'agent-trace: span 1: missing required string "spanId"',
        },
      ],
    });
  });

  it('declares its capabilities', () => {
    expect(decoder.capabilities).toEqual(['span-addressable', 'stable-row-id']);
  });
});

describe('agent-trace probes', () => {
  it('accepts hints, extensions and shaped content', () => {
    const bytes = utf8.encode('{}');
    expect(detector.probe(bytes, { formatHint: 'agent-trace' })).toMatchObject({
      ok: true,
      formatId: 'agent-trace',
      confidence: 0.96,
    });
    expect(detector.probe(bytes, { fileName: 'run.trace.jsonl' })).toMatchObject({
      ok: true,
      confidence: 0.96,
    });
    expect(detector.probe(bytes, { uri: 'logs/run.AGENT-TRACE.JSON' })).toMatchObject({
      ok: true,
      confidence: 0.96,
    });
    expect(detector.probe(bytes, { fileName: 'x.agent-trace.jsonl' })).toMatchObject({
      ok: true,
      confidence: 0.96,
    });
    expect(
      detector.probe(utf8.encode('{"traceId":"t","spanId":"s","name":"n"}'), {}),
    ).toMatchObject({ ok: true, confidence: 0.96 });
    expect(detector.probe(utf8.encode(ENVELOPE), {})).toMatchObject({
      ok: true,
      confidence: 0.93,
    });
    expect(detector.probe(utf8.encode('{"resourceSpans":[]}'), {})).toMatchObject({
      ok: true,
      confidence: 0.93,
    });
  });

  it('refuses empty bytes, unrelated hints and unrelated content', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(utf8.encode('{"a":1}'), { fileName: 'a.txt' })).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(utf8.encode('hello'), {})).toMatchObject({ ok: false });
    expect(detector.probe(utf8.encode('   '), {})).toMatchObject({ ok: false });
    expect(detector.probe(utf8.encode('{"spanId":1,"name":"n"}'), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(utf8.encode('{"spanId":"s"}'), {})).toMatchObject({ ok: false });
    expect(detector.probe(utf8.encode('[1,2]'), {})).toMatchObject({ ok: false });
    expect(detector.probe(utf8.encode('{"spanId":"s","name":"n"}\nnot json\n'), {})).toMatchObject({
      ok: false,
    });
  });
});

describe('agent-trace registry and ingest', () => {
  it('registers the format, its capabilities and its detector', () => {
    const registry = createBuiltinRegistry();
    expect(registry.resolve('agent-trace', '1')).toMatchObject({ ok: true });
    expect(registry.capabilities().find((row) => row.formatId === 'agent-trace')).toEqual({
      formatId: 'agent-trace',
      version: '1',
      capabilities: ['span-addressable', 'stable-row-id'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(registry.detectors().map((entry) => entry.id)).toContain('agent-trace-detector');
  });

  it('wins over generic JSONL for span-shaped lines and over opaque JSON for envelopes', async () => {
    const line = JSON.stringify({ traceId: 't', spanId: 's', name: 'n' });
    const jsonlPorts: IngestionPorts = { readSource: async () => utf8.encode(`${line}\n`) };
    const jsonlOutcome = await ingest(
      { uri: 'http://ex/run.jsonl', tenant: 'T', workspace: 'W' },
      jsonlPorts,
    );
    expect(jsonlOutcome.ok).toBe(true);
    if (jsonlOutcome.ok) {
      expect(jsonlOutcome.bundle.formatId).toBe('agent-trace');
      expect(jsonlOutcome.bundle.chunks.map((chunk) => chunk.id)).toEqual(['span-1']);
      expect(jsonlOutcome.bundle.anchors).toHaveLength(1);
    }
    const jsonPorts: IngestionPorts = { readSource: async () => utf8.encode(MINIMAL_ENVELOPE) };
    const jsonOutcome = await ingest(
      { uri: 'http://ex/run.json', tenant: 'T', workspace: 'W' },
      jsonPorts,
    );
    expect(jsonOutcome.ok).toBe(true);
    if (jsonOutcome.ok) {
      expect(jsonOutcome.bundle.formatId).toBe('agent-trace');
      expect(jsonOutcome.bundle.chunks.map((chunk) => chunk.id)).toEqual([
        'trace-header',
        'span-1',
      ]);
    }
    const namedPorts: IngestionPorts = { readSource: async () => utf8.encode(`${line}\n`) };
    const namedOutcome = await ingest(
      { uri: 'http://ex/run.trace.jsonl', tenant: 'T', workspace: 'W' },
      namedPorts,
    );
    expect(namedOutcome.ok).toBe(true);
    if (namedOutcome.ok) expect(namedOutcome.bundle.formatId).toBe('agent-trace');
  });
});
