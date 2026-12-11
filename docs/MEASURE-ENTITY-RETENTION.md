# Measuring entity retention

**Status:** instrument shipped (`ExtractionPipeline.census().entityRetention`) and **read once: 35.6%** on
`48728455590` (9,259 of 26,018 names kept, beside 82.67% accuracy against a 94.83% control). No bar is registered
here, and that is deliberate: §4 says why.

## 0. The question

`D1` asks a question about *shape*: is a published atom a verbatim slice of the turn it came from, or a
distillation? It was written for the failure `MEASURE-DISTILLATION.md` priced -- an "atom" that is the first 240
characters of a turn, a window wearing a different name -- and its ceiling is 45%.

The extraction registration read **7.1%** on its own dispatch and **lost 22.5 questions of `IE` accuracy**
doing it (80.00% against a 95.00% control, exact McNemar p = 1.1e-4). A guard passed, hard, on a mechanism
that failed, hard. That is not a bad bar; it is a bar on a different axis:

> An atom that paraphrases is as far from a slice as it is from the turn, and a paraphrase drops the **name**
> without anything in the census noticing.

The exhibit is question `51a45a95`, *"Where did I redeem a $5 coupon on coffee creamer?"*, whose gold answer is
`Target`. The evidence set contained the turn *"Target sends exclusive coupons and promotions to Target's email
subscribers."* The arm answered **"in my email inbox"**. The act survived the rewrite; the store did not. No
count in that artifact could see it: the atom was not a slice, the turn was delivered, and the answer was
wrong.

So this is the complementary quantity, defined **before** the next dispatch rather than after the number it
would have caught.

## 1. The quantity

> Of the named things in a turn that the renderer replaced, how many appear in the atoms that replaced it.

Three counts, in `ExtractionCensus.entityRetention`:

| field | meaning |
| --- | --- |
| `tokens` | distinct name-bearing tokens across the replaced turns, case-folded |
| `retained` | of those, the ones whose token appears in the atoms that replaced their turn |
| `share` | `retained / tokens`, or **`null`** when no replaced turn carried a name |

`null` rather than `1` follows `verbatimShare`'s rule one field over: a pipeline that replaced no name-bearing
sentence has no opinion about retention, and `1` would read as "kept everything". A missing opinion formatted as
a perfect score is the failure mode this repository has now recorded three times.

## 2. The recogniser, and why it is deliberately narrow

A token is a **name** when

- it starts with a capital and is **not the first token of its sentence**, or
- it carries a digit.

Then three exclusions, each chosen so that a false positive is harder than a false negative:

1. **Sentence-initial capitals are grammar.** `Target sends ...` is capitalized by position. The cost is real
   and is stated: a name that appears exactly once, at the start of its only sentence, is invisible. The
   exhibit mentions its name twice, the second time mid-sentence (`... to Target's ...`), so the cost is paid
   where it is cheap.
2. **A closed list of function words is not a name** even mid-sentence -- pronouns, determiners, auxiliaries,
   openers. It is short on purpose. It is not a vocabulary of English; it is the set of tokens that would
   otherwise be counted in almost every turn.
3. **A possessive is its noun.** `Target's` folds to `target`. An atom that keeps the store and drops the
   apostrophe has kept the thing the question asked about.

Numerals are included wherever they appear, because a date, a count and an amount are what `TR`, `IE` and `KU`
questions ask for. A rewrite that turns `1,250` into `about 1,200` has dropped the entity.

## 3. Where it is counted

Per **distinct body**, on the fresh path of `ExtractionPipeline.atomsFor` -- the same place `atoms` and
`verbatim` are incremented, and for the same reason: a memo hit returns text that was already counted, and
counting it again would weight the repetitions rather than the corpus. The atom side is the set of all words
the atoms print, case-folded; membership is all that is asked of it, since atoms are fragments and position
means nothing there.

The projection carries it, recomputed from the pair rather than copied, and the rotation arm **refuses** a
payload where `retained > tokens`: the retained set is a subset by construction, so that pair is a reader or a
pipeline disagreeing with itself, and a share printed from it (141%) is worse than a missing field because
nobody can reproduce it.

`tools/readout-arm-run.py` prints it beside `D1` with the same three states -- a share, `no replaced turn
carried a name`, and `no field in this census` for an artifact older than the reading.

## 4. Why there is no bar here, and what the first reading bought

