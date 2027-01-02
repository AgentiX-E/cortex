/**
 * MemBench adapter: `{ memory?: string[], items: [{ id, question, answer, category? }] }`.
 *
 * The top-level `memory` lines become the question context when present; `category` becomes the
 * question group.
 */

import {
  answerText,
  evaluateAdapter,
  expectArray,
  expectRecord,
  failAdapter,
  fieldString,
  identifierText,
  optionalString,
  type AdapterAnswerer,
  type AdapterDataset,
  type AdapterJudge,
  type AdapterQuestion,
  type AdapterReport,
} from './common.js';

function contextLines(value: unknown, where: string): string[] {
  if (value === undefined) return [];
  return expectArray(value, where).map((line, index) => {
    if (typeof line !== 'string') {
      failAdapter(`${where} entry ${String(index)} must be a string`);
    }
    return line;
  });
}

export function parseMemBench(raw: unknown): AdapterDataset {
  const root = expectRecord(raw, 'membench dataset');
  const name = optionalString(root, 'name', 'membench dataset') ?? 'membench';
  const context = contextLines(root['memory'], 'membench memory');
  const items = expectArray(root['items'], 'membench items');
  const questions: AdapterQuestion[] = items.map((item, index) => {
    const where = `membench item ${String(index)}`;
    const entry = expectRecord(item, where);
    const category = optionalString(entry, 'category', where);
    const question: AdapterQuestion = {
      id: identifierText(entry['id'], where),
      question: fieldString(entry, 'question', where),
      expected: answerText(entry['answer'], where),
      ...(category === undefined ? {} : { group: category }),
      ...(context.length === 0 ? {} : { context }),
    };
    return question;
  });
  return { name, questions };
}

export async function runMemBench(
  raw: unknown,
  answerer: AdapterAnswerer,
  judge?: AdapterJudge,
): Promise<AdapterReport> {
  return evaluateAdapter(parseMemBench(raw), answerer, judge);
}
