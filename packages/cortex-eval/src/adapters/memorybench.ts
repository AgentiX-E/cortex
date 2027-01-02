/**
 * MemoryBench adapter: `{ data: [{ id, input, output, domain? }] }`.
 *
 * `input` is the question and `output` the gold answer; `domain` becomes the question group.
 */

import {
  answerText,
  evaluateAdapter,
  expectArray,
  expectRecord,
  fieldString,
  identifierText,
  optionalString,
  type AdapterAnswerer,
  type AdapterDataset,
  type AdapterJudge,
  type AdapterQuestion,
  type AdapterReport,
} from './common.js';

export function parseMemoryBench(raw: unknown): AdapterDataset {
  const root = expectRecord(raw, 'memorybench dataset');
  const data = expectArray(root['data'], 'memorybench data');
  const questions: AdapterQuestion[] = data.map((item, index) => {
    const where = `memorybench item ${String(index)}`;
    const entry = expectRecord(item, where);
    const domain = optionalString(entry, 'domain', where);
    const question: AdapterQuestion = {
      id: identifierText(entry['id'], where),
      question: fieldString(entry, 'input', where),
      expected: answerText(entry['output'], where),
      ...(domain === undefined ? {} : { group: domain }),
    };
    return question;
  });
  return { name: 'memorybench', questions };
}

export async function runMemoryBench(
  raw: unknown,
  answerer: AdapterAnswerer,
  judge?: AdapterJudge,
): Promise<AdapterReport> {
  return evaluateAdapter(parseMemoryBench(raw), answerer, judge);
}
