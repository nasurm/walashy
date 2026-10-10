// Backs up the database (pg_dump custom format) and media files into backups/<timestamp>/.
// Works whether the app runs in Docker (media in the `media` volume) or on the host (./server/data/media).
//   node scripts/backup.mjs            -> backups/2026-10-10T01-00-00Z/{db.dump,media.tgz,manifest.json}
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace(/-\d{3}Z$/, "Z");
const dir = path.join(root, "backups", stamp);
mkdirSync(dir, { recursive: true });
const env = { ...process.env, MSYS_NO_PATHCONV: "1" };
const db = process.env.POSTGRES_DB ?? "walashy";
const user = process.env.POSTGRES_USER ?? "walashy";

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, env, maxBuffer: 1 << 30, ...opts });

console.log(`Backing up to ${dir}`);
const dump = run("docker", ["compose", "exec", "-T", "db", "pg_dump", "-U", user, "-d", db, "-Fc", "--no-owner"]);
writeFileSync(path.join(dir, "db.dump"), dump);

let media;
const apiRunning = run("docker", ["compose", "--profile", "app", "ps", "--status", "running", "--services"]).toString().split(/\s+/).includes("api");
if (apiRunning) {
  media = run("docker", ["compose", "--profile", "app", "exec", "-T", "api", "tar", "czf", "-", "-C", "/data", "media"]);
} else {
  const local = path.join(root, "server", "data");
  media = existsSync(path.join(local, "media")) ? run("tar", ["czf", "-", "-C", local, "media"]) : Buffer.alloc(0);
}
writeFileSync(path.join(dir, "media.tgz"), media);

const sha = (f) => createHash("sha256").update(readFileSync(path.join(dir, f))).digest("hex");
const manifest = { createdAt: new Date().toISOString(), database: db, files: { "db.dump": sha("db.dump"), "media.tgz": sha("media.tgz") }, mediaSource: apiRunning ? "docker volume" : "host" };
writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`db.dump ${(dump.length / 1024).toFixed(0)} KB, media.tgz ${(media.length / 1024).toFixed(0)} KB`);
console.log("Done. Copy the backups/ folder off this machine (see docs/RUNBOOK.md).");
