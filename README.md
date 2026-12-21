# patchcrew

A multi-agent crew that fixes bugs in small TypeScript repos: a **planner** splits the fix, **coders** work in parallel on files they own, a **tester** writes a regression test, and a **reviewer** approves or sends the patch back. A plain-code orchestrator coordinates them through Postgres, and every run is compared with a **single agent** given the same tools, model and budget.

The point is not the bug fixing. It is the parts multi-agent systems usually skip: shared state that two agents cannot corrupt, conflicts that are caught rather than merged silently, and runs that recover when a worker dies or a model call fails. Each of these is a guarantee with a test that fails if it breaks.

> **Status: day 5 of 5.** The crew runs end to end, recovers from killed workers, model outages and file conflicts, and is traced with OpenTelemetry across worker processes. The benchmark has 19 tasks, and one command compares the crew with a single agent. **Live result:** on Claude Haiku 5.5 the crew never beats the single agent; it costs 4 to 5 times as much for the same or a lower pass rate (see [Results](#results)).

## Guarantees

| Guarantee | Proven by | Status |
| --- | --- | --- |
| Model-written code runs with no inherited environment (API keys stay out), no child processes, file access only inside its copy, and a hard timeout | `test/runner.test.ts` | Done |
| Model-written code cannot reach the network: an empty network namespace where the OS allows it, a JS guard everywhere | `test/runner.test.ts` (both modes) | Done |
| Every benchmark task is valid: hidden tests fail on the buggy repo and pass with the reference fix | `test/tasks.test.ts` | Done |
| An agent cannot pass by editing tests: grading applies only `src/` changes, restores the visible tests and adds the hidden ones | `test/tasks.test.ts` | Done |
| A run never spends past its budget: the loop checks turns and USD before every model call, and the benchmark has a total cap | `test/loop.test.ts`, `test/bench.test.ts` | Done |
| Migrations apply exactly once, even with concurrent runners, and an edited migration is refused | `test/migrate.test.ts` | Done |
| Orchestration: two workers never hold the same step, each next step is created exactly once (even when parallel coders finish together), and a run always ends approved, rejected, out of budget or failed | `test/crew.test.ts` | Done |
| Shared state: a write based on a stale version is refused and rolls back the whole step, so two agents cannot overwrite each other | `test/crew.test.ts` | Done |
| Leases are fenced: a worker whose lease expired cannot commit, heartbeat or fail the step another worker now holds | `test/crew.test.ts` | Done |
| A step that fails is retried up to its attempt limit, then fails the run; its spend still counts | `test/crew.test.ts` | Done |
| The crew stops inside its budget: no new step starts once the run has spent its USD budget, each step gets only what is left, and a step stops at the model call that crosses it | `test/crew.test.ts`, `test/recovery.test.ts` | Done |
| Each role can only do its job: coders write only the files the plan gave them, the tester only test files, and the planner and reviewer write nothing | `test/roles.test.ts` | Done |
| The event log is append-only: Postgres refuses updates and deletes | `test/crew.test.ts` | Done |
| Conflict resolution: a coder that needs a file nobody owns asks for it; the round goes back to the planner, which gives the file an owner (a new plan version) and keeps the work done so far | `test/recovery.test.ts`, CI `scripted-replan` gate | Done |
| Failure recovery: a worker **process** killed mid-step (SIGKILL) is resumed by another after its lease expires; every step commits once and the fix is written once | `test/recovery.test.ts` (chaos test) | Done |
| Spend is recorded per model call, keyed by (step, attempt, turn): a killed worker's spend still counts against the budget, and a repeated write adds nothing | `test/recovery.test.ts` | Done |
| A completion repeated after a lost acknowledgement is recognised and applied once | `test/recovery.test.ts` | Done |
| A step whose lease was taken over stops at its next model call instead of paying for work it cannot commit | `test/recovery.test.ts` | Done |
| Model errors: outages (no response, 408, 409, 429, 5xx) retry with exponential backoff and jitter; a refused key or exhausted retries move to a fallback model for the rest of the step; request bugs (400) never retry; every retry and fallback is in the event log | `test/resilient.test.ts`, `test/recovery.test.ts` | Done |
| One trace per run: every step joins the run's trace, including a step claimed by a worker with no active span (as in another process), because the run stores its W3C `traceparent` in Postgres | `test/tracing.test.ts` | Done |
| Spans carry no prompts, issue text or file contents: only ids, roles, model names, token counts, cost and outcomes | `test/tracing.test.ts` | Done |

## How it works

```
task (bug report + repo)
        │
        ▼
 ┌─────────────┐   leases, versioned writes, event log   ┌──────────────┐
 │ orchestrator│ ◄──────────────────────────────────────► │   Postgres   │
 └─────────────┘                                          └──────────────┘
   │      │      │        │
 planner coders tester reviewer   ← each one an agent loop with its own tools
   (plan → coders in parallel → tester → reviewer → approved, or back to the coders)
   │      │      │        │
   └──────┴──────┴────────┘
        sandbox (copy of the repo, tests in a locked-down Node process)
        │
        ▼
 grader: patch + hidden tests → solved / not solved
```

- **Models:** one interface (`src/models/types.ts`) with adapters for Claude (official Anthropic SDK), Ollama (local, free) and a scripted model that CI uses so every check is deterministic and costs nothing.
- **Agent loop:** `src/agents/loop.ts` sends the model's tool calls to the tools, returns all results in one message, and stops on finish, budget, no progress or a provider error.
- **Orchestrator:** `src/crew/orchestrator.ts` is plain code. Workers claim steps from Postgres (`src/crew/store.ts`) with `FOR UPDATE SKIP LOCKED` and a lease they renew; finishing a step, writing its artifacts and creating the next steps is one transaction. See [ADR 0004](docs/adr/0004-steps-leases-and-versioned-artifacts.md).
- **Roles:** `src/crew/roles.ts` gives each role its own prompt and tools. The planner's plan is checked in code (paths exist, one owner per file) before it is accepted; the orchestrator, not the tester, runs the tests. A coder that needs a file nobody owns calls `request_files`, which sends the round back to the planner.
- **Recovery:** spend is written per model call, completions are idempotent, and `src/models/resilient.ts` retries and falls back. Workers can run as separate processes (`pnpm worker`); kill one and another picks up its step when the lease expires. See [ADR 0005](docs/adr/0005-recovery.md).
- **Tracing:** `src/telemetry/` emits OpenTelemetry spans named after the GenAI semantic conventions: `crew.run`, then `crew.step {role}` for each step, `invoke_agent {role}` for its agent loop, `chat {model}` for each model call (tokens, cost, retry and fallback events) and `execute_tool {name}` for each tool call. Off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set. See [ADR 0007](docs/adr/0007-tracing.md).
- **Sandbox:** `src/sandbox/runner.ts` runs `node --test` with Node's permission model and, on Linux, inside `unshare -rn`. See [ADR 0002](docs/adr/0002-sandbox-isolation.md).
- **Benchmark:** `tasks/` holds 19 small repos with a seeded bug, a bug report, hidden tests and a reference fix. In 11 of them the fix spans two to four files, which is where splitting work between coders could pay off. Tasks 016 to 019 are harder: the report describes symptoms rather than files, the repo has files that need no change, and the fix touches three or four files. `--mode both` runs the single agent and the crew on the same tasks and writes a side-by-side comparison, split by one-file and multi-file fixes. See [ADR 0003](docs/adr/0003-benchmark-design.md) and [ADR 0006](docs/adr/0006-crew-vs-single-comparison.md).

## Run it

Needs Node 24 and pnpm. Postgres is needed for the database tests and for crew mode.

```bash
pnpm install
pnpm check                                    # lint, types, tests (database tests skip without DATABASE_URL)
pnpm bench --provider scripted-oracle         # offline: applies each reference fix through the tools
pnpm bench --mode crew --provider scripted-oracle      # same, through the crew (needs DATABASE_URL)
pnpm bench --mode both --provider scripted-oracle      # both, plus the comparison report
pnpm bench --provider anthropic --max-total-usd 0.5   # live, needs ANTHROPIC_API_KEY
pnpm bench --mode crew --provider anthropic --max-total-usd 0.5 \
  --fallback-provider ollama --fallback-model qwen3:14b   # optional fallback when Claude fails
pnpm worker --provider anthropic                      # an extra worker process (needs DATABASE_URL)
pnpm bench --mode both --provider ollama --model qwen3:14b   # local, free
pnpm bench:live                                       # the live comparison: Claude Haiku 5.5, 3 runs a task, USD 3 cap
pnpm bench:live:hard                                  # the same on the four harder tasks only, USD 1 cap
```

To see traces, start a local Jaeger and point the exporter at it:

```bash
docker run --rm -p 16686:16686 -p 4318:4318 jaegertracing/jaeger:latest
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 pnpm bench --mode crew --provider scripted-oracle --tasks 015
# open http://localhost:16686 and search for service patchcrew-bench
```

Reports go to `results/` as JSON and Markdown. For the database:

```bash
# local throwaway database, no password; bind it to localhost only
docker run -d -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=patchcrew -p 127.0.0.1:5432:5432 postgres:17
cp .env.example .env   # then pnpm db:migrate
```

## Results

Offline (scripted models, every CI run): the oracle solves 19/19 as a single agent and as a crew, the under-planning crew solves 19/19 through re-plans, and the idle agents solve 0/19.

Live (`pnpm bench:live`, Claude Haiku 5.5, 15 tasks x 3 runs per mode, 2026-12-21):

| Mode | Solved | USD | USD per solved | Median turns | Median seconds | Tokens in / out |
| --- | --- | --- | --- | --- | --- | --- |
| single agent | 44/45 (98%) | 0.043 | 0.0010 | 4 | 9.5 | 349K / 57K |
| crew | 44/45 (98%) | 0.190 | 0.0043 | 11 | 30.5 | 1.32M / 219K |

- **The crew loses on this benchmark.** Same pass rate, about 4.4x the cost per solved task and 3x the time. On fixes that touch several files it also ties: 20/21 each.
- **The only miss in each mode is `015-cart-total`**, the three-file fix: the single agent once, the crew once (rejected by the reviewer after 3 rounds).
- **Haiku 5.5 is near the ceiling here**, so these tasks cannot show where a crew helps. Harder tasks, a weaker model or tighter budgets are the next test. With 3 runs a task, one miss either way is noise.
- Tokens in counts cache reads and writes; most input is cached.

Live, harder tasks only (`pnpm bench:live:hard`, Claude Haiku 5.5, tasks 016 to 019 x 3 runs per mode, 2026-12-21):

| Mode | Solved | USD | USD per solved | Median turns | Median seconds | Tokens in / out |
| --- | --- | --- | --- | --- | --- | --- |
| single agent | 12/12 (100%) | 0.021 | 0.0017 | 5 | 13.0 | 174K / 28K |
| crew | 11/12 (92%) | 0.097 | 0.0088 | 20 | 41.9 | 782K / 115K |

- **The harder tasks did not change the answer.** The single agent solved all 12; the crew solved 11 at about 5x the cost per solved task. [ADR 0008](docs/adr/0008-reading-the-first-live-result.md) set the bar in advance (the crew needed at least 3 more solves); it missed by 4.
- **The crew's miss is a cost failure mode worth knowing.** On `016-log-report` (4 files) one crew run was rejected by the reviewer three rounds in a row: 45 turns and USD 0.032, a third of the crew's spend on these tasks, and no fix. The single agent's three runs of the same task cost USD 0.006 together.
- **Symptom-only bug reports were not hard for Haiku 5.5.** Hiding the files to change and adding files that need none did not cost the single agent a single miss. The next test is a weaker model, not more of these tasks.

## Cost

CI never calls a paid model. Live runs default to Claude Haiku 5.5 (USD 0.10 / 0.50 per million input / output tokens), with a per-task cap (`--max-usd-per-task`, default 0.10) and a total cap (`--max-total-usd`, default 1, split evenly between modes with `--mode both`). The crew gets the same per-task budget as the single agent. `pnpm bench:live` caps the whole run at USD 3. Set a spend limit on the API key as well.

## Roadmap

1. **Done:** scaffold, sandbox, 5 benchmark tasks, model adapters, single-agent baseline, CI with Postgres.
2. **Done:** Orchestrator and shared state: runs, steps and events in Postgres; leases with `FOR UPDATE SKIP LOCKED`; versioned writes; planner, coder, tester and reviewer end to end.
3. **Done:** Recovery and conflicts: chaos test that kills a worker, idempotency keys, retry and fallback on model errors, file ownership and re-planning.
4. **Done, except the Ollama run:** 10 more tasks, Claude Haiku 5.5 crew vs single agent (pass rate, rounds, tokens, USD), Ollama run.
5. **Done, except A2A:** OpenTelemetry tracing across worker processes, 4 harder multi-file tasks, results write-up. A2A agent cards were cut for time.

## Decisions

Architecture decisions are in [`docs/adr`](docs/adr). Domain terms are in [`CONTEXT.md`](CONTEXT.md).

## License

MIT
