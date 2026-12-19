// Day 3 guarantees: a worker process killed mid-step is resumed by another with no repeated side
// effects, spend is recorded per call (a dead worker's spend still counts), completions are
// idempotent, a step whose lease is gone stops spending, model errors retry then fall back, and a
// coder that needs a file nobody owns sends the round back to the planner.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORACLE_CREW, REPLAN_CREW, scriptedCrew } from "../src/bench/crew-policies.ts";
import { crewTransition, processStep, runCrew, workOnce } from "../src/crew/orchestrator.ts";
import { patchFrom } from "../src/crew/roles.ts";
import {
  claimStep,
  completeStep,
  createRun,
  getRun,
  listEvents,
  readArtifacts,
  recordSpend,
} from "../src/crew/store.ts";
import { createScriptedModel, type ScriptedPolicy } from "../src/models/scripted.ts";
import { type ChatModel, ModelHttpError } from "../src/models/types.ts";
import { gradePatch, loadTasks, type Task } from "../src/tasks/tasks.ts";
import { DATABASE_URL, freshDatabase } from "./db.ts";

const tasks = await loadTasks();
const task = (id: string) => tasks.find((t) => t.id.startsWith(id)) as Task;
const oneFile = task("001");
const twoFiles = task("002");
const HAIKU = "anthropic:claude-haiku-5-5";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let pool: pg.Pool;
let pgOptions: string;

async function waitFor<T>(what: string, probe: () => Promise<T | undefined>, ms = 20_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== undefined) return value;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function stepsOf(runId: string) {
  const { rows } = await pool.query(
    `select id, role, round, subtask, status, attempt, lease_owner, input, output
     from steps where run_id = $1 order by round, created_at, subtask`,
    [runId],
  );
  return rows;
}

