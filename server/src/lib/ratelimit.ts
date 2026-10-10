import { pool } from "./db.js";
import { tooMany } from "./errors.js";

export type Limit = { key: string; max: number; windowSec: number };

/**
 * Fixed-window counters stored in Postgres, so every API instance shares the same limits.
 * Throws 429 when any limit is exceeded. Old windows are pruned by the worker.
 */
export async function rateLimit(limits: Limit[], message = "Too many attempts. Try again later."): Promise<void> {
  for (const l of limits) {
    const windowStart = new Date(Math.floor(Date.now() / (l.windowSec * 1000)) * l.windowSec * 1000);
    const client = await pool.connect();
    let count: number;
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.system', 'on', true)");
      const r = await client.query(
        `INSERT INTO rate_limits (key, window_start, count) VALUES ($1, $2, 1)
         ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limits.count + 1 RETURNING count`,
        [l.key, windowStart],
      );
      await client.query("COMMIT");
      count = r.rows[0].count;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    if (count > l.max) {
      const retryAfter = Math.ceil((windowStart.getTime() + l.windowSec * 1000 - Date.now()) / 1000);
      throw tooMany(message, retryAfter);
    }
  }
}
