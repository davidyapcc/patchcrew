# ADR 0003: Benchmark design

Date: 2026-12-16 · Status: accepted

## Context

The crew must be compared with a single agent honestly. Public benchmarks are large, slow and likely in model training data. The comparison needs small, fresh tasks that run in seconds and cost cents.

## Decision

- Tasks are written for this repo (`tasks/NNN-name/`): a dependency-free TypeScript repo with a seeded bug, a bug report, hidden tests and a reference fix. Some bugs span two files, so splitting the work between coders is meaningful.
- A test proves each task is valid: hidden tests fail on the buggy repo and pass with the reference fix, and `touches` lists exactly the files the fix changes.
- Grading applies only `src/**/*.ts` from the patch, restores the original visible tests and adds the hidden ones. Solved means all tests pass.
- The crew and the single agent get the same tools, model and budget. The report records solved, turns, tool calls, tokens, USD and time per task.
- CI runs two scripted gates: the oracle (applies each reference fix through the tools) must solve every task, and the idle agent (changes nothing) must solve none.

## Consequences

- Results are small-sample (5 tasks now, 15 by day 4): report counts, not percentages with false precision, and rerun live models more than once before claiming a difference.
- If the crew loses to the single agent, the README says so, with the cost of each.
