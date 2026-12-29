/**
 * The default host providers: the playground as its own terminal host.
 *
 * ## Why the provider default lives here, not in the caller
 *
 * The portal used to require the embedding process to inject an `LlmProposer`; a terminal host
 * that ships with no provider is a demo, not a product. This module reads the provider
 * configuration from the environment (`DEEPSEEK_API_KEY`, optional `DEEPSEEK_MODEL` and
 * `DEEPSEEK_BASE_URL`) and builds the proposer from `cortex-ai`'s OpenAI-compatible client, so the
 * server answers questions with DeepSeek by default and still accepts an injected proposer for
 * tests and alternate providers. No key is ever read from a file in the repository.
 *
 * ## What the proposer promises
 *
 * It receives the ranked passages the extractive reader selected and a bounded conversation
 * history, asks for one JSON object `{answer, citations}`, and returns it verbatim. Citation
 * validation stays in the proposal layer (`proposalOf`), which refuses an unknown citation or an
 * uncited answer; this module does not trust the model's citation list and does not rewrite it.
 */

import { OpenAICompatibleLLM, parseJson } from '@agentix-e/cortex-ai';
import type { LlmProposer } from '../proposal.js';

const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_DEEPSEEK_MODEL = 'deepseek-chat';

function passageBlock(request: Parameters<LlmProposer>[0]): string {
  const lines = request.passages.map((passage) => `[${passage.id}] ${passage.text}`);
  const history = (request.history ?? []).map((turn) => `${turn.role}: ${turn.content}`).join('\n');
  const prior = history === '' ? '' : `Conversation so far:\n${history}\n\n`;
  return (
    'Answer the question using only the passages below. Reply with one JSON object and nothing ' +
    'else: {"answer": string, "citations": string[]}. Every citation must be an id from the ' +
    'passage list, and an answer that cites nothing is refused.\n\n' +
    prior +
    'Question: ' +
    request.question +
    '\n\nPassages:\n' +
    lines.join('\n')
  );
}

function replyOf(raw: string): { readonly answer: string; readonly citations: readonly string[] } {
  // `parseJson` only returns a JSON object (it refuses a reply with no parseable object), so the
  // field checks below are the ones that can actually fail.
  const record = parseJson<Record<string, unknown>>(raw);
  const answer = record['answer'];
  if (typeof answer !== 'string' || answer.trim() === '') {
    throw new Error('proposer reply needs a non-blank answer string');
  }
  const citations = record['citations'];
  if (!Array.isArray(citations) || citations.some((item) => typeof item !== 'string')) {
    throw new Error('proposer reply needs a citations array of strings');
  }
  return { answer, citations: citations as string[] };
}

/**
 * Build the default proposer from the environment, or `undefined` when no API key is configured.
 * `baseUrl` and `model` are overridable so a local OpenAI-compatible gateway can be used unchanged.
 */
export function createDefaultProposer(
  env: Readonly<Record<string, string | undefined>> = process.env,
): LlmProposer | undefined {
  const apiKey = env['DEEPSEEK_API_KEY'];
  if (apiKey === undefined || apiKey.trim() === '') return undefined;
  const baseUrl = env['DEEPSEEK_BASE_URL'] ?? DEFAULT_DEEPSEEK_BASE_URL;
  const model = env['DEEPSEEK_MODEL'] ?? DEFAULT_DEEPSEEK_MODEL;
  const llm = new OpenAICompatibleLLM({ baseUrl, apiKey, model });
  return async (request) => {
    const raw = await llm.complete(passageBlock(request), { temperature: 0 });
    return replyOf(raw);
  };
}
