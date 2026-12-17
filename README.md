# patchcrew

A multi-agent crew that fixes bugs in small TypeScript repos: a **planner** splits the fix, **coders** work in parallel on files they own, a **tester** writes a regression test, and a **reviewer** approves or sends the patch back. A plain-code orchestrator coordinates them through Postgres, and every run is compared with a **single agent** given the same tools, model and budget.

The point is not the bug fixing. It is the parts multi-agent systems usually skip: shared state that two agents cannot corrupt, conflicts that are caught rather than merged silently, and runs that recover when a worker dies or a model call fails. Each of these is a guarantee with a test that fails if it breaks.

> **Status: day 2 of 5.** The crew runs end to end on the scripted model: planner, parallel coders, tester and reviewer, coordinated through Postgres. Conflict handling, the chaos test and live model runs land next (see [Roadmap](#roadmap)).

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
| The crew stops inside its budget: no new step starts once the run has spent its USD budget, and each step gets only what is left | `test/crew.test.ts` | Done |
| Each role can only do its job: coders write only the files the plan gave them, the tester only test files, and the planner and reviewer write nothing | `test/roles.test.ts` | Done |
| The event log is append-only: Postgres refuses updates and deletes | `test/crew.test.ts` | Done |
| Conflict resolution: a coder that needs a file it does not own asks for it, and the overlap goes back to the planner | | Day 3 |
| Failure recovery: a worker killed mid-step is resumed by another after its lease expires, with no repeated side effects | | Day 3 |
| Failure recovery: model errors retry with backoff, then fall back or stop inside the budget | | Day 3 |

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
- **Roles:** `src/crew/roles.ts` gives each role its own prompt and tools. The planner's plan is checked in code (paths exist, one owner per file) before it is accepted; the orchestrator, not the tester, runs the tests.
- **Sandbox:** `src/sandbox/runner.ts` runs `node --test` with Node's permission model and, on Linux, inside `unshare -rn`. See [ADR 0002](docs/adr/0002-sandbox-isolation.md).
- **Benchmark:** `tasks/` holds small repos with a seeded bug, a bug report, hidden tests and a reference fix. See [ADR 0003](docs/adr/0003-benchmark-design.md).

## Run it

Needs Node 24 and pnpm. Postgres is needed for the database tests and for crew mode.

```bash
pnpm install
pnpm check                                    # lint, types, tests (database tests skip without DATABASE_URL)
pnpm bench --provider scripted-oracle         # offline: applies each reference fix through the tools
pnpm bench --mode crew --provider scripted-oracle      # same, through the crew (needs DATABASE_URL)
pnpm bench --provider anthropic --max-total-usd 0.5   # live, needs ANTHROPIC_API_KEY
pnpm bench --mode crew --provider anthropic --max-total-usd 0.5
pnpm bench --provider ollama --model qwen3:14b        # local, free
```

Reports go to `results/` as JSON and Markdown. For the database:

```bash
# local throwaway database, no password; bind it to localhost only
docker run -d -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=patchcrew -p 127.0.0.1:5432:5432 postgres:17
cp .env.example .env   # then pnpm db:migrate
```

## Cost

CI never calls a paid model. Live runs default to Claude Haiku 5.5 (USD 0.10 / 0.50 per million input / output tokens), with a per-task cap (`--max-usd-per-task`, default 0.10) and a total cap (`--max-total-usd`, default 1). Set a spend limit on the API key as well.

## Roadmap

1. **Done:** scaffold, sandbox, 5 benchmark tasks, model adapters, single-agent baseline, CI with Postgres.
2. **Done:** Orchestrator and shared state: runs, steps and events in Postgres; leases with `FOR UPDATE SKIP LOCKED`; versioned writes; planner, coder, tester and reviewer end to end.
3. Recovery and conflicts: chaos test that kills a worker, idempotency keys, retry and fallback on model errors, file ownership and re-planning.
4. Live models and eval gate: 10 more tasks, Claude Haiku 5.5 crew vs single agent (pass rate, rounds, tokens, USD), Ollama run.
5. Tracing (OpenTelemetry), results write-up, and A2A agent cards if time allows.

## Decisions

Architecture decisions are in [`docs/adr`](docs/adr). Domain terms are in [`CONTEXT.md`](CONTEXT.md).

## License

MIT
