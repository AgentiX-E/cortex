/**
 * Input narrowing helpers.
 *
 * Each exporter reads one kind of input. The guards keep the refusal next to the exporter that
 * needs the value, so `exportKnowledge` does not have to duplicate each exporter's assumptions and
 * a direct call on a renderer still refuses with the same `input-mismatch` code.
 */

import {
  ExportError,
  type AskInput,
  type ExportInput,
  type GraphInput,
  type OboInput,
  type OkfInput,
  type SelectInput,
  type ShaclInput,
  type SkosInput,
  type TableInput,
} from './model.js';

export function asGraph(input: ExportInput, exporter: string): GraphInput {
  if (input.kind !== 'graph') {
    throw new ExportError(
      'input-mismatch',
      `the ${exporter} exporter reads a graph input, got "${input.kind}"`,
    );
  }
  return input;
}

export function asTable(input: ExportInput, exporter: string): TableInput {
  if (input.kind !== 'table') {
    throw new ExportError(
      'input-mismatch',
      `the ${exporter} exporter reads a table input, got "${input.kind}"`,
    );
  }
  return input;
}

export function asSelect(input: ExportInput, exporter: string): SelectInput {
  if (input.kind !== 'select') {
    throw new ExportError(
      'input-mismatch',
      `the ${exporter} exporter reads a select input, got "${input.kind}"`,
    );
  }
  return input;
}

export function asResultsInput(input: ExportInput, exporter: string): SelectInput | AskInput {
  if (input.kind === 'select' || input.kind === 'ask') return input;
  throw new ExportError(
    'input-mismatch',
    `the ${exporter} exporter reads a select or ask input, got "${input.kind}"`,
  );
}

export function asSkos(input: ExportInput, exporter: string): SkosInput {
  if (input.kind !== 'skos') {
    throw new ExportError(
      'input-mismatch',
      `the ${exporter} exporter reads a skos input, got "${input.kind}"`,
    );
  }
  return input;
}

export function asShacl(input: ExportInput, exporter: string): ShaclInput {
  if (input.kind !== 'shacl') {
    throw new ExportError(
      'input-mismatch',
      `the ${exporter} exporter reads a shacl input, got "${input.kind}"`,
    );
  }
  return input;
}

export function asOkf(input: ExportInput, exporter: string): OkfInput {
  if (input.kind !== 'okf') {
    throw new ExportError(
      'input-mismatch',
      `the ${exporter} exporter reads an okf input, got "${input.kind}"`,
    );
  }
  return input;
}

export function asObo(input: ExportInput, exporter: string): OboInput {
  if (input.kind !== 'obo') {
    throw new ExportError(
      'input-mismatch',
      `the ${exporter} exporter reads an obo input, got "${input.kind}"`,
    );
  }
  return input;
}
