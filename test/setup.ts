// CI must run the Postgres tests; locally they skip when DATABASE_URL is unset.
if (process.env.CI && !process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must be set in CI so the Postgres tests run.");
}
