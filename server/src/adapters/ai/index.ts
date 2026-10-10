import { config } from "../../config.js";
import { ClaudeExtractor } from "./claude.js";
import { LocalExtractor } from "./local.js";
import type { Extractor } from "./types.js";

export * from "./types.js";

export const localExtractor = new LocalExtractor();

let claude: ClaudeExtractor | null = null;

/** The configured extractor, or null when AI is switched off (manual listing still works). */
export function getExtractor(provider = config.AI_PROVIDER): Extractor | null {
  if (provider === "off") return null;
  if (provider === "claude") return (claude ??= new ClaudeExtractor());
  return localExtractor;
}
