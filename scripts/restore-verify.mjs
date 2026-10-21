// Tests a backup without touching live data: restores db.dump into a scratch database, compares
// row counts with the live database, checks the media archive, then drops the scratch database.
//   node scripts/restore-verify.mjs [backups/<timestamp>]   (defaults to the newest backup)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const env = { ...process.env, MSYS_NO_PATHCONV: "1" };
const user = process.env.POSTGRES_USER ?? "walashy";
const live = process.env.POSTGRES_DB ?? "walashy";
const scratch = "walashy_restore_check";
const dir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, "backups", readdirSync(path.join(root, "backups")).sort().at(-1));
const run = (args, input) => execFileSync("docker", ["compose", ...args], { cwd: root, env, input, maxBuffer: 1 << 30 }).toString();
const psql = (dbName, sql) => run(["exec", "-T", "db", "psql", "-U", user, "-d", dbName, "-tAc", sql]).trim();

console.log(`Verifying ${dir}`);
const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8"));
for (const [f, expected] of Object.entries(manifest.files)) {
  const actual = createHash("sha256").update(readFileSync(path.join(dir, f))).digest("hex");
  if (actual !== expected) throw new Error(`${f}: checksum mismatch`);
}
console.log("checksums ok");

psql("postgres", `DROP DATABASE IF EXISTS ${scratch}`);
psql("postgres", `CREATE DATABASE ${scratch}`);
run(["exec", "-T", "db", "pg_restore", "-U", user, "-d", scratch, "--no-owner", "--exit-on-error"], readFileSync(path.join(dir, "db.dump")));

const tables = ["users", "listings", "media", "conversations", "messages", "reviews", "listing_events", "saved_searches", "audit_log", "schema_migrations"];
let ok = true;
for (const t of tables) {
  const a = psql(scratch, `SELECT count(*) FROM ${t}`);
  const b = psql(live, `SELECT count(*) FROM ${t}`);
  const note = a === b ? "" : "  (live data changed since the backup)";
  console.log(`${t.padEnd(18)} restored ${a.padStart(5)}  live ${b.padStart(5)}${note}`);
  if (Number(a) === 0 && Number(b) > 0 && ["users", "schema_migrations"].includes(t)) ok = false;
}
const rls = psql(scratch, "SELECT count(*) FROM pg_class WHERE relrowsecurity AND relnamespace = 'public'::regnamespace");
console.log(`tables with row-level security after restore: ${rls}`);
// List the archive with the container's tar (host tar flavours differ, e.g. GNU tar on Windows paths).
const mediaFiles = run(["exec", "-T", "db", "tar", "tzf", "-"], readFileSync(path.join(dir, "media.tgz"))).split("\n").filter((l) => l.endsWith(".webp") || l.endsWith(".png")).length;
console.log(`media files in archive: ${mediaFiles}`);
psql("postgres", `DROP DATABASE ${scratch}`);
if (!ok || Number(rls) < 20) throw new Error("restore verification FAILED");
console.log("Restore verification passed.");
