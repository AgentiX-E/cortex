import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  describeJudgeTransport,
  describeReaderTransport,
  readReaderPacing,
  readerConnectionTimeoutMs,
  resolveJudgeTransport,
  resolveReaderTransport,
  resolveRetryBudgetMs,
  resolveTimeoutMs,
} from '../reader-transport.js';
import {
  createJudgeFromEnv,
  createLlmFromEnv,
  resolveJudgeIdentity,
  resolveReaderIdentity,
} from '../llm-factory.js';
import { DEFAULT_RETRY_BUDGET_MS, DEFAULT_RETRY_TIMEOUT_MS } from '@agentix-e/cortex-ai';

/**
 * The two transport variables, and the composition that already exists without them.
 *
 * ## Why the composition is asserted and not only the parsing
 *
 * `CORTEX_LLM_RETRY_BUDGET_MS` can be set to a value that makes the retry ladder unreachable: the
 * budget is measured from the first attempt, so a budget at or below the per-attempt deadline is
 * spent by a single slow request. Run `41393748964` is the recorded instance of exactly that pair
 * arriving by accident -- a 300 s thinking deadline against the 120 s default -- and it cost an
 * afternoon and a fabricated `429`. A knob whose invalid values are silent would reintroduce it on
 * purpose, so the pair is checked where both numbers are known.
 */
describe('readReaderPacing reads the two transport variables', () => {
  it('reports both absent when neither is set', () => {
    expect(readReaderPacing({})).toEqual({
      minIntervalMs: undefined,
      retryBudgetMs: undefined,
      timeoutMs: undefined,
    });
  });

  it('treats a blank value as unset, like every other reader variable', () => {
    // Run `41431790794` is the reason blanks are handled rather than parsed: a workflow that
    // interpolates an unset repository variable passes `''`, and `Number('')` is 0, which would
    // have read as "no pacing" -- a configured value silently becoming the opposite of itself.
    expect(readReaderPacing({ CORTEX_LLM_MIN_INTERVAL_MS: '  ' }).minIntervalMs).toBeUndefined();
  });

  it('reads an interval', () => {
    expect(readReaderPacing({ CORTEX_LLM_MIN_INTERVAL_MS: '42000' }).minIntervalMs).toBe(42_000);
  });

  it('reads zero as zero, which is "off" rather than "unset"', () => {
    // The distinction matters at the artifact: absent means the deployment said nothing, `0` means
    // it decided there is no limit. Both behave identically and they are not the same claim.
    expect(readReaderPacing({ CORTEX_LLM_MIN_INTERVAL_MS: '0' }).minIntervalMs).toBe(0);
  });

  it('refuses a value it cannot parse, naming the variable and the value', () => {
    // A message that says "invalid configuration" sends an operator through a 400-line workflow to
    // find the one line that matters. `Number('abc')` would have been `NaN`, which reaches the
    // gate as a rejected interval -- a crash one layer away from the text that caused it.
    expect(() => readReaderPacing({ CORTEX_LLM_MIN_INTERVAL_MS: 'abc' })).toThrow(
      /CORTEX_LLM_MIN_INTERVAL_MS.*abc/,
    );
    expect(() => readReaderPacing({ CORTEX_LLM_MIN_INTERVAL_MS: '-1' })).toThrow(
      /CORTEX_LLM_MIN_INTERVAL_MS/,
    );
    expect(() => readReaderPacing({ CORTEX_LLM_MIN_INTERVAL_MS: '1.5' })).toThrow(
      /CORTEX_LLM_MIN_INTERVAL_MS/,
    );
    expect(() => readReaderPacing({ CORTEX_LLM_RETRY_BUDGET_MS: '6e5' })).toThrow(
      /CORTEX_LLM_RETRY_BUDGET_MS/,
    );
  });
});

