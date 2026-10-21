import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../../lib/api";
import { useSession } from "../../lib/session";
import { useAsync } from "../../lib/useAsync";
import { ErrorState, Notice, useToast } from "../../ui/kit";
import { DataTable, Drawer, Facts, Pill, StatusFilter, shortId, useA } from "./ui";
import { useOpen, useParam } from "./Operations";
import { useAdminCounts } from "./nav";
import type { AKey } from "./strings";

// ---------------------------------------------------------------------------
// Deals: every buyer–seller conversation and where it stands. Walashy holds no money:
// open → agreed → reserved → completed (both confirmed the handover) or cancelled.
// ---------------------------------------------------------------------------
type DealRow = {
  id: string; deal_status: string; source: "chat" | "whatsapp" | "call"; quantity: number; agreed_price_cents: number | null; currency: string;
  created_at: string; last_message_at: string | null; reserved_at: string | null; seller_confirmed_at: string | null; buyer_confirmed_at: string | null;
  completed_at: string | null; cancelled_at: string | null; cancel_reason: string | null; receipt_code: string | null;
  listing_id: string; title: string; price_cents?: number | null; buyer_id: string; buyer_name: string; seller_id: string; seller_name: string;
  messages?: number; reports?: number;
};
type Message = {
  id: string; sender_id: string; kind: "text" | "proposal" | "contact" | "event"; body: string | null; meta: Record<string, any> | null;
  masked: boolean; hidden_at: string | null; created_at: string; sender_name: string;
};

const EVENT_KEYS: Record<"reserved" | "seller_confirmed" | "buyer_confirmed" | "completed", AKey> = {
  reserved: "ev.reserved", seller_confirmed: "ev.seller_confirmed", buyer_confirmed: "ev.buyer_confirmed", completed: "ev.completed",
};
const STATUSES = ["open", "agreed", "reserved", "completed", "cancelled"];
const DAY = 86_400_000;
const isLive = (d: DealRow) => d.deal_status !== "completed" && d.deal_status !== "cancelled";
/** The seller says it's handed over and the buyer has been quiet for 3 days: the same rule as the dashboard. */
const unconfirmed = (d: DealRow) => isLive(d) && !!d.seller_confirmed_at && !d.buyer_confirmed_at && Date.now() - new Date(d.seller_confirmed_at).getTime() > 3 * DAY;
const flagged = (d: DealRow) => unconfirmed(d) || (d.reports ?? 0) > 0;

