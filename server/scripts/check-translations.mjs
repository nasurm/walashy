// CI check: every user-facing server error message must have an Arabic translation in src/lib/i18n.ts.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const files = [];
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = path.join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".ts")) files.push(p);
  }
};
walk("src");

const i18n = readFileSync("src/lib/i18n.ts", "utf8");
const re =
  /(?:badRequest|conflict|notFound|forbidden|unauthorized|tooMany)\(\s*"([^"]+)"|new AppError\(\d+,\s*"\w+",\s*"([^"]+)"|rateLimit\([\s\S]{0,400}?\],\s*"([^"]+)"|translateError\("([^"]+)"|error: "([^"]+)"/g;
const missing = new Set();
for (const f of files) {
  for (const m of readFileSync(f, "utf8").matchAll(re)) {
    const msg = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5];
    if (msg && !i18n.includes(JSON.stringify(msg))) missing.add(msg);
  }
}
if (missing.size) {
  console.error("Server messages without an Arabic translation (add them to src/lib/i18n.ts):");
  for (const m of missing) console.error("  " + JSON.stringify(m));
  process.exit(1);
}
console.log("All server messages have Arabic translations.");
