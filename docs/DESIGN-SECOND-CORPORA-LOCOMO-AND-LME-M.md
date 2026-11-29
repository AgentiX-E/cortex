# Second corpora: LoCoMo and LongMemEval-M behind one dataset seam

## The problem this solves

Two items had sat in the queue for many rounds as prose-only rows: "LoCoMo 300
questions" and "431-question wider population". Both were blocked by the same
fact: the benchmark runner loaded exactly one file shape -- `longmemeval_*.json`
-- at one place, and every downstream stage consumed `LongMemEvalInstance[]`.
There was no seam to hand it a second corpus, and the main workflow already sat
at 24 of GitHub's 25 `workflow_dispatch` inputs.

## The design decision: adapt at the boundary, not through the runner

`sampleToInstances` converts a LoCoMo dialogue sample into
`LongMemEvalInstance[]`: session bodies become the haystack, `speaker_a` becomes
the user role, evidence `dia_id`s resolve to answer-session numbers, and every
question of a dialogue carries the same `corpus` id so `runBenchmark` claims the
shared history atomically. Categories 1/2/4 map to MR/TR/IE through the single
capability table; 3 and 5 are refused rather than defaulted to IE, because a
guess would publish a score over a population nobody registered.

Everything after conversion is the **measured** LongMemEval path: `loadLongMemEval`,
the eleven runner entry points, the judge, the report. The difference between
corpora lives in one adapter, not in a fork of the harness.

`selectDatasetInstances(kind, parsed)` owns the file-read boundary as a pure
function, unit-tested without a corpus, an LLM, or a key. `CORTEX_DATASET=locomo`
selects the converter; unset is the byte-identical archived path; an unknown
value is refused so a typo cannot silently benchmark the wrong corpus. Both
bench entry points call this one function.

`LongMemEvalInstance` gained an optional `corpus` field, which `loadLongMemEval`
forwards to `Question.corpus`. Absent for every archived LongMemEval run, so no
existing artifact changes.

## Two independent workflows

- `benchmark-locomo.yml` downloads the digest-pinned `locomo10.json` (the same
  SHA the data-prep census asserts) and runs cat4 (single-hop, 841 questions)
  with a 300-question first pass through the flat/IE route.
- `benchmark-longmemeval-m.yml` downloads `longmemeval_m_cleaned.json` and runs
  the MR population with ~10x longer haystacks. This prices long-context
  retrieval reach.

Both are `workflow_dispatch`-only, never triggered by a commit, and pair with a
dispatch script whose input keys are checked against the workflow by
`test_dispatch_inputs.py`.

## What LongMemEval-M is not

It is the same 500 questions and the same 121 multi-session questions as S, only
with ~500-session haystacks. It therefore **cannot** stand in for the 431-question
wider population: that number was derived as the sample size needed to resolve a
4.96-point under-count ceiling, and M does not add multi-session questions. The
431 held-out population remains a dataset decision and is recorded as a blocker
in `cortex-docs`; this design does not relabel M to fake it.

## Invariants preserved

- `toCapability`, `sampleInstances`, the judge and the cost paths are unchanged
  for every archived artifact.
- A malformed LoCoMo turn (missing `dia_id`/`text`) is skipped without shifting
  session indices; an unresolvable gold evidence id is skipped from the gold set
  and reported transparently, never silently counted as complete evidence.
- The category mapping refuses rather than guesses, so no silent population
  substitution is possible.
- Public surface additions that are consumed outside the runner are recorded in
  the export-census debt ledger with their rationale, not hidden by a default.

## Four defects the first dispatches found (and their fixes)

Static checks and green unit tests did not catch four defects that only a real
dispatch exposed. Each is recorded because the pattern matters more than the fix.

1. **Digest path** (run `46219796473`): the LoCoMo corpus was downloaded to
   `data/locomo10.json` and its digest was correct, but `sha256sum --check` was
   given the bare basename. It reported "No such file or directory" and failed a
   correctly downloaded corpus. Fixed by naming `data/locomo10.json` in the check.
2. **Silent arm skip** (runs `46219796473`/`46219803794`): `bench/run-ablation.ts`
   returns before parsing the dataset unless `CORTEX_MEMORY` is the literal `'1'`,
   and the job stayed green with no report. Neither new workflow set the toggle,
   because the arm workflow passes it as a dispatch input that the copy-paste did
   not carry over. Fixed by setting `CORTEX_MEMORY: '1'` in both, and by a new
   `repo-gates` test that fails any workflow which runs `cortex-memory bench`
   without naming `CORTEX_MEMORY`. Mutation-checked: removing the line fails the test.
