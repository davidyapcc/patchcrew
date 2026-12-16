// CLI: pnpm bench --provider <scripted-oracle|scripted-idle|anthropic|ollama> [options]
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_BUDGET } from "../agents/loop.ts";
import { idlePolicy, oraclePolicy } from "../bench/policies.ts";
import { formatReportMarkdown, runBenchmark } from "../bench/run.ts";
import { createAnthropicModel, type Effort } from "../models/anthropic.ts";
import { createOllamaModel } from "../models/ollama.ts";
import { createScriptedModel } from "../models/scripted.ts";
import type { ChatModel } from "../models/types.ts";
import { loadTasks, type Task } from "../tasks/tasks.ts";

const { values } = parseArgs({
  options: {
    provider: { type: "string", default: "scripted-oracle" },
    model: { type: "string" },
    effort: { type: "string", default: "medium" },
    tasks: { type: "string" },
    "max-turns": { type: "string", default: String(DEFAULT_BUDGET.maxTurns) },
    "max-usd-per-task": { type: "string", default: String(DEFAULT_BUDGET.maxUsd) },
    "max-total-usd": { type: "string", default: "1" },
    "min-solved": { type: "string" },
    "max-solved": { type: "string" },
    out: { type: "string", default: "results" },
  },
});

function modelFactory(provider: string): (task: Task) => ChatModel {
  switch (provider) {
    case "scripted-oracle":
      return (task) => createScriptedModel("oracle", oraclePolicy(task));
    case "scripted-idle":
      return () => createScriptedModel("idle", idlePolicy);
    case "anthropic": {
      const model = createAnthropicModel({
        ...(values.model ? { model: values.model } : {}),
        effort: values.effort as Effort,
      });
      return () => model;
    }
    case "ollama": {
      const model = createOllamaModel({
        ...(values.model ? { model: values.model } : {}),
        ...(process.env.OLLAMA_BASE_URL ? { baseUrl: process.env.OLLAMA_BASE_URL } : {}),
      });
      return () => model;
    }
    default:
      throw new Error(`Unknown provider: ${provider}`);
  }
}

const allTasks = await loadTasks();
const wanted = values.tasks?.split(",").map((id) => id.trim());
const tasks = wanted ? allTasks.filter((t) => wanted.some((w) => t.id.startsWith(w))) : allTasks;
if (tasks.length === 0) throw new Error(`No tasks match ${values.tasks}`);

const report = await runBenchmark({
  tasks,
  modelFor: modelFactory(values.provider),
  budget: {
    maxTurns: Number(values["max-turns"]),
    maxUsd: Number(values["max-usd-per-task"]),
    maxTokensPerTurn: DEFAULT_BUDGET.maxTokensPerTurn,
  },
  maxTotalUsd: Number(values["max-total-usd"]),
  onResult: (r) =>
    console.log(
      `${r.taskId}: ${r.solved ? "solved" : "not solved"} (${r.stopReason}, ${r.turns} turns, USD ${r.costUsd.toFixed(4)})`,
    ),
});

const stamp = report.startedAt.replace(/[:.]/g, "-");
const base = path.join(values.out, `${stamp}-${report.mode}-${report.model.replace(/[:/]/g, "_")}`);
await mkdir(values.out, { recursive: true });
await writeFile(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
await writeFile(`${base}.md`, formatReportMarkdown(report));
console.log(
  `\nSolved ${report.solved}/${report.total}, USD ${report.costUsd.toFixed(4)}. Wrote ${base}.md`,
);

if (values["min-solved"] !== undefined && report.solved < Number(values["min-solved"])) {
  console.error(`Gate failed: solved ${report.solved}, need at least ${values["min-solved"]}.`);
  process.exitCode = 1;
}
if (values["max-solved"] !== undefined && report.solved > Number(values["max-solved"])) {
  console.error(`Gate failed: solved ${report.solved}, expected at most ${values["max-solved"]}.`);
  process.exitCode = 1;
}
