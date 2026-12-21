// The orchestrator's state in Postgres. Workers claim steps with a lease (FOR UPDATE SKIP LOCKED),
// may only complete the attempt they claimed (fencing), and write shared artifacts with the version
// they read. Each completion and the transition it causes commit in one transaction. Spend is
// recorded per model call, keyed by (step, attempt, turn), so a dead worker's spend still counts.
import type pg from "pg";

export const ROLES = ["planner", "coder", "tester", "reviewer"] as const;
export type Role = (typeof ROLES)[number];
export type RunStatus = "running" | "approved" | "rejected" | "out_of_budget" | "failed";

export interface RunRow {
  readonly id: string;
  readonly taskId: string;
  readonly model: string;
  readonly status: RunStatus;
  readonly budgetUsd: number;
  readonly costUsd: number;
  readonly maxRounds: number;
  /** W3C traceparent of the span that created the run, if it was traced. */
  readonly traceParent: string | null;
}

export interface StepRow {
  readonly id: string;
  readonly runId: string;
  readonly round: number;
  readonly role: Role;
  readonly subtask: number;
  readonly input: Record<string, unknown>;
  readonly output: Record<string, unknown> | null;
  readonly status: "pending" | "running" | "done" | "failed";
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly costUsd: number;
}

/** A step a worker holds: the attempt number is its fencing token. */
export interface ClaimedStep extends StepRow {
  readonly workerId: string;
  /** True when this claim took over a step whose previous lease expired. */
  readonly reclaimed: boolean;
}

export interface Artifact {
  readonly key: string;
  readonly value: unknown;
  readonly version: number;
}

export interface ArtifactWrite {
  readonly key: string;
  readonly value: unknown;
  /** The version the writer read; 0 when the artifact did not exist. */
  readonly expectedVersion: number;
}

export interface NewStep {
  readonly round: number;
  readonly role: Role;
  readonly subtask?: number;
  readonly input?: Record<string, unknown>;
}

export class LeaseLostError extends Error {
  constructor(stepId: string, attempt: number) {
    super(`Step ${stepId} attempt ${attempt} no longer holds its lease; its result was discarded.`);
    this.name = "LeaseLostError";
  }
}

export class VersionConflictError extends Error {
  readonly key: string;

  constructor(key: string, expected: number) {
    super(`Artifact ${key} changed since version ${expected} was read.`);
    this.name = "VersionConflictError";
    this.key = key;
  }
}

/** Decides what happens after a step completes, inside the same transaction. */
export type Transition = (tx: Tx, run: RunRow, step: StepRow) => Promise<void>;

/** A client inside an open transaction, with helpers the transition may use. */
export interface Tx {
  readonly client: pg.ClientBase;
  createSteps(runId: string, steps: readonly NewStep[]): Promise<void>;
  finishRun(runId: string, status: Exclude<RunStatus, "running">, reason: string): Promise<void>;
  listSteps(runId: string): Promise<StepRow[]>;
  readArtifacts(runId: string): Promise<Map<string, Artifact>>;
  event(runId: string, stepId: string | null, kind: string, data?: object): Promise<void>;
}

const toNumber = (value: unknown) => Number(value);

function mapRun(row: Record<string, unknown>): RunRow {
  return {
    id: row.id as string,
    taskId: row.task_id as string,
    model: row.model as string,
    status: row.status as RunStatus,
    budgetUsd: toNumber(row.budget_usd),
    costUsd: toNumber(row.cost_usd),
    maxRounds: row.max_rounds as number,
    traceParent: (row.trace_parent as string | null) ?? null,
  };
}

function mapStep(row: Record<string, unknown>): StepRow {
  return {
    id: row.id as string,
    runId: row.run_id as string,
    round: row.round as number,
    role: row.role as Role,
    subtask: row.subtask as number,
    input: row.input as Record<string, unknown>,
    output: (row.output as Record<string, unknown> | null) ?? null,
    status: row.status as StepRow["status"],
    attempt: row.attempt as number,
    maxAttempts: row.max_attempts as number,
    costUsd: toNumber(row.cost_usd),
  };
}

