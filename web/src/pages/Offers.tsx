import { useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { api, ApiError } from "../lib/api";
import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/messages";
import { useSession } from "../lib/session";
import { useAsync } from "../lib/useAsync";
import { useAppConfig } from "../lib/appConfig";
import { AsyncButton, Choice, Empty, ErrorState, Field, Loading, MoneyInput, Notice, PageHeader, QtyStepper, SandboxBanner } from "../ui/kit";

type Product = { id: string; category: string; name: string; lowestAskCents: number | null; bestOfferCents: number | null; listingCount: number };
const CONDITIONS = ["new", "like_new", "good", "fair", "for_parts"] as const;
const DURATIONS = [24, 72, 168];

export function MakeOffer() {
  const { t, money } = useI18n();
  const { currency: CURRENCY, offerPayLater, offerPaymentHours } = useAppConfig();
  const { me, loading: sLoading } = useSession();
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const listingId = params.get("listing");
  const productParam = params.get("product");
  const q = params.get("q");

  const target = useAsync(async () => {
    if (listingId) {
      const l = await api<{ productId: string; condition: string; city: string }>(`/api/catalog/listings/${listingId}`);
      return { product: await api<Product>(`/api/catalog/products/${l.productId}`), listing: l };
    }
    if (productParam) return { product: await api<Product>(`/api/catalog/products/${productParam}`), listing: null };
    return null;
  }, [listingId, productParam]);

  const choices = useAsync(async () => {
    if (listingId || productParam || !q) return [];
    const r = await api<{ results: { productId: string; title: string }[] }>(`/api/catalog/search?q=${encodeURIComponent(q)}&limit=60`);
    const seen = new Map<string, string>();
    for (const x of r.results) if (!seen.has(x.productId)) seen.set(x.productId, x.title);
    return [...seen.entries()].map(([id, title]) => ({ id, title }));
  }, [q, listingId, productParam]);

  const [price, setPrice] = useState<number | null>(null);
  const [qty, setQty] = useState(1);
  const [cond, setCond] = useState<(typeof CONDITIONS)[number]>("good");
  const [mode, setMode] = useState<"either" | "pickup" | "delivery">("either");
  const [city, setCity] = useState(me?.city ?? "");
  const [maxFee, setMaxFee] = useState<number | null>(1000);
  const [hours, setHours] = useState(72);
  const [error, setError] = useState<ApiError | null>(null);

  if (!sLoading && !me) return <Navigate to={`/signin?next=${encodeURIComponent("/offer/new?" + params.toString())}`} replace />;
  if (target.loading || choices.loading) return <Loading />;
  if (target.error) return <ErrorState error={target.error} onRetry={target.reload} />;

  if (!target.data) {
    return (
      <div style={{ maxWidth: 560, margin: "0 auto" }}>
        <PageHeader title={t("offer.title")} back />
        {choices.data?.length ? (
          <div className="stack">
            {choices.data.map((c) => <Choice key={c.id} selected={false} onClick={() => setParams({ product: c.id })} title={c.title} />)}
          </div>
        ) : (
          <Empty title={t("browse.empty.title")} body={t("offers.empty")} action={<Link className="btn" to="/">{t("nav.browse")}</Link>} />
        )}
      </div>
    );
  }

  const p = target.data.product;
  const authAmount = (price ?? 0) * qty + (mode === "pickup" ? 0 : maxFee ?? 0);

  return (
    <div style={{ maxWidth: 560, margin: "0 auto" }}>
      <PageHeader title={t("offer.title")} back />
      <div className="card stack">
        <div style={{ fontWeight: 650 }} dir="auto">{t("offer.for", { p: p.name })}</div>
        <div className="small muted">{t("offer.explain")}</div>
        <div className="row wrap small">
          {p.lowestAskCents && <span className="tag">{t("offer.lowestAsk", { p: money(p.lowestAskCents, CURRENCY) })}</span>}
          {p.bestOfferCents && <span className="tag offer">{t("offer.bestBid", { p: money(p.bestOfferCents, CURRENCY) })}</span>}
        </div>
      </div>
      <div className="stack-lg" style={{ marginTop: "var(--s5)" }}>
        <Field label={t("offer.price")}>{(id) => <MoneyInput id={id} value={price} onChange={setPrice} currency={CURRENCY} />}</Field>
        <div className="row between">
          <span className="label">{t("common.qty")}</span>
          <QtyStepper value={qty} max={100} onChange={setQty} label={t("common.qty")} />
        </div>
        <div>
          <div className="label" style={{ marginBottom: 6 }}>{t("offer.minCondition")}</div>
          <div className="chips" style={{ flexWrap: "wrap" }}>
            {CONDITIONS.map((c) => <button key={c} className="chip" aria-pressed={cond === c} onClick={() => setCond(c)}>{t(`cond.${c}`)}</button>)}
          </div>
        </div>
        <div>
          <div className="label" style={{ marginBottom: 6 }}>{t("offer.handover")}</div>
          <div className="chips">
            {(["either", "delivery", "pickup"] as const).map((m) => (
              <button key={m} className="chip" aria-pressed={mode === m} onClick={() => setMode(m)}>
                {m === "either" ? t("offer.either") : t(m === "delivery" ? "browse.delivery" : "browse.pickup")}
              </button>
            ))}
          </div>
        </div>
        {mode !== "delivery" && <Field label={t("offer.city")}>{(id) => <input id={id} className="input" value={city} onChange={(e) => setCity(e.target.value)} dir="auto" />}</Field>}
        {mode !== "pickup" && <Field label={t("offer.maxDeliveryFee")}>{(id) => <MoneyInput id={id} value={maxFee} onChange={setMaxFee} currency={CURRENCY} />}</Field>}
        <div>
          <div className="label" style={{ marginBottom: 6 }}>{t("offer.expires")}</div>
          <div className="chips">
            {DURATIONS.map((h) => <button key={h} className="chip" aria-pressed={hours === h} onClick={() => setHours(h)}>{h < 48 ? t("offer.hours", { n: h }) : t("offer.days", { n: h / 24 })}</button>)}
          </div>
        </div>
        {price ? (
          <Notice>
            {offerPayLater
              ? t("offer.paymentLater", { amount: money(authAmount, CURRENCY), hours: offerPaymentHours })
              : t("offer.payment", { amount: money(authAmount, CURRENCY) })}
          </Notice>
        ) : null}
        <SandboxBanner />
        {error && <PaymentError error={error} />}
      </div>
      <div className="sticky-cta">
        <AsyncButton
          className="btn offer block"
          disabled={!price || (mode === "pickup" && !city.trim())}
          onClick={async () => {
            setError(null);
            try {
              const r = await api<{ offerId: string; authorizeUrl: string | null }>("/api/offers", {
                body: {
                  ...(listingId ? { listingId } : { productId: p.id }),
                  minCondition: cond, quantity: qty, unitPriceCents: price, deliveryMode: mode, city: city.trim(),
                  maxDeliveryFeeCents: mode === "pickup" ? 0 : maxFee ?? 0, expiresInHours: hours,
                },
              });
              // With a card hold: the provider's page, then back to /offers. Without one: placed, pay on acceptance.
              if (r.authorizeUrl) window.location.href = r.authorizeUrl;
              else nav(`/offers?created=${r.offerId}`);
            } catch (e) {
              setError(e as ApiError);
            }
          }}
        >
          {t("offer.submit")}
        </AsyncButton>
      </div>
    </div>
  );
}

type MyOffer = { id: string; product: string; productId: string; status: string; quantity: number; unitPriceCents: number; currency: string; minCondition: string; expiresAt: string; authorizedCents: number; authorizeUrl: string | null; orderId: string | null };

export function MyOffers({ embedded = false }: { embedded?: boolean }) {
  const { t, money, relative } = useI18n();
  const { me, loading: sLoading } = useSession();
  const [params] = useSearchParams();
  const { data, error, loading, reload } = useAsync(() => (me ? api<{ offers: MyOffer[] }>("/api/offers/mine") : Promise.resolve({ offers: [] })), [me?.id]);
  if (!sLoading && !me) return <Navigate to="/signin?next=/offers" replace />;
  return (
    <div style={{ maxWidth: 640, margin: "0 auto" }}>
      {!embedded && <PageHeader title={t("offers.title")} back />}
      {params.get("created") && <Notice kind="good">{t("offers.placed")}</Notice>}
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : !data!.offers.length ? (
        <Empty title={t("offers.title")} body={t("offers.empty")} />
      ) : (
        <div className="stack" style={{ marginTop: "var(--s3)" }}>
          {data!.offers.map((o) => (
            <div key={o.id} className="card stack">
              <div className="row between">
                <strong dir="auto">{o.product}</strong>
                <span className="price num" style={{ fontSize: 18 }}>{money(o.unitPriceCents, o.currency)}</span>
              </div>
              <div className="small muted">
                {o.quantity} × · {t("cond.atLeast", { c: t(`cond.${o.minCondition}` as MessageKey) })} · {t("manage.expires", { d: relative(o.expiresAt) })}
              </div>
              <span className={`tag ${o.status === "active" ? "offer" : o.status === "fulfilled" ? "good" : ""}`}>{t(`offers.status.${o.status}` as MessageKey)}</span>
              <div className="row wrap">
                {o.authorizeUrl && <a className="btn sm offer" href={o.authorizeUrl}>{t("offers.authorize")}</a>}
                {(o.status === "active" || o.status === "pending_authorization") && (
                  <AsyncButton className="btn sm" onClick={async () => { await api(`/api/offers/${o.id}/cancel`, { body: {} }); await reload(); }}>{t("offers.withdraw")}</AsyncButton>
                )}
                {o.orderId && <Link className="btn sm" to={`/orders/${o.orderId}`}>{t("offers.viewOrder")}</Link>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** A failed payment step; when the payment page needs a mobile number, a place to give one right here. */
export function PaymentError({ error }: { error: ApiError }) {
  if (error.code === "phone_required") return <PayMobileForm />;
  return <Notice kind="bad">{error.message}</Notice>;
}

function PayMobileForm() {
  const { t } = useI18n();
  const [mobile, setMobile] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (saved) return <Notice kind="good">{t("pay.mobileSaved")}</Notice>;
  return (
    <div className="card stack">
      <Field label={t("pay.mobileLabel")} hint={t("pay.mobileHint")}>
        {(id, d) => <input id={id} className="input" type="tel" inputMode="tel" autoComplete="tel" dir="ltr" placeholder="05xxxxxxxx" value={mobile} onChange={(e) => setMobile(e.target.value)} aria-describedby={d} />}
      </Field>
      {error && <Notice kind="bad">{error}</Notice>}
      <AsyncButton
        className="btn primary"
        disabled={mobile.trim().length < 9}
        onClick={async () => {
          setError(null);
          try {
            await api("/api/me/pay-mobile", { method: "PUT", body: { mobile } });
            setSaved(true);
          } catch (e) {
            setError((e as ApiError).message);
          }
        }}
      >
        {t("common.save")}
      </AsyncButton>
    </div>
  );
}
