// CLI: pnpm db:migrate (reads DATABASE_URL).
import pg from "pg";
import { loadMigrations, migrate } from "../db/migrate.ts";

const connectionString = process.env.DATABASE_URL;
if (!connectionString)
  throw new Error("Set DATABASE_URL, e.g. postgres://postgres@localhost:5432/patchcrew");
const client = new pg.Client({ connectionString });
await client.connect();
try {
  const applied = await migrate(client, await loadMigrations());
  console.log(applied.length > 0 ? `Applied ${applied.join(", ")}.` : "Already up to date.");
} finally {
  await client.end();
}
