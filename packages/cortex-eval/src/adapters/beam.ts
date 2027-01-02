/**
 * BEAM adapter: `{ conversations: [{ id, messages: [{ role, content }], probes: [{ question, expected, axis? }] }] }`.
 *
 * Messages become the question context as `role: content` lines; `axis` becomes the question group.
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

export function parseBeam(raw: unknown): AdapterDataset {
  const root = expectRecord(raw, 'beam dataset');
  const conversations = expectArray(root['conversations'], 'beam conversations');
  const questions: AdapterQuestion[] = [];
  conversations.forEach((conversation, conversationIndex) => {
    const where = `beam conversation ${String(conversationIndex)}`;
    const entry = expectRecord(conversation, where);
    const conversationId = identifierText(entry['id'], where);
    const context = expectArray(entry['messages'], `${where} messages`).map((message, index) => {
      const messageWhere = `${where} message ${String(index)}`;
      const record = expectRecord(message, messageWhere);
      return `${fieldString(record, 'role', messageWhere)}: ${fieldString(record, 'content', messageWhere)}`;
    });
    const probes = expectArray(entry['probes'], `${where} probes`);
    probes.forEach((probe, probeIndex) => {
      const probeWhere = `${where} probe ${String(probeIndex)}`;
      const record = expectRecord(probe, probeWhere);
      const axis = optionalString(record, 'axis', probeWhere);
      questions.push({
        id: `beam-${conversationId}-${String(probeIndex)}`,
        question: fieldString(record, 'question', probeWhere),
        expected: answerText(record['expected'], probeWhere),
        ...(axis === undefined ? {} : { group: axis }),
        context,
      });
    });
  });
  return { name: 'beam', questions };
}

export async function runBeam(
  raw: unknown,
  answerer: AdapterAnswerer,
  judge?: AdapterJudge,
): Promise<AdapterReport> {
  return evaluateAdapter(parseBeam(raw), answerer, judge);
}
