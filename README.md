# patchcrew

A multi-agent crew that fixes bugs in small TypeScript repos: a **planner** splits the fix, **coders** work in parallel on files they own, a **tester** writes a regression test, and a **reviewer** approves or sends the patch back. A plain-code orchestrator coordinates them through Postgres, and every run is compared with a **single agent** given the same tools, model and budget.

The point is not the bug fixing. It is the parts multi-agent systems usually skip: shared state that two agents cannot corrupt, conflicts that are caught rather than merged silently, and runs that recover when a worker dies or a model call fails. Each of these is a guarantee with a test that fails if it breaks.

> **Status: day 1 of 5.** The sandbox, benchmark, model adapters and single-agent baseline are done. The crew, orchestrator and recovery logic land next (see [Roadmap](#roadmap)).

## Guarantees

| Guarantee | Proven by | Status |
| --- | --- | --- |
| Model-written code runs with no inherited environment (API keys stay out), no child processes, file access only inside its copy, and a hard timeout | `test/runner.test.ts` | Done |
| Model-written code cannot reach the network: an empty network namespace where the OS allows it, a JS guard everywhere | `test/runner.test.ts` (both modes) | Done |
| Every benchmark task is valid: hidden tests fail on the buggy repo and pass with the reference fix | `test/tasks.test.ts` | Done |
| An agent cannot pass by editing tests: grading applies only `src/` changes, restores the visible tests and adds the hidden ones | `test/tasks.test.ts` | Done |
| A run never spends past its budget: the loop checks turns and USD before every model call, and the benchmark has a total cap | `test/loop.test.ts`, `test/bench.test.ts` | Done |
| Migrations apply exactly once, even with concurrent runners, and an edited migration is refused | `test/migrate.test.ts` | Done |
| Orchestration: every step runs once per attempt; a run always ends approved, rejected or out of budget | | Day 2 |
| Shared state: two agents writing the same record cannot overwrite each other | | Day 2 |
| Conflict resolution: parallel coders never edit the same file; overlaps go back to the planner | | Day 3 |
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
   │      │      │        │
   └──────┴──────┴────────┘
        sandbox (copy of the repo, tests in a locked-down Node process)
        │
        ▼
 grader: patch + hidden tests → solved / not solved
```

- **Models:** one interface (`src/models/types.ts`) with adapters for Claude (official Anthropic SDK), Ollama (local, free) and a scripted model that CI uses so every check is deterministic and costs nothing.
- **Agent loop:** `src/agents/loop.ts` sends the model's tool calls to the tools, returns all results in one message, and stops on finish, budget, no progress or a provider error.
- **Sandbox:** `src/sandbox/runner.ts` runs `node --test` with Node's permission model and, on Linux, inside `unshare -rn`. See [ADR 0002](docs/adr/0002-sandbox-isolation.md).
- **Benchmark:** `tasks/` holds small repos with a seeded bug, a bug report, hidden tests and a reference fix. See [ADR 0003](docs/adr/0003-benchmark-design.md).

## Run it

Needs Node 24 and pnpm. Postgres is only needed for the database tests and, from day 2, the orchestrator.

```bash
pnpm install
pnpm check                                    # lint, types, tests (database tests skip without DATABASE_URL)
pnpm bench --provider scripted-oracle         # offline: applies each reference fix through the tools
pnpm bench --provider anthropic --max-total-usd 0.5   # live, needs ANTHROPIC_API_KEY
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
2. Orchestrator and shared state: runs, steps and events in Postgres; leases with `FOR UPDATE SKIP LOCKED`; versioned writes; planner, coder, tester and reviewer end to end.
3. Recovery and conflicts: chaos test that kills a worker, idempotency keys, retry and fallback on model errors, file ownership and re-planning.
4. Live models and eval gate: 10 more tasks, Claude Haiku 5.5 crew vs single agent (pass rate, rounds, tokens, USD), Ollama run.
5. Tracing (OpenTelemetry), results write-up, and A2A agent cards if time allows.

## Decisions

Architecture decisions are in [`docs/adr`](docs/adr). Domain terms are in [`CONTEXT.md`](CONTEXT.md).

## License

MIT