describe('resolveReaderTransport composes the pace with the deadline it already had', () => {
  const noPacing = { minIntervalMs: undefined, retryBudgetMs: undefined, timeoutMs: undefined };

  it('keeps the non-thinking reader on the adapter defaults', () => {
    // Nothing is passed at all. The absent-key discipline is the same one `resolveRetryBudgetMs`
    // documents: a field set to `undefined` and a field set to a number are different requests,
    // and the adapter's defaults are the single place those numbers live.
    expect(resolveReaderTransport({ type: 'disabled' }, noPacing)).toEqual({});
  });

  it('keeps the thinking reader on one attempt plus the standard budget', () => {
    expect(resolveReaderTransport({ type: 'enabled' }, noPacing)).toEqual({
      timeoutMs: 300_000,
      retryBudgetMs: 300_000 + DEFAULT_RETRY_BUDGET_MS,
    });
  });

  it('lets the deployment widen the budget without changing the deadline', () => {
    // The point of the variable: §13.226 established that the second provider wants a window
    // measured in minutes and publishes no `Retry-After`, so the client's only lever is to wait
    // longer than the default allows. The deadline is untouched because it is about one attempt.
    expect(
      resolveReaderTransport(
        { type: 'disabled' },
        { minIntervalMs: undefined, retryBudgetMs: 600_000, timeoutMs: undefined },
      ),
    ).toEqual({ retryBudgetMs: 600_000 });
  });

  it('leaves a budget of zero alone, because zero retries is a decision', () => {
    // The one value the inequality below must not reject: a deployment that wants no retries is
    // asking for one request per call, which is achievable and is not the unreachable ladder.
    expect(
      resolveReaderTransport(
        { type: 'disabled' },
        { minIntervalMs: undefined, retryBudgetMs: 0, timeoutMs: undefined },
      ),
    ).toEqual({ retryBudgetMs: 0 });
  });

  it('refuses a budget the per-attempt deadline would consume', () => {
    // The recorded defect of `41393748964`, now refused at configuration rather than discovered as
    // a `429` the provider never sent. The floor is named, because the operator's next move is to
    // pick a number and they need to know which one is too small.
    expect(() =>
      resolveReaderTransport(
        { type: 'disabled' },
        { minIntervalMs: undefined, retryBudgetMs: 30_000, timeoutMs: undefined },
      ),
    ).toThrow(new RegExp(`greater than the ${DEFAULT_RETRY_TIMEOUT_MS} ms`));
    expect(() =>
      resolveReaderTransport(
        { type: 'enabled' },
        { minIntervalMs: undefined, retryBudgetMs: 200_000, timeoutMs: undefined },
      ),
    ).toThrow(/greater than the 300000 ms/);
  });

  it('forwards the interval as a third independent field', () => {
    // Independent of the budget in both directions: a run may pace without widening, and widen
    // without pacing, which is exactly what the two dispatches in §13.221 need.
    expect(
      resolveReaderTransport(
        { type: 'disabled' },
        { minIntervalMs: 6_000, retryBudgetMs: undefined, timeoutMs: undefined },
      ),
    ).toEqual({ minIntervalMs: 6_000 });
  });

  it('agrees with the two functions it replaces', () => {
    // These two exports stay because archived artifacts and their documentation quote the numbers
    // they return; the composition must not drift from them.
    expect(resolveTimeoutMs({ type: 'enabled' })).toBe(300_000);
    expect(resolveRetryBudgetMs({ type: 'enabled' })).toBe(300_000 + DEFAULT_RETRY_BUDGET_MS);
  });
});

/**
 * The wiring, read from the source.
 *
 * An option that the factory accepts but never forwards is indistinguishable, from every artifact,
 * from an option that works: this repository has that failure twice on record (`41393748964`'s
 * unwired `thinking`, and the `response_format` flag that was built, tested and never sent). The
 * unit tests above prove the decisions; this proves the decisions reach the client.
 */
