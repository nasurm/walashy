import type { Db } from "./db.js";

export type Fees = { percent_bps: number; fixed_cents: number };

/** Platform fee on a seller's item subtotal. Delivery fees pass through to the seller untouched. */
export function platformFee(subtotalCents: number, fees: Fees, units = 1): number {
  return Math.round((subtotalCents * fees.percent_bps) / 10_000) + fees.fixed_cents * units;
}

export function sellerNet(subtotalCents: number, deliveryFeeCents: number, fees: Fees, units = 1): number {
  return subtotalCents + deliveryFeeCents - platformFee(subtotalCents, fees, units);
}

export async function getSetting<T>(db: Db, key: string): Promise<T> {
  const r = await db.query("SELECT value FROM settings WHERE key = $1", [key]);
  return r.rows[0]?.value as T;
}

export const getFees = (db: Db) => getSetting<Fees>(db, "fees");
