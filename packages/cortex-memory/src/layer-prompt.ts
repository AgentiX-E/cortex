/**
 * The stable-prefix partition, and the digests that prove two prompts shared one.
 *
 * ## What this adds, and what it deliberately leaves alone
 *
 * `DESIGN-LAYERED-MEMORY.md` §4.1 orders a partitioned prompt as `[stable]` then `[dynamic]` so a
 * provider prefix cache can hit on the block that does not change between questions. The legacy
 * builder puts the route instructions at the **end** of the prompt, after the evidence and the
 * question, which is why a block printed second cannot be a shared prefix. Reordering `buildPrompt`
 * in place would move the instruction's budget priority, so this increment adds a separate entry
 * point instead: `partitionedBuildPrompt` spends the declared room on the legacy body (reduced by
 * the stable block and its separator), then prints the stable block first.
 *
 * That means the stable prefix it prints by default is exactly what the caller supplies -- persona and
 * scene navigation -- while the route instructions stay in the dynamic tail. Passing
 * `relocateInstructions` prints the caller's block followed by the exact route instruction bytes
 * (`routeInstructions`) in the stable prefix and asks the builder for the dynamic body alone; the
 * builder still reserves the instruction's characters first, so the priority order is unchanged.
 * The byte-identity gate stays exact: `buildPrompt` is untouched, and a caller that does not call
 * `partitionedBuildPrompt` receives the same bytes it received before.
 *
 * ## Why the separator is a fixed visible line
 *
 * A digest over the stable block is only checkable if a reader can see where the block ended. A
 * separator that changed with the content would make the boundary part of what is being compared.
 */
import {
  buildPrompt,
  DEFAULT_MAX_PROMPT_CHARS,
  routeInstructions,
  type AssembledPrompt,
  type PromptContract,
  type PromptOptions,
} from './prompt.js';
import { digestOfText } from './envelope.js';
import type { AdmittedTurn } from './admission.js';

/** The fixed line printed between the stable block and the dynamic body. */
export const PARTITION_SEPARATOR = '\n\n=== stable | dynamic ===\n\n';

/** The two digests a partitioned prompt reports beside its bytes. */
export type PromptPartition = {
  readonly prompt: string;
  /** FNV-1a over the stable block alone, so a hit claim can be checked against a shared prefix. */
  readonly stableDigest: string;
  /** FNV-1a over the whole partitioned prompt, so the arm is distinguishable on an artifact. */
  readonly promptDigest: string;
};

function requireBlock(value: string, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${name} must not be blank`);
  }
  return value;
}

/**
 * Join one stable block and one dynamic body into a partitioned prompt.
 *
 * Pure and deterministic: the same two strings produce the same bytes and digests. Blank inputs
 * are refused because an empty stable block is just the legacy prompt with a separator paid for,
 * and an empty dynamic body is a prompt with no question in it.
 */
export function partitionPrompt(stable: string, dynamic: string): PromptPartition {
  const prefix = requireBlock(stable, 'stable');
  const body = requireBlock(dynamic, 'dynamic');
  const prompt = `${prefix}${PARTITION_SEPARATOR}${body}`;
  return Object.freeze({
    prompt,
    stableDigest: digestOfText(prefix),
    promptDigest: digestOfText(prompt),
  });
}

/** The partitioned prompt plus the assembled prompt's own evidence accounting. */
export type PartitionedAssembledPrompt = AssembledPrompt & {
  readonly stableDigest: string;
  readonly promptDigest: string;
};

/**
 * Build a prompt whose stable block is printed first and whose body is the legacy builder's output
 * under the remaining room.
 *
 * `maxChars` is declared by the arm rather than defaulted silently: the partition spends room on a
 * prefix the legacy builder never saw, and a prompt that exceeded its declared room because the
 * wrapper assumed a default would make the artifact describe a budget nobody set. The default is
 * used only when the caller omitted it, the same fallback `buildPrompt` itself applies.
 */
export function partitionedBuildPrompt(
  question: string,
  turns: readonly AdmittedTurn[],
  contract: PromptContract,
  options: PromptOptions,
  stable: string,
  relocateInstructions = false,
): PartitionedAssembledPrompt {
  const prefix = requireBlock(stable, 'stable');
  const declared = options.maxChars ?? DEFAULT_MAX_PROMPT_CHARS;
  if (!Number.isInteger(declared) || declared <= 0) {
    throw new Error('maxChars must be a positive integer');
  }
  // Relocating the route instructions means the stable block is the caller's prefix plus the exact
  // bytes the legacy tail would have carried. The builder still reserves the instruction's characters
  // first, so the priority order is unchanged; only its printed position moves into the prefix.
  const stableBlock = relocateInstructions
    ? `${prefix}\n\n${routeInstructions(contract, options)}`
    : prefix;
  const overhead = stableBlock.length + PARTITION_SEPARATOR.length;
  if (declared <= overhead) {
    throw new Error('maxChars leaves no room for the dynamic block after the stable prefix');
  }
  const assembled = buildPrompt(question, turns, contract, {
    ...options,
    maxChars: declared - overhead,
    ...(relocateInstructions ? { omitRouteInstructions: true } : {}),
  });
  const { prompt, stableDigest, promptDigest } = partitionPrompt(stableBlock, assembled.prompt);
  return { ...assembled, prompt, stableDigest, promptDigest };
}
