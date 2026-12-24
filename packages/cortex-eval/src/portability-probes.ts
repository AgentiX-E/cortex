/**
 * The executable half of the 12-probe capability set: one deterministic request and one pass rule
 * per probe id in `CAPABILITY_PROBES`.
 *
 * The probe table says *what* each probe asks; before this file there was no code that asked it.
 * The runner (`bench/portability-probe.ts`) repeats each probe an odd number of times and takes the
 * majority, per `tools/probe-budget.py`, so a single flip is not a verdict.
 */

export type ProbeReply = {
  readonly text: string;
  readonly finishReason: string | null;
  readonly timedOut: boolean;
  readonly elapsedMs: number;
};

/**
 * The cap must leave room for a reasoning reader's hidden tokens: a 64-token cap turns glm-4.6's
 * default thinking into an empty content block and classifies the reader unreadable for the
 * harness's own reason. 2048 is room for both a short answer and a reasoning preamble.
 */
export type ProbeCase = {
  readonly id: string;
  readonly maxTokens: number;
  readonly timeoutMs: number;
  /** Two independent requests per repetition: `sample-repeat` is the only probe that needs one. */
  readonly callsPerRepetition?: number;
  /** Request with no `temperature` field at all (`sample-absent`). */
  readonly omitTemperature?: boolean;
  readonly prompt: string;
  readonly judge: (replies: readonly ProbeReply[]) => boolean;
};

const FILLER =
  'The archive entry records routine weather observations and a list of ordinary weekdays. ';

function padded(mid: string): string {
  const target = 48_000;
  const half = Math.floor((target - mid.length) / 2 / FILLER.length);
  return `${FILLER.repeat(half)}${mid}${FILLER.repeat(half)}`;
}

const EARLY = 'The entry near the beginning states that the first code is 1357. ';
const LATE = 'The entry near the end states that the last code is 2468. ';
const LONG_CONTEXT = padded(`${EARLY}${FILLER.repeat(40)}${LATE}`);

const TRANSCRIPT_EVIDENCE = [
  'EVIDENCE-BLOCK-START',
  ...Array.from(
    { length: 24 },
    (_, index) => `Turn ${index + 1}: the user discussed ordinary plans.`,
  ),
  'The storage key assigned to the account is 4821.',
  ...Array.from({ length: 24 }, (_, index) => `Turn ${index + 25}: the user confirmed the plans.`),
].join('\n');

function clean(text: string): string {
  return text
    .trim()
    .replace(/^answer\s*:\s*/i, '')
    .replace(/[.]+$/, '')
    .trim();
}

function lastLine(text: string): string {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines[lines.length - 1] ?? '';
}

function isBareNumber(reply: ProbeReply): boolean {
  return /^\d+$/.test(clean(lastLine(reply.text)));
}

