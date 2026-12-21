// Tracing: one span per agent loop, model call and tool call, crew steps under their run, and a
// step run with no active span (as in another worker process) still joining the run's trace
// through the traceparent stored in Postgres. Spans carry no prompts or file contents.
import { type Attributes, SpanStatusCode } from "@opentelemetry/api";
import { InMemorySpanExporter, type ReadableSpan } from "@opentelemetry/sdk-trace";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runSingleAgent } from "../src/agents/single.ts";
import { ORACLE_CREW, scriptedCrew } from "../src/bench/crew-policies.ts";
import { oraclePolicy } from "../src/bench/policies.ts";
import { runCrew, workOnce } from "../src/crew/orchestrator.ts";
import { createRun, getRun } from "../src/crew/store.ts";
import { createResilientModel } from "../src/models/resilient.ts";
import { createScriptedModel } from "../src/models/scripted.ts";
import { type ChatModel, ModelHttpError } from "../src/models/types.ts";
import { loadTasks, type Task } from "../src/tasks/tasks.ts";
import { setupTracing, setupTracingFromEnv, type Tracing } from "../src/telemetry/setup.ts";
import { contextFromTraceParent, currentTraceParent, inSpan } from "../src/telemetry/tracing.ts";
import { DATABASE_URL, freshPool } from "./db.ts";

const tasks = await loadTasks();
const oneFile = tasks.find((t) => t.id.startsWith("001")) as Task;

const exporter = new InMemorySpanExporter();
let tracing: Tracing;
const spans = () => exporter.getFinishedSpans();
const named = (prefix: string) => spans().filter((s) => s.name.startsWith(prefix));
const parentOf = (span: ReadableSpan) => span.parentSpanContext?.spanId;

/** Every attribute value of every span, to check that no content leaks into traces. */
const allValues = () =>
  spans().flatMap((s) => Object.values(s.attributes as Attributes).map((v) => String(v)));

let pool: pg.Pool | undefined;

beforeAll(async () => {
  tracing = setupTracing(exporter, { batch: false });
  if (DATABASE_URL) pool = await freshPool();
});
afterAll(async () => {
  await tracing.shutdown();
  await pool?.end();
});
beforeEach(() => {
  exporter.reset();
});

