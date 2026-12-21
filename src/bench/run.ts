// Runs an agent (single or crew) over benchmark tasks, grades each patch with the hidden tests and
// summarises. Both modes report the same fields so they can be compared row by row.
import type { Budget } from "../agents/loop.ts";
import { runSingleAgent } from "../agents/single.ts";
import { type CrewOptions, runCrew } from "../crew/orchestrator.ts";
import { type ChatModel, totalInputTokens, type Usage } from "../models/types.ts";
import type { NetworkIsolation } from "../sandbox/runner.ts";
import type { Patch } from "../sandbox/workspace.ts";
import { gradePatch, type Task } from "../tasks/tasks.ts";
import { ATTR, inSpan } from "../telemetry/tracing.ts";

export type AgentMode = "single" | "crew";

/** What one agent run produced, before grading. */
export interface AgentOutcome {
  readonly patch: Patch;
  /** Loop stop reason (single) or run status (crew). */
  readonly stopReason: string;
  readonly turns: number;
  readonly toolCalls: number;
  readonly usage: Usage;
  readonly costUsd: number;
  /** Review rounds (crew only). */
  readonly rounds?: number;
  readonly error?: string;
}

export type AgentRunner = (task: Task) => Promise<AgentOutcome>;

export function singleAgentRunner(
  modelFor: (task: Task) => ChatModel,
  budget?: Budget,
): AgentRunner {
  return async (task) => {
    const run = await runSingleAgent(task, modelFor(task), budget ? { budget } : {});
    return {
      patch: run.patch,
      stopReason: run.loop.stopReason,
      turns: run.loop.turns,
      toolCalls: run.loop.toolCalls,
      usage: run.loop.usage,
      costUsd: run.loop.costUsd,
      ...(run.loop.error ? { error: run.loop.error } : {}),
    };
  };
}

export function crewRunner(options: CrewOptions): AgentRunner {
  return async (task) => {
    const result = await runCrew(task, options);
    return {
      patch: result.patch,
      stopReason: result.run.status,
      turns: result.turns,
      toolCalls: result.toolCalls,
      usage: result.usage,
      costUsd: result.run.costUsd,
      rounds: result.rounds,
    };
  };
}

export interface TaskResult extends Omit<AgentOutcome, "patch"> {
  readonly taskId: string;
  /** Which pass over the tasks this was, from 1 (see BenchmarkOptions.repeats). */
  readonly repeat: number;
  readonly solved: boolean;
  readonly durationMs: number;
  /** Grading run: the original visible tests plus the hidden ones. */
  readonly gradingTests: { readonly passed: number; readonly failed: number };
  readonly filesChanged: readonly string[];
  readonly isolation: NetworkIsolation;
}

export interface BenchmarkReport {
  readonly mode: AgentMode;
  readonly model: string;
  readonly startedAt: string;
  readonly results: readonly TaskResult[];
  readonly solved: number;
  readonly total: number;
  readonly repeats: number;
  readonly costUsd: number;
  /** True when the run stopped before the last task because it hit `maxTotalUsd`. */
  readonly stoppedEarly: boolean;
}

export interface BenchmarkOptions {
  readonly tasks: readonly Task[];
  readonly mode: AgentMode;
  readonly model: string;
  readonly runAgent: AgentRunner;
  /** Spend cap for the whole run, checked before each task. */
  readonly maxTotalUsd?: number;
  /** Passes over the task list; live models vary run to run, so compare more than one. */
  readonly repeats?: number;
  readonly onResult?: (result: TaskResult) => void;
}

export async function runBenchmark(options: BenchmarkOptions): Promise<BenchmarkReport> {
  const startedAt = new Date().toISOString();
  const results: TaskResult[] = [];
  let spent = 0;
  let stoppedEarly = false;
  const repeats = options.repeats ?? 1;
  const queue = Array.from({ length: repeats }, (_, i) =>
    options.tasks.map((task) => ({ task, repeat: i + 1 })),
  ).flat();
  for (const { task, repeat } of queue) {
    if (options.maxTotalUsd !== undefined && spent >= options.maxTotalUsd) {
      stoppedEarly = true;
      break;
    }
    const result = await inSpan(
      "bench.task",
      { [ATTR.taskId]: task.id, "patchcrew.mode": options.mode, "patchcrew.repeat": repeat },
      async (span) => {
        const done = await runOne(options, task, repeat);
        span.setAttributes({ "patchcrew.solved": done.solved, [ATTR.costUsd]: done.costUsd });
        return done;
      },
    );
    results.push(result);
    spent += result.costUsd;
    options.onResult?.(result);
  }
  return {
    mode: options.mode,
    model: options.model,
    startedAt,
    results,
    solved: results.filter((r) => r.solved).length,
    total: results.length,
    repeats,
    costUsd: spent,
    stoppedEarly,
  };
}

async function runOne(options: BenchmarkOptions, task: Task, repeat: number): Promise<TaskResult> {
  const started = Date.now();
  const { patch, ...outcome } = await options.runAgent(task);
  const grade = await gradePatch(task, patch);
  return {
    ...outcome,
    taskId: task.id,
    repeat,
    solved: grade.solved,
    durationMs: Date.now() - started,
    gradingTests: { passed: grade.tests.passed, failed: grade.tests.failed },
    filesChanged: Object.keys(patch).sort(),
    isolation: grade.tests.isolation,
  };
}

export function formatReportMarkdown(report: BenchmarkReport): string {
  const crew = report.mode === "crew";
  const many = report.repeats > 1;
  const lines = [
    `# Benchmark: ${report.mode === "crew" ? "crew" : "single agent"} on ${report.model}`,
    "",
    `Started ${report.startedAt}. Solved **${report.solved}/${report.total}**, total cost USD ${report.costUsd.toFixed(4)}.${report.stoppedEarly ? " Stopped early at the spend cap." : ""}`,
    "",
    `| Task |${many ? " Run |" : ""} Solved | Stop |${crew ? " Rounds |" : ""} Turns | Tool calls | Tests passed (visible + hidden) | Tokens in/out | USD | Seconds |`,
    `| --- |${many ? " --- |" : ""} --- | --- |${crew ? " --- |" : ""} --- | --- | --- | --- | --- | --- |`,
  ];
  for (const r of report.results) {
    lines.push(
      `| ${r.taskId} |${many ? ` ${r.repeat} |` : ""} ${r.solved ? "yes" : "no"} | ${r.stopReason} |${crew ? ` ${r.rounds ?? 0} |` : ""} ${r.turns} | ${r.toolCalls} | ${r.gradingTests.passed}/${r.gradingTests.passed + r.gradingTests.failed} | ${totalInputTokens(r.usage)}/${r.usage.outputTokens} | ${r.costUsd.toFixed(4)} | ${(r.durationMs / 1000).toFixed(1)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}
