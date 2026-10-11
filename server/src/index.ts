import { buildApp } from "./app.js";
import { config } from "./config.js";
import { pool } from "./lib/db.js";
import { syncCatalog } from "./lib/taxonomy.js";

const app = await buildApp();
// Products that predate the managed catalog get linked to it (a no-op once everything is linked).
const linked = await syncCatalog();
if (linked) app.log.info(`catalog: linked ${linked} product(s)`);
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
