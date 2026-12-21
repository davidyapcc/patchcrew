// The orchestrator: plain code, no model. crewTransition decides the next steps when one finishes;
// workers claim steps, run their role and commit the result; runCrew drives one task to an outcome.
import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { Budget, TurnRecord } from "../agents/loop.ts";
import { createResilientModel, type RetryPolicy } from "../models/resilient.ts";
import type { ChatModel, Usage } from "../models/types.ts";
import { addUsage, ZERO_USAGE } from "../models/types.ts";
import type { TestRunResult } from "../sandbox/runner.ts";
import type { Patch } from "../sandbox/workspace.ts";
import type { Task } from "../tasks/tasks.ts";
import { ATTR, contextFromTraceParent, currentTraceParent, inSpan } from "../telemetry/tracing.ts";
import {
  DEFAULT_ROLE_BUDGET,
  executeStep,
  type FileRequest,
  type Plan,
  patchFrom,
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
  logEvent,
  type NewStep,
  type Role,
  type RunRow,
  type RunStatus,
  readArtifacts,
  recordSpend,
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
      if (!round.every((s) => s.status === "done")) return;
      // A coder that needs a file nobody owns sends the round back to the planner.
      const requests = round.flatMap((s) => {
        const request = (s.output as { request?: FileRequest }).request;
        return request ? [{ ...request, subtask: s.subtask }] : [];
      });
      if (requests.length === 0) {
        await next([{ round: step.round, role: "tester" }]);
      } else if (step.round >= run.maxRounds) {
        await tx.finishRun(
          run.id,
          "rejected",
          `coders still needed files after ${run.maxRounds} rounds`,
        );
      } else {
        await next([{ round: step.round + 1, role: "planner", input: { requests } }]);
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
    input: {
      ...subtask,
      others: plan.subtasks.filter((_, i) => i !== index).flatMap((s) => s.files),
      ...(feedback ? { feedback } : {}),
    },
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
  /** Retry transient model errors with backoff (and fall back, if fallbackFor is set). */
  readonly retry?: RetryPolicy;
  /** A second model to move to when the primary keeps failing. */
  readonly fallbackFor?: (role: Role, task: Task) => ChatModel;
}

/** The run spent its budget while a step was working: stop the step and end the run. */
class RunOverBudgetError extends Error {
  constructor(spent: number, budget: number) {
    super(`spent ${spent} of ${budget} USD`);
    this.name = "RunOverBudgetError";
  }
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
  const run = await getRun(options.pool, claimed.runId);
  // The step joins the run's trace, even when this worker is another process.
  return inSpan(
    `crew.step ${claimed.role}`,
    {
      [ATTR.runId]: run.id,
      [ATTR.taskId]: run.taskId,
      [ATTR.stepId]: claimed.id,
      [ATTR.role]: claimed.role,
      [ATTR.round]: claimed.round,
      [ATTR.subtask]: claimed.subtask,
      [ATTR.attempt]: claimed.attempt,
      [ATTR.workerId]: claimed.workerId,
      "patchcrew.step.reclaimed": claimed.reclaimed,
    },
    async (span) => {
      const outcome = await runStep(options, claimed, leaseMs, run);
      span.setAttribute(ATTR.outcome, outcome);
      return outcome;
    },
    contextFromTraceParent(run.traceParent),
  );
}

async function runStep(
  options: WorkerOptions,
  claimed: ClaimedStep,
  leaseMs: number,
  run: RunRow,
): Promise<StepOutcome> {
  const { pool } = options;
  const remaining = run.budgetUsd - run.costUsd;
  if (remaining <= 0) {
    await stopRun(pool, claimed, "out_of_budget", `spent ${run.costUsd} of ${run.budgetUsd} USD`);
    return "stopped";
  }
  const task = options.tasks.get(run.taskId);
  if (!task) throw new Error(`Worker has no task ${run.taskId}`);

  // Keep the lease while the model works. Once a heartbeat finds the lease gone, the step stops
  // at its next model call instead of paying for work that can no longer be committed.
  let leaseLost = false;
  const timer = setInterval(
    () => {
      heartbeat(pool, claimed, leaseMs)
        .then((held) => {
          if (!held) leaseLost = true;
        })
        .catch(() => {});
    },
    Math.max(50, Math.floor(leaseMs / 3)),
  );
  const onTurn = async (record: TurnRecord) => {
    // Recorded first: the money is spent whether or not this step survives.
    const spend = await recordSpend(pool, claimed, record.turn, record.model, record.costUsd);
    if (leaseLost) throw new LeaseLostError(claimed.id, claimed.attempt);
    if (spend.runCostUsd >= spend.budgetUsd) {
      throw new RunOverBudgetError(spend.runCostUsd, spend.budgetUsd);
    }
  };
  try {
    const roleBudget = options.roleBudget ?? DEFAULT_ROLE_BUDGET;
    const completion = await executeStep({
      task,
      run,
      step: claimed,
      artifacts: await readArtifacts(pool, run.id),
      model: stepModel(options, claimed, task),
      budget: { ...roleBudget, maxUsd: Math.min(roleBudget.maxUsd, remaining) },
      onTurn,
      ...(options.runTests ? { runTests: options.runTests } : {}),
    });
    await completeStep(pool, claimed, completion, crewTransition);
    return "completed";
  } catch (error) {
    if (error instanceof LeaseLostError) return "lease_lost";
    if (error instanceof RunOverBudgetError) {
      try {
        await stopRun(pool, claimed, "out_of_budget", error.message);
      } catch (stopError) {
        if (stopError instanceof LeaseLostError) return "lease_lost";
        throw stopError;
      }
      return "stopped";
    }
    return failStep(pool, claimed, (error as Error).message);
  } finally {
    clearInterval(timer);
  }
}

/** The step's model, wrapped for retries and fallback when configured; retries are logged. */
function stepModel(options: WorkerOptions, step: ClaimedStep, task: Task): ChatModel {
  const primary = options.modelFor(step.role, task);
  if (!options.retry && !options.fallbackFor) return primary;
  const fallback = options.fallbackFor?.(step.role, task);
  return createResilientModel({
    primary,
    ...(fallback ? { fallback } : {}),
    retry: options.retry ?? { retries: 0, baseDelayMs: 0, maxDelayMs: 0 },
    onEvent: ({ kind, ...data }) => logEvent(options.pool, step.runId, step.id, kind, data),
  });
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
export function runCrew(task: Task, options: CrewOptions): Promise<CrewResult> {
  return inSpan("crew.run", { [ATTR.taskId]: task.id }, async (span) => {
    const result = await crewRun(task, options);
    span.setAttributes({
      [ATTR.runId]: result.run.id,
      [ATTR.outcome]: result.run.status,
      [ATTR.costUsd]: result.run.costUsd,
      "patchcrew.rounds": result.rounds,
    });
    return result;
  });
}

async function crewRun(task: Task, options: CrewOptions): Promise<CrewResult> {
  const created = await createRun(options.pool, {
    taskId: task.id,
    model: options.modelFor("coder", task).id,
    budgetUsd: options.budgetUsd,
    maxRounds: options.maxRounds ?? 3,
    traceParent: currentTraceParent(),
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
