import { afterEach, describe, expect, it, vi } from "vitest";

// The AI reader talks only to the AI hub. These checks need no database.
describe("hub extractor", () => {
  afterEach(() => vi.unstubAllGlobals());

  const input = {
    image: Buffer.from("png"),
    mediaType: "image/png" as const,
    ocrText: "Model Name iPhone 13 Capacity 128 GB",
    categoryHint: "phone" as const,
    locale: "en" as const,
  };

  it("sends the redacted screenshot to the hub and keeps values the OCR saw", async () => {
    const { config } = await import("../src/config.js");
    (config as { AI_HUB_KEY?: string }).AI_HUB_KEY = "hub-test";
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push(url);
      const body = JSON.parse(String(init.body));
      expect(body.messages[1].content[0].image_url.url).toMatch(/^data:image\/png;base64,/);
      return Response.json({
        model: "claude-haiku-5-5",
        usage: { prompt_tokens: 1000, completion_tokens: 100 },
        choices: [{ message: { content: JSON.stringify({ category: "phone", notes: [], fields: [
          { key: "model", value: "iPhone 13", confidence: "high", evidence: "Model Name iPhone 13" },
          { key: "color", value: "Blue", confidence: "high", evidence: "Blue" },
        ] }) } }],
      });
    });
    const { HubExtractor } = await import("../src/adapters/ai/hub.js");
    const { extraction, usage } = await new HubExtractor().extract(input);
    expect(calls).toEqual([config.AI_HUB_URL.replace(/\/$/, "") + "/chat/completions"]);
    expect(extraction.fields.model?.value).toBe("iPhone 13");
    expect(extraction.fields.color?.confidence).toBe("low"); // not in the OCR text
    expect(usage?.costMicroUsd).toBe(150);
  });

  it("falls back to the local rules when the answer isn't valid JSON", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ choices: [{ message: { content: "sorry" } }] }));
    const { HubExtractor } = await import("../src/adapters/ai/hub.js");
    const { extraction } = await new HubExtractor().extract(input);
    expect(extraction.notes.join(" ")).toMatch(/basic reader/);
  });
});