export async function withTransaction<T>(pool: pg.Pool, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await fn(makeTx(client));
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

function makeTx(client: pg.ClientBase): Tx {
  const tx: Tx = {
    client,
    async createSteps(runId, steps) {
      for (const step of steps) {
        const { rows } = await client.query(
          `insert into steps (run_id, round, role, subtask, input)
           values ($1, $2, $3, $4, $5) returning id`,
          [runId, step.round, step.role, step.subtask ?? 0, step.input ?? {}],
        );
        await tx.event(runId, rows[0].id, "step_created", {
          round: step.round,
          role: step.role,
          subtask: step.subtask ?? 0,
        });
      }
    },
    async finishRun(runId, status, reason) {
      await client.query(
        `update runs set status = $2, finished_at = now() where id = $1 and status = 'running'`,
        [runId, status],
      );
      await tx.event(runId, null, "run_finished", { status, reason });
    },
    async listSteps(runId) {
      const { rows } = await client.query(
        "select * from steps where run_id = $1 order by round, created_at, subtask",
        [runId],
      );
      return rows.map(mapStep);
    },
    async readArtifacts(runId) {
      return readArtifacts(client, runId);
    },
    async event(runId, stepId, kind, data = {}) {
      await client.query(
        "insert into events (run_id, step_id, kind, data) values ($1, $2, $3, $4)",
        [runId, stepId, kind, data],
      );
    },
  };
  return tx;
}

export async function readArtifacts(
  client: pg.ClientBase | pg.Pool,
  runId: string,
): Promise<Map<string, Artifact>> {
  const { rows } = await client.query(
    "select key, value, version from artifacts where run_id = $1 order by key",
    [runId],
  );
  return new Map(rows.map((r) => [r.key, { key: r.key, value: r.value, version: r.version }]));
}

export interface CreateRunOptions {
  readonly taskId: string;
  readonly model: string;
  readonly budgetUsd: number;
  readonly maxRounds: number;
  readonly traceParent?: string | undefined;
}

/** Creates a crew run with its first step: the planner. */
export async function createRun(pool: pg.Pool, options: CreateRunOptions): Promise<RunRow> {
  return withTransaction(pool, async (tx) => {
    const { rows } = await tx.client.query(
      `insert into runs (task_id, mode, model, budget_usd, max_rounds, trace_parent)
       values ($1, 'crew', $2, $3, $4, $5) returning *`,
      [
        options.taskId,
        options.model,
        options.budgetUsd,
        options.maxRounds,
        options.traceParent ?? null,
      ],
    );
    const run = mapRun(rows[0]);
    await tx.event(run.id, null, "run_created", { taskId: run.taskId, model: run.model });
    await tx.createSteps(run.id, [{ round: 1, role: "planner" }]);
    return run;
  });
}

export async function getRun(pool: pg.Pool | pg.ClientBase, runId: string): Promise<RunRow> {
  const { rows } = await pool.query("select * from runs where id = $1", [runId]);
  if (rows.length === 0) throw new Error(`No run ${runId}`);
  return mapRun(rows[0]);
}

/**
 * Claims the oldest step that is pending, or running with an expired lease, in a running run.
 * Steps whose lease expired on their last attempt are failed first, and their runs with them.
 */
export async function claimStep(
  pool: pg.Pool,
  workerId: string,
  leaseMs: number,
  runId?: string,
): Promise<ClaimedStep | null> {
  return withTransaction(pool, async (tx) => {
    const reaped = await tx.client.query(
      `update steps set status = 'failed', lease_owner = null, lease_expires_at = null,
         error = 'lease expired on the last attempt', updated_at = now()
       where status = 'running' and lease_expires_at < now() and attempt >= max_attempts
       returning id, run_id`,
    );
    for (const row of reaped.rows) {
      await tx.event(row.run_id, row.id, "step_failed", {
        reason: "lease expired on the last attempt",
      });
      await tx.finishRun(row.run_id, "failed", `step ${row.id} ran out of attempts`);
    }

    const { rows } = await tx.client.query(
      `select s.* from steps s join runs r on r.id = s.run_id
       where r.status = 'running'
         and ($1::uuid is null or s.run_id = $1)
         and s.attempt < s.max_attempts
         and (s.status = 'pending' or (s.status = 'running' and s.lease_expires_at < now()))
       order by s.created_at, s.id
       limit 1
       for update of s skip locked`,
      [runId ?? null],
    );
    if (rows.length === 0) return null;
    const previous = mapStep(rows[0]);
    const { rows: claimed } = await tx.client.query(
      `update steps set status = 'running', attempt = attempt + 1, lease_owner = $2,
         lease_expires_at = now() + make_interval(secs => $3::double precision / 1000), updated_at = now()
       where id = $1 returning *`,
      [previous.id, workerId, leaseMs],
    );
    const step = mapStep(claimed[0]);
    const reclaimed = previous.status === "running";
    await tx.event(step.runId, step.id, reclaimed ? "step_reclaimed" : "step_claimed", {
      workerId,
      attempt: step.attempt,
    });
    return { ...step, workerId, reclaimed };
  });
}

/** Extends the lease of a step this worker still holds. Returns false once the lease is lost. */
export async function heartbeat(
  pool: pg.Pool,
  step: ClaimedStep,
  leaseMs: number,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update steps set lease_expires_at = now() + make_interval(secs => $4::double precision / 1000)
     where id = $1 and attempt = $2 and lease_owner = $3 and status = 'running'`,
    [step.id, step.attempt, step.workerId, leaseMs],
  );
  return rowCount === 1;
}

/** Locks the run and checks this worker still holds the step's attempt. */
async function lockAndFence(tx: Tx, step: ClaimedStep): Promise<RunRow> {
  const { rows } = await tx.client.query("select * from runs where id = $1 for update", [
    step.runId,
  ]);
  const run = mapRun(rows[0]);
  const { rowCount } = await tx.client.query(
    `select 1 from steps where id = $1 and attempt = $2 and lease_owner = $3 and status = 'running'
     for update`,
    [step.id, step.attempt, step.workerId],
  );
  if (rowCount !== 1) throw new LeaseLostError(step.id, step.attempt);
  return run;
}

export interface StepCompletion {
  readonly output: Record<string, unknown>;
  readonly writes: readonly ArtifactWrite[];
}

/**
 * Commits a step's result, its artifact writes and the transition it causes, all or nothing.
 * Idempotent per (worker, attempt): repeating a completion that already committed (say the
 * acknowledgement was lost) returns "duplicate" and changes nothing.
 * Throws LeaseLostError if another worker took the step over, VersionConflictError on a stale write.
 */
export async function completeStep(
  pool: pg.Pool,
  step: ClaimedStep,
  completion: StepCompletion,
  transition: Transition,
): Promise<"completed" | "duplicate"> {
  try {
    await withTransaction(pool, async (tx) => {
      const run = await lockAndFence(tx, step);
      for (const write of completion.writes) {
        await writeArtifact(tx, step, write);
      }
      const { rows } = await tx.client.query(
        `update steps set status = 'done', output = $2, completed_by = $3,
           lease_owner = null, lease_expires_at = null, error = null, updated_at = now()
         where id = $1 returning *`,
        [step.id, completion.output, step.workerId],
      );
      await tx.event(run.id, step.id, "step_completed", {
        attempt: step.attempt,
        costUsd: toNumber(rows[0].cost_usd),
        wrote: completion.writes.map((w) => w.key),
      });
      // The run's cost moves as spend is recorded, so read it under the lock.
      if (run.status === "running") await transition(tx, run, mapStep(rows[0]));
    });
    return "completed";
  } catch (error) {
    if (error instanceof LeaseLostError) {
      const { rowCount } = await pool.query(
        `select 1 from steps where id = $1 and status = 'done' and attempt = $2 and completed_by = $3`,
        [step.id, step.attempt, step.workerId],
      );
      if (rowCount === 1) return "duplicate";
    }
    throw error;
  }
}

export interface SpendRecord {
  /** False when this call was already recorded (a repeated write). */
  readonly recorded: boolean;
  readonly runCostUsd: number;
  readonly budgetUsd: number;
}

/**
 * Records the cost of one model call against its step and run. Not fenced: money spent by a
 * worker that lost its lease was still spent. Keyed by (step, attempt, turn), so it is idempotent.
 */
export async function recordSpend(
  pool: pg.Pool,
  step: ClaimedStep,
  turn: number,
  model: string,
  costUsd: number,
): Promise<SpendRecord> {
  return withTransaction(pool, async (tx) => {
    const inserted = await tx.client.query(
      `insert into spend (step_id, attempt, turn, run_id, model, cost_usd)
       values ($1, $2, $3, $4, $5, $6) on conflict do nothing`,
      [step.id, step.attempt, turn, step.runId, model, costUsd],
    );
    const recorded = inserted.rowCount === 1;
    if (recorded) {
      await tx.client.query("update steps set cost_usd = cost_usd + $2 where id = $1", [
        step.id,
        costUsd,
      ]);
    }
    const { rows } = await tx.client.query(
      `update runs set cost_usd = cost_usd + $2 where id = $1 returning cost_usd, budget_usd`,
      [step.runId, recorded ? costUsd : 0],
    );
    return {
      recorded,
      runCostUsd: toNumber(rows[0].cost_usd),
      budgetUsd: toNumber(rows[0].budget_usd),
    };
  });
}

async function writeArtifact(tx: Tx, step: ClaimedStep, write: ArtifactWrite): Promise<void> {
  const result =
    write.expectedVersion === 0
      ? await tx.client.query(
          `insert into artifacts (run_id, key, value, version, updated_by)
           values ($1, $2, $3, 1, $4) on conflict do nothing`,
          [step.runId, write.key, JSON.stringify(write.value), step.id],
        )
      : await tx.client.query(
          `update artifacts set value = $3, version = version + 1, updated_by = $5, updated_at = now()
           where run_id = $1 and key = $2 and version = $4`,
          [step.runId, write.key, JSON.stringify(write.value), write.expectedVersion, step.id],
        );
  if (result.rowCount !== 1) throw new VersionConflictError(write.key, write.expectedVersion);
}

/**
 * Records a failed attempt: the step goes back to pending while attempts remain, otherwise it fails
 * and so does its run. A worker that lost its lease records nothing. Its spend is already recorded.
 */
export async function failStep(
  pool: pg.Pool,
  step: ClaimedStep,
  error: string,
): Promise<"retry" | "failed" | "lease_lost"> {
  try {
    return await withTransaction(pool, async (tx) => {
      const run = await lockAndFence(tx, step);
      const last = step.attempt >= step.maxAttempts;
      await tx.client.query(
        `update steps set status = $2, lease_owner = null, lease_expires_at = null, error = $3,
           updated_at = now()
         where id = $1`,
        [step.id, last ? "failed" : "pending", error.slice(0, 2000)],
      );
      await tx.event(run.id, step.id, last ? "step_failed" : "step_retry", {
        attempt: step.attempt,
        error: error.slice(0, 500),
      });
      if (last)
        await tx.finishRun(run.id, "failed", `${step.role} step failed: ${error.slice(0, 200)}`);
      return last ? "failed" : "retry";
    });
  } catch (err) {
    if (err instanceof LeaseLostError) return "lease_lost";
    throw err;
  }
}

/** Ends the run with `status` from inside a step this worker holds (for example, out of budget). */
export async function stopRun(
  pool: pg.Pool,
  step: ClaimedStep,
  status: Exclude<RunStatus, "running">,
  reason: string,
): Promise<void> {
  await withTransaction(pool, async (tx) => {
    await lockAndFence(tx, step);
    await tx.client.query(
      `update steps set status = 'failed', lease_owner = null, lease_expires_at = null, error = $2,
         updated_at = now()
       where id = $1`,
      [step.id, reason],
    );
    await tx.event(step.runId, step.id, "step_failed", { reason });
    await tx.finishRun(step.runId, status, reason);
  });
}

/** Appends an event outside any step transaction (for example, a model retry). */
export async function logEvent(
  pool: pg.Pool,
  runId: string,
  stepId: string | null,
  kind: string,
  data: object = {},
): Promise<void> {
  await pool.query("insert into events (run_id, step_id, kind, data) values ($1, $2, $3, $4)", [
    runId,
    stepId,
    kind,
    data,
  ]);
}

export async function listEvents(
  pool: pg.Pool,
  runId: string,
): Promise<{ kind: string; stepId: string | null; data: Record<string, unknown> }[]> {
  const { rows } = await pool.query(
    "select kind, step_id, data from events where run_id = $1 order by id",
    [runId],
  );
  return rows.map((r) => ({ kind: r.kind, stepId: r.step_id, data: r.data }));
}
