/**
 * Shared adapter machinery: the format conversion contract, validation helpers and metric loop.
 *
 * ## What an adapter is
 *
 * An adapter converts one public benchmark's JSON projection into an `AdapterDataset` of questions
 * with their gold answers, and evaluates an injected `answerer` and `judge` over it. It never calls
 * a model, never reads a network and never scores by itself beyond the exact-match default; the host
 * supplies the answering and judging ports, so the same adapter runs an offline oracle in a test and
 * a real system in a benchmark without a code change.
 *
 * ## Named failures
 *
 * Every malformed input raises `AdapterError` with the field path in the message. A fixture that
 * drifts from the expected shape fails loudly instead of silently producing an empty question set
 * that would look like a system scoring zero.
 */

/** One converted question. */
export type AdapterQuestion = {
  readonly id: string;
  readonly question: string;
  readonly expected: string | null;
  readonly group?: string;
  readonly context?: readonly string[];
};

/** A converted dataset. */
export type AdapterDataset = {
  readonly name: string;
  readonly questions: readonly AdapterQuestion[];
};

/** The injected answering port. */
export type AdapterAnswerer = (question: AdapterQuestion) => string | null | Promise<string | null>;

/** The injected judging port. */
export type AdapterJudge = (
  question: AdapterQuestion,
  answer: string | null,
) => boolean | Promise<boolean>;

/** The outcome of one question. */
export type AdapterQuestionResult = {
  readonly id: string;
  readonly answer: string | null;
  readonly correct: boolean;
};

/** Counts for one question group. */
export type AdapterGroupSummary = {
  readonly total: number;
  readonly correct: number;
  readonly accuracy: number;
};

/** The metric report over one dataset. */
export type AdapterReport = {
  readonly dataset: string;
  readonly total: number;
  readonly correct: number;
  readonly accuracy: number;
  readonly abstained: number;
  readonly groups: Readonly<Record<string, AdapterGroupSummary>>;
  readonly questions: readonly AdapterQuestionResult[];
};

/** The closed adapter error. */
export class AdapterError extends Error {}

export function failAdapter(message: string): never {
  throw new AdapterError(message);
}

export function expectRecord(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    failAdapter(`${where} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function expectArray(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) failAdapter(`${where} must be an array`);
  return value;
}

export function fieldString(record: Record<string, unknown>, field: string, where: string): string {
  const value = record[field];
  if (typeof value !== 'string' || value === '') {
    failAdapter(`${where} ${field} must be a non-empty string`);
  }
  return value;
}

export function optionalString(
  record: Record<string, unknown>,
  field: string,
  where: string,
): string | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') failAdapter(`${where} ${field} must be a string when present`);
  return value;
}

/** A question or sample identifier: a non-empty string or a finite number. */
export function identifierText(value: unknown, where: string): string {
  if (typeof value === 'string' && value !== '') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  failAdapter(`${where} identifier must be a non-empty string or a finite number`);
}

/** A gold answer: a string, a finite number, or null for an unanswerable question. */
export function answerText(value: unknown, where: string): string | null {
  if (value === null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  failAdapter(`${where} answer must be a string, a finite number or null`);
}

/** Normalise answer text for exact comparison. */
export function normalizeAdapterAnswer(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Exact-match default judge, with null matching only null. */
export function exactJudge(question: AdapterQuestion, answer: string | null): boolean {
  if (question.expected === null) return answer === null;
  if (answer === null) return false;
  return normalizeAdapterAnswer(answer) === normalizeAdapterAnswer(question.expected);
}

type MutableGroup = { total: number; correct: number; accuracy: number };

/** Evaluate an answerer and judge over a dataset and compute accuracy and per-group metrics. */
export async function evaluateAdapter(
  dataset: AdapterDataset,
  answerer: AdapterAnswerer,
  judge: AdapterJudge = exactJudge,
): Promise<AdapterReport> {
  const questions: AdapterQuestionResult[] = [];
  const groups: Record<string, MutableGroup> = {};
  let correct = 0;
  let abstained = 0;
  for (const question of dataset.questions) {
    const answer = await answerer(question);
    const ok = await judge(question, answer);
    if (answer === null) abstained += 1;
    if (ok) correct += 1;
    questions.push({ id: question.id, answer, correct: ok });
    if (question.group !== undefined) {
      const bucket = groups[question.group] ?? { total: 0, correct: 0, accuracy: 0 };
      bucket.total += 1;
      if (ok) bucket.correct += 1;
      bucket.accuracy = bucket.correct / bucket.total;
      groups[question.group] = bucket;
    }
  }
  const total = dataset.questions.length;
  return {
    dataset: dataset.name,
    total,
    correct,
    accuracy: total === 0 ? 0 : correct / total,
    abstained,
    groups,
    questions,
  };
}
