// The orchestrator: plain code, no model. crewTransition decides the next steps when one finishes;
// workers claim steps, run their role and commit the result; runCrew drives one task to an outcome.
import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { Budget } from "../agents/loop.ts";
import type { ChatModel, Usage } from "../models/types.ts";
import { addUsage, ZERO_USAGE } from "../models/types.ts";
import type { TestRunResult } from "../sandbox/runner.ts";
import type { Patch } from "../sandbox/workspace.ts";
import type { Task } from "../tasks/tasks.ts";
import {
  DEFAULT_ROLE_BUDGET,
  executeStep,
  type Plan,
  patchFrom,
  StepError,
  type TestRunSummary,
} from "./roles.ts";
import {
  type ClaimedStep,
  claimStep,
  completeStep,
  createRun,
  failStep,
  getRun,
  heartbeat,
  LeaseLostError,
  type NewStep,
  type Role,
  type RunRow,
  type RunStatus,
  readArtifacts,
  stopRun,
  type Transition,
  withTransaction,
} from "./store.ts";

/** What happens after a step completes. Runs inside the completing transaction, run row locked. */
export const crewTransition: Transition = async (tx, run, step) => {
  const next = async (steps: NewStep[]) => {
    if (run.costUsd >= run.budgetUsd) {
      await tx.finishRun(run.id, "out_of_budget", `spent ${run.costUsd} of ${run.budgetUsd} USD`);
      return;
    }
    await tx.createSteps(run.id, steps);
  };
  const output = step.output as Record<string, unknown>;

  switch (step.role) {
    case "planner": {
      const plan = output.plan as Plan;
      await next(coderSteps(plan, step.round));
      return;
    }
    case "coder": {
      const steps = await tx.listSteps(run.id);
      const round = steps.filter((s) => s.round === step.round && s.role === "coder");
      if (round.every((s) => s.status === "done")) {
        await next([{ round: step.round, role: "tester" }]);
      }
      return;
    }
    case "tester":
      await next([
        {
          round: step.round,
          role: "reviewer",
          input: { testRun: output.testRun as TestRunSummary },
        },
      ]);
      return;
    case "reviewer": {
      if (output.approve === true) {
        await tx.finishRun(run.id, "approved", "reviewer approved");
        return;
      }
      if (step.round >= run.maxRounds) {
        await tx.finishRun(run.id, "rejected", `not approved after ${run.maxRounds} rounds`);
        return;
      }
      const plan = (await tx.readArtifacts(run.id)).get("plan")?.value as Plan;
      await next(coderSteps(plan, step.round + 1, String(output.feedback ?? "")));
      return;
    }
  }
};

function coderSteps(plan: Plan, round: number, feedback?: string): NewStep[] {
  return plan.subtasks.map((subtask, index) => ({
    round,
    role: "coder" as const,
    subtask: index,
    input: { ...subtask, ...(feedback ? { feedback } : {}) },
  }));
}

export interface WorkerOptions {
  readonly pool: pg.Pool;
  readonly workerId?: string;
  readonly tasks: ReadonlyMap<string, Task>;
  readonly modelFor: (role: Role, task: Task) => ChatModel;
  /** Only claim steps of this run (a benchmark drives one run at a time). */
  readonly runId?: string;
  readonly leaseMs?: number;
  readonly roleBudget?: Budget;
  readonly runTests?: (dir: string) => Promise<TestRunResult>;
}

export const DEFAULT_LEASE_MS = 60_000;

export type StepOutcome = "completed" | "retry" | "failed" | "lease_lost" | "stopped";

/** Claims one step and processes it. Returns null when there was nothing to claim. */
export async function workOnce(options: WorkerOptions): Promise<StepOutcome | null> {
  const workerId = options.workerId ?? `worker-${randomUUID().slice(0, 8)}`;
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const claimed = await claimStep(options.pool, workerId, leaseMs, options.runId);
  if (!claimed) return null;
  return processStep(options, claimed, leaseMs);
}

