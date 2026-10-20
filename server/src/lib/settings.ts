import type { Db } from "./db.js";

export async function getSetting<T>(db: Db, key: string): Promise<T> {
  const r = await db.query("SELECT value FROM settings WHERE key = $1", [key]);
  return r.rows[0]?.value as T;
}
