// OpenTelemetry spans for runs, steps, agent loops, model calls and tool calls. Library code only
// uses @opentelemetry/api, so with no SDK registered every call here is a cheap no-op. Attribute
// names follow the GenAI semantic conventions where one exists. Spans never carry prompts, file
// contents or model output: only ids, counts, costs and outcomes.
import {
  type Attributes,
  type Context,
  context,
  propagation,
  ROOT_CONTEXT,
  type Span,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";

export const tracer = trace.getTracer("patchcrew");

export const ATTR = {
  operation: "gen_ai.operation.name",
  provider: "gen_ai.provider.name",
  requestModel: "gen_ai.request.model",
  responseModel: "gen_ai.response.model",
  agentName: "gen_ai.agent.name",
  toolName: "gen_ai.tool.name",
  toolCallId: "gen_ai.tool.call.id",
  inputTokens: "gen_ai.usage.input_tokens",
  outputTokens: "gen_ai.usage.output_tokens",
  costUsd: "patchcrew.cost_usd",
  runId: "patchcrew.run.id",
  taskId: "patchcrew.task.id",
  stepId: "patchcrew.step.id",
  role: "patchcrew.step.role",
  round: "patchcrew.step.round",
  subtask: "patchcrew.step.subtask",
  attempt: "patchcrew.step.attempt",
  workerId: "patchcrew.worker.id",
  outcome: "patchcrew.outcome",
} as const;

/** "anthropic:claude-haiku-5-5" -> "anthropic"; the GenAI provider name. */
export const providerOf = (modelId: string) => modelId.split(":")[0] ?? modelId;

/**
 * Runs `fn` in a new active span (a child of `parent`, or of the current span), recording an
 * exception and error status if it throws.
 */
export function inSpan<T>(
  name: string,
  attributes: Attributes,
  fn: (span: Span) => Promise<T>,
  parent: Context = context.active(),
): Promise<T> {
  return tracer.startActiveSpan(name, { attributes }, parent, async (span) => {
    try {
      return await fn(span);
    } catch (error) {
      span.recordException(error as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: (error as Error).message });
      throw error;
    } finally {
      span.end();
    }
  });
}

/** The current trace as a W3C traceparent, to store where another process can pick it up. */
export function currentTraceParent(): string | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent;
}

/** A context whose parent is the stored traceparent, or the root context when there is none. */
export function contextFromTraceParent(traceParent: string | null | undefined): Context {
  if (!traceParent) return ROOT_CONTEXT;
  return propagation.extract(ROOT_CONTEXT, { traceparent: traceParent });
}

/** Adds an event to the active span, if any (retries and fallbacks inside a model call). */
export function spanEvent(name: string, attributes: Attributes): void {
  trace.getActiveSpan()?.addEvent(name, attributes);
}
