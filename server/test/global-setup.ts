import { rm } from "node:fs/promises";
import pg from "pg";
import "./env.js";

/** Rebuilds the test database from migrations once per test run. */
export default async function setup() {
  const url = process.env.MIGRATION_DATABASE_URL!;
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await client.end();
  await rm("./.test-media", { recursive: true, force: true });
  const { migrate } = await import("../src/migrate.js");
  await migrate(url, () => {});
}
