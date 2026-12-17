import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  loadMigrations,
  type Migration,
  MigrationChecksumError,
  migrate,
} from "../src/db/migrate.ts";

const url = process.env.DATABASE_URL;
const clients: pg.Client[] = [];
let schema = "";

/** A client whose search_path is this test's own schema, so tests never see each other's tables. */
async function connect(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query(`set search_path to ${schema}`);
  clients.push(client);
  return client;
}

describe.skipIf(!url)("migrate (Postgres)", () => {
  beforeEach(async () => {
    schema = `t_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const admin = await connect();
    await admin.query(`create schema ${schema}`);
    await admin.query(`set search_path to ${schema}`);
  });

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.end()));
  });

  it("applies every migration once and is a no-op the second time", async () => {
    const client = await connect();
    const migrations = await loadMigrations();
    expect(await migrate(client, migrations)).toEqual(migrations.map((m) => m.version));
    expect(await migrate(client, migrations)).toEqual([]);
    const { rows } = await client.query("select count(*)::int as n from schema_migrations");
    expect(rows[0].n).toBe(migrations.length);
  });

  it("lets concurrent runners apply each migration exactly once", async () => {
    const migrations = await loadMigrations();
    const runners = await Promise.all([connect(), connect(), connect()]);
    const applied = await Promise.all(runners.map((c) => migrate(c, migrations)));
    expect(applied.flat().sort()).toEqual(migrations.map((m) => m.version).sort());
  });

  it("refuses to run when an applied migration was edited", async () => {
    const client = await connect();
    const migrations = await loadMigrations();
    await migrate(client, migrations);
    const edited: Migration[] = migrations.map((m, i) =>
      i === 0 ? { ...m, checksum: "changed" } : m,
    );
    await expect(migrate(client, edited)).rejects.toBeInstanceOf(MigrationChecksumError);
  });

  it("rolls back a failing migration and records nothing for it", async () => {
    const client = await connect();
    const bad: Migration = {
      version: "9999",
      name: "bad",
      sql: "create table half (id int); select 1/0;",
      checksum: "x",
    };
    await expect(migrate(client, [bad])).rejects.toThrow("division by zero");
    const tables = await client.query("select to_regclass('half') as t");
    expect(tables.rows[0].t).toBeNull();
    const { rows } = await client.query("select count(*)::int as n from schema_migrations");
    expect(rows[0].n).toBe(0);
  });

  it("runs rows: a finished run needs a finish time, and bad values are rejected", async () => {
    const client = await connect();
    await migrate(client, await loadMigrations());
    const insert = (status: string, finished: boolean, taskId = "001-slugify") =>
      client.query(
        `insert into runs (task_id, mode, model, status, finished_at) values ($1, 'single', 'scripted:oracle', $2, ${finished ? "now()" : "null"})`,
        [taskId, status],
      );
    await expect(insert("running", false)).resolves.toBeDefined();
    await expect(insert("approved", true)).resolves.toBeDefined();
    await expect(insert("approved", false)).rejects.toThrow("runs_finished_at_matches_status");
    await expect(insert("running", true)).rejects.toThrow("runs_finished_at_matches_status");
    await expect(insert("paused", false)).rejects.toThrow("check constraint");
    await expect(insert("solved", true)).rejects.toThrow("check constraint");
    await expect(insert("running", false, "slugify")).rejects.toThrow("check constraint");
  });

  it("maps day-1 run statuses to crew outcomes", async () => {
    const client = await connect();
    const migrations = await loadMigrations();
    await migrate(client, migrations.slice(0, 1));
    await client.query(
      `insert into runs (task_id, mode, model, status, finished_at) values
         ('001-slugify', 'single', 'm', 'solved', now()),
         ('001-slugify', 'single', 'm', 'unsolved', now())`,
    );
    await migrate(client, migrations);
    const { rows } = await client.query("select status from runs order by status");
    expect(rows.map((r) => r.status)).toEqual(["approved", "rejected"]);
  });
});

describe("loadMigrations", () => {
  it("rejects badly named files and duplicate versions", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "patchcrew-mig-"));
    await writeFile(path.join(dir, "init.sql"), "");
    await expect(loadMigrations(dir)).rejects.toThrow("0001_name.sql");
    const dup = await mkdtemp(path.join(tmpdir(), "patchcrew-mig-"));
    await writeFile(path.join(dup, "0001_a.sql"), "");
    await writeFile(path.join(dup, "0001_b.sql"), "");
    await expect(loadMigrations(dup)).rejects.toThrow("Duplicate");
  });

  it("loads the project's migrations in order with checksums", async () => {
    const migrations = await loadMigrations();
    expect(migrations[0]).toMatchObject({ version: "0001", name: "runs" });
    expect(migrations[0]?.checksum).toMatch(/^[0-9a-f]{64}$/);
  });
});