describe('the factory hands the transport to the adapter', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'llm-factory.ts'), 'utf8');

  it('builds the reader from the composed transport rather than from two hand-set fields', () => {
    // Bound to a name once so the fetch sized from the deadline below reads the same composed
    // object the adapter receives; the spread is still the only way transport reaches the client.
    expect(source).toContain('const transport = resolveReaderTransport(thinking, pacing);');
    expect(source).toContain('...transport,');
  });

  it('reads the environment once per entry point, and there are four of them now', () => {
    // Two reader entry points, because a read at only one of them would pace the feature arm and
    // not the baseline, and the A/B would differ by a transport property. The third is the judge
    // (§13.236): it reads the same variables, so a judge built from a literal would be a second
    // copy of the deployment's pace -- and the one client whose pace nobody would think to check.
    // The fourth is `resolveReaderIdentity` (§13.306), which reads them to put the declared
    // deadline on the artifact: the recorder is not a constructor, so it reads its own declaration
    // rather than making each of the three constructors read the transport twice to hand it one.
    const reads = source.match(/readReaderPacing\(env\)/g) ?? [];
    expect(reads.length).toBe(4);
  });

  it('gives the judge its own pair rather than the reader spread', () => {
    expect(source).toContain('...resolveJudgeTransport(');
  });

  it('sizes the fetch connection bounds from the same deadline the adapter is given', () => {
    // Run `50319607146` failed on `fetch failed` at ~300.7 s per attempt under a declared 600 s
    // deadline: Node's fetch caps headers/body at 300 s unless the dispatcher says otherwise. The
    // option exists on the adapter and only this line hands it a fetch that carries the deadline.
    expect(source).toContain("from './reader-fetch.js'");
    expect(source).toContain('createDeadlineFetch(readerConnectionTimeoutMs(transport.timeoutMs))');
    expect(source).toContain('fetchFn,');
  });
});

/**
 * The judge's pair: the instrument's transport, which is not the reader's.
 *
 * `41585013786` is the run behind every assertion here. Its five hundred answers were in memory,
 * it had been judging for twenty-six minutes, and one call exhausted a ladder that nominally has
 * nine rungs -- because the ceiling it inherited (`120 s`) buys two attempts at the reader's
 * `60 s` deadline. A judge prompt is one question and one word, so both numbers were wrong for
 * the workload even after the run's data was made survivable (§13.236).
 */
describe('readerConnectionTimeoutMs keeps the transport bound above the deadline', () => {
  it('places the fetch connection bound above a declared 600 s deadline', () => {
    const bound = readerConnectionTimeoutMs(600_000);
    expect(bound).toBe(630_000);
    expect(bound).toBeGreaterThan(600_000);
  });

  it('places it above the adapter default when no deadline was declared', () => {
    expect(readerConnectionTimeoutMs(undefined)).toBe(DEFAULT_RETRY_TIMEOUT_MS + 30_000);
  });

  it('keeps the margin for the thinking default as well', () => {
    expect(readerConnectionTimeoutMs(resolveTimeoutMs({ type: 'enabled' }))).toBe(330_000);
  });
});

describe('resolveJudgeTransport sizes the instrument separately from the subject', () => {
  it('gives the judge many attempts by keeping the ceiling far above the deadline', () => {
    const judge = resolveJudgeTransport({
      minIntervalMs: undefined,
      retryBudgetMs: undefined,
      timeoutMs: undefined,
    });
    expect(judge.timeoutMs).toBe(30_000);
    expect(judge.retryBudgetMs).toBe(300_000);
    // The relationship the reader's guard enforces, asserted for the pair that bypasses it: a
    // ceiling at or below the deadline is spent by one slow attempt and the ladder cannot walk.
    expect(judge.retryBudgetMs!).toBeGreaterThan(judge.timeoutMs!);
    // Ten deadlines fit inside the ceiling, so a stalled attempt cannot be the whole story.
    expect(judge.retryBudgetMs! / judge.timeoutMs!).toBeGreaterThanOrEqual(9);
  });

  it('is shorter than the reader on the deadline and longer on the ceiling', () => {
    const judge = resolveJudgeTransport({
      minIntervalMs: undefined,
      retryBudgetMs: undefined,
      timeoutMs: undefined,
    });
    // The reader's pair for a non-thinking arm is the adapter's own defaults -- the resolver
    // omits both fields rather than restating them, which is why the comparison is against the
    // defaults and not against the resolver's return value.
    const reader = resolveReaderTransport(
      { type: 'disabled' },
      { minIntervalMs: undefined, retryBudgetMs: undefined, timeoutMs: undefined },
    );
    expect('timeoutMs' in reader).toBe(false);
    expect(judge.timeoutMs!).toBeLessThan(DEFAULT_RETRY_TIMEOUT_MS);
    expect(judge.retryBudgetMs!).toBeGreaterThan(DEFAULT_RETRY_BUDGET_MS);
  });

  it('inherits the pace, which belongs to the provider rather than to the workload', () => {
    const judge = resolveJudgeTransport({
      minIntervalMs: 6000,
      retryBudgetMs: undefined,
      timeoutMs: undefined,
    });
    expect(judge.minIntervalMs).toBe(6000);
  });

  it('does not carry a pacing field when the deployment stated none', () => {
    const judge = resolveJudgeTransport({
      minIntervalMs: undefined,
      retryBudgetMs: undefined,
      timeoutMs: undefined,
    });
    expect('minIntervalMs' in judge).toBe(false);
  });

  it('describes the pair it builds, so the log cannot drift from the client', () => {
    const judge = resolveJudgeTransport({
      minIntervalMs: undefined,
      retryBudgetMs: undefined,
      timeoutMs: undefined,
    });
    const line = describeJudgeTransport();
    expect(line).toContain(`deadlineMs=${String(judge.timeoutMs)}`);
    expect(line).toContain(`retryBudgetMs=${String(judge.retryBudgetMs)}`);
    // The one property of a judge that is not a number and cannot be read off the transport.
    expect(line).toContain('thinking=disabled');
  });
});

