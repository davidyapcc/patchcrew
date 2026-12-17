import { describe, expect, it } from "vitest";
import { idlePolicy, oraclePolicy } from "../src/bench/policies.ts";
import { formatReportMarkdown, runBenchmark, singleAgentRunner } from "../src/bench/run.ts";
import { createScriptedModel } from "../src/models/scripted.ts";
import type { ChatModel } from "../src/models/types.ts";
import { loadTasks } from "../src/tasks/tasks.ts";

const tasks = await loadTasks();

describe("offline benchmark", () => {
  it("the oracle solves every task through the agent's own tools", async () => {
    const report = await runBenchmark({
      tasks,
      mode: "single",
      model: "scripted:oracle",
      runAgent: singleAgentRunner((task) => createScriptedModel("oracle", oraclePolicy(task))),
    });
    expect(report.solved).toBe(tasks.length);
    for (const result of report.results) {
      expect(result.stopReason).toBe("finished");
      const task = tasks.find((t) => t.id === result.taskId);
      expect(result.filesChanged).toEqual([...(task?.touches ?? [])].sort());
    }
  });

  it("an agent that changes nothing solves nothing", async () => {
    const report = await runBenchmark({
      tasks,
      mode: "single",
      model: "scripted:idle",
      runAgent: singleAgentRunner(() => createScriptedModel("idle", idlePolicy)),
    });
    expect(report.solved).toBe(0);
  });

  it("stops before the next task once the total spend cap is reached", async () => {
    const inner = createScriptedModel("idle", idlePolicy);
    const priced: ChatModel = {
      id: "anthropic:claude-haiku-5-5",
      complete: async (req) => ({
        ...(await inner.complete(req)),
        usage: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      }),
    };
    const seen: string[] = [];
    const report = await runBenchmark({
      tasks,
      mode: "single",
      model: priced.id,
      runAgent: singleAgentRunner(() => priced),
      maxTotalUsd: 0.15,
      onResult: (r) => seen.push(r.taskId),
    });
    expect(report.results).toHaveLength(2);
    expect(seen).toHaveLength(2);
    expect(report.stoppedEarly).toBe(true);
    expect(formatReportMarkdown(report)).toContain("Stopped early at the spend cap.");
  });

  it("formats a markdown table", async () => {
    const report = await runBenchmark({
      tasks: tasks.slice(0, 1),
      mode: "single",
      model: "scripted:oracle",
      runAgent: singleAgentRunner((task) => createScriptedModel("oracle", oraclePolicy(task))),
    });
    const md = formatReportMarkdown(report);
    expect(md).toContain("# Benchmark: single agent on scripted:oracle");
    expect(md).toContain("Solved **1/1**");
    expect(md).toMatch(/\| 001-slugify \| yes \| finished \| 5 \|/);
  });
});
