import pg from "pg";
import { loadMigrations, migrate } from "../src/db/migrate.ts";

export const DATABASE_URL = process.env.DATABASE_URL;

/** A pool on a fresh schema with every migration applied, so test files never share state. */
export async function freshPool(): Promise<pg.Pool> {
  return (await freshDatabase()).pool;
}

/** Same, plus the connection options (search_path) a child process needs to use that schema. */
export async function freshDatabase(): Promise<{ pool: pg.Pool; options: string }> {
  const schema = `t_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`create schema ${schema}`);
  await admin.end();
  const options = `-c search_path=${schema},public`;
  const pool = new pg.Pool({ connectionString: DATABASE_URL, options, max: 10 });
  const client = await pool.connect();
  try {
    await migrate(client, await loadMigrations());
  } finally {
    client.release();
  }
  return { pool, options };
}
