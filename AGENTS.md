# Working in this repo

## Invariants

- **CI never calls a paid model.** Tests and the CI benchmark use the scripted model. Live runs are manual and capped (`--max-usd-per-task`, `--max-total-usd`).
- **Every guarantee has a test that fails if it breaks**, and a row in the README guarantees table. Add both together.
- **Model output is untrusted.** Validate tool inputs with Zod, confine paths with `safeRelativePath`, and run model-written code only through `src/sandbox/runner.ts`.
- **The orchestrator is plain code.** Coordination, retries and recovery live in TypeScript and Postgres, never in a prompt.
- **Postgres enforces state rules** (constraints, versioned writes, leases). Add a migration for each schema change; never edit an applied one.

## Conventions

- Node 24 runs the TypeScript directly (type stripping): use `.ts` import extensions and erasable syntax only (no enums, namespaces or parameter properties).
- Messages use the Anthropic Messages shape everywhere; other providers convert at their adapter.
- Benchmark tasks: dependency-free TypeScript tested with `node:test`. A new task needs a failing-before, passing-after reference fix, and `touches` must list exactly the files the fix changes.
- Record architecture decisions in `docs/adr/`.

## Checks

Run `pnpm check` before finishing. With Postgres running, set `DATABASE_URL` so the database tests run too (CI requires them). Run `pnpm bench --provider scripted-oracle --min-solved 5` after changing tasks, tools or the loop.
