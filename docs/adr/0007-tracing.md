# ADR 0007: Tracing with OpenTelemetry, one trace per run across processes

Date: 2026-12-21 · Status: accepted

## Context

A crew run is several agents, each a loop of model and tool calls, spread over worker processes that can die and be replaced. The event log in Postgres says what happened to each step. It does not show where the time and tokens went inside a step, or how one run's steps line up across processes. That is what traces are for, and it is the first question anyone debugging a slow or costly run asks.

## Decision

- **OpenTelemetry, OTLP over HTTP.** Vendor-neutral, so the same spans go to Jaeger locally or any hosted backend. Export is on only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set; otherwise the API's no-op tracer costs nothing.
- **GenAI semantic conventions for names and attributes.** `invoke_agent {agent}`, `chat {model}` and `execute_tool {name}`, with `gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.agent.name`, `gen_ai.tool.name`, `gen_ai.tool.call.id` and `gen_ai.usage.input_tokens` / `output_tokens`. Backends that understand the conventions show model calls without custom mapping. The crew's own spans (`crew.run`, `crew.step {role}`, `bench.task`) and attributes (`patchcrew.*`: run, step, attempt, worker, cost, outcome) sit around them.
- **No content in spans.** No prompts, completions, issue text, tool inputs or file contents. Model output is untrusted and task repos may hold anything; a trace backend is the wrong place for either. Tokens, cost, ids and outcomes are enough to find the expensive step, and the run's artifacts in Postgres hold the content.
- **The trace context lives with the run.** `createRun` stores the caller's W3C `traceparent` in `runs.trace_parent` (checked by a constraint). A worker that claims a step starts the step's span from that stored context, not from whatever is active in its own process. So a step resumed by another process after a SIGKILL still lands in the run's trace, as a second attempt with `patchcrew.step.reclaimed`.
- **Retries and fallbacks are span events** on the `chat` span, next to the same records in the event log.

## Consequences

- One trace shows a whole run: planner, parallel coders, tester and reviewer, with each model call's tokens and cost. Comparing roles' token use answers "where does the crew's extra cost go?" (ADR 0008) without new code.
- `test/tracing.test.ts` proves the cross-process case: a run created inside a span, then a step processed with no active span, ends up in the same trace with the creating span as parent.
- Spans from a run whose creator had no trace start a new trace per step. Acceptable: such runs were not being traced.
- A batch span processor drops spans if the process is SIGKILLed before export. The step's spend and events are still in Postgres, which is the source of truth; traces are for looking, not accounting.
