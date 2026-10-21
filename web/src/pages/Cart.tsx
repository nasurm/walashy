import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { api, ApiError } from "../lib/api";
import { useCart } from "../lib/cart";
import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/messages";
import { useRequireAuth, useSession } from "../lib/session";
import { formatAddress, type Address } from "../lib/saudi";
import { useAsync } from "../lib/useAsync";
import { IconCheck, IconStore, IconTruck, IconX } from "../ui/icons";
import { AsyncButton, Empty, ErrorState, Field, Loading, Notice, PageHeader, PaymentMethods, QtyStepper, SandboxBanner } from "../ui/kit";
import { PaymentError } from "./Offers";

type Quote = {
  currency: string;
  totalCents: number;
  fulfillments: { sellerId: string; sellerName: string; subtotalCents: number; deliveryFeeCents: number; totalCents: number; items: { listingId: string }[] }[];
  problems: { listingId: string; problem: string; available?: number }[];
  sandbox: boolean;
};

export function CartPage() {
  const { t, money, locale } = useI18n();
  const cart = useCart();
  const { me } = useSession();
  const requireAuth = useRequireAuth();
  const [address, setAddress] = useState("");
  const signedIn = !!me;
  // Prefill the saved National Address from the profile; the buyer can still edit it for this order.
  useEffect(() => {
    if (!signedIn) return;
    api<{ address: Address | null }>("/api/me/profile")
      .then((p) => p.address && setAddress((cur) => cur || formatAddress(p.address!, locale)))
      .catch(() => {});
  }, [signedIn, locale]);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsPhone, setNeedsPhone] = useState(false);
  const body = useMemo(() => ({ items: cart.items.map((i) => ({ listingId: i.listingId, quantity: i.quantity, fulfillment: i.fulfillment })) }), [cart.items]);
  // One idempotency key per cart content: retrying the same cart can never create a second checkout.
  const keyRef = useRef<{ sig: string; key: string } | null>(null);
  const sig = JSON.stringify(body) + address;
  if (!keyRef.current || keyRef.current.sig !== sig) keyRef.current = { sig, key: crypto.randomUUID() };

  const hasItems = cart.items.length > 0;
  useEffect(() => {
    if (!me || !hasItems) return setQuote(null);
    const ctl = { stop: false };
    api<Quote>("/api/checkout/quote", { body })
      .then((q) => !ctl.stop && setQuote(q))
      .catch((e) => !ctl.stop && setError((e as ApiError).message));
    return () => {
      ctl.stop = true;
    };
  }, [body, me, hasItems]);

  if (!cart.items.length)
    return (
      <div>
        <PageHeader title={t("cart.title")} />
        <Empty title={t("cart.empty")} body={t("cart.emptyBody")} action={<Link className="btn primary" to="/">{t("nav.browse")}</Link>} />
      </div>
    );

  const problem = (id: string) => quote?.problems.find((p) => p.listingId === id);
  const needsAddress = cart.items.some((i) => i.fulfillment === "delivery");
  const currency = cart.items[0].currency;
  const bySeller = quote?.fulfillments ?? [];

  return (
    <div style={{ maxWidth: 640, margin: "0 auto" }}>
      <PageHeader title={t("cart.title")} />
      <div className="stack">
        {cart.items.map((i) => {
          const p = problem(i.listingId);
          return (
            <div key={i.listingId} className="card stack">
              <div className="row" style={{ alignItems: "flex-start" }}>
                {i.coverUrl ? <img src={i.coverUrl} alt="" style={{ width: 64, height: 64, borderRadius: 8, objectFit: "cover" }} /> : null}
                <div className="grow">
                  <Link to={`/l/${i.listingId}`} style={{ fontWeight: 600, textDecoration: "none" }} dir="auto">{i.title}</Link>
                  <div className="small muted num">{money(i.priceCents, i.currency)} {t("common.each")}</div>
                  {p && <div className="small" style={{ color: "var(--danger)" }}>{t(`cart.problem.${p.problem}` as MessageKey, { n: p.available ?? 0 })}</div>}
                </div>
                <button className="icon-btn" aria-label={t("common.remove")} onClick={() => cart.remove(i.listingId)}><IconX size={18} /></button>
              </div>
              <div className="row between wrap">
                <div className="chips">
                  {i.pickupAvailable && <button className="chip" aria-pressed={i.fulfillment === "pickup"} onClick={() => cart.update(i.listingId, { fulfillment: "pickup" })}><IconStore size={16} /> {t("browse.pickup")}</button>}
                  {i.deliveryAvailable && <button className="chip" aria-pressed={i.fulfillment === "delivery"} onClick={() => cart.update(i.listingId, { fulfillment: "delivery" })}><IconTruck size={16} /> {t("browse.delivery")}</button>}
                </div>
                <QtyStepper value={i.quantity} max={i.maxQuantity} onChange={(n) => cart.update(i.listingId, { quantity: n })} label={t("common.qty")} />
              </div>
            </div>
          );
        })}
      </div>

      {me && (
        <section className="card stack" style={{ marginTop: "var(--s5)" }}>
          {bySeller.length > 1 && <Notice>{t("cart.separate")}</Notice>}
          {bySeller.map((f) => (
            <div key={f.sellerId} className="row between small">
              <span dir="auto">{t("cart.fulfilment", { name: f.sellerName })}</span>
              <span className="num">{money(f.totalCents, quote!.currency)}</span>
            </div>
          ))}
          {quote && (
            <>
              <hr className="divider" />
              <div className="row between small muted"><span>{t("cart.subtotal")}</span><span className="num">{money(bySeller.reduce((n, f) => n + f.subtotalCents, 0), quote.currency)}</span></div>
              <div className="row between small muted"><span>{t("cart.delivery")}</span><span className="num">{money(bySeller.reduce((n, f) => n + f.deliveryFeeCents, 0), quote.currency)}</span></div>
              <div className="row between" style={{ fontWeight: 700 }}><span>{t("cart.total")}</span><span className="price num">{money(quote.totalCents, quote.currency)}</span></div>
            </>
          )}
        </section>
      )}

      {needsAddress && me && (
        <div style={{ marginTop: "var(--s4)" }}>
          <Field label={t("cart.address")} hint={t("cart.addressHint")}>
            {(id, d) => <textarea id={id} className="input" value={address} onChange={(e) => setAddress(e.target.value)} aria-describedby={d} autoComplete="street-address" maxLength={300} dir="auto" />}
          </Field>
        </div>
      )}
      {error && (
        <div style={{ marginTop: "var(--s3)" }}>
          {needsPhone ? <PaymentError error={new ApiError(422, "phone_required", error)} /> : <Notice kind="bad">{error}</Notice>}
        </div>
      )}

      <div className="sticky-cta stack">
        {quote && <PaymentMethods totalCents={quote.totalCents} currency={quote.currency} />}
        {quote?.sandbox && <SandboxBanner />}
        {me ? (
          <AsyncButton
            className="btn primary block"
            disabled={!quote || quote.problems.length > 0 || (needsAddress && address.trim().length < 5)}
            onClick={async () => {
              setError(null);
              try {
                const r = await api<{ paymentUrl: string | null; checkoutId: string }>("/api/checkout", {
                  body: { ...body, ...(needsAddress ? { deliveryAddress: address.trim() } : {}) },
                  headers: { "Idempotency-Key": keyRef.current!.key },
                });
                // The cart is cleared on the confirmation page once payment succeeds, so a failed payment can be retried.
                window.location.href = r.paymentUrl ?? `/checkout/${r.checkoutId}`;
              } catch (e) {
                const err = e as ApiError;
                setError(err.message);
                setNeedsPhone(err.code === "phone_required");
                if (err.code === "cart_problems") setQuote((q) => (q ? { ...q, problems: err.details.problems } : q));
              }
            }}
          >
            {t("cart.pay", { total: quote ? money(quote.totalCents, quote.currency) : money(cart.items.reduce((n, i) => n + i.priceCents * i.quantity, 0), currency) })}
          </AsyncButton>
        ) : (
          <button className="btn primary block" onClick={() => requireAuth()}>{t("common.signInToContinue")}</button>
        )}
        <div className="tiny muted" style={{ textAlign: "center" }}>{t("cart.reserved", { m: 15 })}</div>
      </div>
    </div>
  );
}

