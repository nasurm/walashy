import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api } from "../lib/api";
import { useCart } from "../lib/cart";
import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/messages";
import { useRequireAuth, useSession } from "../lib/session";
import { useAsync } from "../lib/useAsync";
import { IconChat, IconCheck, IconFlag, IconNext, IconShield, IconStore, IconTag, IconTruck, IconVerified } from "../ui/icons";
import { AsyncButton, ConfirmDialog, Grade, GradeGuide, ErrorState, HeartButton, Loading, PaymentMethods, QtyStepper, SpecList, WarrantyText, useToast, type PublicSpec, type Warranty } from "../ui/kit";

type Other = { id: string; priceCents: number; currency: string; condition: string; city: string; deliveryAvailable: boolean; seller: { displayName: string; verified: boolean }; coverUrl: string | null };
type Detail = {
  id: string;
  status: string;
  title: string;
  category: string;
  brand: string;
  productId: string;
  specs: PublicSpec[];
  condition: string;
  defects: string;
  accessories: string[];
  description: string;
  priceCents: number;
  newPriceCents: number | null;
  savingsPct: number | null;
  currency: string;
  quantityAvailable: number;
  city: string;
  pickupAvailable: boolean;
  deliveryAvailable: boolean;
  deliveryFeeCents: number;
  deliveryDays: number;
  aiAssisted: boolean;
  imeiRecorded?: boolean;
  warranty?: Warranty;
  photos: { id: string; url: string; thumbUrl: string; view: string }[];
  seller: { id: string; displayName: string; verified: boolean; city: string; memberSince: string; rating: { average: number | null; count: number }; business?: { name: string } | null };
  bestOfferCents: number | null;
  offerCount: number;
  otherSellers: Other[];
};

