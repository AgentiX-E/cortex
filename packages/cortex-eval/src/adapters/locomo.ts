/**
 * LoCoMo adapter: conversations with session-indexed dialogue turns and QA pairs.
 *
 * The fixture this parses is the LoCoMo sample projection: `sample_id`, `conversation` holding
 * `session_N` arrays of `{ speaker, text }` plus speaker name fields, and `qa` entries of
 * `{ question, answer, category }`. Conversation lines become the question context; the QA
 * category (`1`..`5`) becomes the question group (`category-N`).
 */

import {
  answerText,
  evaluateAdapter,
  expectArray,
  expectRecord,
  fieldString,
  type AdapterAnswerer,
  type AdapterDataset,
  type AdapterJudge,
  type AdapterQuestion,
  type AdapterReport,
} from './common.js';

export function parseLocomo(raw: unknown): AdapterDataset {
  const sample = expectRecord(raw, 'locomo sample');
  const sampleId = fieldString(sample, 'sample_id', 'locomo sample');
  const conversation = expectRecord(sample['conversation'], 'locomo conversation');
  const lines: string[] = [];
  for (const key of Object.keys(conversation).sort()) {
    const value = conversation[key];
    if (!Array.isArray(value)) continue;
    for (const turn of value) {
      const entry = expectRecord(turn, `locomo ${key} turn`);
      lines.push(
        `${fieldString(entry, 'speaker', `locomo ${key} turn`)}: ${fieldString(entry, 'text', `locomo ${key} turn`)}`,
      );
    }
  }
  const qa = expectArray(sample['qa'], 'locomo qa');
  const questions: AdapterQuestion[] = qa.map((item, index) => {
    const where = `locomo qa ${String(index)}`;
    const entry = expectRecord(item, where);
    const category = entry['category'];
    const hasCategory = typeof category === 'string' || typeof category === 'number';
    const question: AdapterQuestion = {
      id: `locomo-${sampleId}-${String(index)}`,
      question: fieldString(entry, 'question', where),
      expected: answerText(entry['answer'], where),
      ...(hasCategory ? { group: `category-${String(category)}` } : {}),
      context: lines,
    };
    return question;
  });
  return { name: `locomo:${sampleId}`, questions };
}

export async function runLocomo(
  raw: unknown,
  answerer: AdapterAnswerer,
  judge?: AdapterJudge,
): Promise<AdapterReport> {
  return evaluateAdapter(parseLocomo(raw), answerer, judge);
}