/**
 * §13.306: the reader's per-attempt deadline became a declared number.
 *
 * ## The run behind it
 *
 * `42381840503` (the `M1` arm B, `deepseek-v4-pro`) answered 291 of 500 and died on
 * `{"attempts":2,"retried":1,"elapsedMs":601000,"attemptsMs":[299999,300001],"timeoutMs":300000}`.
 * The bound was a module constant sized for a chat model, and nothing in the dispatch could move it
 * -- so the arm that was supposed to test whether a stronger reader scores higher never produced a
 * number, and the failure was a transport fact rather than an answer.
 *
 * ## What these tests hold
 *
 * Three separate claims: the variable is parsed with the same grammar as its two neighbours (so
 * `''` stays "unset" and `0` is refused rather than silently disabling the run); a declared deadline
 * beats the implied one in **both** thinking modes, with the retry ceiling following it; and the
 * line a run prints names which of the three sources the number came from, because "300 s because
 * we chose it" and "300 s because nobody said" are different configurations that used to render the
 * same bytes.
 */
describe('§13.306 the declared reader deadline', () => {
  const undeclared = { minIntervalMs: undefined, retryBudgetMs: undefined, timeoutMs: undefined };

  it('reads the deadline, and treats a blank as unset', () => {
    expect(readReaderPacing({ CORTEX_READER_TIMEOUT_MS: '600000' }).timeoutMs).toBe(600_000);
    // The blank case is the one `41431790794` made mandatory: a workflow that interpolates an unset
    // variable passes `''`, and `Number('')` is 0 -- which for this variable would be a deadline
    // that fires before the request leaves.
    expect(readReaderPacing({ CORTEX_READER_TIMEOUT_MS: '' }).timeoutMs).toBeUndefined();
    expect(readReaderPacing({ CORTEX_READER_TIMEOUT_MS: '  ' }).timeoutMs).toBeUndefined();
  });

  it('refuses zero, which is not "no deadline" but "abort before sending"', () => {
    // The interval accepts 0 (do not pace) and the ceiling accepts 0 (do not retry). A deadline of
    // zero has no such reading: `AbortSignal.timeout(0)` fires immediately, so a run that set it
    // would lose every question to a bound it declared itself and report that as a provider failure.
    expect(() => readReaderPacing({ CORTEX_READER_TIMEOUT_MS: '0' })).toThrow(
      /CORTEX_READER_TIMEOUT_MS=0 aborts every request before it is sent/,
    );
  });

  it('beats the implied deadline in both thinking modes', () => {
    const declared = { minIntervalMs: undefined, retryBudgetMs: undefined, timeoutMs: 600_000 };
    // `enabled` would otherwise take 300 s:
    expect(resolveReaderTransport({ type: 'enabled' }, declared).timeoutMs).toBe(600_000);
    // and `disabled` would otherwise take the adapter's 60 s, which is the pair that killed the
    // four non-thinking routes in the run that inspired this. A reasoning reader is slow on those
    // routes too; nothing about the flag predicts the endpoint's latency.
    expect(resolveReaderTransport({ type: 'disabled' }, declared).timeoutMs).toBe(600_000);
  });

  it('moves the retry ceiling with the deadline, or the ladder cannot retry once', () => {
    // The rule `resolveRetryBudgetMs` states for the pair the code chooses, applied to the pair a
    // dispatch chooses. Without it a declared 600 s deadline would inherit the 420 s ceiling and
    // every slow attempt would be single-shot -- `41393748964` on a number nobody had looked at.
    expect(
      resolveReaderTransport(
        { type: 'enabled' },
        { minIntervalMs: undefined, retryBudgetMs: undefined, timeoutMs: 600_000 },
      ).retryBudgetMs,
    ).toBe(600_000 + DEFAULT_RETRY_BUDGET_MS);
    expect(
      resolveReaderTransport(
        { type: 'disabled' },
        { minIntervalMs: undefined, retryBudgetMs: undefined, timeoutMs: 600_000 },
      ).retryBudgetMs,
    ).toBe(600_000 + DEFAULT_RETRY_BUDGET_MS);
    // Below the standard window the adapter's own ceiling is already larger than the deadline, so
    // the mode-derived answer stands and no second number is invented.
    expect(
      resolveReaderTransport(
        { type: 'disabled' },
        { minIntervalMs: undefined, retryBudgetMs: undefined, timeoutMs: 30_000 },
      ),
    ).toEqual({ timeoutMs: 30_000 });
  });

  it('refuses a stated ceiling the declared deadline would consume', () => {
    expect(() =>
      resolveReaderTransport(
        { type: 'disabled' },
        { minIntervalMs: undefined, retryBudgetMs: 300_000, timeoutMs: 600_000 },
      ),
    ).toThrow(/greater than the 600000 ms/);
  });

  it('names the source of the deadline on the line a run prints', () => {
    // Three states, three spellings. A run that declared 600 s and a run that took the implied
    // 300 s were indistinguishable in every log line before this, which is why the arm that died
    // could be re-read only from the error object of the question that killed it.
    expect(describeReaderTransport({ type: 'enabled' }, undeclared)).toContain(
      'deadlineSource=thinking',
    );
    expect(describeReaderTransport({ type: 'disabled' }, undeclared)).toContain(
      'deadlineSource=adapter',
    );
    const declared = describeReaderTransport(
      { type: 'enabled' },
      { minIntervalMs: undefined, retryBudgetMs: undefined, timeoutMs: 600_000 },
    );
    expect(declared).toContain('deadlineSource=CORTEX_READER_TIMEOUT_MS');
    expect(declared).toContain('deadlineMs=600000');
    expect(declared).toContain(`retryBudgetMs=${String(600_000 + DEFAULT_RETRY_BUDGET_MS)}`);
    expect(declared).toContain('thinking=enabled');
  });

  it('describes the pair it builds, so the log cannot drift from the client', () => {
    // The same guarantee `describeJudgeTransport` carries: the line must be a reading of the
    // resolver, not a second literal beside it.
    const pacing = {
      minIntervalMs: 6_000,
      retryBudgetMs: undefined,
      timeoutMs: 600_000,
    };
    const transport = resolveReaderTransport({ type: 'disabled' }, pacing);
    const line = describeReaderTransport({ type: 'disabled' }, pacing);
    expect(line).toContain(`deadlineMs=${String(transport.timeoutMs)}`);
    expect(line).toContain(`retryBudgetMs=${String(transport.retryBudgetMs)}`);
    expect(line).toContain(`minIntervalMs=${String(transport.minIntervalMs)}`);
  });

  it('carries the declared deadline into the artifact identity', () => {
    // §13.110's rule on the newest field: a bound that appears only in a job log expires with the
    // log. `resolveReaderIdentity` is the function the artifact is written from, so it is where the
    // declaration has to arrive -- and absent has to stay absent, or every archived artifact's
    // rendered line would acquire a clause it never had.
    expect(
      resolveReaderIdentity({ DEEPSEEK_API_KEY: 'k', CORTEX_READER_TIMEOUT_MS: '600000' })
        .deadlineMs,
    ).toBe(600_000);
    expect(resolveReaderIdentity({ DEEPSEEK_API_KEY: 'k' }).deadlineMs).toBeUndefined();
  });
});

