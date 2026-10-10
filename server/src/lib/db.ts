import pg from "pg";
import { config } from "../config.js";

// int8 (bigint) as number: counts and ids here never approach 2^53.
pg.types.setTypeParser(20, (v) => Number(v));

export const pool = new pg.Pool({
  connectionString: config.DATABASE_URL,
  max: config.DB_POOL_MAX,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 15_000,
  application_name: "walashy",
});

export type Db = pg.PoolClient;

/** Who is acting. Sets the Postgres settings that row-level security policies read. */
export type Actor =
  | { kind: "anon" }
  | { kind: "user"; userId: string; staffRole?: string | null }
  | { kind: "system" };

export const SYSTEM: Actor = { kind: "system" };
export const ANON: Actor = { kind: "anon" };

/**
 * Run `fn` in a transaction whose RLS context is `actor`. Every query in the app goes
 * through here so a missing WHERE clause cannot leak another user's rows.
 */
export async function tx<T>(actor: Actor, fn: (db: Db) => Promise<T>, opts: { isolation?: "serializable" } = {}): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(opts.isolation === "serializable" ? "BEGIN ISOLATION LEVEL SERIALIZABLE" : "BEGIN");
    await client.query(
      "SELECT set_config('app.user_id', $1, true), set_config('app.staff_role', $2, true), set_config('app.system', $3, true)",
      [
        actor.kind === "user" ? actor.userId : "",
        actor.kind === "user" ? (actor.staffRole ?? "") : "",
        actor.kind === "system" ? "on" : "",
      ],
    );
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function one<T = any>(db: Db, sql: string, params: unknown[] = []): Promise<T | null> {
  const r = await db.query(sql, params);
  return (r.rows[0] as T) ?? null;
}

export async function many<T = any>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await db.query(sql, params);
  return r.rows as T[];
}
