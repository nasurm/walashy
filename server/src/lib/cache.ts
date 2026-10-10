// Small in-process TTL cache for public catalog responses. Entries carry the catalog version
// they were built from; a listing change on this instance bumps the version so stale entries are
// never served here. Other instances converge within the TTL (Redis pub/sub is the scale path).
type Entry = { value: unknown; expires: number; version: number };

const store = new Map<string, Entry>();
const MAX_ENTRIES = 500;
let version = 0;

export function invalidateCatalog() {
  version++;
}

export async function cached<T>(key: string, ttlMs: number, build: () => Promise<T>): Promise<T> {
  const hit = store.get(key);
  if (hit && hit.expires > Date.now() && hit.version === version) return hit.value as T;
  const builtAt = version;
  const value = await build();
  if (store.size >= MAX_ENTRIES) store.delete(store.keys().next().value!);
  store.set(key, { value, expires: Date.now() + ttlMs, version: builtAt });
  return value;
}
