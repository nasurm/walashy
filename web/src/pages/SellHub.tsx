import { useState } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/messages";
import { useSession } from "../lib/session";
import { useAsync } from "../lib/useAsync";
import { IconBolt, IconNext, IconPlus, IconScan } from "../ui/icons";
import { AsyncButton, Choice, Empty, ErrorState, Loading, PageHeader } from "../ui/kit";

type Mine = {
  listings: { id: string; status: string; category: string; title: string; priceCents: number | null; currency: string; quantityAvailable: number; quantityTotal: number; autoAcceptEnabled: boolean; bestOfferCents: number | null; coverUrl: string | null }[];
};

export function SellHub() {
  const { t, money } = useI18n();
  const { me, loading: sLoading } = useSession();
  const { data, error, loading, reload } = useAsync(() => (me ? api<Mine>("/api/listings/mine") : Promise.resolve({ listings: [] })), [me?.id]);
  if (!sLoading && !me) return <Navigate to="/signin?next=/sell" replace />;

  return (
    <div>
      <PageHeader title={t("sell.title")} actions={<Link className="btn primary sm" to="/sell/new"><IconPlus size={18} /> {t("sell.new")}</Link>} />
      {loading && !data ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data!.listings.length ? (
        <Empty title={t("sell.empty.title")} body={t("sell.empty.body")} action={<Link className="btn primary" to="/sell/new">{t("sell.new")}</Link>} />
      ) : (
        <div className="list">
          {data!.listings.map((l) => (
            <Link key={l.id} className="list-item" to={l.status === "draft" ? `/sell/${l.id}` : `/sell/${l.id}/offers`}>
              {l.coverUrl ? <img src={l.coverUrl} alt="" /> : <div className="ph" />}
              <div className="grow">
                <div className="t" dir="auto">{l.title}</div>
                <div className="s">
                  <span className={`tag ${l.status === "active" ? "good" : l.status === "removed" ? "bad" : ""}`}>{t(`sell.status.${l.status}` as MessageKey)}</span>{" "}
                  {l.priceCents != null && <span className="num">{money(l.priceCents, l.currency)}</span>}
                  {l.status !== "draft" && ` · ${l.quantityAvailable}/${l.quantityTotal}`}
                </div>
                <div className="row" style={{ gap: 6, marginTop: 4 }}>
                  {l.bestOfferCents && <span className="tag offer">{t("sell.bestOffer", { p: money(l.bestOfferCents, l.currency) })}</span>}
                  {l.autoAcceptEnabled && <span className="tag"><IconBolt size={14} /> {t("sell.autoOn")}</span>}
                </div>
              </div>
              <IconNext size={18} className="muted" />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function SellNew() {
  const { t, locale } = useI18n();
  const { me, loading } = useSession();
  const nav = useNavigate();
  // Staff open and close categories in the console; the choice only appears once there's more than one.
  const { data: open } = useAsync(() => api<{ categories: { key: string; labelEn: string; labelAr: string }[] }>("/api/catalog/categories"), []);
  const [picked, setPicked] = useState<string | null>(null);
  const category = picked ?? open?.categories[0]?.key ?? "phone";
  const [mode, setMode] = useState<"ai" | "manual">("ai");
  if (!loading && !me) return <Navigate to="/signin?next=/sell/new" replace />;
  return (
    <div style={{ maxWidth: 560 }}>
      <PageHeader title={t("sell.new")} back="/sell" />
      {open && open.categories.length > 1 && (
        <>
          <h2 className="section-title">{t("sell.what")}</h2>
          <div className="stack" style={{ marginBottom: "var(--s6)" }}>
            {open.categories.map((c) => (
              <Choice key={c.key} selected={category === c.key} onClick={() => setPicked(c.key)} title={locale === "ar" ? c.labelAr : c.labelEn} />
            ))}
          </div>
        </>
      )}
      <h2 className="section-title">{t("sell.how")}</h2>
      <div className="stack">
        <Choice selected={mode === "ai"} onClick={() => setMode("ai")} icon={<IconScan />} title={t("sell.mode.ai")} hint={t("sell.mode.ai.hint")} />
        <Choice selected={mode === "manual"} onClick={() => setMode("manual")} title={t("sell.mode.manual")} hint={t("sell.mode.manual.hint")} />
      </div>
      <div className="sticky-cta">
        <AsyncButton
          className="btn primary block"
          onClick={async () => {
            const r = await api<{ id: string }>("/api/listings", { body: { category, mode } });
            nav(`/sell/${r.id}`, { replace: true });
          }}
        >
          {t("sell.start")}
        </AsyncButton>
      </div>
    </div>
  );
}
