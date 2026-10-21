import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, ApiError } from "../../lib/api";
import { useAsync } from "../../lib/useAsync";
import { AsyncButton, ErrorState, Loading, useToast } from "../../ui/kit";
import { DataTable, Drawer, Facts, Pill, StatusFilter, useA, useReason } from "./ui";
import { useAdminCounts } from "./nav";

// Help requests: problems buyers report on orders (the seller is in the thread) and questions to the team.
// Walashy holds no money, so there's nothing to refund here; staff act on accounts and listings from the user page.

type Row = {
  id: string; ref_no: number; kind: string; reason: string; subject: string; status: string; conversation_id: string | null; created_at: string;
  last_message_at: string; resolution: string | null; customer_name: string; other_name: string | null; last_author: string; photos: number;
};
type Thread = {
  id: string; refNo: number; kind: string; reason: string; subject: string; status: string; resolution: string | null; customerName: string | null; otherName: string | null;
  deal: { id: string; status: string; title: string; quantity: number; priceCents: number; currency: string; openedBy: "buyer" | "seller" } | null;
  messages: { id: string; authorRole: string; authorName: string | null; body: string; createdAt: string }[];
  photos: { id: string; url: string }[];
};

export function SupportQueue() {
  const { ta, when } = useA();
  const [params, setParams] = useSearchParams();
  const st = params.get("status") ?? "open";
  const open = params.get("open");
  const list = useAsync(() => api<{ tickets: Row[] }>(`/api/admin/support?status=${st}`), [st]);
  const setOpen = (id: string | null) => {
    const n = new URLSearchParams(params);
    if (id) n.set("open", id);
    else n.delete("open");
    setParams(n);
  };
  const age = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000);
  return (
    <div className="admin-page">
      <div className="admin-head"><h1>{ta("support")}</h1></div>
      {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <section className="panel">
          <DataTable
            id="support"
            rows={list.data?.tickets ?? []}
            loading={list.loading}
            empty={st === "open" ? ta("emptySupport") : ta("emptyGeneric")}
            emptyBody={st === "open" ? ta("emptySupportBody") : undefined}
            rowKey={(r) => r.id}
            onRow={(r) => setOpen(r.id)}
            exportName="support"
            filters={<StatusFilter value={st} options={["open", "resolved", "closed"]} onChange={(v) => { const n = new URLSearchParams(params); n.set("status", v || "open"); setParams(n, { replace: true }); }} />}
            columns={[
              { key: "ref_no", label: ta("ref"), value: (r) => r.ref_no, render: (r) => `#${r.ref_no}` },
              { key: "created_at", label: ta("date"), value: (r) => r.created_at, render: (r) => when(r.created_at), nowrap: true },
              { key: "age", label: ta("age"), align: "end", value: (r) => age(r.created_at), render: (r) => <span className={age(r.created_at) >= 24 ? "text-bad" : ""}>{age(r.created_at)}h</span> },
              { key: "kind", label: ta("type"), value: (r) => r.kind, render: (r) => <Pill value={r.kind} /> },
              { key: "reason", label: ta("reason"), value: (r) => r.reason, render: (r) => <Pill value={r.reason} /> },
              { key: "subject", label: ta("subject"), value: (r) => r.subject, render: (r) => <span dir="auto">{r.subject}</span> },
              { key: "customer_name", label: ta("customer") },
              { key: "other_name", label: ta("otherSide"), value: (r) => r.other_name ?? "" },
              { key: "last_author", label: ta("waitingOn"), value: (r) => r.last_author, render: (r) => (r.last_author === "staff" ? ta("waitingThem") : <strong>{ta("waitingUs")}</strong>) },
            ]}
          />
        </section>
      )}
      <Drawer open={!!open} title={ta("support")} onClose={() => setOpen(null)} wide>
        {open && <ThreadPanel id={open} onChanged={list.reload} />}
      </Drawer>
    </div>
  );
}

