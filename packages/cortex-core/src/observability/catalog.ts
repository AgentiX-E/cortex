/**
 * The telemetry catalogue: one frozen source of truth for span names, metric names, units and the
 * closed validation surfaces.
 *
 * Why a catalogue module and not string literals at each call site: an exporter's dashboard, a
 * host's alert rule and a test all need to agree on the exact spelling, unit and instrument kind.
 * Putting them in one place makes that agreement checkable (a test pins every entry) and makes a
 * typo in an instrumentation call a type-checked import rather than a silent metric nobody reads.
 */

import type { MetricInstrument } from './contract.js';

export type SpanCatalogEntry = {
  readonly name: string;
  readonly package: string;
  readonly description: string;
};

export type MetricCatalogEntry = {
  readonly name: string;
  readonly instrument: MetricInstrument;
  readonly unit: string;
  readonly description: string;
};

/** Namespaces the host may not write into. Instrumentation owns them. */
export const CORTEX_RESERVED_PREFIXES: readonly string[] = Object.freeze([
  'cortex.',
  'gen_ai.',
  'error.',
  'otel.',
]);

/** Cardinality limits applied to every host attribute bag. */
export const TELEMETRY_LIMITS = Object.freeze({
  maxKeys: 64,
  maxKeyLength: 128,
  maxStringLength: 256,
});

/** Closed set of validation surfaces used by `cortex.validation.failures` and its log records. */
export const CORTEX_VALIDATION_SURFACES: readonly string[] = Object.freeze([
  'shacl',
  'shapes',
  'ontology',
  'compilation',
  'extraction',
  'learning',
  'certificate',
  'reply',
  'citation',
  'scope',
]);

export const CORTEX_SPANS: readonly SpanCatalogEntry[] = Object.freeze([
  { name: 'cortex.memory.retrieve', package: 'cortex-memory', description: 'retrieval root' },
  {
    name: 'cortex.memory.retrieve.filter',
    package: 'cortex-memory',
    description: 'admission and visibility filter',
  },
  {
    name: 'cortex.memory.retrieve.rerank',
    package: 'cortex-memory',
    description: 'candidate rerank',
  },
  { name: 'cortex.memory.answer', package: 'cortex-memory', description: 'answer root' },
  { name: 'cortex.memory.prompt.build', package: 'cortex-memory', description: 'prompt assembly' },
  { name: 'cortex.memory.remember', package: 'cortex-memory', description: 'memory write' },
  {
    name: 'cortex.memory.write.gate',
    package: 'cortex-memory',
    description: 'value gate decision',
  },
  { name: 'cortex.memory.admit', package: 'cortex-memory', description: 'turn admission' },
  {
    name: 'cortex.memory.consolidate',
    package: 'cortex-memory',
    description: 'consolidation and learning loop',
  },
  {
    name: 'cortex.memory.disclosure',
    package: 'cortex-memory',
    description: 'forget, erase and verify',
  },
  {
    name: 'cortex.context.augment',
    package: 'cortex-memory',
    description: 'context augmenter port',
  },
  {
    name: 'cortex.shacl.validate',
    package: 'cortex-memory',
    description: 'SHACL shape validation',
  },
  { name: 'cortex.llm.complete', package: 'cortex-ai', description: 'LLM completion' },
  {
    name: 'cortex.llm.complete_structured',
    package: 'cortex-ai',
    description: 'structured LLM completion',
  },
  { name: 'cortex.embedding.embed', package: 'cortex-ai', description: 'embedding call' },
  { name: 'cortex.rerank.score', package: 'cortex-ai', description: 'rerank call' },
  { name: 'cortex.ingest.source', package: 'cortex-io', description: 'ingestion root' },
  { name: 'cortex.ingest.probe', package: 'cortex-io', description: 'format probe' },
  { name: 'cortex.ingest.decode', package: 'cortex-io', description: 'format decode' },
  { name: 'cortex.ingest.anchor', package: 'cortex-io', description: 'chunk anchor' },
  { name: 'cortex.ingest.profile', package: 'cortex-io', description: 'column profile' },
]);

export const CORTEX_METRICS: readonly MetricCatalogEntry[] = Object.freeze([
  {
    name: 'cortex.llm.calls',
    instrument: 'counter',
    unit: '{call}',
    description: 'LLM calls by model, operation and outcome',
  },
  {
    name: 'cortex.llm.tokens',
    instrument: 'counter',
    unit: '{token}',
    description: 'token usage by type and model',
  },
  {
    name: 'cortex.llm.duration',
    instrument: 'histogram',
    unit: 'ms',
    description: 'LLM call latency',
  },
  {
    name: 'cortex.llm.retries',
    instrument: 'counter',
    unit: '{attempt}',
    description: 'retry attempts by reason and status',
  },
  {
    name: 'cortex.embedding.calls',
    instrument: 'counter',
    unit: '{call}',
    description: 'embedding calls by model and outcome',
  },
  {
    name: 'cortex.validation.failures',
    instrument: 'counter',
    unit: '{failure}',
    description: 'validation failures by surface and reason',
  },
  {
    name: 'cortex.retrieval.items',
    instrument: 'histogram',
    unit: '{item}',
    description: 'retrieval funnel counts',
  },
  {
    name: 'cortex.retrieval.duration',
    instrument: 'histogram',
    unit: 'ms',
    description: 'retrieval latency',
  },
  {
    name: 'cortex.abstentions',
    instrument: 'counter',
    unit: '{abstention}',
    description: 'abstentions by closed reason',
  },
  {
    name: 'cortex.memory.writes',
    instrument: 'counter',
    unit: '{item}',
    description: 'write gate decisions',
  },
  {
    name: 'cortex.citations',
    instrument: 'counter',
    unit: '{citation}',
    description: 'citation verdicts',
  },
  {
    name: 'cortex.context.augment.calls',
    instrument: 'counter',
    unit: '{call}',
    description: 'augmenter calls by provider and outcome',
  },
  {
    name: 'cortex.context.augment.chars',
    instrument: 'histogram',
    unit: '{char}',
    description: 'augmented characters by provider',
  },
  {
    name: 'cortex.ingestion.refusals',
    instrument: 'counter',
    unit: '{refusal}',
    description: 'ingestion refusals by format and closed reason',
  },
  {
    name: 'cortex.ingestion.chunks',
    instrument: 'counter',
    unit: '{chunk}',
    description: 'ingestion chunks by format',
  },
]);