describe("tracing", () => {
  it("traces the agent loop, each model call and each tool call, without content", async () => {
    const run = await runSingleAgent(
      oneFile,
      createScriptedModel("oracle", oraclePolicy(oneFile), {
        pricedAs: "anthropic:claude-haiku-5-5",
      }),
    );
    const [agent] = named("invoke_agent");
    expect(agent?.name).toBe("invoke_agent single");
    expect(agent?.attributes).toMatchObject({
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": "single",
      "patchcrew.outcome": "finished",
      "patchcrew.turns": run.loop.turns,
    });
    const chats = named("chat ");
    expect(chats).toHaveLength(run.loop.turns);
    expect(chats.every((c) => parentOf(c) === agent?.spanContext().spanId)).toBe(true);
    expect(chats[0]?.attributes).toMatchObject({
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": "scripted",
      "gen_ai.response.model": "anthropic:claude-haiku-5-5",
    });
    expect(chats[0]?.attributes["gen_ai.usage.input_tokens"]).toBeGreaterThan(0);
    expect(named("execute_tool ")).toHaveLength(run.loop.toolCalls);
    expect(named("execute_tool write_file")[0]?.attributes["gen_ai.tool.name"]).toBe("write_file");

    const values = allValues().join("\n");
    expect(values).not.toContain(oneFile.issue.slice(0, 40));
    for (const content of Object.values(oneFile.solution)) {
      expect(values).not.toContain(content.slice(0, 40));
    }
  });

  it("marks a failed model call and records retries as span events", async () => {
    let calls = 0;
    const flaky: ChatModel = {
      id: "anthropic:claude-haiku-5-5",
      complete: async (request) => {
        calls++;
        if (calls === 1) throw new ModelHttpError("Anthropic", 529, "overloaded");
        return createScriptedModel("x", oraclePolicy(oneFile)).complete(request);
      },
    };
    await runSingleAgent(
      oneFile,
      createResilientModel({
        primary: flaky,
        retry: { retries: 1, baseDelayMs: 0, maxDelayMs: 0 },
      }),
    );
    const first = named("chat ")[0];
    expect(first?.events.map((e) => e.name)).toEqual(["model_retry"]);
    expect(first?.events[0]?.attributes).toMatchObject({ status: 529, retry: 1 });

    exporter.reset();
    const down: ChatModel = {
      id: "anthropic:claude-haiku-5-5",
      complete: async () => {
        throw new ModelHttpError("Anthropic", 400, "bad request");
      },
    };
    await runSingleAgent(oneFile, down);
    expect(named("chat ")[0]?.status.code).toBe(SpanStatusCode.ERROR);
    expect(named("invoke_agent")[0]?.attributes["patchcrew.outcome"]).toBe("model_error");
  });

  it("round-trips the current trace through a traceparent", async () => {
    expect(currentTraceParent()).toBeUndefined();
    await inSpan("outer", {}, async (span) => {
      const parent = currentTraceParent();
      expect(parent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
      await inSpan("joined", {}, async () => {}, contextFromTraceParent(parent));
      expect(named("joined")[0]?.spanContext().traceId).toBe(span.spanContext().traceId);
    });
    await inSpan("orphan", {}, async () => {}, contextFromTraceParent(null));
    expect(parentOf(named("orphan")[0] as ReadableSpan)).toBeUndefined();
  });

  it("stays off unless an OTLP endpoint is configured", async () => {
    const before = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    try {
      // Off means a no-op: shutting it down leaves the tracing that is registered untouched.
      await setupTracingFromEnv("test").shutdown();
      await inSpan("still traced", {}, async () => {});
      expect(named("still traced")).toHaveLength(1);
    } finally {
      if (before !== undefined) process.env.OTEL_EXPORTER_OTLP_ENDPOINT = before;
    }
  });

  describe.skipIf(!DATABASE_URL)("crew (Postgres)", () => {
    it("puts every step of a run under the run's span", async () => {
      const result = await runCrew(oneFile, {
        pool: pool as pg.Pool,
        modelFor: scriptedCrew("oracle", ORACLE_CREW),
        budgetUsd: 1,
      });
      const [run] = named("crew.run");
      expect(run?.attributes).toMatchObject({
        "patchcrew.run.id": result.run.id,
        "patchcrew.outcome": "approved",
      });
      const steps = named("crew.step");
      expect(steps.map((s) => s.name)).toEqual([
        "crew.step planner",
        "crew.step coder",
        "crew.step tester",
        "crew.step reviewer",
      ]);
      expect(steps.every((s) => parentOf(s) === run?.spanContext().spanId)).toBe(true);
      expect(steps[1]?.attributes).toMatchObject({
        "patchcrew.step.role": "coder",
        "patchcrew.step.attempt": 1,
        "patchcrew.outcome": "completed",
      });
      expect(result.run.traceParent).toContain(run?.spanContext().traceId);
    });

    it("joins the run's trace from a worker with no active span, as another process would", async () => {
      const run = await inSpan("client", {}, () =>
        createRun(pool as pg.Pool, {
          taskId: oneFile.id,
          model: "m",
          budgetUsd: 1,
          maxRounds: 3,
          traceParent: currentTraceParent(),
        }),
      );
      const client = named("client")[0] as ReadableSpan;
      expect((await getRun(pool as pg.Pool, run.id)).traceParent).toContain(
        client.spanContext().traceId,
      );
      // No span is active here: the step's parent comes only from the row in Postgres.
      await workOnce({
        pool: pool as pg.Pool,
        tasks: new Map([[oneFile.id, oneFile]]),
        modelFor: scriptedCrew("oracle", ORACLE_CREW),
        runId: run.id,
      });
      const step = named("crew.step planner")[0];
      expect(step?.spanContext().traceId).toBe(client.spanContext().traceId);
      expect(parentOf(step as ReadableSpan)).toBe(client.spanContext().spanId);
    });
  });
});
