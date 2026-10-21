import { useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { api, ApiError } from "../lib/api";
import { useCart } from "../lib/cart";
import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/messages";
import { useSession } from "../lib/session";
import { useAsync } from "../lib/useAsync";
import { IconChat, IconNext, IconShield } from "../ui/icons";
import { AsyncButton, ConfirmDialog, Empty, ErrorState, Field, Loading, Notice, PageHeader, SandboxBanner, useToast } from "../ui/kit";
import { MyOffers, PaymentError } from "./Offers";
import { WhatsAppSupport } from "./Support";

type Item = { id: string; listingId: string; title: string; quantity: number; unitPriceCents: number; coverUrl: string | null; review?: { rating: number; body: string } | null; imeiLast4?: string | null };
type Order = {
  id: string; role: "buyer" | "seller"; status: string; fulfillment: "pickup" | "delivery"; otherName: string; subtotalCents: number; deliveryFeeCents: number; totalCents: number;
  platformFeeCents?: number; sellerNetCents?: number; currency: string; trackingNote: string | null; carrier?: string | null; trackingNumber?: string | null; trackingUrl?: string | null; deliveryAddress: string | null; fromOffer: boolean;
  createdAt: string; paidAt: string | null; shippedAt: string | null; completedAt: string | null; items: Item[];
  conversationId?: string | null; payout?: { status: string; amount_cents: number; available_at: string } | null;
  /** An accepted offer the buyer pays for now, before reservationExpiresAt. */
  payable?: boolean; reservationExpiresAt?: string | null;
  openIssue?: { id: string; refNo: number } | null; shipBy?: string | null; canCancelLate?: boolean; autoCompleteAt?: string | null; canReport?: boolean;
};

const statusTone = (s: string) => (s === "completed" ? "good" : s === "cancelled" || s === "refunded" ? "bad" : s === "disputed" ? "offer" : "");

export function Orders() {
  const { t, money, date } = useI18n();
  const { me, loading: sLoading } = useSession();
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as "buyer" | "seller" | "offers") ?? "buyer";
  const { data, error, loading, reload } = useAsync(() => (me && tab !== "offers" ? api<{ orders: Order[] }>(`/api/orders?role=${tab}`) : Promise.resolve({ orders: [] })), [me?.id, tab]);
  if (!sLoading && !me) return <Navigate to="/signin?next=/orders" replace />;
  return (
    <div style={{ maxWidth: 720, margin: "0 auto" }}>
      <PageHeader title={t("orders.title")} />
      <div className="chips" role="tablist" style={{ marginBottom: "var(--s3)" }}>
        {(["buyer", "seller", "offers"] as const).map((k) => (
          <button key={k} role="tab" aria-selected={tab === k} className="chip" aria-pressed={tab === k} onClick={() => setParams({ tab: k })}>
            {t(k === "buyer" ? "orders.buying" : k === "seller" ? "orders.selling" : "orders.offers")}
          </button>
        ))}
      </div>
      {tab === "offers" ? (
        <MyOffersInline />
      ) : loading && !data ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data!.orders.length ? (
        <Empty title={t("orders.empty")} body={t("orders.emptyBody")} action={<Link className="btn" to="/">{t("nav.browse")}</Link>} />
      ) : (
        <div className="list">
          {data!.orders.map((o) => (
            <Link key={o.id} to={`/orders/${o.id}`} className="list-item">
              {o.items[0]?.coverUrl ? <img src={o.items[0].coverUrl} alt="" /> : <div className="ph" />}
              <div className="grow">
                <div className="t" dir="auto">{o.items.map((i) => `${i.quantity} × ${i.title}`).join(", ")}</div>
                <div className="s">
                  <span className={`tag ${statusTone(o.status)}`}>{t(`order.status.${o.status}` as MessageKey)}</span> {date(o.createdAt)} · <span dir="auto">{t("order.with", { name: o.otherName })}</span>
                </div>
              </div>
              <span className="num" style={{ fontWeight: 650 }}>{money(o.role === "seller" ? o.sellerNetCents! : o.totalCents, o.currency)}</span>
              <IconNext size={18} className="muted" />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function MyOffersInline() {
  return <MyOffers embedded />;
}

export function OrderDetail() {
  const { id } = useParams();
  const { t, money, date } = useI18n();
  const nav = useNavigate();
  const toast = useToast();
  const cart = useCart();
  const { data: o, error, loading, reload } = useAsync(() => api<Order>(`/api/orders/${id}`), [id]);
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [carrier, setCarrier] = useState("");
  const [trackNo, setTrackNo] = useState("");
  if (loading && !o) return <Loading />;
  if (error || !o) return <ErrorState error={error} onRetry={reload} />;

  const steps = [
    { key: "placed", at: o.createdAt },
    { key: "paid", at: o.paidAt },
    { key: "sent", at: o.shippedAt },
    { key: "completed", at: o.completedAt },
  ] as const;
  const canReview = o.role === "buyer" && o.status === "completed";

  return (
    <div style={{ maxWidth: 640, margin: "0 auto" }}>
      <PageHeader title={`#${o.id.slice(0, 8)}`} back="/orders" />
      <div className="card stack">
        <div className="row between">
          <span className={`tag ${statusTone(o.status)}`}>{t(`order.status.${o.status}` as MessageKey)}</span>
          <span className="small muted" dir="auto">{t("order.with", { name: o.otherName })}</span>
        </div>
        <ol className="timeline" aria-label={t(`order.status.${o.status}` as MessageKey)}>
          {steps.map((s) => (
            <li key={s.key} className={s.at ? "done" : ""}>
              <div>
                <div style={{ fontWeight: s.at ? 600 : 400 }}>{t(`order.timeline.${s.key}`)}</div>
                {s.at && <div className="tiny muted">{date(s.at, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</div>}
              </div>
            </li>
          ))}
        </ol>
        {o.trackingNote && <Notice>{o.trackingNote}</Notice>}
        {o.trackingNumber && <TrackingLine order={o} />}
      </div>

      <div className="list" style={{ marginTop: "var(--s4)" }}>
        {o.items.map((i) => (
          <div key={i.id} className="list-item" style={{ flexWrap: "wrap" }}>
            {i.coverUrl ? <img src={i.coverUrl} alt="" /> : <div className="ph" />}
            <div className="grow">
              <Link to={`/l/${i.listingId}`} className="t" style={{ textDecoration: "none", display: "block" }} dir="auto">{i.title}</Link>
              <div className="s num">{i.quantity} × {money(i.unitPriceCents, o.currency)}</div>
              {o.role === "buyer" && i.imeiLast4 && <div className="tiny muted">{t("imei.orderCheck", { d: i.imeiLast4 })}</div>}
            </div>
            {canReview && <ReviewBox orderId={o.id} item={i} onDone={reload} />}
          </div>
        ))}
      </div>

      <section className="card stack" style={{ marginTop: "var(--s4)" }}>
        <div className="row between small"><span className="muted">{t("cart.subtotal")}</span><span className="num">{money(o.subtotalCents, o.currency)}</span></div>
        <div className="row between small"><span className="muted">{t("cart.delivery")}</span><span className="num">{money(o.deliveryFeeCents, o.currency)}</span></div>
        <div className="row between" style={{ fontWeight: 700 }}><span>{t("cart.total")}</span><span className="num">{money(o.totalCents, o.currency)}</span></div>
        {o.role === "seller" && (
          <div className="small muted">{t("order.net", { net: money(o.sellerNetCents!, o.currency), fee: money(o.platformFeeCents!, o.currency) })}</div>
        )}
        {o.payout && (
          <div className="small">{t("order.payout", { amount: money(o.payout.amount_cents, o.currency), status: t(`order.payout.${o.payout.status}` as MessageKey) })}</div>
        )}
        {o.deliveryAddress && (
          <div className="small"><span className="muted">{t("order.address")}: </span><span dir="auto">{o.deliveryAddress}</span></div>
        )}
      </section>

      <div className="stack" style={{ marginTop: "var(--s4)" }}>
        {o.payable && <PayBox order={o} />}
        {o.role === "seller" && o.status === "pending_payment" && o.fromOffer && o.reservationExpiresAt && (
          <Notice>{t("order.awaitingBuyer", { d: date(o.reservationExpiresAt, { weekday: "short", hour: "numeric", minute: "2-digit" }) })}</Notice>
        )}
        {o.role === "seller" && o.status === "paid" && (
          <section className="card stack">
            {o.fulfillment === "delivery" && <CarrierFields carrier={carrier} setCarrier={setCarrier} number={trackNo} setNumber={setTrackNo} />}
            <Field label={t("order.trackingNote")} optional>
              {(fid) => <input id={fid} className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} dir="auto" />}
            </Field>
            <AsyncButton
              className="btn primary block"
              onClick={async () => {
                await api(`/api/orders/${o.id}/fulfil`, { body: { trackingNote: note, ...(carrier && trackNo.trim() ? { carrier, trackingNumber: trackNo } : {}) } });
                await reload();
              }}
            >
              {o.fulfillment === "delivery" ? t("order.markShipped") : t("order.markReady")}
            </AsyncButton>
          </section>
        )}
        {o.openIssue && (
          <Notice kind="warn">
            {t(o.role === "buyer" ? "order.openIssue" : "order.openIssueSeller", { n: o.openIssue.refNo })}{" "}
            <Link to={`/support/${o.openIssue.id}`}>{t("order.viewRequest")}</Link>
          </Notice>
        )}
        {o.status === "paid" && o.shipBy && <div className="small muted">{t("order.shipBy", { d: date(o.shipBy, { weekday: "short", day: "numeric", month: "short" }) })}</div>}
        {o.role === "buyer" && o.autoCompleteAt && <div className="small muted">{t("order.autoComplete", { d: date(o.autoCompleteAt, { day: "numeric", month: "short" }) })}</div>}
        {o.role === "buyer" && ["paid", "shipped", "ready_for_pickup"].includes(o.status) && (
          <button className="btn primary block" onClick={() => setConfirming(true)}>{t("order.confirmReceived")}</button>
        )}
        {o.role === "seller" && o.status === "shipped" && o.fulfillment === "delivery" && (
          <details className="card">
            <summary>{t("tracking.edit")}</summary>
            <div className="stack" style={{ marginTop: "var(--s3)" }}>
              <CarrierFields carrier={carrier || o.carrier || ""} setCarrier={setCarrier} number={trackNo || o.trackingNumber || ""} setNumber={setTrackNo} />
              <AsyncButton
                className="btn sm"
                onClick={async () => {
                  await api(`/api/orders/${o.id}/tracking`, { method: "PUT", body: { carrier: carrier || o.carrier, trackingNumber: trackNo || o.trackingNumber } });
                  await reload();
                }}
              >
                {t("tracking.save")}
              </AsyncButton>
            </div>
          </details>
        )}
        {o.canCancelLate && <button className="btn danger block" onClick={() => setCancelling(true)}>{t("order.cancelLate")}</button>}
        {o.canReport && <Link className="btn block" to={`/orders/${o.id}/problem`}>{t("order.report")}</Link>}
        {o.role === "buyer" && (
          <AsyncButton
            className="btn block"
            onClick={async () => {
              const r = await api<{ items: { listingId: string; title: string; available: number; priceCents: number; fulfillment: "pickup" | "delivery"; productId: string }[] }>(`/api/orders/${o.id}/reorder`, { body: {} });
              const available = r.items.filter((i) => i.available > 0);
              if (!available.length) {
                toast(t("order.reorderNone"));
                nav(`/?q=${encodeURIComponent(r.items[0]?.title ?? "")}`);
                return;
              }
              for (const i of available)
                cart.add({ listingId: i.listingId, title: i.title, priceCents: i.priceCents, currency: o.currency, quantity: i.available, maxQuantity: i.available, fulfillment: i.fulfillment, pickupAvailable: i.fulfillment === "pickup", deliveryAvailable: i.fulfillment === "delivery", coverUrl: null });
              toast(t("order.reorderAdded"));
              nav("/cart");
            }}
          >
            {t("order.reorder")}
          </AsyncButton>
        )}
        {o.conversationId ? (
          <Link className="btn ghost block" to={`/inbox/${o.conversationId}`}><IconChat size={18} /> {t("order.chat")}</Link>
        ) : (
          o.role === "buyer" && (
            <AsyncButton className="btn ghost block" onClick={async () => { const c = await api<{ id: string }>("/api/conversations", { body: { listingId: o.items[0].listingId } }); nav(`/inbox/${c.id}`); }}>
              <IconChat size={18} /> {t("order.chat")}
            </AsyncButton>
          )
        )}
        {o.role === "buyer" && <div className="row small muted" style={{ alignItems: "flex-start" }}><IconShield size={18} /><span>{t("order.protection")}</span></div>}
        <WhatsAppSupport text={`${t("support.order")} #${o.id.slice(0, 8)}`} />
      </div>

      <ConfirmDialog
        open={confirming}
        title={t("order.confirmReceived")}
        body={<p style={{ margin: 0 }}>{t("order.confirmReceivedBody")}</p>}
        confirmLabel={t("order.confirmReceived")}
        onClose={() => setConfirming(false)}
        onConfirm={async () => { await api(`/api/orders/${o.id}/confirm-received`, { body: {} }); await reload(); }}
      />
      <ConfirmDialog
        open={cancelling}
        title={t("order.cancelLate")}
        body={<p style={{ margin: 0 }}>{t("order.cancelLateBody")}</p>}
        confirmLabel={t("order.cancelLate")}
        onClose={() => setCancelling(false)}
        onConfirm={async () => { await api(`/api/orders/${o.id}/cancel-late`, { body: {} }); await reload(); }}
      />
    </div>
  );
}

const CARRIERS = ["smsa", "aramex", "spl", "jt", "naqel", "dhl", "aymakan", "other"] as const;

function CarrierFields({ carrier, setCarrier, number, setNumber }: { carrier: string; setCarrier: (v: string) => void; number: string; setNumber: (v: string) => void }) {
  const { t } = useI18n();
  return (
    <>
      <Field label={t("carrier.label")} optional>
        {(fid) => (
          <select id={fid} className="input" value={carrier} onChange={(e) => setCarrier(e.target.value)}>
            <option value="">{t("carrier.choose")}</option>
            {CARRIERS.map((c) => <option key={c} value={c}>{t(`carrier.${c}` as MessageKey)}</option>)}
          </select>
        )}
      </Field>
      {carrier && (
        <Field label={t("tracking.number")}>
          {(fid) => <input id={fid} className="input" value={number} onChange={(e) => setNumber(e.target.value)} maxLength={40} dir="ltr" autoComplete="off" />}
        </Field>
      )}
    </>
  );
}

/** Courier, tracking number (copyable) and a link to the courier's tracking page. */
function TrackingLine({ order }: { order: Order }) {
  const { t } = useI18n();
  const toast = useToast();
  return (
    <div className="row wrap" style={{ gap: "var(--s2)" }}>
      <span className="small">{order.carrier && t(`carrier.${order.carrier}` as MessageKey)} · <span dir="ltr" className="num">{order.trackingNumber}</span></span>
      <button type="button" className="btn ghost sm" onClick={() => navigator.clipboard?.writeText(order.trackingNumber!).then(() => toast(t("tracking.copied")))}>{t("tracking.copy")}</button>
      {order.trackingUrl && <a className="btn sm" href={order.trackingUrl} target="_blank" rel="noreferrer">{t("tracking.track")}</a>}
    </div>
  );
}

/** Accepted offer, paid now: the phone is held for the buyer until the deadline. */
function PayBox({ order }: { order: Order }) {
  const { t, money, date } = useI18n();
  const [error, setError] = useState<ApiError | null>(null);
  return (
    <section className="card stack">
      <strong>{t("order.payTitle")}</strong>
      <div className="small muted">
        {t("order.payBy", { d: date(order.reservationExpiresAt!, { weekday: "long", hour: "numeric", minute: "2-digit" }) })}
      </div>
      {error && <PaymentError error={error} />}
      <AsyncButton
        className="btn primary block"
        onClick={async () => {
          setError(null);
          try {
            const r = await api<{ paymentUrl: string }>(`/api/orders/${order.id}/pay`, { body: {} });
            window.location.href = r.paymentUrl;
          } catch (e) {
            setError(e as ApiError);
          }
        }}
      >
        {t("order.payNow", { amount: money(order.totalCents, order.currency) })}
      </AsyncButton>
      <SandboxBanner />
    </section>
  );
}

function ReviewBox({ orderId, item, onDone }: { orderId: string; item: Item; onDone: () => void }) {
  const { t } = useI18n();
  const [rating, setRating] = useState(0);
  const [body, setBody] = useState("");
  if (item.review) return <span className="small muted">{t("order.reviewed", { n: item.review.rating })}</span>;
  return (
    <div style={{ width: "100%" }} className="stack">
      <div className="row" role="radiogroup" aria-label={t("order.review")}>
        <span className="small">{t("order.review")}</span>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} role="radio" aria-checked={rating === n} aria-label={`${n}`} className="icon-btn" style={{ width: 36, height: 36, color: n <= rating ? "var(--ink)" : "var(--control)", fontSize: 22 }} onClick={() => setRating(n)}>★</button>
        ))}
      </div>
      {rating > 0 && (
        <>
          <textarea className="input" placeholder={t("order.reviewBody")} aria-label={t("order.reviewBody")} value={body} onChange={(e) => setBody(e.target.value)} maxLength={1000} dir="auto" />
          <AsyncButton className="btn sm primary" onClick={async () => { await api(`/api/orders/${orderId}/reviews`, { body: { orderItemId: item.id, rating, body } }); onDone(); }}>{t("order.sendReview")}</AsyncButton>
        </>
      )}
    </div>
  );
}