export async function processStep(
  options: WorkerOptions,
  claimed: ClaimedStep,
  leaseMs: number = options.leaseMs ?? DEFAULT_LEASE_MS,
): Promise<StepOutcome> {
  const { pool } = options;
  const run = await getRun(pool, claimed.runId);
  const remaining = run.budgetUsd - run.costUsd;
  if (remaining <= 0) {
    await stopRun(pool, claimed, "out_of_budget", `spent ${run.costUsd} of ${run.budgetUsd} USD`);
    return "stopped";
  }
  const task = options.tasks.get(run.taskId);
  if (!task) throw new Error(`Worker has no task ${run.taskId}`);

  // Keep the lease while the model works; completion is fenced either way.
  const timer = setInterval(
    () => {
      heartbeat(pool, claimed, leaseMs).catch(() => {});
    },
    Math.max(50, Math.floor(leaseMs / 3)),
  );
  try {
    const roleBudget = options.roleBudget ?? DEFAULT_ROLE_BUDGET;
    const completion = await executeStep({
      task,
      run,
      step: claimed,
      artifacts: await readArtifacts(pool, run.id),
      model: options.modelFor(claimed.role, task),
      budget: { ...roleBudget, maxUsd: Math.min(roleBudget.maxUsd, remaining) },
      ...(options.runTests ? { runTests: options.runTests } : {}),
    });
    await completeStep(pool, claimed, completion, crewTransition);
    return "completed";
  } catch (error) {
    if (error instanceof LeaseLostError) return "lease_lost";
    const cost = error instanceof StepError ? error.costUsd : 0;
    return failStep(pool, claimed, (error as Error).message, cost);
  } finally {
    clearInterval(timer);
  }
}

export interface CrewOptions extends Omit<WorkerOptions, "tasks" | "runId" | "workerId"> {
  readonly budgetUsd: number;
  readonly maxRounds?: number;
  /** Workers running at once; coders of one round run in parallel up to this many. */
  readonly concurrency?: number;
  readonly pollMs?: number;
  /** Give up on the run after this long. */
  readonly timeoutMs?: number;
}

export interface CrewResult {
  readonly run: RunRow;
  readonly patch: Patch;
  readonly rounds: number;
  readonly turns: number;
  readonly toolCalls: number;
  readonly usage: Usage;
  readonly steps: number;
}

/** Runs the crew on one task until the run ends: approved, rejected, out of budget or failed. */
export async function runCrew(task: Task, options: CrewOptions): Promise<CrewResult> {
  const created = await createRun(options.pool, {
    taskId: task.id,
    model: options.modelFor("coder", task).id,
    budgetUsd: options.budgetUsd,
    maxRounds: options.maxRounds ?? 3,
  });
  const tasks = new Map([[task.id, task]]);
  const deadline = Date.now() + (options.timeoutMs ?? 30 * 60_000);
  const pollMs = options.pollMs ?? 50;
  let status: RunStatus = "running";
  let crashed = false;

  const worker = async (index: number) => {
    const workerOptions: WorkerOptions = {
      ...options,
      tasks,
      runId: created.id,
      workerId: `worker-${index}-${randomUUID().slice(0, 6)}`,
    };
    while (status === "running" && !crashed) {
      let outcome: StepOutcome | null;
      try {
        outcome = await workOnce(workerOptions);
      } catch (error) {
        // Stop the other workers too; the caller sees the error.
        crashed = true;
        throw error;
      }
      if (outcome === null) await sleep(pollMs);
      if (crashed) return;
      status = (await getRun(options.pool, created.id)).status;
      if (status === "running" && Date.now() > deadline) {
        await withTransaction(options.pool, (tx) =>
          tx.finishRun(created.id, "failed", "timed out"),
        );
        status = "failed";
      }
    }
  };
  await Promise.all(Array.from({ length: options.concurrency ?? 2 }, (_, i) => worker(i)));

  const run = await getRun(options.pool, created.id);
  const artifacts = await readArtifacts(options.pool, run.id);
  const { rows } = await options.pool.query(
    "select round, output from steps where run_id = $1 and status = 'done'",
    [run.id],
  );
  let usage = ZERO_USAGE;
  let turns = 0;
  let toolCalls = 0;
  let rounds = 0;
  for (const row of rows) {
    const out = row.output as { turns?: number; toolCalls?: number; usage?: Usage };
    turns += out.turns ?? 0;
    toolCalls += out.toolCalls ?? 0;
    if (out.usage) usage = addUsage(usage, out.usage);
    rounds = Math.max(rounds, row.round);
  }
  return {
    run,
    patch: patchFrom(artifacts),
    rounds,
    turns,
    toolCalls,
    usage,
    steps: rows.length,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
