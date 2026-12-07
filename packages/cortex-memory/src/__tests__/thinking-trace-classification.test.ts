/**
 * One reply, two readers, and the trace that made them disagree.
 *
 * ## The defect this file was written to find
 *
 * `parse.ts` owns the answer to "which part of a reply is transport", and it answers it in
 * `afterThinkingTrace`: some OpenAI-compatible providers deliver a reasoning model's trace **inside**
 * `choices[0].message.content`, closed by `</think>`, so the text after the final marker is the text the
 * model addressed to the reader. Run `46416614554`, question `c18a7dc8`, is where that was measured.
 *
 * `isBareDecline` reads the same reply -- `abstention-recovery.ts` says in its own docblock that it
 * imports `stripDecoration` from `parse.ts` *"instead of restating the pattern"* because *"two
 * implementations of that question is how the two layers came to disagree"* -- but it never calls
 * `afterThinkingTrace`. So the doctrine is met on one axis (labels and wrappers) and not on the other
 * (traces), and the two readers return different verdicts on one reply:
 *
 * | reply | `parseAnswer` | `isBareDecline` |
 * | --- | --- | --- |
 * | `INSUFFICIENT_EVIDENCE` | `null` | `true` |
 * | `…trace…</think>INSUFFICIENT_EVIDENCE` | `null` | **`false`** |
 *
 * The second row is the one that costs: `reviewBareDecline` is armed by `isBareDecline`, so on a
 * reasoning run whose provider inlines its trace, **no bare decline is ever retried** -- the population
 * `bare-decline-retry.test.ts` measured at 30 of 45 wrong declines becomes invisible by transport.
 *
 * ## Why these assertions and not a table of one
 *
 * The parse layer's verdict is asserted beside the classifier's in every case, because a test that only
 * pinned `isBareDecline` would let the two drift again in the other direction. The negative cases are
 * what stop the repair from being a rule about the presence of `</think>`: a traced reply that goes on
 * to answer is an answer, and a traced reply whose last line is prose is prose.
 */
import { describe, expect, it } from 'vitest';

import { isBareDecline } from '../abstention-recovery.js';
import { ABSTAIN_TOKEN, parseAnswer } from '../parse.js';
import { classifyReply } from '../reply-repair.js';

const TRACE = 'Let me check what the evidence says.\nNo single item states the number.\n';
const MARKER = '</think>';

describe('a reply that reasons and then declines', () => {
  it('is a bare decline whether or not the trace carries the transport marker', () => {
    // The plain shape is the one every archived run's provider produced, and it is the control: if this
    // one ever fails, the trace cases below are not measuring what they say they are.
    expect(isBareDecline(ABSTAIN_TOKEN)).toBe(true);
    expect(isBareDecline(`${TRACE}${MARKER}${ABSTAIN_TOKEN}`)).toBe(true);

    // The parse layer already agrees about both, and that is the whole argument: one reply, one verdict.
    expect(parseAnswer(ABSTAIN_TOKEN)).toBeNull();
    expect(parseAnswer(`${TRACE}${MARKER}${ABSTAIN_TOKEN}`)).toBeNull();
  });

  it('is classified as the shape `reviewBareDecline` exists for', () => {
    expect(classifyReply(ABSTAIN_TOKEN)).toBe('bare-decline');
    expect(classifyReply(`${TRACE}${MARKER}${ABSTAIN_TOKEN}`)).toBe('bare-decline');
  });

  it('survives the label a model wraps the token in, with a trace in front of it', () => {
    // Both axes at once, because a fix for one that ignores the other is the defect this file is about.
    expect(isBareDecline(`${TRACE}${MARKER}**Answer: ${ABSTAIN_TOKEN}**`)).toBe(true);
  });
});

describe('a reply that reasons and then answers', () => {
  it('is not a bare decline, and the parse layer returns the answer', () => {
    const traced = `${TRACE}${MARKER}Answer: 3`;
    expect(isBareDecline(traced)).toBe(false);
    expect(parseAnswer(traced)).toBe('3');
    expect(classifyReply(traced)).toBe('committed');
  });

  it('is not a bare decline when the trace is the whole reply', () => {
    // Nothing follows the marker: the parse layer calls that an empty **answer** rather than a decline,
    // and the classifier must not turn the trace's own words into one.
    expect(isBareDecline(`${TRACE}${MARKER}`)).toBe(false);
    expect(classifyReply(`${TRACE}${MARKER}`)).toBe('committed');
  });
});

describe('a reply whose trace quotes the marker', () => {
  it('is read from the last marker, as `parseAnswer` reads it', () => {
    // A trace explaining the protocol mentions `</think>` before emitting it. Taking the first marker
    // would make the trace itself the answer -- the exact shape `AUDIT-THINKING-TRACE.md` records.
    const quoted = `The protocol closes my trace with ${MARKER} and then I answer.\n${MARKER}${ABSTAIN_TOKEN}`;
    expect(isBareDecline(quoted)).toBe(true);
    expect(parseAnswer(quoted)).toBeNull();
  });
});

describe('a reply whose trace is longer than a refusal is allowed to be', () => {
  it('is a prose decline, because the refusal is what follows the marker', () => {
    // The prose-refusal test is bounded at 120 characters on purpose (a refusal is a sentence, not an
    // essay), and a trace in front of the sentence spends that bound on transport: without the unwrap the
    // whole reply is 600 characters, the opener is never read, and the reply classifies as `committed` --
    // so the commitment repair, which exists for exactly this sentence, never plans. The bound is right
    // and the input was wrong.
    const trace = 'I checked each session in turn and none of them names a date.\n'.repeat(10);
    const traced = `${trace}${MARKER}Cannot be determined`;
    expect(traced.length).toBeGreaterThan(120);
    expect(classifyReply('Cannot be determined')).toBe('prose-decline');
    expect(classifyReply(traced)).toBe('prose-decline');
  });
});
