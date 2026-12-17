import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type CrewPolicies,
  ORACLE_CREW,
  promptOf,
  scriptedCrew,
  testGateReviewer,
} from "../src/bench/crew-policies.ts";
import { crewRunner, formatReportMarkdown, runBenchmark } from "../src/bench/run.ts";
import { crewTransition, processStep, runCrew, workOnce } from "../src/crew/orchestrator.ts";
import {
  claimStep,
  completeStep,
  createRun,
  failStep,
  getRun,
  heartbeat,
  LeaseLostError,
  listEvents,
  readArtifacts,
  recordSpend,
  VersionConflictError,
  withTransaction,
} from "../src/crew/store.ts";
import { createScriptedModel, type ScriptedPolicy } from "../src/models/scripted.ts";
import { type ChatModel, ModelHttpError } from "../src/models/types.ts";
import { gradePatch, loadTasks, type Task } from "../src/tasks/tasks.ts";
import { DATABASE_URL, freshPool } from "./db.ts";

const tasks = await loadTasks();
const task = (id: string) => tasks.find((t) => t.id.startsWith(id)) as Task;
const twoFiles = task("002"); // overlap.ts + merge.ts: the planner gives each its own coder
const oneFile = task("001");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let pool: pg.Pool;

async function stepsOf(runId: string) {
  const { rows } = await pool.query(
    "select role, round, subtask, status, attempt, input from steps where run_id = $1 order by round, created_at, subtask",
    [runId],
  );
  return rows;
}

/** Runs the planner of a fresh run so its coder steps are waiting. */
async function runWithPendingCoders(t: Task) {
  const run = await createRun(pool, {
    taskId: t.id,
    model: "scripted",
    budgetUsd: 1,
    maxRounds: 3,
  });
  const options = {
    pool,
    tasks: new Map([[t.id, t]]),
    modelFor: scriptedCrew("oracle", ORACLE_CREW),
    runId: run.id,
  };
  expect(await workOnce(options)).toBe("completed");
  return { run, options };
}

