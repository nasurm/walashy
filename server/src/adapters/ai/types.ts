export const PHONE_FIELDS = ["brand", "model", "model_number", "storage", "ram", "os_version", "battery_health", "color"] as const;
export const LAPTOP_FIELDS = ["brand", "model", "processor", "ram", "storage", "graphics", "os_version", "screen_size", "year"] as const;
export const ALL_FIELDS = [...new Set([...PHONE_FIELDS, ...LAPTOP_FIELDS])] as readonly string[];

export type FieldKey = (typeof PHONE_FIELDS)[number] | (typeof LAPTOP_FIELDS)[number];
export type Confidence = "high" | "medium" | "low";
export type ExtractedField = { value: string; confidence: Confidence; note?: string };

export type Extraction = {
  category: "phone" | "laptop" | null;
  fields: Partial<Record<FieldKey, ExtractedField>>;
  notes: string[];
};

export type OcrWord = { text: string; bbox: { x0: number; y0: number; x1: number; y1: number }; confidence: number };
export type OcrLine = { text: string; words: OcrWord[] };
export type OcrResult = { text: string; lines: OcrLine[]; confidence: number };

export type ExtractInput = {
  /** The already-redacted image. Unredacted images never leave the OCR/redaction step. */
  image: Buffer;
  mediaType: "image/png" | "image/jpeg" | "image/webp";
  ocrText: string;
  categoryHint: "phone" | "laptop";
  /** The seller's language, used for notes addressed to them. */
  locale: "en" | "ar";
};

export type Usage = { model: string; inputTokens: number; outputTokens: number; costMicroUsd: number };

export interface Extractor {
  readonly name: string;
  extract(input: ExtractInput): Promise<{ extraction: Extraction; usage?: Usage }>;
}

export const FIELD_LABELS: Record<string, string> = {
  brand: "Brand",
  model: "Model",
  model_number: "Model number",
  storage: "Storage",
  ram: "Memory (RAM)",
  os_version: "Software version",
  battery_health: "Battery health",
  color: "Colour",
  processor: "Processor",
  graphics: "Graphics",
  screen_size: "Screen size",
  year: "Year",
};