export function Deals() {
  const { ta, money, when, status, num } = useA();
  const [st, setSt] = useParam("status");
  const [flag, setFlag] = useParam("flag");
  const [listing, setListing] = useParam("listing");
  const [open, setOpen] = useOpen();
  const { data, error, loading, reload } = useAsync(() => api<{ deals: DealRow[]; total: number }>(`/api/admin/deals${st ? `?status=${st}` : ""}`), [st]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const all = data?.deals ?? [];
  const rows = all.filter((d) => (!flag || flagged(d)) && (!listing || d.listing_id === listing));
  const current = all.find((d) => d.id === open) ?? null;

  return (
    <div className="admin-page">
      <div className="admin-head"><h1>{ta("deals")}</h1></div>
      <p className="muted small">{ta("dealsHint")}</p>
      <section className="panel">
        <DataTable
          id="deals"
          rows={rows}
          total={!flag && !listing ? data?.total : undefined}
          loading={loading}
          rowKey={(d) => d.id}
          onRow={(d) => setOpen(d.id)}
          exportName="deals"
          empty={ta("emptyDeals")}
          emptyBody={!st && !flag && !listing ? ta("emptyDealsBody") : undefined}
          initialSort={{ key: "last_message_at", dir: -1 }}
          filters={
            <>
              <StatusFilter value={st} options={STATUSES} onChange={setSt} />
              <label className="check-row small">
                <input type="checkbox" checked={!!flag} onChange={(e) => setFlag(e.target.checked ? "1" : "")} />
                {ta("flaggedOnly")}
              </label>
              {listing && <button type="button" className="btn sm ghost" onClick={() => setListing("")}>{ta("item")}: {all.find((d) => d.listing_id === listing)?.title ?? `#${shortId(listing)}`} ✕</button>}
            </>
          }
          columns={[
            { key: "id", label: "#", value: (d) => d.id, render: (d) => <code className="ltr">#{shortId(d.id)}</code> },
            { key: "title", label: ta("item"), value: (d) => d.title, render: (d) => <span dir="auto">{d.quantity > 1 ? `${num(d.quantity)} × ` : ""}{d.title}</span> },
            { key: "buyer_name", label: ta("buyer"), value: (d) => d.buyer_name, render: (d) => <Link to={`/admin/users?open=${d.buyer_id}`} onClick={(e) => e.stopPropagation()}>{d.buyer_name}</Link> },
            { key: "seller_name", label: ta("seller"), value: (d) => d.seller_name, render: (d) => <Link to={`/admin/users?open=${d.seller_id}`} onClick={(e) => e.stopPropagation()}>{d.seller_name}</Link> },
            { key: "deal_status", label: ta("status"), value: (d) => status(d.deal_status), render: (d) => <Pill value={d.deal_status} /> },
            { key: "source", label: ta("source"), value: (d) => status(d.source) },
            {
              key: "agreed_price_cents", label: ta("agreedPrice"), align: "end", value: (d) => d.agreed_price_cents,
              render: (d) => (d.agreed_price_cents != null ? money(d.agreed_price_cents, d.currency) : <span className="muted" title={ta("askingPrice")}>{money(d.price_cents ?? null, d.currency)}</span>),
            },
            { key: "messages", label: ta("messagesCol"), align: "end", hidden: true },
            { key: "last_message_at", label: ta("lastActivity"), value: (d) => d.last_message_at ?? d.created_at, render: (d) => when(d.last_message_at ?? d.created_at), nowrap: true },
            {
              key: "flags", label: ta("flags"), value: (d) => [unconfirmed(d) && ta("flagUnconfirmed"), d.reports && ta("flagReported", { n: d.reports })].filter(Boolean).join("; "),
              render: (d) => (
                <span className="row wrap" style={{ gap: 4 }}>
                  {unconfirmed(d) && <span className="pill warn">{ta("flagUnconfirmed")}</span>}
                  {!!d.reports && <span className="pill bad">{ta("flagReported", { n: d.reports })}</span>}
                </span>
              ),
            },
            { key: "created_at", label: ta("created"), value: (d) => d.created_at, render: (d) => when(d.created_at), nowrap: true, hidden: true },
            { key: "receipt_code", label: ta("receipt"), hidden: true, render: (d) => (d.receipt_code ? <code className="ltr">{d.receipt_code}</code> : "—") },
          ]}
        />
      </section>
      <DealDrawer id={open} row={current} onClose={() => setOpen(null)} />
    </div>
  );
}

/** Facts from the list row; the conversation (audited) loads only when staff ask for it. */
function DealDrawer({ id, row, onClose }: { id: string | null; row: DealRow | null; onClose: () => void }) {
  return (
    <Drawer open={!!id} title={row ? `#${shortId(row.id)} · ${row.title}` : id ? `#${shortId(id)}` : ""} onClose={onClose} wide>
      {id && <DealBody key={id} id={id} row={row} />}
    </Drawer>
  );
}

function DealBody({ id, row }: { id: string; row: DealRow | null }) {
  const { ta, money, when, num, status } = useA();
  const { me } = useSession();
  const role = me?.staffRole ?? "";
  const canRead = ["moderator", "support", "admin"].includes(role);
  const canHide = ["moderator", "admin"].includes(role);
  const [show, setShow] = useState(false);
  const convo = useAsync(
    () => (show ? api<{ deal: DealRow; messages: Message[] }>(`/api/admin/deals/${id}`) : Promise.resolve(null)),
    [id, show],
  );
  const d = row ?? convo.data?.deal ?? null;

  return (
    <div className="stack-lg">
      {d && (
        <>
          <div className="row wrap">
            <Pill value={d.deal_status} />
            <span className="pill">{ta("source")}: {status(d.source)}</span>
            {unconfirmed(d) && <span className="pill warn">{ta("flagUnconfirmed")}</span>}
            {!!d.reports && <span className="pill bad">{ta("flagReported", { n: d.reports })}</span>}
          </div>
          <Facts items={[
            [ta("item"), <Link key="l" to={`/admin/listings?open=${d.listing_id}`}>{d.title}</Link>],
            [ta("buyer"), <Link key="b" to={`/admin/users?open=${d.buyer_id}`}>{d.buyer_name}</Link>],
            [ta("seller"), <Link key="s" to={`/admin/users?open=${d.seller_id}`}>{d.seller_name}</Link>],
            [ta("qty"), num(d.quantity)],
            [ta("agreedPrice"), d.agreed_price_cents != null ? money(d.agreed_price_cents, d.currency) : "—"],
            ...(d.agreed_price_cents != null && d.quantity > 1 ? [[ta("total"), money(d.agreed_price_cents * d.quantity, d.currency)] as [string, string]] : []),
            ...(d.price_cents != null ? [[ta("askingPrice"), money(d.price_cents, d.currency)] as [string, string]] : []),
            [ta("created"), when(d.created_at)],
            [ta("lastActivity"), when(d.last_message_at)],
            ...(d.reserved_at ? [[ta("reservedAt"), when(d.reserved_at)] as [string, string]] : []),
            [ta("sellerConfirmed"), when(d.seller_confirmed_at)],
            [ta("buyerConfirmed"), when(d.buyer_confirmed_at)],
            ...(d.completed_at ? [[ta("completedAt"), when(d.completed_at)] as [string, string]] : []),
            ...(d.cancelled_at ? [[ta("cancelledAt"), when(d.cancelled_at)] as [string, string]] : []),
            ...(d.cancel_reason ? [[ta("cancelReason"), <span key="r" dir="auto">{d.cancel_reason}</span>] as [string, ReactNode]] : []),
            ...(d.receipt_code ? [[ta("receipt"), <code key="c" className="ltr">{d.receipt_code}</code>] as [string, ReactNode]] : []),
            ...(d.messages != null ? [[ta("messagesCol"), num(d.messages)] as [string, string]] : []),
            ["ID", <code key="i" className="ltr">{d.id}</code>],
          ]} />
        </>
      )}

      <section className="stack">
        <h3>{ta("transcript")}</h3>
        {!canRead ? (
          <Notice>{ta("transcriptRoles")}</Notice>
        ) : !show ? (
          <>
            <p className="small muted">{ta("viewAudited")}</p>
            <div><button type="button" className="btn sm" onClick={() => setShow(true)}>{ta("openConversation")}</button></div>
          </>
        ) : convo.error ? (
          <ErrorState error={convo.error} onRetry={convo.reload} />
        ) : !convo.data ? (
          <p className="muted">…</p>
        ) : (
          <>
            <p className="tiny muted">{ta("viewAudited")}</p>
            <Transcript deal={convo.data.deal} messages={convo.data.messages} canHide={canHide} onChanged={convo.reload} />
          </>
        )}
      </section>
    </div>
  );
}

function Transcript({ deal, messages, canHide, onChanged }: { deal: DealRow; messages: Message[]; canHide: boolean; onChanged: () => void }) {
  const { ta, money, when, num, status } = useA();
  const toast = useToast();
  const { refresh } = useAdminCounts();
  if (!messages.length) return <p className="muted">{ta("noMessages")}</p>;
  const hide = async (m: Message) => {
    try {
      await api(`/api/admin/messages/${m.id}/hide`, { body: {} });
      toast(ta("saved"));
      onChanged();
      refresh();
    } catch (e) {
      toast(ta("failed", { m: (e as ApiError).message }));
    }
  };
  const priceQty = (meta: Record<string, any> | null) => ({ p: money(Number(meta?.priceCents ?? 0), deal.currency), q: num(Number(meta?.quantity ?? 1)) });
  const eventText = (m: Message) => {
    const meta = m.meta ?? {};
    switch (m.body) {
      case "contact_opened": return ta("ev.contact_opened", { method: status(meta.method) });
      case "agreed": return ta("ev.agreed", priceQty(meta));
      case "meetup": return ta("ev.meetup", { place: meta.place ?? "—", at: meta.at ? when(meta.at) : "—" });
      case "reserved": case "seller_confirmed": case "buyer_confirmed": case "completed": return ta(EVENT_KEYS[m.body]);
      case "cancelled": return `${ta("ev.cancelled")}${meta.reason ? `: ${meta.reason}` : ""}`;
      default: return m.body ?? "";
    }
  };
  const side = (m: Message) => (m.sender_id === deal.seller_id ? ta("seller") : m.sender_id === deal.buyer_id ? ta("buyer") : "");

  return (
    <ol className="timeline">
      {messages.map((m) => {
        const who = <span className="small muted"><b dir="auto">{m.sender_name}</b>{side(m) && ` · ${side(m)}`} · <time dateTime={m.created_at}>{when(m.created_at)}</time></span>;
        if (m.kind === "event") {
          return (
            <li key={m.id} className="done">
              <div className="stack" style={{ gap: 2 }}>
                <b dir="auto">{eventText(m)}</b>
                {who}
              </div>
            </li>
          );
        }
        if (m.kind === "proposal") {
          return (
            <li key={m.id}>
              <div className="stack" style={{ gap: 2 }}>
                <span className="row wrap" style={{ gap: 6 }}>
                  <b>{ta("proposalMsg", priceQty(m.meta))}</b>
                  {m.meta?.status && <Pill value={m.meta.status} />}
                </span>
                {who}
              </div>
            </li>
          );
        }
        if (m.kind === "contact") {
          return (
            <li key={m.id}>
              <div className="stack" style={{ gap: 2 }}>
                <span dir="auto">{ta("contactShared", { n: m.sender_name })}</span>
                {who}
              </div>
            </li>
          );
        }
        return (
          <li key={m.id}>
            <div className="stack" style={{ gap: 4, minWidth: 0, flex: 1 }}>
              {who}
              <div className="bubble" dir="auto" style={m.hidden_at ? { opacity: 0.6 } : undefined}>{m.body}</div>
              <span className="row wrap" style={{ gap: 6 }}>
                {m.hidden_at && <span className="pill bad">{ta("hiddenByStaff")}</span>}
                {m.masked && <span className="pill">{ta("maskedNote")}</span>}
                {canHide && !m.hidden_at && <button type="button" className="btn sm ghost" onClick={() => hide(m)}>{ta("hideMessage")}</button>}
              </span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