describe.skipIf(!DATABASE_URL)("recovery (Postgres)", () => {
  beforeAll(async () => {
    ({ pool, options: pgOptions } = await freshDatabase());
  });
  afterAll(async () => {
    await pool?.end();
  });

  it("resumes a step after its worker process is killed mid-step, with no repeated side effects", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: HAIKU,
      budgetUsd: 1,
      maxRounds: 3,
    });
    // A real worker process: it plans, starts the coder step, answers one model call, then hangs.
    const child: ChildProcess = spawn(
      process.execPath,
      [
        "src/entry/worker.ts",
        "--provider",
        "scripted-oracle",
        "--run-id",
        run.id,
        "--worker-id",
        "doomed",
        "--lease-ms",
        "600",
        "--stall-role",
        "coder",
        "--priced-as",
        HAIKU,
      ],
      {
        env: { PATH: process.env.PATH, DATABASE_URL, PGOPTIONS: pgOptions },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    try {
      // Wait until the doomed worker holds the coder step and has paid for one model call.
      await waitFor("the doomed worker's coder spend", async () => {
        if (child.exitCode !== null) throw new Error(`worker exited early: ${stderr}`);
        const { rows } = await pool.query(
          `select 1 from spend p join steps s on s.id = p.step_id
           where s.run_id = $1 and s.role = 'coder' and p.attempt = 1`,
          [run.id],
        );
        return rows.length > 0 ? true : undefined;
      });
    } finally {
      child.kill("SIGKILL");
      if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
    }
    const coderBefore = (await stepsOf(run.id)).find((s) => s.role === "coder");
    expect(coderBefore).toMatchObject({ status: "running", attempt: 1, lease_owner: "doomed" });
    const spentByDeadWorker = (await getRun(pool, run.id)).costUsd;
    expect(spentByDeadWorker).toBeGreaterThan(0);

    // A healthy worker in this process finishes the run once the dead worker's lease expires.
    const options = {
      pool,
      tasks: new Map([[oneFile.id, oneFile]]),
      modelFor: scriptedCrew("oracle", ORACLE_CREW, { pricedAs: HAIKU }),
      runId: run.id,
      workerId: "rescuer",
    };
    const outcome = await waitFor("the run to finish", async () => {
      if ((await workOnce(options)) === null) await sleep(100);
      const now = await getRun(pool, run.id);
      return now.status === "running" ? undefined : now;
    });
    expect(outcome.status).toBe("approved");

    const steps = await stepsOf(run.id);
    const coder = steps.find((s) => s.role === "coder");
    expect(coder).toMatchObject({ status: "done", attempt: 2 });
    expect(steps.every((s) => s.status === "done")).toBe(true);

    const events = await listEvents(pool, run.id);
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "step_reclaimed",
        stepId: coder.id,
        data: { workerId: "rescuer", attempt: 2 },
      }),
    );
    // Each step committed once; the fix was written once, by the attempt that finished.
    const completed = events.filter((e) => e.kind === "step_completed").map((e) => e.stepId);
    expect(new Set(completed).size).toBe(completed.length);
    const artifacts = await readArtifacts(pool, run.id);
    expect(artifacts.get("patch:src/slugify.ts")?.version).toBe(1);
    expect((await gradePatch(oneFile, patchFrom(artifacts))).solved).toBe(true);

    // The dead worker's model call is still on the bill: run cost = every recorded call.
    const { rows: spend } = await pool.query(
      "select attempt, sum(cost_usd)::float as usd from spend where step_id = $1 group by attempt order by attempt",
      [coder.id],
    );
    expect(spend.map((r) => r.attempt)).toEqual([1, 2]);
    const { rows: total } = await pool.query(
      "select sum(cost_usd)::float as usd from spend where run_id = $1",
      [run.id],
    );
    expect(outcome.costUsd).toBeCloseTo(total[0].usd, 6);
    expect(outcome.costUsd).toBeGreaterThan(spentByDeadWorker);
  }, 60_000);

  it("acknowledges a repeated completion without applying it twice", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: "m",
      budgetUsd: 1,
      maxRounds: 3,
    });
    const step = await claimStep(pool, "w", 60_000, run.id);
    if (!step) throw new Error("no step");
    const plan = { subtasks: [{ files: ["src/slugify.ts"], instructions: "x" }] };
    const completion = {
      output: { plan },
      writes: [{ key: "plan", value: plan, expectedVersion: 0 }],
    };
    expect(await completeStep(pool, step, completion, crewTransition)).toBe("completed");
    // Say the acknowledgement was lost and the worker sends the same completion again.
    expect(await completeStep(pool, step, completion, crewTransition)).toBe("duplicate");
    expect((await readArtifacts(pool, run.id)).get("plan")?.version).toBe(1);
    expect((await stepsOf(run.id)).filter((s) => s.role === "coder")).toHaveLength(1);
  });

  it("records each model call's spend once, even if the write is repeated", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: HAIKU,
      budgetUsd: 1,
      maxRounds: 3,
    });
    const step = await claimStep(pool, "w", 60_000, run.id);
    if (!step) throw new Error("no step");
    expect(await recordSpend(pool, step, 1, HAIKU, 0.002)).toMatchObject({
      recorded: true,
      runCostUsd: 0.002,
    });
    expect(await recordSpend(pool, step, 1, HAIKU, 0.002)).toMatchObject({
      recorded: false,
      runCostUsd: 0.002,
    });
    expect(await recordSpend(pool, step, 2, HAIKU, 0.001)).toMatchObject({ runCostUsd: 0.003 });
    const { rows } = await pool.query("select cost_usd from steps where id = $1", [step.id]);
    expect(Number(rows[0].cost_usd)).toBeCloseTo(0.003);
  });

  it("stops a step at its next model call once its lease is gone", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: "m",
      budgetUsd: 1,
      maxRounds: 3,
    });
    const step = await claimStep(pool, "slow", 150, run.id);
    if (!step) throw new Error("no step");
    let calls = 0;
    const stealing: ScriptedPolicy = async () => {
      calls++;
      // Another worker takes the step over while this call is in flight.
      await pool.query(
        "update steps set attempt = attempt + 1, lease_owner = 'thief' where id = $1",
        [step.id],
      );
      await sleep(300);
      return { toolCalls: [{ name: "list_files", input: {} }] };
    };
    const outcome = await processStep(
      {
        pool,
        tasks: new Map([[oneFile.id, oneFile]]),
        modelFor: () => createScriptedModel("stealing", stealing),
      },
      step,
      150,
    );
    expect(outcome).toBe("lease_lost");
    expect(calls).toBe(1);
    const { rows } = await pool.query("select count(*)::int as n from spend where step_id = $1", [
      step.id,
    ]);
    expect(rows[0].n).toBe(1);
  });

  it("ends the run out of budget as soon as a model call crosses it, mid-step", async () => {
    const run = await createRun(pool, {
      taskId: oneFile.id,
      model: HAIKU,
      budgetUsd: 0.000001,
      maxRounds: 3,
    });
    let calls = 0;
    const counting: ScriptedPolicy = () => {
      calls++;
      return { toolCalls: [{ name: "list_files", input: {} }] };
    };
    const outcome = await workOnce({
      pool,
      tasks: new Map([[oneFile.id, oneFile]]),
      modelFor: () => createScriptedModel("counting", counting, { pricedAs: HAIKU }),
      runId: run.id,
    });
    expect(outcome).toBe("stopped");
    expect(calls).toBe(1);
    const after = await getRun(pool, run.id);
    expect(after.status).toBe("out_of_budget");
    expect(after.costUsd).toBeGreaterThan(0);
  });

  it("sends the round back to the planner when a coder needs a file nobody owns", async () => {
    const result = await runCrew(twoFiles, {
      pool,
      modelFor: scriptedCrew("replan", REPLAN_CREW),
      budgetUsd: 1,
    });
    expect(result.run.status).toBe("approved");
    expect(result.rounds).toBe(2);
    expect((await gradePatch(twoFiles, result.patch)).solved).toBe(true);

    const steps = await stepsOf(result.run.id);
    expect(steps.map((s) => `${s.round}:${s.role}:${s.subtask}`)).toEqual([
      "1:planner:0",
      "1:coder:0",
      "2:planner:0",
      "2:coder:0",
      "2:coder:1",
      "2:tester:0",
      "2:reviewer:0",
    ]);
    const firstCoder = steps[1];
    expect(firstCoder.output.request).toEqual({
      files: ["src/merge.ts"],
      reason: "The fix also needs these.",
    });
    expect(steps[2].input.requests).toEqual([
      { files: ["src/merge.ts"], reason: "The fix also needs these.", subtask: 0 },
    ]);
    // The plan is shared state: the re-plan is version 2, and round 1's change was kept.
    const artifacts = await readArtifacts(pool, result.run.id);
    expect(artifacts.get("plan")?.version).toBe(2);
    expect(artifacts.get("patch:src/overlap.ts")?.version).toBe(1);
  });

  it("rejects the run when coders still need files after the last round", async () => {
    const result = await runCrew(twoFiles, {
      pool,
      modelFor: scriptedCrew("replan", REPLAN_CREW),
      budgetUsd: 1,
      maxRounds: 1,
    });
    expect(result.run.status).toBe("rejected");
    const events = await listEvents(pool, result.run.id);
    expect(events.at(-1)?.data).toMatchObject({
      status: "rejected",
      reason: "coders still needed files after 1 rounds",
    });
  });

  it("retries a failing model, then falls back to another, and logs both", async () => {
    let primaryCalls = 0;
    const overloaded: ChatModel = {
      id: "anthropic:claude-haiku-5-5",
      complete: async () => {
        primaryCalls++;
        throw new ModelHttpError("Anthropic", 529, "overloaded");
      },
    };
    const result = await runCrew(oneFile, {
      pool,
      modelFor: () => overloaded,
      fallbackFor: scriptedCrew("oracle", ORACLE_CREW),
      retry: { retries: 1, baseDelayMs: 1, maxDelayMs: 1 },
      budgetUsd: 1,
    });
    expect(result.run.status).toBe("approved");
    // One call and one retry per step, then the step stays on the fallback.
    const steps = await stepsOf(result.run.id);
    expect(primaryCalls).toBe(2 * steps.length);
    const kinds = (await listEvents(pool, result.run.id)).map((e) => e.kind);
    expect(kinds.filter((k) => k === "model_retry")).toHaveLength(steps.length);
    expect(kinds.filter((k) => k === "model_fallback")).toHaveLength(steps.length);
    expect(kinds).not.toContain("step_retry");
  });
});
