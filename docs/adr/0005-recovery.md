# ADR 0005: Recovery from dead workers, lost acknowledgements and model outages

Date: 2026-12-17 · Status: accepted

## Context

ADR 0004 makes a dead worker's step claimable again once its lease expires. That left three gaps:

1. **Spend.** Cost was added to the run when a step completed or failed. A worker killed mid-step never did either, so the money its model calls cost vanished from the budget.
2. **Duplicates.** A worker whose completion committed but whose acknowledgement was lost (a dropped connection) would retry and get `LeaseLostError`, as if someone else had taken the step.
3. **Model outages.** One 529 or dropped connection failed the attempt and re-ran the whole step from the start.

And one conflict case: a coder that finds it needs a file it does not own had no way to say so.

## Decision

- **Spend is written per model call** (`spend` table), right after the call returns and before its tools run, keyed by `(step, attempt, turn)`. The key is the idempotency key: writing the same call twice adds nothing. Recording is not fenced, because money spent by a worker that lost its lease was still spent. The run's `cost_usd` moves with each record.
- **The budget is checked after every call**, against the run's recorded total. A step that crosses it stops and ends the run `out_of_budget`; overshoot is at most one call per running worker.
- **Completions are idempotent per (worker, attempt).** `completed_by` records who finished a step; a repeated completion from the same worker and attempt returns `duplicate` and changes nothing.
- **A step that lost its lease stops spending.** The heartbeat notices, and the next model call's hook throws `LeaseLostError`.
- **Model errors retry, then fall back** (`src/models/resilient.ts`): no response, 408, 409, 429 and 5xx retry with exponential backoff and full jitter; after the retries, or at once on 401/403 (a refused or exhausted key), the step moves to the fallback model and stays there. 400, 404 and 413 are request bugs and fail fast. Retries and fallbacks are events in the run's log. The Anthropic SDK's own retries are turned off under the wrapper so they don't multiply.
- **File requests go back to the planner.** A coder calls `request_files`; when the round's coders are done, any request creates a planner step in the next round with the requests and the current plan. The new plan is a new version of the `plan` artifact. Work already committed is kept as the overlay. Re-plans count toward `max_rounds`, so a crew cannot re-plan forever.
- **Workers can be separate processes** (`src/entry/worker.ts`). The chaos test starts one, lets it take a coder step and pay for a call, kills it with SIGKILL, and checks that another worker finishes the run with each step committed once, the patch written once, and the dead worker's spend on the bill.

## Consequences

- The run's cost is now exact under crashes, at the price of one small write per model call.
- A resumed step still re-runs its model calls from the start (no mid-step checkpoint); only its commits are exactly-once. Checkpointing the conversation would save money on long steps and is a possible later change.
- A fallback to a different provider changes the model mid-step. Each turn is priced by the model that answered, so the budget stays right.
