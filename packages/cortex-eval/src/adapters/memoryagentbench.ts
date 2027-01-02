/**
 * MemoryAgentBench adapter: `{ episodes: [{ id, turns: string[], questions: [{ question, answer, ability? }] }] }`.
 *
 * The episode turns become the context of every question in that episode, and `ability` becomes the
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

export function parseMemoryAgentBench(raw: unknown): AdapterDataset {
  const root = expectRecord(raw, 'memoryagentbench dataset');
  const episodes = expectArray(root['episodes'], 'memoryagentbench episodes');
  const questions: AdapterQuestion[] = [];
  episodes.forEach((episode, episodeIndex) => {
    const where = `memoryagentbench episode ${String(episodeIndex)}`;
    const entry = expectRecord(episode, where);
    const episodeId = identifierText(entry['id'], where);
    const turns = expectArray(entry['turns'], `${where} turns`).map((turn, turnIndex) => {
      if (typeof turn !== 'string') {
        failAdapter(`${where} turn ${String(turnIndex)} must be a string`);
      }
      return turn;
    });
    const items = expectArray(entry['questions'], `${where} questions`);
    items.forEach((item, questionIndex) => {
      const itemWhere = `${where} question ${String(questionIndex)}`;
      const record = expectRecord(item, itemWhere);
      const group = optionalString(record, 'ability', itemWhere);
      questions.push({
        id: `memoryagentbench-${episodeId}-${String(questionIndex)}`,
        question: fieldString(record, 'question', itemWhere),
        expected: answerText(record['answer'], itemWhere),
        ...(group === undefined ? {} : { group }),
        context: turns,
      });
    });
  });
  return { name: 'memoryagentbench', questions };
}

export async function runMemoryAgentBench(
  raw: unknown,
  answerer: AdapterAnswerer,
  judge?: AdapterJudge,
): Promise<AdapterReport> {
  return evaluateAdapter(parseMemoryAgentBench(raw), answerer, judge);
}
