import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api } from "../lib/api";
import { useCart } from "../lib/cart";
import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/messages";
import { useRequireAuth, useSession } from "../lib/session";
import { useAsync } from "../lib/useAsync";
import { IconChat, IconFlag, IconHeart, IconShield, IconStore, IconTruck } from "../ui/icons";
import { AsyncButton, CondTag, ConfirmDialog, ErrorState, Loading, PageHeader, QtyStepper, SpecList, useToast, type PublicSpec } from "../ui/kit";

type Detail = {
  id: string;
  status: string;
  title: string;
  category: string;
  productId: string;
  specs: PublicSpec[];
  condition: string;
  defects: string;
  accessories: string[];
  description: string;
  priceCents: number;
  currency: string;
  quantityAvailable: number;
  city: string;
  pickupAvailable: boolean;
  deliveryAvailable: boolean;
  deliveryFeeCents: number;
  deliveryDays: number;
  aiAssisted: boolean;
  photos: { id: string; url: string; thumbUrl: string; view: string }[];
  seller: { id: string; displayName: string; verified: boolean; city: string; memberSince: string; rating: { average: number | null; count: number } };
  bestOfferCents: number | null;
};

export function ListingPage() {
  const { id } = useParams();
  const { t, money, date } = useI18n();
  const { me } = useSession();
  const requireAuth = useRequireAuth();
  const nav = useNavigate();
  const toast = useToast();
  const cart = useCart();
  const { data: l, error, loading, reload } = useAsync(() => api<Detail>(`/api/catalog/listings/${id}`), [id]);
  const mine = useAsync(() => api<{ favorite: boolean; isOwner: boolean }>(`/api/catalog/listings/${id}/me`), [id, me?.id]);
  const [qty, setQty] = useState(1);
  const [fulfillment, setFulfillment] = useState<"pickup" | "delivery" | null>(null);
  const [photoIdx, setPhotoIdx] = useState(0);
  const [reporting, setReporting] = useState(false);
  const [reason, setReason] = useState("scam");
  const [details, setDetails] = useState("");

  if (loading && !l) return <Loading />;
  if (error || !l) return <ErrorState error={error} onRetry={reload} />;

  const how = fulfillment ?? (l.pickupAvailable ? "pickup" : "delivery");
  const total = l.priceCents * qty + (how === "delivery" ? l.deliveryFeeCents : 0);
  const soldOut = l.status === "sold_out" || l.quantityAvailable === 0;
  const isOwner = mine.data?.isOwner;

  const addToCart = () => {
    cart.add({
      listingId: l.id, title: l.title, priceCents: l.priceCents, currency: l.currency, quantity: qty, maxQuantity: l.quantityAvailable,
      fulfillment: how, pickupAvailable: l.pickupAvailable, deliveryAvailable: l.deliveryAvailable, coverUrl: l.photos[0]?.thumbUrl ?? null,
    });
  };

  return (
    <div>
      <PageHeader title={l.title} back />
      <div className="listing-layout">
        <div className="stack">
          <div
            className="gallery"
            onScroll={(e) => {
              const el = e.currentTarget;
              setPhotoIdx(Math.round(Math.abs(el.scrollLeft) / el.clientWidth));
            }}
            tabIndex={0}
            aria-label={`${l.photos.length} photos`}
          >
            {l.photos.map((p) => (
              <img key={p.id} src={p.url} alt={t(`view.${p.view}` as MessageKey)} loading="lazy" />
            ))}
          </div>
          <div className="dots" aria-hidden>
            {l.photos.map((p, i) => <span key={p.id} className={i === photoIdx ? "on" : ""} />)}
          </div>

          <SpecList specs={l.specs} aiAssisted={l.aiAssisted} />

          <section className="card">
            <div className="row between"><span className="muted">{t("listing.condition")}</span><CondTag c={l.condition} /></div>
            <hr className="divider" />
            <div className="muted small">{t("listing.defects")}</div>
            <p style={{ margin: "4px 0 0" }} dir="auto">{l.defects || t("listing.noDefects")}</p>
            {l.accessories.length > 0 && (
              <>
                <hr className="divider" />
                <div className="muted small">{t("listing.accessories")}</div>
                <p style={{ margin: "4px 0 0" }} dir="auto">{l.accessories.join(" · ")}</p>
              </>
            )}
            {l.description && (
              <>
                <hr className="divider" />
                <div className="muted small">{t("listing.description")}</div>
                <p style={{ margin: "4px 0 0", whiteSpace: "pre-wrap" }} dir="auto">{l.description}</p>
              </>
            )}
          </section>
        </div>

        <aside className="side stack">
          <section className="card stack">
            <div className="muted small">{t("listing.askingPrice")}</div>
            <div className="price-xl">{money(l.priceCents, l.currency)}</div>
            <div className="small muted">{t("common.available", { n: l.quantityAvailable })}</div>
            {l.bestOfferCents && <div className="tag offer">{t("listing.bestOffer", { p: money(l.bestOfferCents, l.currency) })}</div>}

            {!soldOut && !isOwner && (
              <>
                {l.pickupAvailable && l.deliveryAvailable && (
                  <div className="choice-grid" role="radiogroup">
                    <button type="button" role="radio" className="choice" aria-checked={how === "pickup"} onClick={() => setFulfillment("pickup")}>
                      <strong className="row"><IconStore size={18} /> {t("browse.pickup")}</strong>
                      <span dir="auto">{l.city}</span>
                    </button>
                    <button type="button" role="radio" className="choice" aria-checked={how === "delivery"} onClick={() => setFulfillment("delivery")}>
                      <strong className="row"><IconTruck size={18} /> {t("browse.delivery")}</strong>
                      <span>{money(l.deliveryFeeCents, l.currency)}</span>
                    </button>
                  </div>
                )}
                <div className="small muted">
                  {how === "delivery"
                    ? t("listing.deliveryIn", { d: l.deliveryDays, fee: l.deliveryFeeCents ? money(l.deliveryFeeCents, l.currency) : t("listing.freeDelivery") })
                    : t("listing.pickupIn", { city: l.city })}
                </div>
                {l.quantityAvailable > 1 && (
                  <div className="row between">
                    <span className="label">{t("common.qty")}</span>
                    <QtyStepper value={qty} max={l.quantityAvailable} onChange={setQty} label={t("common.qty")} />
                  </div>
                )}
                <div className="row between" style={{ fontWeight: 650 }}>
                  <span>{t("cart.total")}</span>
                  <span className="price num">{money(total, l.currency)}</span>
                </div>
                <button className="btn primary block" onClick={() => requireAuth(() => { addToCart(); nav("/cart"); })}>
                  {t("listing.buyNow")}
                </button>
                <div className="row">
                  <button className="btn grow" onClick={() => { addToCart(); toast(t("listing.addedToCart")); }}>{t("listing.addToCart")}</button>
                  <Link className="btn offer grow" to={`/offer/new?listing=${l.id}`}>{t("listing.offer")}</Link>
                </div>
              </>
            )}
            {soldOut && !isOwner && (
              <>
                <div className="tag bad">{t("listing.soldOut")}</div>
                <Link className="btn offer block" to={`/offer/new?product=${l.productId}`}>{t("listing.offer")}</Link>
              </>
            )}
            {isOwner && (
              <>
                <div className="notice">{t("listing.yours")}</div>
                <Link className="btn block" to={`/sell/${l.id}/offers`}>{t("listing.manage")}</Link>
              </>
            )}
            <div className="row small muted" style={{ alignItems: "flex-start" }}>
              <IconShield size={18} /> <span>{t("listing.protection")}</span>
            </div>
          </section>

          <section className="card stack">
            <div className="muted small">{t("listing.seller")}</div>
            <div className="row between">
              <div>
                <div style={{ fontWeight: 650 }} dir="auto">{l.seller.displayName}</div>
                <div className="small muted">
                  {l.seller.rating.count ? t("listing.reviews", { avg: l.seller.rating.average ?? "", n: l.seller.rating.count }) : t("listing.noReviews")}
                </div>
                <div className="tiny muted">{t("listing.memberSince", { d: date(l.seller.memberSince, { month: "short", year: "numeric" }) })}</div>
              </div>
              {l.seller.verified && <span className="tag good">{t("browse.verified")}</span>}
            </div>
            {!isOwner && (
              <AsyncButton
                className="btn block"
                onClick={async () => {
                  if (!requireAuth()) return;
                  const c = await api<{ id: string }>("/api/conversations", { body: { listingId: l.id } });
                  nav(`/inbox/${c.id}`);
                }}
              >
                <IconChat size={18} /> {t("listing.message")}
              </AsyncButton>
            )}
            <div className="tiny muted">{t("listing.privacy")}</div>
          </section>

          {!isOwner && (
            <div className="row">
              <AsyncButton
                className="btn ghost sm"
                onClick={async () => {
                  if (!requireAuth()) return;
                  const fav = mine.data?.favorite;
                  await api(`/api/favorites/${l.id}`, { method: fav ? "DELETE" : "PUT" });
                  await mine.reload();
                }}
              >
                <IconHeart size={18} filled={mine.data?.favorite} /> {mine.data?.favorite ? t("listing.saved") : t("listing.save")}
              </AsyncButton>
              <button className="btn ghost sm" onClick={() => requireAuth(() => setReporting(true))}>
                <IconFlag size={18} /> {t("listing.report")}
              </button>
            </div>
          )}
        </aside>
      </div>

      <ConfirmDialog
        open={reporting}
        title={t("report.title")}
        confirmLabel={t("report.send")}
        onClose={() => setReporting(false)}
        onConfirm={async () => {
          await api("/api/reports", { body: { targetType: "listing", targetId: l.id, reason, details } });
          toast(t("common.reported"));
        }}
        body={
          <div className="stack">
            <div className="stack" role="radiogroup">
              {(["scam", "stolen", "counterfeit", "wrong_info", "other"] as const).map((r) => (
                <button key={r} type="button" role="radio" className="choice" aria-checked={reason === r} onClick={() => setReason(r)}>
                  <strong>{t(`report.${r}`)}</strong>
                </button>
              ))}
            </div>
            <label className="label" htmlFor="report-details">{t("report.details")}</label>
            <textarea id="report-details" className="input" value={details} onChange={(e) => setDetails(e.target.value)} maxLength={1000} dir="auto" />
          </div>
        }
      />
    </div>
  );
}
