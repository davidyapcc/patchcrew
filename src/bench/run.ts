// Runs an agent over benchmark tasks, grades each patch with the hidden tests and summarises.

import type { Budget, LoopStopReason } from "../agents/loop.ts";
import { type AgentRunResult, runSingleAgent } from "../agents/single.ts";
import type { ChatModel, Usage } from "../models/types.ts";
import type { NetworkIsolation } from "../sandbox/runner.ts";
import { gradePatch, type Task } from "../tasks/tasks.ts";

export type AgentMode = "single";

export interface TaskResult {
  readonly taskId: string;
  readonly solved: boolean;
  readonly stopReason: LoopStopReason;
  readonly turns: number;
  readonly toolCalls: number;
  readonly usage: Usage;
  readonly costUsd: number;
  readonly durationMs: number;
  /** Grading run: the original visible tests plus the hidden ones. */
  readonly gradingTests: { readonly passed: number; readonly failed: number };
  readonly filesChanged: readonly string[];
  readonly isolation: NetworkIsolation;
  readonly error?: string;
}

export interface BenchmarkReport {
  readonly mode: AgentMode;
  readonly model: string;
  readonly startedAt: string;
  readonly results: readonly TaskResult[];
  readonly solved: number;
  readonly total: number;
  readonly costUsd: number;
  /** True when the run stopped before the last task because it hit `maxTotalUsd`. */
  readonly stoppedEarly: boolean;
}

export interface BenchmarkOptions {
  readonly tasks: readonly Task[];
  /** A fresh model per task, so scripted policies can depend on the task. */
  readonly modelFor: (task: Task) => ChatModel;
  readonly mode?: AgentMode;
  readonly budget?: Budget;
  /** Spend cap for the whole run, checked before each task. */
  readonly maxTotalUsd?: number;
  readonly onResult?: (result: TaskResult) => void;
}

export async function runBenchmark(options: BenchmarkOptions): Promise<BenchmarkReport> {
  const mode = options.mode ?? "single";
  const startedAt = new Date().toISOString();
  const results: TaskResult[] = [];
  let modelId = "";
  let spent = 0;
  let stoppedEarly = false;
  for (const task of options.tasks) {
    if (options.maxTotalUsd !== undefined && spent >= options.maxTotalUsd) {
      stoppedEarly = true;
      break;
    }
    const model = options.modelFor(task);
    modelId = model.id;
    const started = Date.now();
    const run: AgentRunResult = await runSingleAgent(
      task,
      model,
      options.budget ? { budget: options.budget } : {},
    );
    const grade = await gradePatch(task, run.patch);
    const result: TaskResult = {
      taskId: task.id,
      solved: grade.solved,
      stopReason: run.loop.stopReason,
      turns: run.loop.turns,
      toolCalls: run.loop.toolCalls,
      usage: run.loop.usage,
      costUsd: run.loop.costUsd,
      durationMs: Date.now() - started,
      gradingTests: { passed: grade.tests.passed, failed: grade.tests.failed },
      filesChanged: Object.keys(run.patch).sort(),
      isolation: grade.tests.isolation,
      ...(run.loop.error ? { error: run.loop.error } : {}),
    };
    results.push(result);
    spent += result.costUsd;
    options.onResult?.(result);
  }
  return {
    mode,
    model: modelId,
    startedAt,
    results,
    solved: results.filter((r) => r.solved).length,
    total: results.length,
    costUsd: spent,
    stoppedEarly,
  };
}

export function formatReportMarkdown(report: BenchmarkReport): string {
  const lines = [
    `# Benchmark: ${report.mode} agent on ${report.model}`,
    "",
    `Started ${report.startedAt}. Solved **${report.solved}/${report.total}**, total cost USD ${report.costUsd.toFixed(4)}.${report.stoppedEarly ? " Stopped early at the spend cap." : ""}`,
    "",
    "| Task | Solved | Stop | Turns | Tool calls | Tests passed (visible + hidden) | Tokens in/out | USD | Seconds |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of report.results) {
    lines.push(
      `| ${r.taskId} | ${r.solved ? "yes" : "no"} | ${r.stopReason} | ${r.turns} | ${r.toolCalls} | ${r.gradingTests.passed}/${r.gradingTests.passed + r.gradingTests.failed} | ${r.usage.inputTokens}/${r.usage.outputTokens} | ${r.costUsd.toFixed(4)} | ${(r.durationMs / 1000).toFixed(1)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}
