import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/messages";
import { IconSearch, IconX } from "../ui/icons";
import { Empty, ErrorState, ListingCard, Loading, type ListingSummary } from "../ui/kit";
import { useAsync } from "../lib/useAsync";
import { useAppConfig } from "../lib/appConfig";

type SearchResponse = {
  filters: { terms: string[]; category: string | null; maxPriceCents: number | null; minPriceCents: number | null; minCondition: string | null; quantity: number; delivery: string; city: string | null };
  results: (ListingSummary & { productId: string })[];
};


export function Browse() {
  const { t, money } = useI18n();
  const { currency: CURRENCY } = useAppConfig();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  useEffect(() => setQ(params.get("q") ?? ""), [params]);
  useEffect(() => {
    document.title = "Walashy";
  }, []);

  const query = params.toString();
  const { data, error, loading, reload } = useAsync(() => api<SearchResponse>(`/api/catalog/search?${query}`), [query]);

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v == null || v === "") next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: false });
  };

  const f = data?.filters;
  // Chips show exactly how the plain-language request was understood; each can be removed.
  const chips: { key: string; label: string; clear: Record<string, string | null> }[] = [];
  if (f?.category) chips.push({ key: "cat", label: t(f.category === "phone" ? "cat.phones" : "cat.laptops"), clear: { category: null } });
  if (f?.maxPriceCents) chips.push({ key: "max", label: t("browse.upTo", { p: money(f.maxPriceCents, CURRENCY) }), clear: { maxPrice: null } });
  if (f?.minPriceCents) chips.push({ key: "min", label: t("browse.from", { p: money(f.minPriceCents, CURRENCY) }), clear: { minPrice: null } });
  if (f?.minCondition) chips.push({ key: "cond", label: t("cond.atLeast", { c: t(`cond.${f.minCondition}` as MessageKey) }), clear: { minCondition: null } });
  if (f && f.quantity > 1) chips.push({ key: "qty", label: t("browse.qty", { n: f.quantity }), clear: { quantity: null } });
  if (f?.delivery === "delivery") chips.push({ key: "del", label: t("browse.delivery"), clear: { delivery: null } });
  if (f?.delivery === "pickup") chips.push({ key: "pick", label: t("browse.pickup"), clear: { delivery: null } });

  // Removing an interpreted filter: keep the remaining interpretation as explicit filters and
  // reduce the text to its search words, so the removed filter isn't re-read from the text.
  const removeChip = (c: (typeof chips)[number]) => {
    if (!f) return;
    const keep: Record<string, string | null> = {
      q: f.terms.join(" ") || null,
      category: f.category,
      maxPrice: f.maxPriceCents ? String(f.maxPriceCents) : null,
      minPrice: f.minPriceCents ? String(f.minPriceCents) : null,
      minCondition: f.minCondition,
      quantity: f.quantity > 1 ? String(f.quantity) : null,
      delivery: f.delivery === "any" ? null : f.delivery,
    };
    set({ ...keep, ...c.clear });
  };

  const category = params.get("category");
  const sort = params.get("sort") ?? "best";
  const productForOffer = data?.results[0]?.productId;

  return (
    <div>
      <h1 style={{ font: "700 clamp(28px, 6vw, 40px)/1.1 var(--font-display)", letterSpacing: "-0.025em", margin: "var(--s4) 0 var(--s4)", maxWidth: "18ch" }}>
        {t("browse.title")}
      </h1>
      <form
        role="search"
        className="hero-search"
        onSubmit={(e) => {
          e.preventDefault();
          const next = new URLSearchParams();
          if (q.trim()) next.set("q", q.trim());
          if (category) next.set("category", category);
          setParams(next);
        }}
      >
        <IconSearch size={20} className="muted" />
        <label htmlFor="q" className="sr-only">{t("browse.searchLabel")}</label>
        <input id="q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("browse.searchPlaceholder")} enterKeyHint="search" autoComplete="off" dir="auto" />
        <button className="btn primary sm" type="submit">{t("browse.search")}</button>
      </form>

      <div className="chips" style={{ marginTop: "var(--s3)" }} role="toolbar" aria-label={t("browse.filters")}>
        {[null, "phone", "laptop"].map((c) => (
          <button key={c ?? "all"} className="chip" aria-pressed={(category ?? null) === c} onClick={() => set({ category: c })}>
            {c ? t(c === "phone" ? "cat.phones" : "cat.laptops") : t("browse.all")}
          </button>
        ))}
        <span style={{ width: 1, background: "var(--line)", flexShrink: 0 }} />
        {(["best", "price", "newest"] as const).map((s) => (
          <button key={s} className="chip" aria-pressed={sort === s} onClick={() => set({ sort: s === "best" ? null : s })}>
            {t(`browse.sort.${s}`)}
          </button>
        ))}
      </div>

      {chips.length > 0 && (
        <div className="chips" aria-label={t("browse.filters")}>
          {chips.map((c) => (
            <button key={c.key} className="chip removable" onClick={() => removeChip(c)} aria-label={t("browse.removeFilter", { f: c.label })}>
              {c.label} <IconX size={14} />
            </button>
          ))}
        </div>
      )}

      <div style={{ marginTop: "var(--s4)" }}>
        {loading && !data ? (
          <Loading rows={4} />
        ) : error ? (
          <ErrorState error={error} onRetry={reload} />
        ) : data && data.results.length === 0 ? (
          <Empty
            title={t("browse.empty.title")}
            body={t("browse.empty.body")}
            action={
              <Link className="btn offer" to={`/offer/new?q=${encodeURIComponent(params.get("q") ?? "")}`}>
                {t("browse.makeOffer")}
              </Link>
            }
          />
        ) : (
          <>
            <div className="row between" style={{ marginBottom: "var(--s2)" }}>
              <span className="small muted" aria-live="polite">{t("browse.results", { n: data!.results.length })}</span>
              {productForOffer && params.get("q") && (
                <Link className="small" to={`/offer/new?product=${productForOffer}`}>{t("browse.makeOffer")}</Link>
              )}
            </div>
            <div className="grid">
              {data!.results.map((l) => (
                <ListingCard key={l.id} l={l} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