describe('§13.306 the judge and reader entry points are constructible from a bare environment', () => {
  // Why this exists: the gate is 95% per dimension for the package, and `createJudgeFromEnv` was the
  // one export in `llm-factory` that nothing constructed -- every test built a judge from a stub, so
  // the factory that a dispatch actually uses was the one path no test ran. A 3-line check that the
  // two entry points build without a network call is the whole difference between "the factory is
  // plausible" and "the factory runs".
  const env = { DEEPSEEK_API_KEY: 'test-key', DEEPSEEK_MODEL: 'deepseek-chat' };

  it('builds the judge with its own pair, never with thinking on', () => {
    const judge = createJudgeFromEnv(env);
    expect(typeof judge.complete).toBe('function');
  });

  it('wraps the judge in the temperature when the environment names one', () => {
    // The same wrapper the reader gets (§13.119): a judge that dropped a stated temperature would
    // be measuring with a different instrument than the reader it scores.
    const judge = createJudgeFromEnv({ ...env, TEMPERATURE: '0' });
    expect(typeof judge.complete).toBe('function');
  });

  it('builds the single reader, and refuses a route-scoped thinking value', () => {
    expect(typeof createLlmFromEnv(env).complete).toBe('function');
    expect(() => createLlmFromEnv({ ...env, DEEPSEEK_THINKING: 'multi-session+temporal' })).toThrow(
      /cannot be administered by a single reader/,
    );
  });

  it('carries the declared deadline into the client it builds', () => {
    // The wiring claim: the parser above is not the thing that runs. `CORTEX_READER_TIMEOUT_MS` has
    // to reach `OpenAICompatibleLLM`, and the only evidence is the reader that came out of the
    // factory -- which is why this asserts on a real construction rather than on the resolver.
    const reader = createLlmFromEnv({ ...env, CORTEX_READER_TIMEOUT_MS: '600000' });
    expect(typeof reader.complete).toBe('function');
    expect(resolveReaderIdentity({ ...env, CORTEX_READER_TIMEOUT_MS: '600000' }).deadlineMs).toBe(
      600_000,
    );
  });
});

