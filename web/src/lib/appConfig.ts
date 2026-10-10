import { useEffect, useState } from "react";

export type AppConfig = { currency: string; country: string; countryCode: string; sandboxPayments: boolean };

const DEFAULTS: AppConfig = { currency: "SAR", country: "SA", countryCode: "+966", sandboxPayments: true };
let cache: AppConfig | null = null;
let pending: Promise<AppConfig> | null = null;

function load(): Promise<AppConfig> {
  pending ??= fetch("/api/config")
    .then((r) => (r.ok ? r.json() : DEFAULTS))
    .catch(() => DEFAULTS)
    .then((c: AppConfig) => (cache = { ...DEFAULTS, ...c }));
  return pending;
}

/** Market settings (currency, country) from the server; defaults to Saudi Arabia until loaded. */
export function useAppConfig(): AppConfig {
  const [cfg, setCfg] = useState<AppConfig>(cache ?? DEFAULTS);
  useEffect(() => {
    if (!cache) load().then(setCfg);
  }, []);
  return cfg;
}
