// Fails if the UI uses a message key that has no English/Arabic entry in src/lib/messages.ts,
// or if any entry is missing its Arabic text.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const messages = readFileSync("src/lib/messages.ts", "utf8");
const keys = new Set([...messages.matchAll(/^\s+"([\w.]+)":\s*\[/gm)].map((m) => m[1]));
const emptyArabic = [...messages.matchAll(/^\s+"([\w.]+)":\s*\["[^"]*",\s*""\]/gm)].map((m) => m[1]);

const files = [];
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = path.join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.tsx?$/.test(p) && !p.endsWith("messages.ts")) files.push(p);
  }
};
walk("src");

const missing = new Set();
const dynamicPrefixes = new Set();
for (const f of files) {
  const s = readFileSync(f, "utf8");
  for (const m of s.matchAll(/\bt\(\s*"([\w.]+)"/g)) if (!keys.has(m[1])) missing.add(`${m[1]}  (${f})`);
  for (const m of s.matchAll(/\bt\(\s*(?:[^,)]*\?\s*)?"([\w.]+)"\s*:\s*"([\w.]+)"/g)) {
    for (const k of [m[1], m[2]]) if (!keys.has(k)) missing.add(`${k}  (${f})`);
  }
  for (const m of s.matchAll(/`([\w]+(?:\.[\w]+)*)\.\$\{/g)) dynamicPrefixes.add(`${m[1]}  (${f})`);
}
for (const entry of dynamicPrefixes) {
  const prefix = entry.split("  ")[0] + ".";
  if (![...keys].some((k) => k.startsWith(prefix))) missing.add(`${prefix}*  ${entry.split("  ")[1]}`);
}

if (missing.size || emptyArabic.length) {
  for (const m of missing) console.error("missing message key: " + m);
  for (const k of emptyArabic) console.error("missing Arabic text: " + k);
  process.exit(1);
}
console.log(`i18n OK: ${keys.size} keys, English and Arabic.`);