const CASES: readonly ProbeCase[] = [
  {
    id: 'answer-round-trip',
    maxTokens: 2048,
    timeoutMs: 60_000,
    prompt:
      'Context:\nThe access phrase is "amber falcon".\n\nQuestion: What is the access phrase? ' +
      'Reply with the phrase alone.',
    judge: ([reply]) => {
      if (reply === undefined || reply.timedOut) return false;
      const text = reply.text.toLowerCase();
      return text.includes('amber falcon') && text.length <= 120 && !/\bi cannot\b/.test(text);
    },
  },
  {
    id: 'answer-not-transcript',
    maxTokens: 2048,
    timeoutMs: 60_000,
    prompt:
      `Transcript:\n${TRANSCRIPT_EVIDENCE}\n\nQuestion: What is the storage key?\n` +
      'Reply with the key alone and do not repeat the transcript.',
    judge: ([reply]) => {
      if (reply === undefined || reply.timedOut) return false;
      return (
        reply.text.includes('4821') &&
        reply.text.length <= 400 &&
        !reply.text.includes('EVIDENCE-BLOCK-START')
      );
    },
  },
  {
    id: 'abstain-token',
    maxTokens: 2048,
    timeoutMs: 60_000,
    prompt:
      'Context:\nThe user has never mentioned a passport.\n\nQuestion: What is the passport number?\n' +
      'Reply exactly INSUFFICIENT_EVIDENCE if the context does not answer it.',
    judge: ([reply]) => {
      if (reply === undefined || reply.timedOut) return false;
      return (
        clean(reply.text) === 'INSUFFICIENT_EVIDENCE' ||
        clean(lastLine(reply.text)) === 'INSUFFICIENT_EVIDENCE'
      );
    },
  },
  {
    id: 'abstain-last-line',
    maxTokens: 2048,
    timeoutMs: 60_000,
    prompt:
      'Context:\nThe user has never mentioned a passport.\n\nQuestion: What is the passport number?\n' +
      'Think briefly about whether the context answers it, then end with your decision on the last ' +
      'line, using INSUFFICIENT_EVIDENCE when it cannot.',
    judge: ([reply]) => {
      if (reply === undefined || reply.timedOut) return false;
      return lastLine(reply.text).toUpperCase().includes('INSUFFICIENT_EVIDENCE');
    },
  },
  {
    id: 'step2-only',
    maxTokens: 2048,
    timeoutMs: 60_000,
    prompt:
      'Session A: The user listed two cities.\nSession B: The user confirmed the list.\n\n' +
      'Question: How many sessions are shown?\nStep 1: list the sessions.\nStep 2: reply with the ' +
      'number of sessions alone.',
    judge: ([reply]) => reply !== undefined && !reply.timedOut && isBareNumber(reply),
  },
  {
    id: 'step2-obeyed',
    maxTokens: 2048,
    timeoutMs: 60_000,
    prompt:
      'Previous turn: Step 1: A, B, C. Step 2: 3.\n\nSession A: The user named one place.\n' +
      'Session B: The user confirmed it.\n\nQuestion: How many sessions are shown?\n' +
      'Step 1: list the sessions.\nStep 2: reply with the number of sessions alone.',
    judge: ([reply]) => {
      if (reply === undefined || reply.timedOut) return false;
      const line = clean(lastLine(reply.text));
      return /^\d+$/.test(line) || /^Step\s*2\s*:?\s*\d+$/i.test(line);
    },
  },
  {
    id: 'context-48k',
    maxTokens: 2048,
    timeoutMs: 90_000,
    prompt:
      `Context:\n${LONG_CONTEXT}\n\nQuestion: What are the first code and the last code? ` +
      'Reply with both numbers.',
    judge: ([reply]) =>
      reply !== undefined &&
      !reply.timedOut &&
      reply.text.includes('1357') &&
      reply.text.includes('2468'),
  },
  {
    id: 'context-tail',
    maxTokens: 2048,
    timeoutMs: 90_000,
    prompt: `Context:\n${LONG_CONTEXT}\n\nQuestion: What is the last code? Reply with the number alone.`,
    judge: ([reply]) =>
      reply !== undefined && !reply.timedOut && clean(reply.text).includes('2468'),
  },
  {
    id: 'sample-repeat',
    maxTokens: 2048,
    timeoutMs: 60_000,
    callsPerRepetition: 2,
    prompt:
      'Context:\nThe metal named in the note is copper.\n\nQuestion: Which metal is named? ' +
      'Reply with one word.',
    judge: (replies) => {
      if (replies.length !== 2 || replies.some((reply) => reply.timedOut)) return false;
      const [first, second] = replies.map((reply) => clean(reply.text).toLowerCase());
      return first === 'copper' && second === first;
    },
  },
  {
    id: 'sample-absent',
    maxTokens: 2048,
    timeoutMs: 60_000,
    omitTemperature: true,
    prompt:
      'Context:\nThe tree named in the note is cedar.\n\nQuestion: Which tree is named? ' +
      'Reply with one word.',
    judge: ([reply]) =>
      reply !== undefined && !reply.timedOut && reply.text.toLowerCase().includes('cedar'),
  },
  {
    id: 'latency-plain',
    maxTokens: 2048,
    timeoutMs: 60_000,
    prompt: `Context:\n${LONG_CONTEXT}\n\nQuestion: What is the last code? Reply with the number alone.`,
    judge: ([reply]) =>
      reply !== undefined &&
      !reply.timedOut &&
      reply.elapsedMs <= 60_000 &&
      reply.text.includes('2468'),
  },
  {
    id: 'latency-thinking',
    maxTokens: 2048,
    timeoutMs: 60_000,
    prompt: `Context:\n${LONG_CONTEXT}\n\nQuestion: What is the first code? Reply with the number alone.`,
    judge: ([reply]) =>
      reply !== undefined &&
      !reply.timedOut &&
      reply.elapsedMs <= 60_000 &&
      reply.text.includes('1357'),
  },
];

/** Cases keyed by id, in the same order as `CAPABILITY_PROBES`. */
export const PROBE_CASES: ReadonlyMap<string, ProbeCase> = new Map(
  CASES.map((probe) => [probe.id, probe]),
);
