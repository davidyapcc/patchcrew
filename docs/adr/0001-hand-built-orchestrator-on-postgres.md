# ADR 0001: Hand-built orchestrator on Postgres

Date: 2026-12-16 · Status: accepted

## Context

The crew needs orchestration (who runs which step), shared state, conflict handling and recovery when a worker dies or a model call fails. Agent frameworks (LangGraph, OpenAI Agents SDK handoffs) cover orchestration inside one process. Their open-source checkpointers save graph state after each step, but they do not hand out leases across worker processes, and they do not make a side effect (applying a patch, running tests) happen once when a step is retried.

## Decision

Write the orchestrator as plain TypeScript over Postgres:

- Runs, steps and an append-only event log are tables. Postgres constraints hold the state rules.
- Workers claim steps with `FOR UPDATE SKIP LOCKED` and a lease that expires; a dead worker's step goes back to the queue.
- Shared records carry a version; a write that lost a race is rejected and re-read, never silently overwritten.
- Side effects carry idempotency keys, so a resumed step does not repeat them.
- Agents stay thin: each role is the same tool loop (`src/agents/loop.ts`) with its own prompt and tools.

## Consequences

- More code to own than a framework, but the recovery logic is visible and tested, which is the purpose of this project.
- Models are swappable behind one interface (Claude, Ollama, scripted), and CI stays deterministic with the scripted model.
- A framework comparison stays possible later: the same roles could run under a framework runtime and be benchmarked against this one.