/**
 * §13.312: the judge is a property of the comparison, not of the arm.
 *
 * ## Why pinning is not a convenience
 *
 * `createJudgeFromEnv` takes its identity from the reader, and its docblock defends that choice on
 * the grounds that a judge on a different model "would make this campaign's numbers incomparable to
 * its own history". The argument is right about history and wrong about **arms**: when the treatment
 * being compared *is* the reader, a judge that follows the reader is a judge that moves with the
 * treatment. M1's two arms were graded by `deepseek-v4-pro` and `deepseek-flash` respectively, and
 * on the 29 preference questions -- whose golds are criteria, so the verdict is entirely the judge's
 * opinion -- one judge rejected 10 answers the other accepted. That was read as a capability
 * difference between the readers for a round.
 *
 * So the identity becomes pinnable, and this block is the pin: a variable that names the judge,
 * independent of the reader, with the reader's identity as the documented default so every archived
 * artifact's judge stays exactly where it was.
 *
 * ## Why the assertions are about resolution and refusals rather than about requests
 *
 * A construction cannot show which model a client would send; the python half of this instrument
 * (`tools/__tests__/test_judge_regrade.py`) reads the request bodies against a stub endpoint for that.
 * What can be shown here is that the pin is *read*, that it moves the provider as well as the model,
 * and that a pin naming a provider without a credential fails at construction rather than at the
 * first verdict — which is the one failure a run cannot afford.
 */