const PICKER_CONDITIONS = ["new", "like_new", "good", "fair"] as const;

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
  const gallery = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (l) document.title = `${l.title} · Walashy`;
  }, [l]);
  // Room at the bottom of the page for the pinned buy bar on phones.
  useEffect(() => {
    document.body.classList.add("has-buybar");
    return () => document.body.classList.remove("has-buybar");
  }, []);
  useEffect(() => {
    setQty(1);
    setFulfillment(null);
    setPhotoIdx(0);
  }, [id]);

  if (loading && !l) return <Loading />;
  if (error || !l) return <ErrorState error={error} onRetry={reload} />;

  const how = fulfillment ?? (l.deliveryAvailable ? "delivery" : "pickup");
  const total = l.priceCents * qty + (how === "delivery" ? l.deliveryFeeCents : 0);
  const soldOut = l.status === "sold_out" || l.quantityAvailable === 0;
  const isOwner = mine.data?.isOwner;
  const canBuy = !soldOut && !isOwner;
  const battery = l.specs.find((s) => s.key === "battery_health")?.value;

  // Condition picker: this phone from every seller, cheapest price per condition.
  const byCondition = new Map<string, { id: string; priceCents: number }>();
  for (const o of [{ id: l.id, priceCents: l.priceCents, condition: l.condition }, ...l.otherSellers]) {
    const cur = byCondition.get(o.condition);
    if (o.condition === l.condition) byCondition.set(o.condition, { id: l.id, priceCents: l.priceCents });
    else if (!cur || o.priceCents < cur.priceCents) byCondition.set(o.condition, { id: o.id, priceCents: o.priceCents });
  }
  const pickerConditions = PICKER_CONDITIONS.filter((c) => c !== "new" || byCondition.has("new"));
  if (!pickerConditions.includes(l.condition as (typeof PICKER_CONDITIONS)[number])) pickerConditions.push(l.condition as (typeof PICKER_CONDITIONS)[number]);

  const addToCart = () => {
    cart.add({
      listingId: l.id, title: l.title, priceCents: l.priceCents, currency: l.currency, quantity: qty, maxQuantity: l.quantityAvailable,
      fulfillment: how, pickupAvailable: l.pickupAvailable, deliveryAvailable: l.deliveryAvailable, coverUrl: l.photos[0]?.thumbUrl ?? null,
    });
  };
  const buyNow = () => requireAuth(() => { addToCart(); nav("/cart"); });
  const showPhoto = (i: number) => {
    gallery.current?.children[i]?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    setPhotoIdx(i);
  };
  const viewName = (v: string) => t(`view.${v}` as MessageKey);

  return (
    <div>
      <nav className="crumbs" aria-label={t("nav.browse")}>
        <Link to="/">{t("nav.browse")}</Link>
        <IconNext size={14} />
        <Link to={`/?brand=${encodeURIComponent(l.brand)}`}>{l.brand}</Link>
        <IconNext size={14} />
        <span aria-current="page" dir="auto">{l.title}</span>
      </nav>

      <div className="listing">
        <section className="gallery-area" aria-roledescription="carousel" aria-label={l.title}>
          <div className="gallery-main">
            <div
              ref={gallery}
              className="gallery"
              onScroll={(e) => {
                const el = e.currentTarget;
                setPhotoIdx(Math.round(Math.abs(el.scrollLeft) / el.clientWidth));
              }}
              tabIndex={0}
              aria-label={t("listing.photo", { n: photoIdx + 1, v: viewName(l.photos[photoIdx]?.view ?? "front") })}
            >
              {l.photos.map((p, i) => (
                <img key={p.id} src={p.url} alt={t("listing.photo", { n: i + 1, v: viewName(p.view) })} loading={i ? "lazy" : "eager"} />
              ))}
            </div>
            {!isOwner && <HeartButton id={l.id} title={l.title} />}
            <span className="gallery-count" aria-hidden>{photoIdx + 1} / {l.photos.length}</span>
          </div>
          <div className="dots" aria-hidden>{l.photos.map((p, i) => <span key={p.id} className={i === photoIdx ? "on" : ""} />)}</div>
          {l.photos.length > 1 && (
            <div className="gallery-thumbs">
              {l.photos.map((p, i) => (
                <button key={p.id} aria-current={i === photoIdx} aria-label={t("listing.photo", { n: i + 1, v: viewName(p.view) })} onClick={() => showPhoto(i)}>
                  <img src={p.thumbUrl} alt="" loading="lazy" />
                </button>
              ))}
            </div>
          )}
        </section>

        <aside className="buy-area">
          <div className="buy-box">
            <div>
              <h1 dir="auto">{l.title}</h1>
              {battery && <p className="sub">{t("listing.battery", { b: battery })}</p>}
            </div>

            <div className="price-block">
              <span className="price-xl">{money(l.priceCents, l.currency)}</span>
              {l.savingsPct && l.newPriceCents ? (
                <span className="save">{t("card.saveVsNew", { p: l.savingsPct })} <span className="was">({t("listing.newPrice")} <s>{money(l.newPriceCents, l.currency)}</s>)</span></span>
              ) : null}
              {soldOut && <span className="tag bad" style={{ marginTop: 6 }}>{t("listing.soldOut")}</span>}
            </div>

            <div>
              <div className="block-label"><b>{t("filters.condition")}</b><GradeGuide /></div>
              <div className="cond-picker" role="list">
                {pickerConditions.map((c) => {
                  const hit = byCondition.get(c);
                  const current = c === l.condition;
                  const label = <><b><Grade c={c} /> {t(`cond.${c}` as MessageKey)}</b><span>{hit ? (current ? money(hit.priceCents, l.currency) : t("listing.condFrom", { p: money(hit.priceCents, l.currency) })) : t("listing.condNone")}</span></>;
                  if (current) return <span key={c} role="listitem" className="cond-option" aria-current="true">{label}</span>;
                  if (!hit) return <span key={c} role="listitem" className="cond-option" aria-disabled="true">{label}</span>;
                  return <Link key={c} role="listitem" className="cond-option" to={`/l/${hit.id}`}>{label}</Link>;
                })}
              </div>
              <p className="tiny muted" style={{ marginTop: "var(--s2)" }} dir="auto">{l.defects || t("listing.noDefects")}</p>
            </div>

            {canBuy && l.pickupAvailable && l.deliveryAvailable && (
              <div className="choice-grid" role="radiogroup" aria-label={t("filters.delivery")}>
                <button type="button" role="radio" className="choice" aria-checked={how === "delivery"} onClick={() => setFulfillment("delivery")}>
                  <strong className="row"><IconTruck size={18} /> {t("browse.delivery")}</strong>
                  <span>{l.deliveryFeeCents ? money(l.deliveryFeeCents, l.currency) : t("listing.freeDelivery")}</span>
                </button>
                <button type="button" role="radio" className="choice" aria-checked={how === "pickup"} onClick={() => setFulfillment("pickup")}>
                  <strong className="row"><IconStore size={18} /> {t("browse.pickup")}</strong>
                  <span dir="auto">{l.city}</span>
                </button>
              </div>
            )}

            {canBuy && l.quantityAvailable > 1 && (
              <div className="row between">
                <span className="label">{t("common.qty")} <span className="muted" style={{ fontWeight: 400 }}>({t("common.available", { n: l.quantityAvailable })})</span></span>
                <QtyStepper value={qty} max={l.quantityAvailable} onChange={setQty} label={t("common.qty")} />
              </div>
            )}

            {canBuy && (
              <div className="actions">
                <button className="btn primary block lg" onClick={buyNow}>{t("listing.buyNow")} · {money(total, l.currency)}</button>
                <div className="row">
                  <button className="btn" onClick={() => { addToCart(); toast(t("listing.addedToCart")); }}>{t("listing.addToCart")}</button>
                  <Link className="btn" to={`/offer/new?listing=${l.id}`}>{t("listing.offer")}</Link>
                </div>
              </div>
            )}
            {soldOut && !isOwner && <Link className="btn primary block" to={`/offer/new?product=${l.productId}`}>{t("listing.offer")}</Link>}
            {isOwner && (
              <>
                <div className="notice">{t("listing.yours")}</div>
                <Link className="btn block" to={`/sell/${l.id}/offers`}>{t("listing.manage")}</Link>
              </>
            )}

            {l.bestOfferCents ? <div className="offer-note"><IconTag size={18} /> {t("listing.bestOffer", { p: money(l.bestOfferCents, l.currency) })}</div> : null}

            <div className="info-rows">
              <div className="info-row">
                {l.deliveryAvailable ? <IconTruck /> : <IconStore />}
                <span className="t">
                  {l.deliveryAvailable ? (
                    <>
                      <b>{t("listing.deliveryPromise", { d: l.deliveryDays })}</b>
                      <span>
                        {t("listing.deliveryDetail", { fee: l.deliveryFeeCents ? money(l.deliveryFeeCents, l.currency) : t("listing.freeDelivery") })}
                        {l.pickupAvailable ? `، ${t("listing.pickupFree", { city: l.city })}` : ""}
                      </span>
                    </>
                  ) : (
                    <>
                      <b>{t("listing.pickupOnly", { city: l.city })}</b>
                      <span>{t("listing.pickupOnlyDetail")}</span>
                    </>
                  )}
                </span>
              </div>
              <div className="info-row">
                <span className="avatar" aria-hidden>{l.seller.displayName.slice(0, 1)}</span>
                <span className="t">
                  <Link to={`/s/${l.seller.id}`} className="seller-link"><b dir="auto">{l.seller.displayName} {l.seller.verified && <IconVerified size={15} className="save" />}</b></Link>
                  <span>
                    {l.seller.rating.count ? t("listing.ratingLine", { avg: l.seller.rating.average ?? "", n: l.seller.rating.count }) : t("listing.noReviews")}
                    {" · "}{t("listing.memberSince", { d: date(l.seller.memberSince, { month: "short", year: "numeric" }) })}
                  </span>
                  {l.seller.business && <span><IconStore size={14} /> {t("shop.registered")}</span>}
                  <Link to={`/s/${l.seller.id}`} className="link small">{t("seller.allListings")}</Link>
                </span>
                {!isOwner && (
                  <AsyncButton
                    className="icon-btn"
                    onClick={async () => {
                      if (!requireAuth()) return;
                      const c = await api<{ id: string }>("/api/conversations", { body: { listingId: l.id } });
                      nav(`/inbox/${c.id}`);
                    }}
                  >
                    <IconChat /><span className="sr-only">{t("listing.message")}</span>
                  </AsyncButton>
                )}
              </div>
            </div>

            <div className="protect"><IconShield size={18} /> <span>{t("listing.protection")}</span></div>
            <PaymentMethods totalCents={l.priceCents} currency={l.currency} />
            {l.imeiRecorded && <div className="protect"><IconCheck size={18} /> <span>{t("imei.recorded")}</span></div>}
            {l.warranty && <div className="protect"><IconShield size={18} /> <span><WarrantyText w={l.warranty} /></span></div>}
          </div>
        </aside>

        <div className="details-area stack-lg">
          <SpecList specs={l.specs} aiAssisted={l.aiAssisted} />

          <section className="detail-block" aria-labelledby="details-title">
            <h2 id="details-title">{t("listing.details")}</h2>
            <dl className="detail-pairs">
              <div><dt>{t("listing.condition")}</dt><dd><span className="row"><Grade c={l.condition} /> {t(`cond.${l.condition}` as MessageKey)}, {t(`cond.${l.condition}.hint` as MessageKey)}</span></dd></div>
              <div><dt>{t("listing.defects")}</dt><dd dir="auto">{l.defects || t("listing.noDefects")}</dd></div>
              {l.accessories.length > 0 && <div><dt>{t("listing.accessories")}</dt><dd dir="auto">{l.accessories.join("، ")}</dd></div>}
              {l.description && <div><dt>{t("listing.description")}</dt><dd dir="auto" style={{ whiteSpace: "pre-wrap" }}>{l.description}</dd></div>}
            </dl>
          </section>

          {l.otherSellers.length > 0 && (
            <section className="detail-block" aria-labelledby="compare-title">
              <div>
                <h2 id="compare-title">{t("listing.compare")}</h2>
                <p className="small muted">{t("listing.compareHint")}</p>
              </div>
              <div className="compare-list">
                {l.otherSellers.map((o) => (
                  <Link key={o.id} to={`/l/${o.id}`} className="compare-item">
                    {o.coverUrl ? <img src={o.coverUrl} alt="" loading="lazy" /> : <span className="ph" />}
                    <span className="who">
                      <strong dir="auto">{o.seller.displayName}</strong>
                      <span className="row" style={{ gap: 6 }}><Grade c={o.condition} /> {t(`cond.${o.condition}` as MessageKey)}، <span dir="auto">{o.city}</span></span>
                    </span>
                    <span className="price">{money(o.priceCents, o.currency)}</span>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {!isOwner && (
            <div className="text-actions">
              <button className="btn ghost sm" onClick={() => requireAuth(() => setReporting(true))}>
                <IconFlag size={18} /> {t("listing.report")}
              </button>
            </div>
          )}
        </div>
      </div>

      {canBuy && (
        <div className="buybar">
          <span className="p"><b>{money(total, l.currency)}</b><span>{how === "delivery" ? t("listing.deliveryPromise", { d: l.deliveryDays }) : t("listing.pickupOnly", { city: l.city })}</span></span>
          <button className="btn primary block" onClick={buyNow}>{t("listing.buyNow")}</button>
        </div>
      )}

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
