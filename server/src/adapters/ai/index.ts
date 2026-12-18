import { config } from "../../config.js";
import { HubExtractor } from "./hub.js";
import { LocalExtractor } from "./local.js";
import type { Extractor } from "./types.js";

export * from "./types.js";

export const localExtractor = new LocalExtractor();

let hub: HubExtractor | null = null;

/** The configured extractor, or null when AI is switched off (manual listing still works). */
export function getExtractor(provider: string = config.AI_PROVIDER): Extractor | null {
  if (provider === "off") return null;
  // "claude" is what drafts started before the move to the AI hub recorded; they now read through the hub too.
  if (provider === "hub" || provider === "claude") return (hub ??= new HubExtractor());
  return localExtractor;
}
