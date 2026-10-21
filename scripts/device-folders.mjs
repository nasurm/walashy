// Creates an empty photo folder for every model in device-library/devices.json:
//   device-library/images/<Brand>/<Model>/        (laptops: images/laptops/<Brand>/<Model>/)
// Safe to run again: existing folders and photos are never touched. Run after adding models to devices.json.
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../device-library");
const lib = JSON.parse(readFileSync(path.join(root, "devices.json"), "utf8"));
// Characters Windows doesn't allow in folder names.
const safe = (s) => s.replace(/[<>:"/\|?*]/g, "-").trim();
let n = 0;
for (const category of ["phone", "laptop"]) {
  for (const [brand, models] of Object.entries(lib[category] ?? {})) {
    for (const model of Object.keys(models)) {
      const dir = path.join(root, "images", ...(category === "phone" ? [] : ["laptops"]), safe(brand), safe(model));
      mkdirSync(dir, { recursive: true });
      n++;
    }
  }
}
console.log(`${n} model folders ready under ${path.join(root, "images")}`);