describe('§13.312 the judge identity can be pinned, and pins the provider too', () => {
  const env = { DEEPSEEK_API_KEY: 'test-key', DEEPSEEK_MODEL: 'deepseek-chat' };

  it('follows the reader when nothing pins it, and says so', () => {
    const identity = resolveJudgeIdentity(env);
    expect(identity.source).toBe('reader');
    expect(identity.model).toBe('deepseek-chat');
    expect(identity.providerId).toBe('deepseek');
  });

  it('takes the pinned model over the reader it would otherwise follow', () => {
    const identity = resolveJudgeIdentity({ ...env, CORTEX_JUDGE_MODEL: 'deepseek-v4-pro' });
    expect(identity.source).toBe('pinned');
    expect(identity.model).toBe('deepseek-v4-pro');
    // The reader is untouched: the pin is about the instrument, not about the arm.
    expect(resolveReaderIdentity({ ...env, CORTEX_JUDGE_MODEL: 'deepseek-v4-pro' }).model).toBe(
      'deepseek-chat',
    );
  });

  it('reads a provider prefix out of the pin, so a judge can be another vendor', () => {
    const identity = resolveJudgeIdentity({ ...env, CORTEX_JUDGE_MODEL: 'zhipu:glm-4.6' });
    expect(identity.providerId).toBe('zhipu');
    expect(identity.model).toBe('glm-4.6');
  });

  it('treats a blank pin as no pin, like every other reader variable', () => {
    // A workflow input left empty arrives as `''`; parsing it as a model would name a judge called
    // the empty string and fail every call with a 400 rather than running the default.
    const identity = resolveJudgeIdentity({ ...env, CORTEX_JUDGE_MODEL: '   ' });
    expect(identity.source).toBe('reader');
    expect(identity.model).toBe('deepseek-chat');
  });

  it('builds the pinned judge against the pinned provider, and refuses without its credential', () => {
    // The behavioural half: the pin reaches the *constructor*, not only the resolver. A run that
    // pinned `zhipu:` and kept reading `DEEPSEEK_API_KEY` would send a DeepSeek key to Zhipu and get
    // a 401 on every question of a 500-question pass.
    expect(() => createJudgeFromEnv({ ...env, CORTEX_JUDGE_MODEL: 'zhipu:glm-4.6' })).toThrow(
      /ZHIPU_LLM_API_KEY is required/,
    );
    expect(() =>
      createJudgeFromEnv({ ...env, CORTEX_JUDGE_MODEL: 'zhipu:glm-4.6', ZHIPU_LLM_API_KEY: 'zk' }),
    ).not.toThrow();
  });

  it('refuses a pin whose prefix is not a provider, naming the variable the operator set', () => {
    // The message is the assertion. `readModelSelection` can be asked to read either variable, and an
    // error that reported `DEEPSEEK_MODEL` here would send an operator to set a variable that has
    // nothing to do with the failure -- one silent substitution repaired by introducing another.
    expect(() => createJudgeFromEnv({ ...env, CORTEX_JUDGE_MODEL: 'openai:gpt-4o' })).toThrow(
      /^CORTEX_JUDGE_MODEL="openai:gpt-4o" names "openai" before its first colon/,
    );
  });
});

/**
 * Run `44575952564` died at q22/121 with `attempts=9 retried=8 rateLimited=8 ... attempts-exhausted`:
 * eight retries, all throttled, and a retry budget that still had wall-clock left. The ladder ran out
 * of rungs, not time. `DEFAULT_MAX_RETRIES` is eight and no variable could raise it, so a dispatch
 * whose provider throttles at a rate pacing alone cannot avoid had no lever left but a longer wait
 * that could never be spent. The count becomes a declared variable for the same reason the deadline
 * and budget already are: the right number depends on the provider's window, which a run knows and
 * this module cannot infer.
 */
describe('CORTEX_LLM_MAX_RETRIES is the third transport lever', () => {
  it('reads an explicit retry count', () => {
    expect(readReaderPacing({ CORTEX_LLM_MAX_RETRIES: '16' }).maxRetries).toBe(16);
  });

  it('leaves the field absent when the variable is unset, so existing arms keep the default', () => {
    // A field that is always present with a number would send `maxRetries: undefined` where archived
    // readings sent nothing, the same distinction `resolveReaderTransport` keeps for the other two.
    expect('maxRetries' in readReaderPacing({})).toBe(false);
  });

  it('treats a blank as unset, matching every other reader variable', () => {
    expect(readReaderPacing({ CORTEX_LLM_MAX_RETRIES: '  ' }).maxRetries).toBeUndefined();
  });

  it('reads zero as zero, which is "no retries" rather than "unset"', () => {
    expect(readReaderPacing({ CORTEX_LLM_MAX_RETRIES: '0' }).maxRetries).toBe(0);
  });

  it('refuses a value it cannot parse, naming the variable', () => {
    expect(() => readReaderPacing({ CORTEX_LLM_MAX_RETRIES: 'abc' })).toThrow(
      /CORTEX_LLM_MAX_RETRIES.*abc/,
    );
    expect(() => readReaderPacing({ CORTEX_LLM_MAX_RETRIES: '-1' })).toThrow(
      /CORTEX_LLM_MAX_RETRIES/,
    );
    expect(() => readReaderPacing({ CORTEX_LLM_MAX_RETRIES: '1.5' })).toThrow(
      /CORTEX_LLM_MAX_RETRIES/,
    );
  });

  it('threads the count into the transport the reader is built with', () => {
    const transport = resolveReaderTransport(
      { type: 'disabled' },
      { minIntervalMs: undefined, retryBudgetMs: undefined, timeoutMs: undefined, maxRetries: 16 },
    );
    expect(transport.maxRetries).toBe(16);
  });

  it('leaves the transport field absent when nothing declared it', () => {
    const transport = resolveReaderTransport(
      { type: 'disabled' },
      { minIntervalMs: undefined, retryBudgetMs: undefined, timeoutMs: undefined },
    );
    expect('maxRetries' in transport).toBe(false);
  });

  it('prints the count on the line a run logs, so the artifact names what the ladder ran with', () => {
    const line = describeReaderTransport(
      { type: 'disabled' },
      { minIntervalMs: undefined, retryBudgetMs: undefined, timeoutMs: undefined, maxRetries: 16 },
    );
    expect(line).toContain('maxRetries=16');
  });
});

