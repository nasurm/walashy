import { config } from "../../config.js";
import { canonicalCity } from "../../lib/cities.js";
import { log } from "../../lib/logger.js";
import { normalizeDigits } from "../../lib/text.js";

// Saudi National Address lookup: a short address (4 letters + 4 digits, e.g. RRRD2929) → the full
// address. Backed by Saudi Post's (SPL) National Address API. Results are cached in memory, so a
// code someone has looked up before answers in under a millisecond.

export type LookedUpAddress = {
  shortCode: string;
  city: string; // canonical English name when the city is on our list, otherwise SPL's spelling
  district: string;
  street: string;
  buildingNo: string;
  postalCode: string;
  additionalNo: string | null;
};
export type LookupResult = { found: true; address: LookedUpAddress } | { found: false; reason: "not_found" | "unavailable" };

export interface AddressLookup {
  readonly name: string;
  lookup(shortCode: string, lang: "ar" | "en"): Promise<LookupResult>;
}

class OffLookup implements AddressLookup {
  readonly name = "off";
  async lookup(): Promise<LookupResult> {
    return { found: false, reason: "unavailable" };
  }
}

const clean = (v: unknown) => normalizeDigits(String(v ?? "")).trim();

/** SPL National Address API: GET …/NationalAddressByShortAddress/NationalAddressByShortAddress, key in the `api_key` header. */
export class SplLookup implements AddressLookup {
  readonly name = "spl";
  constructor(
    private baseUrl: string,
    private apiKey: string,
  ) {}
  async lookup(shortCode: string, lang: "ar" | "en"): Promise<LookupResult> {
    const url = new URL("NationalAddressByShortAddress/NationalAddressByShortAddress", this.baseUrl);
    url.search = new URLSearchParams({ shortaddress: shortCode, language: lang === "ar" ? "A" : "E", format: "json" }).toString();
    let res: Response;
    try {
      res = await fetch(url, { headers: { api_key: this.apiKey, accept: "application/json" }, signal: AbortSignal.timeout(4000) });
    } catch (err) {
      log.warn({ err: (err as Error).message }, "national address lookup failed");
      return { found: false, reason: "unavailable" };
    }
    if (res.status === 404) return { found: false, reason: "not_found" };
    if (!res.ok) {
      log.warn({ status: res.status }, "national address lookup error");
      return { found: false, reason: "unavailable" };
    }
    const body = (await res.json().catch(() => null)) as { Addresses?: Record<string, unknown>[] } | null;
    const a = body?.Addresses?.[0];
    if (!a || !clean(a.BuildingNumber)) return { found: false, reason: "not_found" };
    const city = clean(a.City);
    return {
      found: true,
      address: {
        shortCode,
        city: canonicalCity(city) ?? city,
        district: clean(a.District),
        street: clean(a.Street),
        buildingNo: clean(a.BuildingNumber),
        postalCode: clean(a.PostCode),
        additionalNo: clean(a.AdditionalNumber) || null,
      },
    };
  }
}

const provider: AddressLookup = config.ADDRESS_LOOKUP === "spl" ? new SplLookup(config.SPL_API_URL, config.SPL_API_KEY!) : new OffLookup();

// Found addresses are kept a day (they rarely change); misses only briefly, so a new code works soon.
const cache = new Map<string, { value: LookupResult; expires: number }>();
const MAX = 5000;

export const addressLookup = {
  name: provider.name,
  async lookup(shortCode: string, lang: "ar" | "en"): Promise<LookupResult> {
    const key = `${shortCode}:${lang}`;
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;
    const value = await provider.lookup(shortCode, lang);
    if (value.found || value.reason === "not_found") {
      if (cache.size >= MAX) cache.delete(cache.keys().next().value!);
      cache.set(key, { value, expires: Date.now() + (value.found ? 86_400_000 : 600_000) });
    }
    return value;
  },
};
