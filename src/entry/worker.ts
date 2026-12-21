// CLI: pnpm worker --provider <provider> [--run-id <uuid>] [--lease-ms 60000]
// A crew worker in its own process: claims steps from Postgres until the run ends (or, without
// --run-id, until SIGTERM). Start several to spread a run across processes or machines; kill one
// and another resumes its step when the lease expires. --stall-role and --priced-as exist for the
// chaos test: the named role's model hangs after its first call, and turns are priced as a real
// model so the dead worker's spend is visible.
import { parseArgs } from "node:util";
import pg from "pg";
import { DEFAULT_LEASE_MS, workOnce } from "../crew/orchestrator.ts";
import { getRun, ROLES, type Role } from "../crew/store.ts";
import { loadMigrations, migrate } from "../db/migrate.ts";
import { DEFAULT_RETRY } from "../models/resilient.ts";
import { loadTasks } from "../tasks/tasks.ts";
import { setupTracingFromEnv } from "../telemetry/setup.ts";
import { crewModelFor, fallbackModel, SCRIPTED_PROVIDERS } from "./providers.ts";

const { values } = parseArgs({
  options: {
    provider: { type: "string", default: "scripted-oracle" },
    model: { type: "string" },
    effort: { type: "string", default: "medium" },
    "fallback-provider": { type: "string" },
    "fallback-model": { type: "string" },
    "run-id": { type: "string" },
    "worker-id": { type: "string" },
    "lease-ms": { type: "string", default: String(DEFAULT_LEASE_MS) },
    "poll-ms": { type: "string", default: "200" },
    "stall-role": { type: "string" },
    "priced-as": { type: "string" },
  },
});

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("The worker needs DATABASE_URL (see README).");
const stallRole = values["stall-role"] as Role | undefined;
if (stallRole && !ROLES.includes(stallRole)) throw new Error(`Unknown role: ${stallRole}`);
if (stallRole && !SCRIPTED_PROVIDERS.includes(values.provider)) {
  throw new Error("--stall-role only works with a scripted provider.");
}

const flags = {
  provider: values.provider,
  model: values.model,
  effort: values.effort,
  fallbackProvider: values["fallback-provider"],
  fallbackModel: values["fallback-model"],
};
const scripted = values["priced-as"] ? { pricedAs: values["priced-as"] } : {};
const crew = crewModelFor(flags, scripted);
const modelFor: typeof crew = (role, task) => {
  const model = crew(role, task);
  if (role !== stallRole) return model;
  // Answer once, then hang: the worker is mid-step, holding its lease, when it is killed.
  let calls = 0;
  return {
    id: model.id,
    complete: (request) => (++calls > 1 ? new Promise<never>(() => {}) : model.complete(request)),
  };
};
const fallback = fallbackModel(flags);
const live = !SCRIPTED_PROVIDERS.includes(values.provider);

const pool = new pg.Pool({ connectionString });
const client = await pool.connect();
try {
  await migrate(client, await loadMigrations());
} finally {
  client.release();
}

const tasks = new Map((await loadTasks()).map((t) => [t.id, t]));
const runId = values["run-id"];
const workerId = values["worker-id"] ?? `worker-${process.pid}`;
let stopping = false;
process.on("SIGTERM", () => {
  // Finish the step in hand, then exit; a killed worker (SIGKILL) is what leases are for.
  stopping = true;
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const tracing = setupTracingFromEnv("patchcrew-worker");
try {
  while (!stopping) {
    const outcome = await workOnce({
      pool,
      tasks,
      modelFor,
      workerId,
      leaseMs: Number(values["lease-ms"]),
      ...(runId ? { runId } : {}),
      ...(live ? { retry: DEFAULT_RETRY } : {}),
      ...(fallback ? { fallbackFor: () => fallback } : {}),
    });
    if (outcome) console.log(`${workerId}: ${outcome}`);
    if (runId && (await getRun(pool, runId)).status !== "running") break;
    if (outcome === null) await sleep(Number(values["poll-ms"]));
  }
} finally {
  await pool.end();
  await tracing.shutdown();
}
