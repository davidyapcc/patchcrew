// CLI: pnpm bench --mode <single|crew|both> --provider <scripted-oracle|scripted-idle|scripted-replan|
// anthropic|ollama> [--repeats N] [--fallback-provider anthropic|ollama --fallback-model <id>]
// --mode both runs the single agent and the crew on the same tasks, splits --max-total-usd evenly
// between them, and writes a side-by-side comparison.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import { type Budget, DEFAULT_BUDGET } from "../agents/loop.ts";
import { formatComparisonMarkdown } from "../bench/compare.ts";
import {
  type AgentMode,
  type AgentRunner,
  type BenchmarkReport,
  crewRunner,
  formatReportMarkdown,
  runBenchmark,
  singleAgentRunner,
} from "../bench/run.ts";
import { loadMigrations, migrate } from "../db/migrate.ts";
import { DEFAULT_RETRY } from "../models/resilient.ts";
import { loadTasks, type Task } from "../tasks/tasks.ts";
import { setupTracingFromEnv } from "../telemetry/setup.ts";
import { crewModelFor, fallbackModel, SCRIPTED_PROVIDERS, singleModelFor } from "./providers.ts";

const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "single" },
    repeats: { type: "string", default: "1" },
    provider: { type: "string", default: "scripted-oracle" },
    model: { type: "string" },
    effort: { type: "string", default: "medium" },
    tasks: { type: "string" },
    concurrency: { type: "string", default: "2" },
    "max-rounds": { type: "string", default: "3" },
    "max-turns": { type: "string", default: String(DEFAULT_BUDGET.maxTurns) },
    "max-usd-per-task": { type: "string", default: String(DEFAULT_BUDGET.maxUsd) },
    "max-total-usd": { type: "string", default: "1" },
    "min-solved": { type: "string" },
    "max-solved": { type: "string" },
    out: { type: "string", default: "results" },
    "fallback-provider": { type: "string" },
    "fallback-model": { type: "string" },
  },
});

if (!["single", "crew", "both"].includes(values.mode)) {
  throw new Error(`Unknown mode: ${values.mode}`);
}
const modes: AgentMode[] = values.mode === "both" ? ["single", "crew"] : [values.mode as AgentMode];
const repeats = Number(values.repeats);
if (!Number.isInteger(repeats) || repeats < 1) throw new Error("--repeats must be 1 or more");

const flags = {
  provider: values.provider,
  model: values.model,
  effort: values.effort,
  fallbackProvider: values["fallback-provider"],
  fallbackModel: values["fallback-model"],
};
const live = !SCRIPTED_PROVIDERS.includes(values.provider);

const allTasks = await loadTasks();
const wanted = values.tasks?.split(",").map((id) => id.trim());
const tasks = wanted ? allTasks.filter((t) => wanted.some((w) => t.id.startsWith(w))) : allTasks;
if (tasks.length === 0) throw new Error(`No tasks match ${values.tasks}`);

const budget: Budget = {
  maxTurns: Number(values["max-turns"]),
  maxUsd: Number(values["max-usd-per-task"]),
  maxTokensPerTurn: DEFAULT_BUDGET.maxTokensPerTurn,
};

let pool: pg.Pool | undefined;

async function crewPool(): Promise<pg.Pool> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("Crew mode needs DATABASE_URL (see README).");
  const created = new pg.Pool({ connectionString });
  const client = await created.connect();
  try {
    await migrate(client, await loadMigrations());
  } finally {
    client.release();
  }
  return created;
}

async function runnerFor(mode: AgentMode): Promise<{ runAgent: AgentRunner; modelId: string }> {
  if (mode === "single") {
    const modelFor = singleModelFor(flags);
    return {
      runAgent: singleAgentRunner(modelFor, budget),
      modelId: modelFor(tasks[0] as Task).id,
    };
  }
  pool ??= await crewPool();
  const modelFor = crewModelFor(flags);
  const fallback = fallbackModel(flags);
  return {
    modelId: modelFor("coder", tasks[0] as Task).id,
    runAgent: crewRunner({
      pool,
      modelFor,
      // The whole crew gets the budget the single agent gets for the task.
      budgetUsd: budget.maxUsd,
      roleBudget: { ...budget, maxTurns: Math.min(budget.maxTurns, 15) },
      maxRounds: Number(values["max-rounds"]),
      concurrency: Number(values.concurrency),
      ...(live ? { retry: DEFAULT_RETRY } : {}),
      ...(fallback ? { fallbackFor: () => fallback } : {}),
    }),
  };
}

function gate(report: BenchmarkReport): void {
  const label = `${report.mode}: solved ${report.solved}`;
  if (values["min-solved"] !== undefined && report.solved < Number(values["min-solved"])) {
    console.error(`Gate failed (${label}, need at least ${values["min-solved"]}).`);
    process.exitCode = 1;
  }
  if (values["max-solved"] !== undefined && report.solved > Number(values["max-solved"])) {
    console.error(`Gate failed (${label}, expected at most ${values["max-solved"]}).`);
    process.exitCode = 1;
  }
}

const capPerMode = Number(values["max-total-usd"]) / modes.length;
const reports: BenchmarkReport[] = [];
// Spans go to OTEL_EXPORTER_OTLP_ENDPOINT when it is set (see README); otherwise tracing is off.
const tracing = setupTracingFromEnv("patchcrew-bench");
try {
  await mkdir(values.out, { recursive: true });
  for (const mode of modes) {
    const { runAgent, modelId } = await runnerFor(mode);
    const report = await runBenchmark({
      tasks,
      mode,
      model: modelId,
      runAgent,
      repeats,
      maxTotalUsd: capPerMode,
      onResult: (r) =>
        console.log(
          `[${mode}] ${r.taskId}${repeats > 1 ? ` #${r.repeat}` : ""}: ${r.solved ? "solved" : "not solved"} (${r.stopReason}, ${r.turns} turns, USD ${r.costUsd.toFixed(4)})`,
        ),
    });
    const stamp = report.startedAt.replace(/[:.]/g, "-");
    const base = path.join(values.out, `${stamp}-${mode}-${modelId.replace(/[:/]/g, "_")}`);
    await writeFile(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
    await writeFile(`${base}.md`, formatReportMarkdown(report));
    console.log(
      `\n[${mode}] Solved ${report.solved}/${report.total}, USD ${report.costUsd.toFixed(4)}. Wrote ${base}.md\n`,
    );
    reports.push(report);
    gate(report);
  }
  const [single, crew] = reports;
  if (single && crew) {
    const stamp = (single.startedAt as string).replace(/[:.]/g, "-");
    const file = path.join(
      values.out,
      `${stamp}-comparison-${crew.model.replace(/[:/]/g, "_")}.md`,
    );
    const markdown = formatComparisonMarkdown(single, crew, tasks);
    await writeFile(file, markdown);
    console.log(markdown);
    console.log(`Wrote ${file}`);
  }
} finally {
  await pool?.end();
  await tracing.shutdown();
}