3. **Filter applied after conversion** (run `46220957371`): `categories=4` was
   dispatched, but the converter ran `categoryToCapability` over every qa before
   the emitted rows were filtered, so an unselected cat3 question aborted the run
   before any question started. Fixed by filtering qa inside `sampleToInstances`
   before conversion; a red test reproduces the exact dispatch and a mutation
   (filtering rows after conversion again) fails it.
4. **Unresolvable gold evidence** (run `46222120944`): the published corpus has
   9 unresolvable evidence ids out of 2,815 (e.g. `"D"`, `"D8:6; D9:17"`,
   `"D:11:26"`, session indices past the dialogue's range). Refusing the batch
   aborted before any question was answered. Fixed by keeping the question,
   dropping only the gold session it cannot name, and reporting every dropped id
   through `onUnresolved` to the dispatch log; the same run is reproduced as a
   red test and a mutation (throwing again) fails it. Verified on the real corpus:
   `RESULT rows= 300 corpora= 4` with `1 unresolvable evidence id ... skipped`.

## LongMemEval-M is a measured hard blocker

Run `46219803794`, once the arm was enabled, failed at dataset read: the
downloaded `longmemeval_m_cleaned.json` is 2,737,100,077 bytes, above Node's
2 GiB single-buffer ceiling for `readFileSync`, and a full `JSON.parse` of 2.7 GB
would still exceed a runner's memory. Beyond I/O, ingesting ~500 sessions at
~1.5M tokens per question × 121 questions is an unbounded embedding bill on a
provider already known to rate-limit. This is an empirical infrastructure and
cost blocker, not an unimplemented feature; it is recorded as such rather than
hidden behind a smaller-file proxy that would mislabel S as M.

## Invariants preserved after the fixes

- The category filter now runs before any capability refusal, so selecting a
  subset can never be aborted by an unselected member.
- The arm toggle is statically enforced: a green bench job always ran the arm.
- The corpus digest is asserted against the path actually downloaded.
- Unresolvable gold evidence ids are reported in the run log rather than
  silently dropped or aborting the batch, so the denominator stays honest.

## LoCoMo first readout and the dataset-identity defect it exposed

Run `46225363204` (master `ff179f82`) completed `success` with a `locomo-report`
artifact. On 300 LoCoMo single-hop (category 4 → IE) questions over 4 runs:

| Field | Value |
|---|---|
| `cortex-memory` accuracy | 40.33% first run; 41.33% mean over 4 runs (min 40.33 / max 41.67) |
| `reference-pipeline` baseline | 3.33% (10/300) |
| Δ (feature − baseline) | +38.00 points, McNemar p = 7.704e-34, significant |
| Feature abstention rate | 48.00%; abstention-correct rate 0.00% |
| Feature prompt tokens / correct answer | 31,516 (13,027/question ÷ 41.33%) |
| Prefix-cache share | 96.02% (15,619,182 / 16,267,385 prompt tokens) |
| Transport retries / 429s | 0 / 0 across 3,669 calls |

The 41% figure is **LoCoMo single-hop, a different instrument from LongMemEval's
93.40%**; the two are not comparable and the LoCoMo number is reported on its own
axis only. It is not a claimed SOTA point.

The run also exposed a fifth defect: the report header printed
`dataset: longmemeval` beside a LoCoMo sha256 and 300 IE questions. `loadLongMemEval`
hardcoded `name: 'longmemeval'` for every adapted corpus, so an unwary reader would
have read the 41% as a LongMemEval score — a silent identity substitution of the
same class as §234. Fixed by threading an explicit corpus name: `loadLongMemEval(instances, name?)`
(defaults to `longmemeval` so archived artifacts are byte-identical), a
`datasetName(kind)` pure function as the single source of truth, a `datasetName`
runner option, and both bench entry points passing the selector's name. Red test →
implementation → reverse mutation (hardcode restored) confirmed the test fails.
This run's published artifact predates the fix and is retained as-is with the
caveat recorded in `cortex-docs/evidence/locomo/readout-46225363204.json`; the fix
applies to subsequent dispatches.

## The 431-question population is public, not an external dependency

The "431 held-out population" was mischaracterised in an earlier round as a corpus
the user had to supply. It is neither a corpus nor an external dependency: it is a
**sample size**. LongMemEval-S carries only 121 `MR` questions; its paired McNemar
floor at zero losses is 6 correct conversions = 4.96 points, while the unpaired
two-proportion floor at n=121 is 9.37 points. Certifying a 4.96-point mechanism
under the unpaired lens needs `121 × (9.37/4.96)² ≈ 432` questions — that is 431.
`tools/queue-floor.mjs` further records that the unpaired floor is the wrong
instrument for a paired dispatch (where 6 conversions already certify 4.96), so
431 is a size, not a dataset to be requested from anyone.

The public LoCoMo corpus supplies exactly this kind of question: category 1
(multi-hop) maps to `MR` and has **282 questions**; category 2 (temporal) maps to
`TR` and has **321**. Combining LoCoMo cat1 (282) with LongMemEval's 121 gives 403
MR questions, and adding cat2 exceeds 431. All of it was downloaded through the
same pinned public URL the Runner uses (SHA-256 `79fa87e9…`, digest-matched). The
population is acquired by dispatching, not by asking a human.

## LoCoMo gold evidence was empty until the session-id seam was wired

Preparing the cat1 dispatch exposed a sixth defect, more serious than the fifth:
`sampleToInstances` emitted `answer_session_ids` but never `haystack_session_ids`.
`goldTurnsOf` in the shared loader intersects those two id arrays, so with one
absent it returned `[]` for **every** LoCoMo question. Verified on the real corpus
before the fix: 0 of 841 cat4 rows, 0 of 321 cat2, 0 of 282 cat1 had gold turns.
The cat4 run `46225363204` therefore graded a corpus with no gold annotation at
all — its A/B contrast (feature vs baseline on identical input) is still a real
measurement, but it is **not** a reading of LoCoMo single-hop accuracy against
evidence, and the report's `evidence rendering reached: none` said so.

Fixed by emitting `haystack_session_ids` from the same sorted `bodies` as
`haystack_sessions`, so the two stay index-aligned by construction. After the fix,
real-corpus gold coverage is cat4 841/841 (100%), cat2 320/321 (99.7%), cat1
281/282 (99.6%); the single remaining gap is the question whose every evidence id
is unresolvable, already reported transparently by the earlier skip-and-report
fix. Red test → implementation → reverse mutation (field removed) confirmed the
test fails. The cat1 run `46234631581` was dispatched on the pre-fix master, so it
was cancelled as a no-gold control.

## First real LoCoMo MR reading (gold wired)

Run `46235836667` (master `290c64ee`, the gold fix) completed `success` with a
`locomo-report` artifact. On all 282 LoCoMo category-1 (multi-hop → MR) questions
over 4 runs, with gold evidence actually resolved:

| Field | Value |
|---|---|
| `cortex-memory` accuracy | 36.17% first run; 35.02% mean over 4 runs (min 32.98 / max 36.17) |
| `reference-pipeline` baseline | 0.00% (0/282) |
| Δ / paired McNemar | +35.02 points, p = 3.944e-31, significant |
| Abstention rate | 22.70% first run |
| Prompt tokens / correct answer | 37,806 (13,239/question ÷ 35.02%) |
| Prefix cache share | 97.10% (14,724,548 / 15,161,515) |
| Retries / 429s | 0 / 0 |

Gold wiring is proven in the artifact, not assumed: 282/282 questions carry
`evidenceTurns`, 282/282 carry `goldOverlap`, 9,504 of 17,235 gold turns were
carried into the prompt (55% — the multi-hop retrieval gap), and 102 questions
were `grounded=true`, matching the 102 feature-correct answers. The report header
reads `dataset: locomo` (the identity fix), not `longmemeval`.

This is a **different instrument** from LongMemEval and its 93.40%; it is not an
SOTA claim on the main board. LoCoMo does have an authoritative leaderboard
(OmniMemEval: MemOS 88.83 / Cognee 83.48 / Hindsight 81.99 / Mem0 77.68, all with
GPT-4.1-mini reader + GPT-4o-mini judge), and a third-party harness (korely
0.1.36, 86.9% on categories 1–4) uses the **same** `locomo10.json` digest. Our
35.02% is measured with a DeepSeek reader and cortex-judge, so it is not yet a
like-for-like rank; the comparability gate (note 14/18) needs a Runner run of a
competitor harness with our pinned LLM before it can be placed on that board.
Evidence: `cortex-docs/evidence/locomo/readout-46235836667-mr.json` and
`corpus-population-46235836667.json`.

## Note-18 competitor race: letta could not install on the default Python

The first note-18 race dispatched `competitor-retrieval.yml` with `sut=letta`
(run `46240967914`, 100 questions, `read_arms=cortex-session,letta`, DeepSeek
reader). It failed in 34 seconds, before any read arm: the workflow has no
`actions/setup-python` step, so `pip install "letta @ git+.../letta@0.16.8"`
resolved against the runner's default Python 3.10.12 and refused with
`requires a different Python: 3.10.12 not in '<3.14,>=3.11'`. Every later step
was skipped and the artifact was 555 bytes of "the reading stage wrote no json"
— a no-result that looks like a measurement only if nobody reads the install
step. Fixed by pinning `actions/setup-python@v5` to `3.11` in that workflow
(matching `verify.yml` and `benchmark-cortex-memory.yml`), with a repo-gates test
that fails any workflow installing the letta tag without setup-python ≥ 3.11.
Red test → fix → reverse mutation (line removed) confirmed the test fails. The
race must be re-dispatched on the fixed workflow; no competitor number exists
yet from this attempt.

### Note-18 race, attempt 2: asyncpg and the `server,sqlite` extras

Re-dispatched on the Python-3.11 fix (run `46242301244`); it again failed before
any read arm, this time at `import letta.server.rest_api.app` with
`ModuleNotFoundError: asyncpg`. Reading tag 0.16.8's `pyproject.toml` explains
both failures without guessing:

- `asyncpg` is imported at module top level in `orm/sqlalchemy_base.py` but is
  declared only in the optional `postgres` extra, so the wheel never installs it.
- `letta server` boots through `letta/server/rest_api/app.py`, which imports
  `uvicorn` and `fastapi` at module top level — both live in the optional
  `server` extra — and `config.py` defaults every store (`archival`, `recall`,
  `metadata`, agent state) to `sqlite`, whose `aiosqlite`/`sqlite-vec` drivers
  live in the optional `sqlite` extra. The bare wheel therefore cannot start a
  server even after the asyncpg import is satisfied; it would die before
  `/v1/health` answers, producing another green-looking no-result.

The install now pins `letta[server,sqlite] @ git+.../letta@0.16.8` plus an
explicit `asyncpg`, and the import check was extended to assert `uvicorn`,
`fastapi` and `aiosqlite` are present, so a green install step means a startable
server. The repo-gates test requires both the extras and asyncpg in any workflow
installing that tag; red (workflow without extras) → fix → reverse mutation
(extras removed, test fails) → restored. The race must be re-dispatched once
more on the fully fixed workflow; no competitor number exists from either
failed attempt.

### Note-18 race, attempt 3: unpinned transitive pydantic breaks mcp's import

Re-dispatched on the `server,sqlite` + asyncpg fix (run `46246148310`); the
install step failed again, now with
`ImportError: cannot import name 'eval_type_backport' from
pydantic._internal._typing_extra` on the import chain through
`mcp.server.fastmcp.utilities.func_metadata`. Tag 0.16.8 declares
`pydantic>=2.10.6` and `mcp[cli]>=1.9.4` with no upper bound, so on today's
index pip resolves mcp 1.12.4 against pydantic 2.14.4, and mcp 1.12.4 still
imports a pydantic internal that 2.14 removed. This is dependency rot in a
2025 archived tag, not a defect in our code or the driver.

The fix was established by measurement, not by guessing a version: the exact
install (`letta[server,sqlite] @ .../0.16.8` + `asyncpg`) was reproduced in a
local venv and the import chain tested at pydantic 2.10.6, 2.11.0, 2.12.0,
2.13.0 and 2.14.4. Green through 2.13.5, red at 2.14.4 — so the install now
adds `"pydantic<2.14"` to the same resolution, and the import check asserts the
server app and its sqlite/server dependencies import. The repo-gates test
requires the pin alongside the extras and asyncpg; red → fix → reverse
mutation (pin removed, test fails) → restored. The race must be re-dispatched
a fourth time; no competitor number exists from the three failed attempts.

### Note-18 race, attempt 4: the server's metadata store is Postgres, not sqlite

Re-dispatched on the pydantic pin (run `46249583961`): the install and both
import checks passed for the first time, and the failure advanced to the
"Start the archived Letta server" step. The lifespan died in
`create_default_organization_async` with
`OSError: Connect call failed ('::1', 5432), ('127.0.0.1', 5432)`.

Reading the installed source explains it. `letta/server/db.py` builds its
async engine at module import from `settings.letta_pg_uri`, which defaults to
`postgresql+asyncpg://letta:letta@localhost:5432/letta`; it ignores
`database_engine`. The sqlite settings in `config.py` cover only the archival
and recall vector stores — the metadata store (organizations, users, tools)
is hard-wired to Postgres. Verified locally: `settings.letta_pg_uri` resolves
to that exact URI and `get_database_uri_for_context(..., "async")` keeps the
host, port and credentials. No `LETTA_PG_*` variable was set in the job, so the
server had nothing to connect to.

The workflow now declares a `postgres:16` service container with the matching
`letta`/`letta`/`letta` credentials and a `pg_isready` health check, so the
server's default engine has a real target without changing what the SUT
measures. The repo-gates test requires any workflow installing the letta tag
to declare that service with those credentials; red → fix → reverse mutation
(credential changed, test fails) → restored. The race must be re-dispatched a
fifth time; no competitor number exists from the four failed attempts.

### Note-18 race, attempt 5: the Postgres schema was never migrated

Re-dispatched with the Postgres service (run `46251153670`): the service came up
and the server connected, but died in its lifespan with
`relation "organizations" does not exist`. The container gives letta a database;
it does not create the tables. The wheel ships no alembic tree, and the passage
table needs the `vector` type.

Rather than dispatch again to discover the next blocker, the full deployment
chain was reproduced locally against a `pgvector/pgvector:pg16` container and
the pinned install. Three further facts were established by running it, not by
guessing: the alembic scripts live in the source tag (not the wheel) and import
`pgvector.sqlalchemy` + `pg8000` from the `postgres` extra; the `vector` type
must be created with `CREATE EXTENSION` in the letta database even on the
pgvector image; and `alembic/env.py` targets Postgres only when `LETTA_PG_URI`
is set — the same variable `db.py` uses for the server engine, so both must be
set to one URI. With those in place `alembic upgrade head` completed and the
server entered its lifespan (only NLTK data download remains, which the runner
can reach but this sandbox cannot).

The workflow now uses the pgvector image, adds a migration step (clone the
pinned tag, install `pgvector`+`pg8000`, create the extension, `alembic upgrade
head` with `LETTA_PG_URI`), and sets the same URI on the server step. The
repo-gates test requires the pgvector image, the migration and two URI
declarations; red → fix → reverse mutation (migration removed, test fails) →
restored. The race must be re-dispatched a sixth time; no competitor number
exists from the five failed attempts.

### Note-18 race, attempt 6: everything letta needs worked; the proxy condition missed it

Re-dispatched on the fully migrated deployment (run `46255243644`): install,
alembic migration, server start, corpus download and the retrieval-only
comparison against the SUT all succeeded for the first time. The failure moved
past letta entirely, to the "Read and grade (2.8k budget)" step:
`SutFailure: the metering proxy at http://127.0.0.1:8399/stats could not be read
before letta started`. The reading harness reads a per-SUT counter baseline
before starting each competitor arm; the "Start the metering proxy" step's
condition listed mem0, memcog, mastra and `product`, but not letta, so with
`sut=letta` and no product arm the proxy never started. This is a dispatch-
condition omission in our workflow, not a competitor defect. The install,
migration and server-start steps all passing is the evidence the SUT is
startable; the artifact confirms letta produced no reading row this run
(`competitor-sut-letta.txt: skipped`, `competitor-read.txt: empty`), so no
number is claimed from this attempt.

The proxy condition now includes letta, with a comment recording why the
baseline read is deliberate rather than skippable. The repo-gates test requires
the proxy step to cover letta whenever the letta tag is installed; red → fix →
reverse mutation (condition removed, test fails) → restored. The race must be
re-dispatched a seventh time; no competitor number exists from six attempts,
but every infrastructure step up to the reading stage now passes.
