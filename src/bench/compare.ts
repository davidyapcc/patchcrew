// Puts a single-agent report and a crew report for the same tasks and model side by side: overall,
// split by tasks whose fix touches one file or several (where a crew should help, if anywhere),
// and per task. The numbers are what they are; the write-up says what they mean.
import { totalInputTokens } from "../models/types.ts";
import type { Task } from "../tasks/tasks.ts";
import type { BenchmarkReport, TaskResult } from "./run.ts";

export interface ModeSummary {
  readonly runs: number;
  readonly solved: number;
  /** Solved runs / runs, 0 to 1. */
  readonly passRate: number;
  readonly costUsd: number;
  /** Total spend / solved runs; null when nothing was solved. */
  readonly usdPerSolved: number | null;
  readonly medianTurns: number;
  readonly medianSeconds: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
}

export function summarise(results: readonly TaskResult[]): ModeSummary {
  const solved = results.filter((r) => r.solved).length;
  const costUsd = results.reduce((sum, r) => sum + r.costUsd, 0);
  return {
    runs: results.length,
    solved,
    passRate: results.length === 0 ? 0 : solved / results.length,
    costUsd,
    usdPerSolved: solved === 0 ? null : costUsd / solved,
    medianTurns: median(results.map((r) => r.turns)),
    medianSeconds: median(results.map((r) => r.durationMs / 1000)),
    tokensIn: results.reduce((sum, r) => sum + totalInputTokens(r.usage), 0),
    tokensOut: results.reduce((sum, r) => sum + r.usage.outputTokens, 0),
  };
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

export interface Comparison {
  readonly model: string;
  readonly single: ModeSummary;
  readonly crew: ModeSummary;
  readonly singleFile: { readonly single: ModeSummary; readonly crew: ModeSummary };
  readonly multiFile: { readonly single: ModeSummary; readonly crew: ModeSummary };
}

export function compareReports(
  single: BenchmarkReport,
  crew: BenchmarkReport,
  tasks: readonly Task[],
): Comparison {
  const multi = new Set(tasks.filter((t) => t.touches.length > 1).map((t) => t.id));
  const split = (results: readonly TaskResult[], wantMulti: boolean) =>
    summarise(results.filter((r) => multi.has(r.taskId) === wantMulti));
  return {
    model: crew.model,
    single: summarise(single.results),
    crew: summarise(crew.results),
    singleFile: { single: split(single.results, false), crew: split(crew.results, false) },
    multiFile: { single: split(single.results, true), crew: split(crew.results, true) },
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const usd = (x: number | null) => (x === null ? "n/a" : x.toFixed(4));

function row(label: string, s: ModeSummary): string {
  return `| ${label} | ${s.solved}/${s.runs} (${pct(s.passRate)}) | ${usd(s.costUsd)} | ${usd(s.usdPerSolved)} | ${s.medianTurns} | ${s.tokensIn}/${s.tokensOut} | ${s.medianSeconds.toFixed(1)} |`;
}

export function formatComparisonMarkdown(
  single: BenchmarkReport,
  crew: BenchmarkReport,
  tasks: readonly Task[],
): string {
  const c = compareReports(single, crew, tasks);
  const header = [
    "| Mode | Solved | USD | USD per solved | Median turns | Tokens in/out | Median seconds |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  const lines = [
    `# Crew vs single agent on ${c.model}`,
    "",
    `Same tasks, same model, same budget per task. ${single.repeats} run(s) per task per mode. Pass = the hidden tests pass on the agent's patch.`,
    "",
    "## All tasks",
    "",
    ...header,
    row("single agent", c.single),
    row("crew", c.crew),
    "",
    "## Fixes that touch one file",
    "",
    ...header,
    row("single agent", c.singleFile.single),
    row("crew", c.singleFile.crew),
    "",
    "## Fixes that touch several files",
    "",
    ...header,
    row("single agent", c.multiFile.single),
    row("crew", c.multiFile.crew),
    "",
    "## Per task",
    "",
    "| Task | Files | Single solved | Crew solved | Single USD | Crew USD | Crew rounds |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const task of tasks) {
    const s = single.results.filter((r) => r.taskId === task.id);
    const k = crew.results.filter((r) => r.taskId === task.id);
    if (s.length === 0 && k.length === 0) continue;
    const solved = (rs: readonly TaskResult[]) =>
      `${rs.filter((r) => r.solved).length}/${rs.length}`;
    const spend = (rs: readonly TaskResult[]) =>
      rs.reduce((sum, r) => sum + r.costUsd, 0).toFixed(4);
    const rounds = k.map((r) => r.rounds ?? 0).join(", ") || "-";
    lines.push(
      `| ${task.id} | ${task.touches.length} | ${solved(s)} | ${solved(k)} | ${spend(s)} | ${spend(k)} | ${rounds} |`,
    );
  }
  const stopped = [single, crew].filter((r) => r.stoppedEarly).map((r) => r.mode);
  if (stopped.length > 0) {
    lines.push("", `Stopped early at the spend cap: ${stopped.join(", ")}. Compare with care.`);
  }
  return `${lines.join("\n")}\n`;
}
