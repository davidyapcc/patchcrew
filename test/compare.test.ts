import { describe, expect, it } from "vitest";
import {
  compareReports,
  formatComparisonMarkdown,
  median,
  summarise,
} from "../src/bench/compare.ts";
import { idlePolicy, oraclePolicy } from "../src/bench/policies.ts";
import {
  type BenchmarkReport,
  formatReportMarkdown,
  runBenchmark,
  singleAgentRunner,
  type TaskResult,
} from "../src/bench/run.ts";
import { createScriptedModel } from "../src/models/scripted.ts";
import { ZERO_USAGE } from "../src/models/types.ts";
import { loadTasks } from "../src/tasks/tasks.ts";

const tasks = (await loadTasks()).filter((t) => ["001", "002"].some((p) => t.id.startsWith(p)));

function result(taskId: string, solved: boolean, costUsd: number, turns: number): TaskResult {
  return {
    taskId,
    repeat: 1,
    solved,
    stopReason: solved ? "approved" : "rejected",
    turns,
    toolCalls: turns,
    usage: { ...ZERO_USAGE, inputTokens: 100, outputTokens: 10 },
    costUsd,
    rounds: 1,
    durationMs: 2_000,
    gradingTests: { passed: 1, failed: solved ? 0 : 1 },
    filesChanged: [],
    isolation: "netns",
  };
}

function report(
  mode: "single" | "crew",
  results: TaskResult[],
  stoppedEarly = false,
): BenchmarkReport {
  return {
    mode,
    model: "anthropic:claude-haiku-5-5",
    startedAt: "2026-12-19T00:00:00.000Z",
    results,
    solved: results.filter((r) => r.solved).length,
    total: results.length,
    repeats: 1,
    costUsd: results.reduce((s, r) => s + r.costUsd, 0),
    stoppedEarly,
  };
}

describe("crew vs single comparison", () => {
  it("takes the median of odd and even lists, and of nothing", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
  });

  it("summarises pass rate and cost per solved run", () => {
    const s = summarise([result("a", true, 0.01, 4), result("b", false, 0.03, 8)]);
    expect(s).toMatchObject({ runs: 2, solved: 1, passRate: 0.5, medianTurns: 6, tokensIn: 200 });
    expect(s.usdPerSolved).toBeCloseTo(0.04);
    expect(summarise([result("a", false, 0.01, 1)]).usdPerSolved).toBeNull();
    expect(summarise([]).passRate).toBe(0);
  });

  it("counts cached input in tokens in, as Anthropic reports most input as cache reads and writes", () => {
    const cached: TaskResult = {
      ...result("a", true, 0.01, 4),
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 300, cacheWriteTokens: 90 },
    };
    expect(summarise([cached])).toMatchObject({ tokensIn: 400, tokensOut: 5 });
    expect(formatReportMarkdown(report("single", [cached]))).toContain("| 400/5 |");
  });

  it("splits tasks by how many files their fix touches", () => {
    const single = report("single", [
      result("001-slugify", true, 0.01, 5),
      result("002-booking-ranges", false, 0.02, 9),
    ]);
    const crew = report("crew", [
      result("001-slugify", true, 0.02, 8),
      result("002-booking-ranges", true, 0.03, 12),
    ]);
    const c = compareReports(single, crew, tasks);
    expect(c.multiFile.single).toMatchObject({ runs: 1, solved: 0 });
    expect(c.multiFile.crew).toMatchObject({ runs: 1, solved: 1 });
    expect(c.singleFile.crew.solved).toBe(1);

    const markdown = formatComparisonMarkdown(single, crew, tasks);
    expect(markdown).toContain("| single agent | 1/2 (50%) | 0.0300 | 0.0300 | 7 |");
    expect(markdown).toContain("| crew | 1/1 (100%) | 0.0300 | 0.0300 | 12 |");
    expect(markdown).toContain("| 002-booking-ranges | 2 | 0/1 | 1/1 | 0.0200 | 0.0300 | 1 |");
    expect(markdown).not.toContain("Stopped early");
  });

  it("flags a mode that stopped at the spend cap, and leaves out tasks neither ran", () => {
    const single = report("single", [result("001-slugify", true, 0.01, 5)], true);
    const crew = report("crew", [result("001-slugify", false, 0.01, 5)]);
    const markdown = formatComparisonMarkdown(single, crew, tasks);
    expect(markdown).toContain("Stopped early at the spend cap: single.");
    expect(markdown).not.toContain("| 002-booking-ranges |");
    expect(markdown).toContain("| crew | 0/1 (0%) | 0.0100 | n/a |");
  });

  it("repeats every task and numbers the passes", async () => {
    const repeated = await runBenchmark({
      tasks,
      mode: "single",
      model: "scripted:oracle",
      repeats: 2,
      runAgent: singleAgentRunner((task) => createScriptedModel("oracle", oraclePolicy(task))),
    });
    expect(repeated.results.map((r) => `${r.taskId}#${r.repeat}`)).toEqual([
      "001-slugify#1",
      "002-booking-ranges#1",
      "001-slugify#2",
      "002-booking-ranges#2",
    ]);
    expect(repeated.repeats).toBe(2);
    expect(formatReportMarkdown(repeated)).toContain("| 001-slugify | 2 | yes |");
    const idle = await runBenchmark({
      tasks,
      mode: "single",
      model: "scripted:idle",
      runAgent: singleAgentRunner(() => createScriptedModel("idle", idlePolicy)),
    });
    expect(formatComparisonMarkdown(repeated, { ...idle, mode: "crew" }, tasks)).toContain(
      "2 run(s) per task per mode",
    );
  });
});
