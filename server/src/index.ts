import { buildApp } from "./app.js";
import { config } from "./config.js";
import { pool } from "./lib/db.js";

const app = await buildApp();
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