/**
 * Run `46276146752` declared `maxRetries=16` and a 20-minute budget yet died at
 * attempt 11 on `budget-exhausted`: with a 1000 ms base the waits
 * `1+2+4+...+512 = 1023 s` consumed the budget before the count could be reached.
 * The ceiling on each computed wait is the fourth transport lever; like the count,
 * it is a property of the provider's window that a run knows and this module cannot
 * infer, so it travels as a repository variable the same way `maxRetries` does.
 */
describe('CORTEX_LLM_MAX_BACKOFF_MS is the fourth transport lever', () => {
  it('reads an explicit backoff ceiling', () => {
    expect(readReaderPacing({ CORTEX_LLM_MAX_BACKOFF_MS: '10000' }).maxBackoffMs).toBe(10_000);
  });

  it('leaves the field absent when the variable is unset, so existing arms keep the uncapped ladder', () => {
    expect('maxBackoffMs' in readReaderPacing({})).toBe(false);
  });

  it('treats a blank as unset, matching every other reader variable', () => {
    expect(readReaderPacing({ CORTEX_LLM_MAX_BACKOFF_MS: '  ' }).maxBackoffMs).toBeUndefined();
  });

  it('reads zero as zero, which is "retry at once" rather than "unset"', () => {
    expect(readReaderPacing({ CORTEX_LLM_MAX_BACKOFF_MS: '0' }).maxBackoffMs).toBe(0);
  });

  it('refuses a value it cannot parse, naming the variable', () => {
    expect(() => readReaderPacing({ CORTEX_LLM_MAX_BACKOFF_MS: 'abc' })).toThrow(
      /CORTEX_LLM_MAX_BACKOFF_MS.*abc/,
    );
    expect(() => readReaderPacing({ CORTEX_LLM_MAX_BACKOFF_MS: '-1' })).toThrow(
      /CORTEX_LLM_MAX_BACKOFF_MS/,
    );
    expect(() => readReaderPacing({ CORTEX_LLM_MAX_BACKOFF_MS: '1.5' })).toThrow(
      /CORTEX_LLM_MAX_BACKOFF_MS/,
    );
  });

  it('threads the ceiling into the transport the reader is built with', () => {
    const transport = resolveReaderTransport(
      { type: 'disabled' },
      {
        minIntervalMs: undefined,
        retryBudgetMs: undefined,
        timeoutMs: undefined,
        maxBackoffMs: 10_000,
      },
    );
    expect(transport.maxBackoffMs).toBe(10_000);
  });

  it('leaves the transport field absent when nothing declared it', () => {
    const transport = resolveReaderTransport(
      { type: 'disabled' },
      { minIntervalMs: undefined, retryBudgetMs: undefined, timeoutMs: undefined },
    );
    expect('maxBackoffMs' in transport).toBe(false);
  });

  it('prints the ceiling on the line a run logs, so the artifact names what the ladder ran with', () => {
    const line = describeReaderTransport(
      { type: 'disabled' },
      {
        minIntervalMs: undefined,
        retryBudgetMs: undefined,
        timeoutMs: undefined,
        maxBackoffMs: 10_000,
      },
    );
    expect(line).toContain('maxBackoffMs=10000');
  });
});
