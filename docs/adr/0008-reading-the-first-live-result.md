# ADR 0008: Reading the first live result, and what would change it

Date: 2026-12-21 · Status: accepted, outcome recorded below

## Context

The first live comparison (Claude Haiku 5.5, 15 tasks, 3 runs per mode, see the README) came out even on pass rate, 44/45 each, with the crew at about 4.4x the cost per solved task and 3x the time. On multi-file fixes both solved 20/21. The only miss in each mode was the three-file `015-cart-total`.

A portfolio benchmark that only ever shows the multi-agent design winning would not be believable. The useful question is why the crew lost here and what evidence would make it win.

## Reading

- **The model is at the ceiling.** When the single agent solves 98%, the crew can only add cost. Splitting work pays off, if anywhere, when one agent runs out of turns or context, or misses a file.
- **The early bug reports pointed at the fix.** Tasks 001 to 015 say what is wrong in close to code terms, so a planner has nothing to discover and a single agent rarely misses a file.
- **The crew pays fixed overhead per run.** Four roles each read the repo and the report, and the tester and reviewer run even for a one-line fix. Token counts in the run (1.32M in vs 349K) fit that, though this is a reading, not a measurement per role. Traces (ADR 0007) can now show which role spends what.

## Decision

- **Report the loss as the result.** The README says the crew loses on this benchmark, with the numbers. Nothing is tuned to flip it after the fact.
- **Add harder tasks before tuning the crew.** Tasks 016 to 019 describe symptoms rather than locations, include files that need no change, and need fixes in three or four files each. `pnpm bench:live:hard` runs both modes on them (USD 1 cap).
- **Say in advance what counts.** The crew earns its cost only if, on the harder tasks, it solves clearly more than the single agent: with 12 runs per mode, at least 3 more solves, since one or two either way is noise. If the single agent stays near the ceiling there too, the next step is a weaker model (Ollama, free) or a tighter per-task budget, not a bigger crew.
- **Cost levers, only if the crew wins on pass rate:** skip the planner when the report names one file, run the tester only when the visible tests don't cover the report, and give the reviewer the diff rather than the repo.

## Consequences

- The project's claim is the coordination and recovery machinery, proved by tests, plus an honest measurement. It does not claim that a crew beats a single agent.
- Until `bench:live:hard` is run, the README states only the 15-task result.

## Outcome (2026-12-21)

`pnpm bench:live:hard` on Claude Haiku 5.5, 4 tasks x 3 runs per mode: single agent 12/12 for USD 0.021, crew 11/12 for USD 0.097. The crew needed at least 3 more solves and got 1 fewer, so by the bar above it does not earn its cost here.

- The harder tasks were not hard for this model. Symptom-only reports and files that need no change did not cost the single agent a miss. That was this ADR's guess about difficulty, and it was wrong.
- The crew's one miss shows its own failure mode: a reviewer that rejects three rounds running. That run took 45 turns and USD 0.032 (a third of the crew's spend on these tasks) and fixed nothing. A loop of agents checking each other can spend more without converging; `max_rounds` is what bounds it.
- Next, per the decision above: a weaker model (Ollama, free) where the single agent fails often enough for a crew to have room to help. Tuning the crew's cost is still not worth it until it wins on pass rate somewhere.