describe.skipIf(!DATABASE_URL)("crew orchestration (Postgres)", () => {
  beforeAll(async () => {
    pool = await freshPool();
  });
  afterAll(async () => {
    await pool?.end();
  });

  it("runs planner, parallel coders, tester and reviewer once each, and the patch solves the task", async () => {
    const result = await runCrew(twoFiles, {
      pool,
      modelFor: scriptedCrew("oracle", ORACLE_CREW),
      budgetUsd: 1,
      concurrency: 2,
    });
    expect(result.run.status).toBe("approved");
    expect(result.rounds).toBe(1);
    expect((await gradePatch(twoFiles, result.patch)).solved).toBe(true);

    const steps = await stepsOf(result.run.id);
    expect(steps.map((s) => `${s.role}:${s.subtask}`)).toEqual([
      "planner:0",
      "coder:0",
      "coder:1",
      "tester:0",
      "reviewer:0",
    ]);
    expect(steps.every((s) => s.status === "done" && s.attempt === 1)).toBe(true);
    // Each coder owns one file.
    expect(steps.filter((s) => s.role === "coder").map((s) => s.input.files)).toEqual([
      ["src/overlap.ts"],
      ["src/merge.ts"],
    ]);

    const events = await listEvents(pool, result.run.id);
    expect(events.at(0)?.kind).toBe("run_created");
    expect(events.at(-1)).toMatchObject({ kind: "run_finished", data: { status: "approved" } });
  });

  it("creates the tester exactly once when parallel coders finish at the same moment", async () => {
    const { run, options } = await runWithPendingCoders(twoFiles);
    const a = await claimStep(pool, "a", 60_000, run.id);
    const b = await claimStep(pool, "b", 60_000, run.id);
    expect(a && b && a.id !== b.id).toBe(true);
    if (!a || !b) return;
    await Promise.all([processStep(options, a), processStep(options, b)]);
    const steps = await stepsOf(run.id);
    expect(steps.filter((s) => s.role === "tester")).toHaveLength(1);
  });

  it("never hands the same step to two workers (SKIP LOCKED)", async () => {
    const { run } = await runWithPendingCoders(twoFiles);
    const claims = await Promise.all(
      ["w1", "w2", "w3", "w4"].map((w) => claimStep(pool, w, 60_000, run.id)),
    );
    const ids = claims.filter((c) => c !== null).map((c) => c?.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it("refuses a duplicate step in the same slot", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: "m",
      budgetUsd: 1,
      maxRounds: 3,
    });
    await expect(
      withTransaction(pool, (tx) => tx.createSteps(run.id, [{ round: 1, role: "planner" }])),
    ).rejects.toThrow("steps_one_per_slot");
  });

  it("lets another worker take over an expired lease and discards the late worker's result", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: "m",
      budgetUsd: 1,
      maxRounds: 3,
    });
    const slow = await claimStep(pool, "slow", 100, run.id);
    if (!slow) throw new Error("no step");
    await sleep(250);
    const fast = await claimStep(pool, "fast", 60_000, run.id);
    expect(fast).toMatchObject({ id: slow.id, attempt: 2, reclaimed: true });
    if (!fast) return;
    expect(await heartbeat(pool, slow, 60_000)).toBe(false);

    const plan = { subtasks: [{ files: ["src/slugify.ts"], instructions: "x" }] };
    const late = {
      output: { plan },
      writes: [{ key: "plan", value: plan, expectedVersion: 0 }],
    };
    // The slow worker's model call still costs money, even though its result can't commit.
    await recordSpend(pool, slow, 1, "anthropic:claude-haiku-5-5", 0.01);
    await expect(completeStep(pool, slow, late, crewTransition)).rejects.toBeInstanceOf(
      LeaseLostError,
    );
    expect(await failStep(pool, slow, "late")).toBe("lease_lost");
    expect((await readArtifacts(pool, run.id)).size).toBe(0);

    expect(await completeStep(pool, fast, late, crewTransition)).toBe("completed");
    const artifacts = await readArtifacts(pool, run.id);
    expect(artifacts.get("plan")?.version).toBe(1);
    expect((await getRun(pool, run.id)).costUsd).toBeCloseTo(0.01);
    const kinds = (await listEvents(pool, run.id)).map((e) => e.kind);
    expect(kinds).toContain("step_reclaimed");
  });

  it("keeps a lease alive with heartbeats", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: "m",
      budgetUsd: 1,
      maxRounds: 3,
    });
    const step = await claimStep(pool, "w", 200, run.id);
    if (!step) throw new Error("no step");
    for (let i = 0; i < 4; i++) {
      await sleep(100);
      expect(await heartbeat(pool, step, 200)).toBe(true);
    }
    expect(await claimStep(pool, "other", 200, run.id)).toBeNull();
  });

  it("rejects a stale write to a shared artifact and rolls back the whole completion", async () => {
    const { run } = await runWithPendingCoders(twoFiles);
    const a = await claimStep(pool, "a", 60_000, run.id);
    const b = await claimStep(pool, "b", 60_000, run.id);
    if (!a || !b) throw new Error("no steps");
    const write = (content: string) => ({
      output: { changed: ["src/merge.ts"] },
      writes: [{ key: "patch:src/merge.ts", value: { content }, expectedVersion: 0 }],
    });
    await completeStep(pool, a, write("from a"), crewTransition);
    await expect(completeStep(pool, b, write("from b"), crewTransition)).rejects.toBeInstanceOf(
      VersionConflictError,
    );
    const artifact = (await readArtifacts(pool, run.id)).get("patch:src/merge.ts");
    expect(artifact).toMatchObject({ version: 1, value: { content: "from a" } });
    const steps = await stepsOf(run.id);
    expect(steps.find((s) => s.role === "coder" && s.subtask === b.subtask)?.status).toBe(
      "running",
    );
    expect(steps.some((s) => s.role === "tester")).toBe(false);
  });

  it("retries a failed attempt, then fails the step and the run after the last one", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: "m",
      budgetUsd: 1,
      maxRounds: 3,
    });
    for (const expected of ["retry", "retry", "failed"] as const) {
      const step = await claimStep(pool, "w", 60_000, run.id);
      if (!step) throw new Error("no step");
      await recordSpend(pool, step, 1, "anthropic:claude-haiku-5-5", 0.001);
      expect(await failStep(pool, step, "boom")).toBe(expected);
    }
    const after = await getRun(pool, run.id);
    expect(after.status).toBe("failed");
    expect(after.costUsd).toBeCloseTo(0.003);
    expect(await claimStep(pool, "w", 60_000, run.id)).toBeNull();
  });

  it("fails a step whose lease expired on its last attempt", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: "m",
      budgetUsd: 1,
      maxRounds: 3,
    });
    await pool.query("update steps set max_attempts = 1 where run_id = $1", [run.id]);
    const step = await claimStep(pool, "dies", 50, run.id);
    expect(step).not.toBeNull();
    await sleep(150);
    expect(await claimStep(pool, "w", 60_000, run.id)).toBeNull();
    expect((await getRun(pool, run.id)).status).toBe("failed");
  });

  it("recovers from a model outage on the next attempt", async () => {
    let calls = 0;
    const flaky: CrewPolicies = {
      ...ORACLE_CREW,
      planner: (t) => {
        const inner = ORACLE_CREW.planner(t);
        return (request, turn) => {
          calls++;
          if (calls === 1) throw new ModelHttpError("Anthropic", 529, "overloaded");
          return inner(request, turn);
        };
      },
    };
    const result = await runCrew(oneFile, {
      pool,
      modelFor: scriptedCrew("flaky", flaky),
      budgetUsd: 1,
    });
    expect(result.run.status).toBe("approved");
    const kinds = (await listEvents(pool, result.run.id)).map((e) => e.kind);
    expect(kinds).toContain("step_retry");
  });

  it("sends a change back with the reviewer's feedback, then approves", async () => {
    let reviews = 0;
    const picky: CrewPolicies = {
      ...ORACLE_CREW,
      reviewer: () => (request, turn) => {
        if (turn === 0) reviews++;
        if (reviews === 1) {
          return {
            toolCalls: [
              { name: "submit_review", input: { approve: false, feedback: "Add a comment." } },
            ],
          };
        }
        return testGateReviewer(request, turn);
      },
    };
    const result = await runCrew(oneFile, {
      pool,
      modelFor: scriptedCrew("picky", picky),
      budgetUsd: 1,
    });
    expect(result.run.status).toBe("approved");
    expect(result.rounds).toBe(2);
    const coders = (await stepsOf(result.run.id)).filter((s) => s.role === "coder");
    expect(coders.map((s) => s.input.feedback)).toEqual([undefined, "Add a comment."]);
  });

  it("stops after the last review round", async () => {
    const harsh: CrewPolicies = {
      ...ORACLE_CREW,
      reviewer: () => () => ({
        toolCalls: [{ name: "submit_review", input: { approve: false, feedback: "No." } }],
      }),
    };
    const result = await runCrew(oneFile, {
      pool,
      modelFor: scriptedCrew("harsh", harsh),
      budgetUsd: 1,
      maxRounds: 2,
    });
    expect(result.run.status).toBe("rejected");
    expect(result.rounds).toBe(2);
  });

  it("ends the run out of budget instead of starting work it cannot pay for", async () => {
    const priced = (role: string, t: Task): ChatModel => {
      const inner = scriptedCrew("oracle", ORACLE_CREW)(role as "planner", t);
      return {
        id: "anthropic:claude-haiku-5-5",
        complete: async (request) => ({
          ...(await inner.complete(request)),
          usage: { inputTokens: 200_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        }),
      };
    };
    const result = await runCrew(oneFile, { pool, modelFor: priced, budgetUsd: 0.05 });
    expect(result.run.status).toBe("out_of_budget");
    expect(result.run.costUsd).toBeLessThanOrEqual(0.05 + 0.02 * 2);
  });

  it("stops a run whose budget is already spent before running the next step", async () => {
    const { run, options } = await runWithPendingCoders(oneFile);
    await pool.query("update runs set cost_usd = budget_usd where id = $1", [run.id]);
    const step = await claimStep(pool, "w", 60_000, run.id);
    if (!step) throw new Error("no step");
    expect(await processStep(options, step)).toBe("stopped");
    expect((await getRun(pool, run.id)).status).toBe("out_of_budget");
  });

  it("fails a run that goes past its time limit", async () => {
    const slow: CrewPolicies = {
      ...ORACLE_CREW,
      planner: (t) => async (request, turn) => {
        await sleep(30);
        return ORACLE_CREW.planner(t)(request, turn);
      },
    };
    const result = await runCrew(oneFile, {
      pool,
      modelFor: scriptedCrew("slow", slow),
      budgetUsd: 1,
      timeoutMs: 1,
    });
    expect(result.run.status).toBe("failed");
  });

  it("refuses to work on a run whose task it does not know", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: "m",
      budgetUsd: 1,
      maxRounds: 3,
    });
    const step = await claimStep(pool, "w", 60_000, run.id);
    if (!step) throw new Error("no step");
    await expect(
      processStep({ pool, tasks: new Map(), modelFor: scriptedCrew("o", ORACLE_CREW) }, step),
    ).rejects.toThrow("no task");
  });

  it("reports crew runs in the benchmark with rounds", async () => {
    const report = await runBenchmark({
      tasks: [oneFile],
      mode: "crew",
      model: "scripted:oracle",
      runAgent: crewRunner({ pool, modelFor: scriptedCrew("oracle", ORACLE_CREW), budgetUsd: 1 }),
    });
    expect(report.solved).toBe(1);
    expect(report.results[0]).toMatchObject({ stopReason: "approved", rounds: 1 });
    const md = formatReportMarkdown(report);
    expect(md).toContain("# Benchmark: crew on scripted:oracle");
    expect(md).toMatch(/\| 001-slugify \| yes \| approved \| 1 \|/);
  });

  it("keeps the event log append-only", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: "m",
      budgetUsd: 1,
      maxRounds: 3,
    });
    await expect(
      pool.query("update events set kind = 'x' where run_id = $1", [run.id]),
    ).rejects.toThrow("append-only");
    await expect(pool.query("delete from events where run_id = $1", [run.id])).rejects.toThrow(
      "append-only",
    );
  });

  it("only accepts artifact keys the crew uses", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: "m",
      budgetUsd: 1,
      maxRounds: 3,
    });
    const insert = (key: string) =>
      pool.query("insert into artifacts (run_id, key, value, version) values ($1, $2, '{}', 1)", [
        run.id,
        key,
      ]);
    await expect(insert("patch:src/a.ts")).resolves.toBeDefined();
    await expect(insert("patch:package.json")).rejects.toThrow("check constraint");
    await expect(insert("secrets")).rejects.toThrow("check constraint");
  });
});

describe("scripted crew helpers", () => {
  it("reads the prompt from the first message", () => {
    const model: ScriptedPolicy = (request) => ({ text: promptOf(request) });
    const turn = createScriptedModel("x", model).complete({
      system: "",
      tools: [],
      messages: [{ role: "user", content: [{ type: "text", text: "blocks" }] }],
      maxTokens: 1,
    });
    return expect(turn).resolves.toMatchObject({ text: "" });
  });
});
