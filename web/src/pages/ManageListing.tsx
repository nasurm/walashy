import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api, ApiError } from "../lib/api";
import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/messages";
import { useAsync } from "../lib/useAsync";
import { IconBolt, IconStore, IconTruck } from "../ui/icons";
import { AsyncButton, ConfirmDialog, ErrorState, Field, Loading, MoneyInput, Notice, PageHeader, QtyStepper, Switch, useToast } from "../ui/kit";

type Quote = { offerId: string; quantity: number; unitPriceCents: number; fulfillment: "pickup" | "delivery"; deliveryFeeCents: number; subtotalCents: number; platformFeeCents: number; netCents: number; netPerUnitCents: number; expiresAt: string; minCondition: string; city: string };
type OffersResp = { listingId: string; priceCents: number; currency: string; best: Quote | null; offers: Quote[] };
type Edit = { id: string; status: string; title: string; quantityAvailable: number; quantityTotal: number; currency: string; autoAccept: { enabled: boolean; minNetCents: number | null; deliveryOnly: boolean; maxQuantity: number | null }; moderationNote: string | null };

export function ManageListing() {
  const { id } = useParams();
  const { t, money } = useI18n();
  const toast = useToast();
  const listing = useAsync(() => api<Edit>(`/api/listings/${id}/edit`), [id]);
  const offers = useAsync(() => api<OffersResp>(`/api/listings/${id}/offers`), [id]);
  const [selling, setSelling] = useState<Quote | null>(null);
  const [notice, setNotice] = useState<{ kind: "good" | "warn" | "bad"; text: string } | null>(null);

  if ((listing.loading && !listing.data) || (offers.loading && !offers.data)) return <Loading />;
  if (listing.error || !listing.data) return <ErrorState error={listing.error} onRetry={listing.reload} />;
  const l = listing.data;
  const o = offers.data;
  const cur = l.currency;

  return (
    <div style={{ maxWidth: 640, margin: "0 auto" }}>
      <PageHeader title={t("manage.title")} back="/sell" />
      <div className="card stack">
        <div className="row between">
          <div className="grow">
            <div style={{ fontWeight: 650 }} dir="auto">{l.title}</div>
            <div className="small muted">
              <span className="tag">{t(`sell.status.${l.status}` as MessageKey)}</span> · {o && money(o.priceCents, cur)} · <bdi className="num">{l.quantityAvailable}/{l.quantityTotal}</bdi>
            </div>
          </div>
          {l.status !== "removed" && <Link className="btn sm" to={`/l/${l.id}`}>{t("preview.view")}</Link>}
        </div>
        {l.moderationNote && <Notice kind="bad">{l.moderationNote}</Notice>}
        <div className="row wrap">
          {(l.status === "active" || l.status === "sold_out") && (
            <AsyncButton className="btn sm" onClick={async () => { await api(`/api/listings/${l.id}/pause`, { body: {} }); await listing.reload(); }}>{t("manage.pause")}</AsyncButton>
          )}
          {l.status === "paused" && (
            <AsyncButton className="btn sm" onClick={async () => { await api(`/api/listings/${l.id}/resume`, { body: {} }); await listing.reload(); await offers.reload(); }}>{t("manage.resume")}</AsyncButton>
          )}
          <Link className="btn sm ghost" to={`/sell/${l.id}?step=price`}>{t("manage.editDetails")}</Link>
        </div>
      </div>

      <h2 className="section-title">{t("manage.bestOffer")}</h2>
      <Notice>{t("manage.askVsBid")}</Notice>
      {notice && <div style={{ marginTop: "var(--s3)" }}><Notice kind={notice.kind}>{notice.text}</Notice></div>}
      {offers.error ? (
        <ErrorState error={offers.error} onRetry={offers.reload} />
      ) : !o?.best ? (
        <p className="muted">{t("manage.noOffers")}</p>
      ) : (
        <div className="stack" style={{ marginTop: "var(--s3)" }}>
          <OfferCard q={o.best} currency={cur} highlight onSell={() => setSelling(o.best)} />
          {o.offers.length > 1 && (
            <>
              <h3 className="small muted" style={{ margin: "var(--s4) 0 0" }}>{t("manage.otherOffers")}</h3>
              {o.offers.slice(1).map((q) => <OfferCard key={q.offerId} q={q} currency={cur} />)}
            </>
          )}
        </div>
      )}

      <AutoAccept listing={l} currency={cur} onSaved={() => { listing.reload(); offers.reload(); }} />

      <ConfirmDialog
        open={!!selling}
        tone="offer"
        title={selling ? t("manage.sellNow", { p: money(selling.unitPriceCents, cur) }) : ""}
        confirmLabel={selling ? t("manage.sellNow", { p: money(selling.unitPriceCents, cur) }) : ""}
        onClose={() => setSelling(null)}
        body={selling && <p style={{ margin: 0 }}>{t("manage.sellConfirm", { q: selling.quantity, total: money(selling.subtotalCents + selling.deliveryFeeCents, cur), net: money(selling.netCents, cur) })}</p>}
        onConfirm={async () => {
          try {
            await api(`/api/listings/${l.id}/sell-now`, { body: { offerId: selling!.offerId, expectedUnitPriceCents: selling!.unitPriceCents, confirm: true } });
            setNotice({ kind: "good", text: t("manage.sold") });
            toast(t("manage.sold"));
          } catch (e) {
            const err = e as ApiError;
            setNotice({ kind: err.code === "better_offer" ? "warn" : "bad", text: err.code === "better_offer" ? t("manage.betterOffer") : err.message });
          }
          await Promise.all([listing.reload(), offers.reload()]);
        }}
      />
    </div>
  );
}

