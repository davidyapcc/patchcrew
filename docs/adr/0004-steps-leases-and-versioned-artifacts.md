# ADR 0004: Steps, leases and versioned artifacts

Date: 2026-12-17 · Status: accepted

## Context

ADR 0001 chose a hand-built orchestrator on Postgres. This records how it holds work and shared state, so that parallel workers, crashed workers and late writes cannot corrupt a run.

## Decision

- **Steps are rows.** A run is a queue of steps (`steps` table), one per slot `(run, round, role, subtask)`, enforced by a unique constraint. Transitions (planner, then one coder per subtask, then tester, then reviewer) are TypeScript in `crewTransition`, called inside the transaction that completes a step, with the run row locked. So when two coders finish at once, only one of them sees "all coders done" and creates the tester.
- **Claims use `FOR UPDATE SKIP LOCKED`.** A worker takes the oldest claimable step (pending, or running with an expired lease), bumps `attempt` and sets `lease_owner` and `lease_expires_at`. Other workers skip locked rows instead of waiting.
- **Leases are fenced.** Every write by a worker (heartbeat, complete, fail) checks `lease_owner` and `attempt`. A worker that was presumed dead and comes back gets `LeaseLostError` and its work is dropped, never merged.
- **Artifacts are versioned.** Shared state (plan, review, each patched file, each test file) lives in `artifacts` with a `version`. A write names the version it read; insert-if-absent for a new key and `update ... where version = expected` otherwise. A stale write raises `VersionConflictError` and rolls back the whole step completion.
- **Budget is checked twice.** The orchestrator stops a run before claiming work once spend reaches the budget, and gives each step only the remaining USD. Failed attempts still add their cost.
- **Events are append-only.** A trigger refuses updates and deletes on `events`, so the log is a trustworthy record of what happened.

## Consequences

- Recovery from a dead worker needs no coordinator process: the lease expires and any worker picks the step up.
- A step's model calls are not idempotent; a reclaimed step reruns its agent loop and pays again. Its writes are still all-or-nothing, so the shared state never holds half of a step. Idempotency keys for side effects outside Postgres come on day 3.
- Postgres row locks serialize transitions per run. That is fine at this scale (a handful of workers); a busy system would shard by run.