function ThreadPanel({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { ta, when, money, status } = useA();
  const toast = useToast();
  const { refresh } = useAdminCounts();
  const { data: tk, error, loading, reload, setData } = useAsync(() => api<Thread>(`/api/support/${id}`), [id]);
  const [reply, setReply] = useState("");
  const [reasonEl, askReason] = useReason();
  if (loading && !tk) return <Loading />;
  if (error || !tk) return <ErrorState error={error} onRetry={reload} />;
  const resolve = async (next: "resolved" | "closed") => {
    const resolution = await askReason({ title: `${next === "resolved" ? ta("resolveRequest") : ta("closeRequest")} #${tk.refNo}`, confirm: next === "resolved" ? ta("resolveRequest") : ta("closeRequest") });
    if (!resolution) return;
    try {
      await api(`/api/admin/support/${tk.id}/resolve`, { body: { status: next, resolution } });
      toast(ta("saved"));
      await reload();
      onChanged();
      refresh();
    } catch (e) {
      toast(ta("failed", { m: (e as ApiError).message }));
    }
  };
  return (
    <div className="stack">
      {reasonEl}
      <Facts
        items={[
          [ta("ref"), `#${tk.refNo}`],
          [ta("type"), <Pill key="k" value={tk.kind} />],
          [ta("reason"), status(tk.reason)],
          [ta("status"), <Pill key="s" value={tk.status} />],
          [ta("customer"), tk.customerName ? `${tk.customerName}${tk.deal ? ` (${status(tk.deal.openedBy)})` : ""}` : "—"],
          ...(tk.otherName ? [[ta("otherSide"), tk.otherName] as [string, string]] : []),
          ...(tk.deal ? [[ta("deals"), <Link key="d" to={`/admin/deals?open=${tk.deal.id}`}>{tk.deal.title} · {money(tk.deal.priceCents * tk.deal.quantity, tk.deal.currency)} · {status(tk.deal.status)}</Link>] as [string, React.ReactNode]] : []),
        ]}
      />
      {tk.deal && <Link className="btn sm" to={`/admin/deals?open=${tk.deal.id}`}>{ta("openDeal")}</Link>}
      {tk.deal && <p className="tiny muted" style={{ margin: 0 }}>{ta("noRefundsDirect")}</p>}
      <ol className="support-thread">
        {tk.messages.map((m) => (
          <li key={m.id} className={`msg-${m.authorRole}${m.authorRole === "staff" ? " mine" : ""}`}>
            {m.authorRole !== "system" && <div className="tiny muted">{m.authorRole === "staff" ? "Walashy" : `${m.authorName ?? ""} (${status(m.authorRole)})`} · {when(m.createdAt)}</div>}
            <div className="bubble" dir="auto">{m.body}</div>
          </li>
        ))}
      </ol>
      {tk.photos.length > 0 && (
        <div className="thumbs" aria-label={ta("photosCount")}>
          {tk.photos.map((p) => <a key={p.id} href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt="" /></a>)}
        </div>
      )}
      <label className="field">
        <span className="label">{ta("replyAsWalashy")}</span>
        <textarea className="input" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} maxLength={2000} dir="auto" />
      </label>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <AsyncButton
          className="btn primary sm"
          disabled={!reply.trim()}
          onClick={async () => {
            try {
              setData(await api<Thread>(`/api/support/${tk.id}/messages`, { body: { body: reply } }));
              setReply("");
              onChanged();
            } catch (e) {
              toast(ta("failed", { m: (e as ApiError).message }));
            }
          }}
        >
          {ta("sendReply")}
        </AsyncButton>
        {tk.status === "open" && (
          <>
            <button className="btn sm" onClick={() => resolve("resolved")}>{ta("resolveRequest")}</button>
            <button className="btn sm ghost" onClick={() => resolve("closed")}>{ta("closeRequest")}</button>
          </>
        )}
      </div>
      <p className="small muted">{ta("resolutionPrompt")}</p>
    </div>
  );
}
