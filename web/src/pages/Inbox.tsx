import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { api, ApiError } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { useSession } from "../lib/session";
import { useAsync } from "../lib/useAsync";
import { IconSend, IconShield } from "../ui/icons";
import { Empty, ErrorState, Loading, Notice, PageHeader, useToast } from "../ui/kit";

type Conv = { id: string; listingId: string; listingTitle: string; priceCents: number; currency: string; coverUrl: string | null; role: "buyer" | "seller"; otherName: string; lastMessage: string | null; lastMessageAt: string; unread: number };

export function Inbox() {
  const { t, relative } = useI18n();
  const { me, loading: sLoading } = useSession();
  const { data, error, loading, reload } = useAsync(() => (me ? api<{ conversations: Conv[] }>("/api/conversations") : Promise.resolve({ conversations: [] })), [me?.id]);
  if (!sLoading && !me) return <Navigate to="/signin?next=/inbox" replace />;
  return (
    <div style={{ maxWidth: 720, margin: "0 auto" }}>
      <PageHeader title={t("inbox.title")} />
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : !data!.conversations.length ? (
        <Empty title={t("inbox.empty")} body={t("inbox.emptyBody")} />
      ) : (
        <div className="list">
          {data!.conversations.map((c) => (
            <Link key={c.id} className="list-item" to={`/inbox/${c.id}`}>
              {c.coverUrl ? <img src={c.coverUrl} alt="" /> : <div className="ph" />}
              <div className="grow">
                <div className="row between">
                  <span className={`t ${c.unread ? "unread" : ""}`} dir="auto">{c.otherName}</span>
                  <span className="tiny muted">{relative(c.lastMessageAt)}</span>
                </div>
                <div className="s" dir="auto">{c.listingTitle}</div>
                <div className={`s ${c.unread ? "unread" : ""}`} dir="auto">{c.lastMessage ?? ""}</div>
              </div>
              {c.unread > 0 && <span className="badge-dot" style={{ position: "static" }}>{c.unread}</span>}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

type Msg = { id: string; mine: boolean; body: string; masked: boolean; createdAt: string };
type ThreadResp = { conversation: { id: string; listingId: string; listingTitle: string; priceCents: number; currency: string; role: string; otherName: string }; messages: Msg[] };

export function Thread() {
  const { id } = useParams();
  const { t, money, date } = useI18n();
  const toast = useToast();
  const { data, error, loading, reload, setData } = useAsync(() => api<ThreadResp>(`/api/conversations/${id}/messages`), [id]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [data?.messages.length]);
  // Poll for new messages while the thread is open.
  useEffect(() => {
    const h = setInterval(() => document.visibilityState === "visible" && reload(), 8000);
    return () => clearInterval(h);
  }, [reload]);

  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorState error={error} onRetry={reload} />;
  const c = data.conversation;
  const anyMasked = data.messages.some((m) => m.masked);

  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setSending(true);
    setErr(null);
    try {
      const m = await api<Msg & { createdAt: string }>(`/api/conversations/${id}/messages`, { body: { body } });
      setData({ ...data, messages: [...data.messages, { ...m, mine: true }] });
      setText("");
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div style={{ maxWidth: 720, margin: "0 auto" }}>
      <PageHeader title={c.otherName} back="/inbox" />
      <Link to={`/l/${c.listingId}`} className="card row" style={{ textDecoration: "none", marginBottom: "var(--s4)" }}>
        <div className="grow"><div style={{ fontWeight: 600 }} dir="auto">{c.listingTitle}</div><div className="small muted">{t(c.role === "buyer" ? "inbox.buying" : "inbox.selling")}</div></div>
        <span className="price num" style={{ fontSize: 18 }}>{money(c.priceCents, c.currency)}</span>
      </Link>
      <div className="row small muted" style={{ marginBottom: "var(--s3)" }}><IconShield size={16} /> {t("listing.privacy")}</div>
      <div className="thread" aria-live="polite">
        {data.messages.map((m) => (
          <div key={m.id} className={`bubble ${m.mine ? "mine" : ""}`} dir="auto">
            {m.body}
            <time dateTime={m.createdAt}>{date(m.createdAt, { hour: "numeric", minute: "2-digit", day: "numeric", month: "short" })}</time>
            {!m.mine && (
              <button
                className="tiny"
                style={{ background: "none", border: 0, padding: 0, color: "inherit", opacity: 0.6, cursor: "pointer", textDecoration: "underline" }}
                onClick={async () => { await api("/api/reports", { body: { targetType: "message", targetId: m.id, reason: "abuse" } }); toast(t("common.reported")); }}
              >
                {t("inbox.reportMessage")}
              </button>
            )}
          </div>
        ))}
        {anyMasked && <Notice>{t("inbox.masked")}</Notice>}
        {err && <Notice kind="bad">{err}</Notice>}
        <div ref={endRef} />
      </div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <div className="inner">
          <label htmlFor="msg" className="sr-only">{t("inbox.placeholder")}</label>
          <input id="msg" className="input grow" value={text} onChange={(e) => setText(e.target.value)} placeholder={t("inbox.placeholder")} maxLength={2000} autoComplete="off" dir="auto" />
          <button className="btn primary" disabled={sending || !text.trim()} aria-label={t("inbox.send")}><IconSend size={18} /></button>
        </div>
      </form>
    </div>
  );
}
