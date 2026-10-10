// Restores a backup over the live database and media. DESTRUCTIVE: replaces current data.
//   node scripts/restore.mjs backups/<timestamp> --yes
// Stop traffic first (docker compose --profile app --profile tunnel stop api worker tunnel).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const env = { ...process.env, MSYS_NO_PATHCONV: "1" };
const [target, confirm] = process.argv.slice(2);
if (!target || confirm !== "--yes") {
  console.error("Usage: node scripts/restore.mjs backups/<timestamp> --yes   (replaces the live database and media)");
  process.exit(1);
}
const dir = path.resolve(target);
const user = process.env.POSTGRES_USER ?? "walashy";
const db = process.env.POSTGRES_DB ?? "walashy";
const run = (args, input) => execFileSync("docker", ["compose", ...args], { cwd: root, env, input, maxBuffer: 1 << 30, stdio: [input ? "pipe" : "ignore", "inherit", "inherit"] });

console.log(`Restoring database from ${dir}`);
run(["exec", "-T", "db", "pg_restore", "-U", user, "-d", db, "--clean", "--if-exists", "--no-owner", "--single-transaction"], readFileSync(path.join(dir, "db.dump")));
// Ownership is not restored (--no-owner); re-apply the runtime role's grants.
const appRole = process.env.APP_DB_USER ?? "walashy_app";
run(["exec", "-T", "db", "psql", "-U", user, "-d", db, "-c",
  `GRANT USAGE ON SCHEMA public TO ${appRole}; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${appRole}; REVOKE UPDATE, DELETE ON audit_log FROM ${appRole}; GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${appRole}; GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${appRole};`]);

console.log("Restoring media");
run(["--profile", "app", "run", "--rm", "--no-deps", "-T", "--entrypoint", "sh", "worker", "-c", "rm -rf /data/media/* && tar xzf - -C /data"], readFileSync(path.join(dir, "media.tgz")));
console.log("Done. Start the app again: docker compose --profile app --profile tunnel up -d");
