// CLI: pnpm bench --mode <single|crew> --provider <scripted-oracle|scripted-idle|anthropic|ollama>
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import { type Budget, DEFAULT_BUDGET } from "../agents/loop.ts";
import { IDLE_CREW, ORACLE_CREW, scriptedCrew } from "../bench/crew-policies.ts";
import { idlePolicy, oraclePolicy } from "../bench/policies.ts";
import {
  type AgentMode,
  type AgentRunner,
  crewRunner,
  formatReportMarkdown,
  runBenchmark,
  singleAgentRunner,
} from "../bench/run.ts";
import type { Role } from "../crew/store.ts";
import { loadMigrations, migrate } from "../db/migrate.ts";
import { createAnthropicModel, type Effort } from "../models/anthropic.ts";
import { createOllamaModel } from "../models/ollama.ts";
import { createScriptedModel } from "../models/scripted.ts";
import type { ChatModel } from "../models/types.ts";
import { loadTasks, type Task } from "../tasks/tasks.ts";

const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "single" },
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
  },
});

const mode = values.mode as AgentMode;
if (mode !== "single" && mode !== "crew") throw new Error(`Unknown mode: ${values.mode}`);

function liveModel(): ChatModel {
  if (values.provider === "anthropic") {
    return createAnthropicModel({
      ...(values.model ? { model: values.model } : {}),
      effort: values.effort as Effort,
    });
  }
  if (values.provider === "ollama") {
    return createOllamaModel({
      ...(values.model ? { model: values.model } : {}),
      ...(process.env.OLLAMA_BASE_URL ? { baseUrl: process.env.OLLAMA_BASE_URL } : {}),
    });
  }
  throw new Error(`Unknown provider: ${values.provider}`);
}

function singleModelFor(): (task: Task) => ChatModel {
  if (values.provider === "scripted-oracle") {
    return (task) => createScriptedModel("oracle", oraclePolicy(task));
  }
  if (values.provider === "scripted-idle") return () => createScriptedModel("idle", idlePolicy);
  const model = liveModel();
  return () => model;
}

function crewModelFor(): (role: Role, task: Task) => ChatModel {
  if (values.provider === "scripted-oracle") return scriptedCrew("oracle", ORACLE_CREW);
  if (values.provider === "scripted-idle") return scriptedCrew("idle", IDLE_CREW);
  const model = liveModel();
  return () => model;
}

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
let runAgent: AgentRunner;
let modelId: string;
if (mode === "single") {
  const modelFor = singleModelFor();
  modelId = modelFor(tasks[0] as Task).id;
  runAgent = singleAgentRunner(modelFor, budget);
} else {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("Crew mode needs DATABASE_URL (see README).");
  pool = new pg.Pool({ connectionString });
  const client = await pool.connect();
  try {
    await migrate(client, await loadMigrations());
  } finally {
    client.release();
  }
  const modelFor = crewModelFor();
  modelId = modelFor("coder", tasks[0] as Task).id;
  runAgent = crewRunner({
    pool,
    modelFor,
    // The whole crew gets the budget the single agent gets for the task.
    budgetUsd: budget.maxUsd,
    roleBudget: { ...budget, maxTurns: Math.min(budget.maxTurns, 15) },
    maxRounds: Number(values["max-rounds"]),
    concurrency: Number(values.concurrency),
  });
}

try {
  const report = await runBenchmark({
    tasks,
    mode,
    model: modelId,
    runAgent,
    maxTotalUsd: Number(values["max-total-usd"]),
    onResult: (r) =>
      console.log(
        `${r.taskId}: ${r.solved ? "solved" : "not solved"} (${r.stopReason}, ${r.turns} turns, USD ${r.costUsd.toFixed(4)})`,
      ),
  });

  const stamp = report.startedAt.replace(/[:.]/g, "-");
  const base = path.join(
    values.out,
    `${stamp}-${report.mode}-${report.model.replace(/[:/]/g, "_")}`,
  );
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
    console.error(
      `Gate failed: solved ${report.solved}, expected at most ${values["max-solved"]}.`,
    );
    process.exitCode = 1;
  }
} finally {
  await pool?.end();
}
