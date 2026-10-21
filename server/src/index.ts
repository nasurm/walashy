import { buildApp } from "./app.js";
import { config } from "./config.js";
import { pool } from "./lib/db.js";
import { syncLibraryPrices } from "./lib/device-library.js";
import { syncCatalog } from "./lib/taxonomy.js";

const app = await buildApp();
// Products that predate the managed catalog get linked to it (a no-op once everything is linked).
const linked = await syncCatalog();
if (linked) app.log.info(`catalog: linked ${linked} product(s)`);
// New prices follow device-library/devices.json (staff-set prices excepted); edits are picked up within ten minutes.
const syncPrices = () =>
  syncLibraryPrices()
    .then((n) => n && app.log.info(`device library: updated the new price of ${n} product(s)`))
    .catch((err) => app.log.error({ err }, "device library: price sync failed"));
await syncPrices();
setInterval(syncPrices, 10 * 60_000).unref();
await app.listen({ host: config.HOST, port: config.PORT });

// Graceful shutdown: stop accepting connections, finish in-flight requests, close the pool.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    app.log.info(`${signal} received, shutting down`);
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