A bar drawn after seeing the number it would have caught is a circle around a result. This document defines what
is counted and how; **the bar belongs to the next registration**, which will also have to say what mechanism it is
testing.

The first reading, on the registration's own population three commits after the withdrawal
(`48728455590`, 150 `IE` questions × 4):

| | |
| --- | --- |
| names in the replaced turns | **26,018** over 11,912 turns (2.2 per turn) |
| names the atoms kept | **9,259** |
| share | **35.6%** |
| accuracy beside it | 82.67% treatment, 94.83% control, **−12.17 points** |
| `D1` on the same run | 7.0% |

So the answer to the question §3 was built for is **yes**: the retention share tracks the loss. Two thirds of the
names were dropped and twelve points of accuracy went with them, while the shape guard read 7% and passed. The
instrument is calibrated against a failure it did not cause, which is the only kind of calibration that means
anything.

What it also shows is where the next experiment has to aim. `triage-proposer/v4` is an **admission** prompt: it
asks what is worth remembering. A renderer has to ask what is *there*, and 35.6% is what an admission prompt
scores when it is asked to render. That is a mechanism change -- a prompt that answers the other question -- not a
parameter, and it needs its own registration with its own bars. 35.6% is the floor it has to clear before its
accuracy is read, which is the only use a number like this should have before a bar exists.

## 5. What would make this measure wrong

- **A name-bearing turn whose atoms print a pronoun.** `Target sends ...` replaced by `They send ...` reads as
  a drop here and is one: the question asked *who*.
- **A name the recogniser cannot see.** All-caps headlines, CamelCase product names and names that are only
  ever sentence-initial are all invisible. A reading taken from this instrument is a **lower bound on loss**,
  never an upper bound: it can under-report drops and cannot invent them.
- **A rewriting that keeps the token and loses the referent** -- `Target` kept in a sentence that now says the
  coupons come from a different store. This instrument would pass it, and only a reader can see it.

## 6. The second reading, and the sentence in §4 it refutes

`PREREGISTRATION-EXTRACTION-V2.md` dispatched a **coverage** prompt -- *write down what the message says, keep
every name, number, date and amount in the message's own words* -- with retention as its mechanism bar at 0.70,
on the belief §4 stated: that the 35.6% was what an admission prompt scores and that the other question would
move it. Run `48738429745`, same population, same pairing, same reader:

| | admission (`48728455590`) | coverage (`48738429745`) |
| --- | --- | --- |
| names in the replaced turns | 26,018 | **31,116** |
| names the atoms kept | 9,259 | **11,084** |
| share | 0.3558 | **0.3562** |
| atoms per turn | 0.79 | **0.99** |
| `D1` verbatim share | 7.0% | **18.0%** |
| accuracy against control | −12.17 points | **−13.83 points** |

The prompt changed the atoms a quarter and the names by **0.05 points**. Both readings are far below the 0.70
bar, and the registration's decision rule fired on the first one: the extraction line is closed at the renderer.

So the instrument answered its own question in the negative, which is worth more than the yes it was built to
find: **retention is not the axis of the loss.** It is a valid measurement of one thing a rewrite can destroy,
and it is not a predictor of what destroys accuracy here. §5's third bullet is the mechanism -- *a rewriting that
keeps the token and loses the referent* -- and the exhibit is the one this document opened with: `51a45a95` was
delivered an atom containing `Target`, mid-sentence, and the arm answered "in my email inbox" anyway, because
turn 13 (the user's own words) and turn 14 (the assistant's correction) are two **utterances** and a bag of
statements does not say which is which.

What follows for this instrument:

1. **It keeps its reading and loses its bar.** `D1` and this share are printed beside each other on every
   extraction artifact, and neither is a guard on accuracy. A guard would have to measure what a turn does that a
   statement cannot -- speaker, correction, enumeration -- and that is not a token count.
2. **A third prompt is not the next experiment.** Retention did not move under an instruction that names it
   explicitly; the ceiling is the call shape (one call per 400-character turn asking a non-reasoning model to
   enumerate), and 0.99 atoms per turn is that ceiling measured twice.
3. **The number in §4 stands and its interpretation does not.** `35.6%` was read before any bar existed, which is
   why it could be used as a floor; the sentence that treated it as the axis was written before the second
   reading and is corrected here rather than overwritten.