type CheckoutStatus = { id: string; status: string; paymentUrl: string | null; totalCents: number; currency: string; orders: { id: string; status: string; totalCents: number }[] };

export function CheckoutReturn() {
  const { id } = useParams();
  const { t, money } = useI18n();
  const { data, error, loading, reload } = useAsync(() => api<CheckoutStatus>(`/api/checkouts/${id}`), [id]);
  const { clear } = useCart();
  useEffect(() => {
    if (data?.status === "paid") clear();
  }, [data?.status, clear]);
  // The provider's webhook may land a moment after the redirect: re-check briefly.
  const tries = useRef(0);
  useEffect(() => {
    if (data?.status === "pending_payment" && tries.current < 5) {
      const h = setTimeout(() => {
        tries.current++;
        reload();
      }, 1500);
      return () => clearTimeout(h);
    }
  }, [data, reload]);
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorState error={error} onRetry={reload} />;
  const paid = data.status === "paid";
  const cancelled = data.status === "cancelled";
  return (
    <div style={{ maxWidth: 560, margin: "0 auto" }}>
      <div className="state">
        {paid ? <IconCheck size={40} /> : cancelled ? <IconX size={40} /> : <span className="spinner" style={{ width: 32, height: 32 }} />}
        <h2>{t(paid ? "checkout.paid" : cancelled ? "checkout.cancelled" : "checkout.pending")}</h2>
        <p>{t(paid ? "checkout.paidBody" : cancelled ? "checkout.cancelledBody" : "checkout.pendingBody")}</p>
        <div className="price-xl">{money(data.totalCents, data.currency)}</div>
        {data.paymentUrl && <a className="btn primary" href={data.paymentUrl}>{t("checkout.continuePay")}</a>}
        {cancelled && <Link className="btn" to="/cart">{t("checkout.backToCart")}</Link>}
      </div>
      {paid && (
        <div className="list">
          {data.orders.map((o) => (
            <Link key={o.id} to={`/orders/${o.id}`} className="list-item">
              <div className="grow"><div className="t">#{o.id.slice(0, 8)}</div><div className="s">{t(`order.status.${o.status}` as MessageKey)}</div></div>
              <span className="num">{money(o.totalCents, data.currency)}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