function OfferCard({ q, currency, highlight, onSell }: { q: Quote; currency: string; highlight?: boolean; onSell?: () => void }) {
  const { t, money, relative } = useI18n();
  return (
    <div className="card stack" style={highlight ? { outline: "2px solid var(--offer)" } : undefined}>
      <div className="row between">
        <div>
          <div className="price num" style={{ color: "var(--offer)" }}>{money(q.unitPriceCents, currency)} <span className="small muted">{t("common.each")}</span></div>
          <div className="small muted row" style={{ gap: 6 }}>
            {q.fulfillment === "delivery" ? <IconTruck size={16} /> : <IconStore size={16} />}
            {t("manage.offerLine", { q: q.quantity, p: money(q.unitPriceCents, currency), f: q.fulfillment === "delivery" ? t("browse.delivery") : t("browse.pickup") })}
          </div>
        </div>
        <span className="tiny muted">{t("manage.expires", { d: relative(q.expiresAt) })}</span>
      </div>
      {highlight && (
        <>
          <dl className="small" style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "4px 12px", margin: 0 }}>
            <dt className="muted">{t("cart.subtotal")}</dt><dd className="num" style={{ margin: 0 }}>{money(q.subtotalCents, currency)}</dd>
            {q.deliveryFeeCents > 0 && (<><dt className="muted">{t("manage.deliveryFee")}</dt><dd className="num" style={{ margin: 0 }}>{money(q.deliveryFeeCents, currency)}</dd></>)}
            <dt className="muted">{t("manage.fee")}</dt><dd className="num" style={{ margin: 0 }}>{money(-q.platformFeeCents, currency)}</dd>
            <dt style={{ fontWeight: 700 }}>{t("manage.youReceive")}</dt><dd className="num" style={{ margin: 0, fontWeight: 700 }}>{money(q.netCents, currency)}</dd>
          </dl>
          {onSell && <button className="btn offer block" onClick={onSell}>{t("manage.sellNow", { p: money(q.unitPriceCents, currency) })}</button>}
        </>
      )}
    </div>
  );
}

function AutoAccept({ listing, currency, onSaved }: { listing: Edit; currency: string; onSaved: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const a = listing.autoAccept;
  const [enabled, setEnabled] = useState(a.enabled);
  const [min, setMin] = useState<number | null>(a.minNetCents);
  const [deliveryOnly, setDeliveryOnly] = useState(a.deliveryOnly);
  const [maxQty, setMaxQty] = useState<number>(a.maxQuantity ?? listing.quantityTotal);
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setEnabled(a.enabled), [a.enabled]);

  return (
    <section className="card stack" style={{ marginTop: "var(--s5)" }}>
      <div className="toggle-row">
        <div className="row"><IconBolt /> <strong>{t("manage.auto")}</strong></div>
        <Switch
          checked={enabled}
          label={t("manage.auto")}
          onChange={async (v) => {
            setEnabled(v);
            if (!v && a.enabled) {
              await api(`/api/listings/${listing.id}/auto-accept`, { method: "PUT", body: { enabled: false } });
              toast(t("common.saved"));
              onSaved();
            }
          }}
        />
      </div>
      <p className="small muted" style={{ margin: 0 }}>{t("manage.autoHint")}</p>
      {enabled && (
        <>
          <Field label={t("manage.autoMin")}>{(id) => <MoneyInput id={id} value={min} onChange={setMin} currency={currency} />}</Field>
          <div className="toggle-row">
            <span>{t("manage.autoDeliveryOnly")}</span>
            <Switch checked={deliveryOnly} onChange={setDeliveryOnly} label={t("manage.autoDeliveryOnly")} />
          </div>
          <div className="row between">
            <span>{t("manage.autoMaxQty")}</span>
            <QtyStepper value={maxQty} max={listing.quantityTotal} onChange={setMaxQty} label={t("manage.autoMaxQty")} />
          </div>
          <label className="row" style={{ alignItems: "flex-start", cursor: "pointer" }}>
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} style={{ width: 22, height: 22, marginTop: 2 }} />
            <span className="small">{t("manage.autoConfirm")}</span>
          </label>
          {error && <Notice kind="bad">{error}</Notice>}
          <AsyncButton
            className="btn primary block"
            disabled={!min || !agreed}
            onClick={async () => {
              setError(null);
              try {
                await api(`/api/listings/${listing.id}/auto-accept`, { method: "PUT", body: { enabled: true, minNetCents: min, deliveryOnly, maxQuantity: maxQty, confirm: true } });
                toast(t("common.saved"));
                onSaved();
              } catch (e) {
                setError((e as ApiError).message);
              }
            }}
          >
            {t("manage.autoSave")}
          </AsyncButton>
        </>
      )}
    </section>
  );
}
