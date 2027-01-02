/**
 * LongMemEval adapter: `{ questions: [{ question_id, question, answer, question_type }] }`.
 *
 * `question_type` becomes the question group when present (for example `information-extraction` or
 * `temporal-reasoning`); an unanswerable question carries a `null` answer.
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

export function parseLongMemEval(raw: unknown): AdapterDataset {
  const root = expectRecord(raw, 'longmemeval dataset');
  const name = optionalString(root, 'name', 'longmemeval dataset') ?? 'longmemeval';
  const list = expectArray(root['questions'], 'longmemeval questions');
  const questions: AdapterQuestion[] = list.map((item, index) => {
    const where = `longmemeval question ${String(index)}`;
    const entry = expectRecord(item, where);
    const group = optionalString(entry, 'question_type', where);
    const question: AdapterQuestion = {
      id: identifierText(entry['question_id'], where),
      question: fieldString(entry, 'question', where),
      expected: answerText(entry['answer'], where),
      ...(group === undefined ? {} : { group }),
    };
    return question;
  });
  return { name, questions };
}

export async function runLongMemEval(
  raw: unknown,
  answerer: AdapterAnswerer,
  judge?: AdapterJudge,
): Promise<AdapterReport> {
  return evaluateAdapter(parseLongMemEval(raw), answerer, judge);
}
