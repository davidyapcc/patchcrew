# ADR 0006: Comparing the crew with a single agent

Date: 2026-12-19 · Status: accepted

## Context

The point of the benchmark is one question: does splitting the work between agents beat one agent with the same tools? That only means something if both get the same chance and the report doesn't hide where each wins.

## Decision

- **Same inputs.** `--mode both` runs both modes on the same tasks, with the same model, tools and per-task USD budget. The crew's whole run gets what the single agent gets for the task. The total cap is split evenly between the modes, so one mode cannot starve the other.
- **Repeats.** Live models vary from run to run, so `--repeats N` makes N passes over the task list. Passes run in order, so a spend cap cuts whole passes rather than skipping hard tasks.
- **Split by shape.** The comparison reports all tasks, then tasks whose fix touches one file and tasks whose fix touches several. A crew has the most to offer on multi-file fixes and the most overhead on one-file fixes; a single average would hide both.
- **Pass means hidden tests.** The reviewer's approval is not success. A run counts as solved only when the hidden tests pass on the patch (the scripted idle crew is approved and solves nothing, which is why).
- **Counts, not decimals.** The table shows solved/runs next to the rate, cost per solved run, median turns and tokens. With 15 tasks, a difference of one or two solves is noise; the write-up says so.

## Consequences

- A live comparison costs about twice a single run. `pnpm bench:live` (Haiku 5.5, 3 repeats) is capped at USD 3.
- If the crew costs more for the same pass rate, the README reports that as the result.
