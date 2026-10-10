import { useState, type ReactNode } from "react";
import { Link, NavLink, Navigate, Route, Routes } from "react-router";
import { api, ApiError } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { useSession } from "../../lib/session";
import { useAsync } from "../../lib/useAsync";
import { AsyncButton, ErrorState, Loading, MoneyInput, Notice, PageHeader, SandboxBanner, useToast } from "../../ui/kit";

// Staff-facing strings live here (English / Arabic) to keep the customer dictionary focused.
const A = {
  title: ["Admin", "الإدارة"],
  overview: ["Overview", "نظرة عامة"],
  reports: ["Reports", "البلاغات"],
  listings: ["Listings", "الإعلانات"],
  users: ["Users", "المستخدمون"],
  orders: ["Orders", "الطلبات"],
  offers: ["Offers", "العروض"],
  payments: ["Payments", "المدفوعات"],
  settings: ["Settings", "الإعدادات"],
  audit: ["Audit log", "سجل التدقيق"],
  jobs: ["Jobs", "المهام"],
  health: ["Operational health", "الحالة التشغيلية"],
  noMfa: ["Verify with your authenticator in Account first.", "تحقق أولاً عبر تطبيق المصادقة من صفحة الحساب."],
  remove: ["Remove", "إزالة"],
  restore: ["Restore", "استعادة"],
  reason: ["Reason (recorded in the audit log)", "السبب (يُسجّل في سجل التدقيق)"],
  actioned: ["Action taken", "تم الإجراء"],
  dismiss: ["Dismiss", "رفض"],
  verify: ["Verify seller", "توثيق البائع"],
  reject: ["Reject", "رفض"],
  suspend: ["Suspend", "إيقاف"],
  reactivate: ["Reactivate", "إعادة تفعيل"],
  role: ["Role", "الدور"],
  refund: ["Refund", "استرداد"],
  amount: ["Amount", "المبلغ"],
  simulateDispute: ["Simulate dispute", "محاكاة اعتراض"],
  win: ["Close: won", "إغلاق: ربح"],
  lose: ["Close: lost", "إغلاق: خسارة"],
  redeliver: ["Redeliver pending webhooks", "إعادة إرسال الإشعارات المعلقة"],
  fees: ["Platform fee", "رسوم المنصة"],
  percent: ["Percent of item price", "نسبة من سعر القطعة"],
  fixed: ["Fixed per unit", "مبلغ ثابت للقطعة"],
  ai: ["AI listing assistant", "مساعد الإعلانات الذكي"],
  aiEnabled: ["Enabled", "مفعّل"],
  budget: ["Daily budget", "الميزانية اليومية"],
  perUser: ["Screenshots per seller per day", "لقطات لكل بائع يومياً"],
  spentToday: ["Spent today: {c} across {n} calls", "المنفق اليوم: {c} عبر {n} طلب"],
  save: ["Save", "حفظ"],
  saved: ["Saved", "تم الحفظ"],
  retry: ["Retry", "إعادة المحاولة"],
  none: ["Nothing here.", "لا يوجد شيء هنا."],
  financeOnly: ["Payment operations are limited to finance and admin roles.", "عمليات الدفع مقتصرة على دوري المالية والإدارة."],
  search: ["Search", "بحث"],
} as const;

function useA() {
  const { locale, money } = useI18n();
  const ta = (k: keyof typeof A, vars?: Record<string, string | number>) =>
    A[k][locale === "ar" ? 1 : 0].replace(/\{(\w+)\}/g, (_, v) => String(vars?.[v] ?? ""));
  return { ta, money };
}

export default function Admin() {
  const { me, loading } = useSession();
  const { ta } = useA();
  if (loading) return <Loading />;
  if (!me) return <Navigate to="/signin?next=/admin" replace />;
  if (!me.staffRole) return <Navigate to="/" replace />;
  if (!me.mfaVerified) return <Notice kind="warn">{ta("noMfa")} <Link to="/account">→</Link></Notice>;
  const tabs = [
    ["", "overview"], ["reports", "reports"], ["listings", "listings"], ["users", "users"], ["orders", "orders"],
    ["offers", "offers"], ["payments", "payments"], ["settings", "settings"], ["audit", "audit"], ["jobs", "jobs"],
  ] as const;
  return (
    <div>
      <PageHeader title={ta("title")} />
      <nav className="chips" aria-label={ta("title")} style={{ marginBottom: "var(--s4)" }}>
        {tabs.map(([path, key]) => (
          <NavLink key={key} to={`/admin/${path}`} end className="chip" style={({ isActive }) => (isActive ? { background: "var(--ink)", color: "var(--bg)" } : undefined)}>
            {ta(key)}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={<Overview />} />
        <Route path="reports" element={<Reports />} />
        <Route path="listings" element={<Listings />} />
        <Route path="users" element={<Users />} />
        <Route path="orders" element={<Orders />} />
        <Route path="offers" element={<Simple url="/api/admin/offers" k="offers" cols={["product", "status", "quantity", "unit_price_cents", "min_condition", "delivery_mode", "buyer_name", "accepted_by", "expires_at"]} />} />
        <Route path="payments" element={<Payments />} />
        <Route path="settings" element={<Settings />} />
        <Route path="audit" element={<Simple url="/api/admin/audit" k="entries" cols={["created_at", "actor_type", "actor_name", "action", "target_type", "target_id", "details", "ip", "request_id"]} />} />
        <Route path="jobs" element={<Jobs />} />
      </Routes>
    </div>
  );
}

function Table({ rows, cols, actions }: { rows: any[]; cols: string[]; actions?: (r: any) => ReactNode }) {
  const { ta } = useA();
  if (!rows.length) return <p className="muted">{ta("none")}</p>;
  const fmt = (v: unknown) => (v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));
  return (
    <div className="table-wrap">
      <table className="data">
        <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}{actions && <th />}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id ?? i}>
              {cols.map((c) => <td key={c} dir="auto" style={{ maxWidth: 320, overflowWrap: "anywhere" }}>{fmt(r[c])}</td>)}
              {actions && <td style={{ whiteSpace: "nowrap" }}>{actions(r)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Simple({ url, k, cols }: { url: string; k: string; cols: string[] }) {
  const { data, error, loading, reload } = useAsync(() => api<any>(url), [url]);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  return <Table rows={data[k]} cols={cols} />;
}

function Overview() {
  const { ta, money } = useA();
  const { data, error, loading, reload } = useAsync(() => api<any>("/api/admin/overview"), []);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const c = data.counts;
  const kpi = (label: string, v: ReactNode) => <div className="kpi"><span className="small muted">{label}</span><b>{v}</b></div>;
  return (
    <div className="stack-lg">
      {data.sandbox && <SandboxBanner />}
      <div className="kpis">
        {kpi("Users", c.users)}
        {kpi("Pending verifications", c.pending_verifications)}
        {kpi("Active listings", c.active_listings)}
        {kpi("Open reports", c.open_reports)}
        {kpi("Active offers", c.active_offers)}
        {kpi("Orders (24h)", c.orders_today)}
        {kpi("GMV (7d)", money(Number(c.gmv_7d_cents), data.currency))}
        {kpi("Fees (7d)", money(Number(c.fees_7d_cents), data.currency))}
        {kpi("Open disputes", c.open_disputes)}
        {kpi("Pending payouts", c.pending_payouts)}
      </div>
      <section className="card stack">
        <strong>{ta("health")}</strong>
        <div className="small">Database: <b>{data.health.db}</b> ({data.health.dbMs} ms) · Pool waiting: {data.health.pool.waiting}</div>
        <div className="small">Jobs ready: {data.health.queue?.ready} · failed: {data.health.queue?.failed} · oldest ready: {data.health.queue?.oldest_ready_sec ?? 0}s</div>
        <div className="small">Unprocessed payment events: {data.health.queue?.unprocessed_events} · undelivered sandbox webhooks: {data.health.queue?.undelivered_webhooks}</div>
      </section>
    </div>
  );
}

function Reports() {
  const { ta } = useA();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api<any>("/api/admin/reports"), []);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const act = async (r: any, status: "actioned" | "dismissed") => {
    const resolution = prompt(ta("reason"));
    if (!resolution) return;
    if (status === "actioned" && r.target_type === "listing") await api(`/api/admin/listings/${r.target_id}/moderate`, { body: { action: "remove", note: resolution } });
    if (status === "actioned" && r.target_type === "message") await api(`/api/admin/messages/${r.target_id}/hide`, { body: {} });
    await api(`/api/admin/reports/${r.id}/resolve`, { body: { status, resolution } });
    toast(ta("saved"));
    reload();
  };
  return (
    <Table
      rows={data.reports}
      cols={["created_at", "target_type", "target_label", "reason", "details", "reporter_name"]}
      actions={(r) => (
        <div className="row">
          {r.target_type === "listing" && <Link className="btn sm" to={`/l/${r.target_id}`}>↗</Link>}
          <button className="btn sm danger" onClick={() => act(r, "actioned")}>{r.target_type === "user" ? ta("actioned") : ta("remove")}</button>
          <button className="btn sm ghost" onClick={() => act(r, "dismissed")}>{ta("dismiss")}</button>
        </div>
      )}
    />
  );
}

function Listings() {
  const { ta } = useA();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const { data, error, loading, reload } = useAsync(() => api<any>(`/api/admin/listings?${new URLSearchParams({ ...(q ? { q } : {}), ...(status ? { status } : {}) })}`), [q, status]);
  return (
    <div className="stack">
      <div className="row wrap">
        <input className="input" style={{ maxWidth: 260 }} placeholder={ta("search")} value={q} onChange={(e) => setQ(e.target.value)} dir="auto" />
        <select className="input" style={{ maxWidth: 180 }} value={status} onChange={(e) => setStatus(e.target.value)}>
          {["", "active", "draft", "paused", "sold_out", "removed"].map((s) => <option key={s} value={s}>{s || "all"}</option>)}
        </select>
      </div>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : (
        <Table
          rows={data.listings}
          cols={["title", "status", "category", "price_cents", "quantity_available", "listing_mode", "seller_name", "seller_status", "open_reports", "moderation_note"]}
          actions={(l) => (
            <div className="row">
              {l.status !== "removed" ? (
                <button className="btn sm danger" onClick={async () => { const note = prompt(ta("reason")); if (note) { await api(`/api/admin/listings/${l.id}/moderate`, { body: { action: "remove", note } }); reload(); } }}>{ta("remove")}</button>
              ) : (
                <button className="btn sm" onClick={async () => { const note = prompt(ta("reason")); if (note) { await api(`/api/admin/listings/${l.id}/moderate`, { body: { action: "restore", note } }); reload(); } }}>{ta("restore")}</button>
              )}
            </div>
          )}
        />
      )}
    </div>
  );
}

function Users() {
  const { ta } = useA();
  const { me } = useSession();
  const [q, setQ] = useState("");
  const [pending, setPending] = useState(false);
  const { data, error, loading, reload } = useAsync(() => api<any>(`/api/admin/users?${new URLSearchParams({ ...(q ? { q } : {}), ...(pending ? { sellerStatus: "pending" } : {}) })}`), [q, pending]);
  const patch = async (id: string, body: Record<string, unknown>) => {
    const reason = prompt(ta("reason"));
    if (!reason) return;
    try {
      await api(`/api/admin/users/${id}`, { method: "PATCH", body: { ...body, reason } });
      reload();
    } catch (e) {
      alert((e as ApiError).message);
    }
  };
  return (
    <div className="stack">
      <div className="row wrap">
        <input className="input" style={{ maxWidth: 260 }} placeholder={ta("search")} value={q} onChange={(e) => setQ(e.target.value)} dir="auto" />
        <label className="row small"><input type="checkbox" checked={pending} onChange={(e) => setPending(e.target.checked)} /> pending verification</label>
      </div>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : (
        <Table
          rows={data.users}
          cols={["display_name", "phone_last4", "city", "seller_status", "status", "staff_role", "totp_enabled", "locale", "active_listings", "reports", "created_at"]}
          actions={(u) => (
            <div className="row">
              {u.seller_status === "pending" && <button className="btn sm primary" onClick={() => patch(u.id, { sellerStatus: "verified" })}>{ta("verify")}</button>}
              {u.seller_status === "pending" && <button className="btn sm" onClick={() => patch(u.id, { sellerStatus: "rejected" })}>{ta("reject")}</button>}
              {u.id !== me?.id && (u.status === "active"
                ? <button className="btn sm danger" onClick={() => patch(u.id, { status: "suspended" })}>{ta("suspend")}</button>
                : <button className="btn sm" onClick={() => patch(u.id, { status: "active" })}>{ta("reactivate")}</button>)}
              {me?.staffRole === "admin" && u.id !== me.id && (
                <select className="input" style={{ minHeight: 36, width: 130 }} value={u.staff_role ?? ""} aria-label={ta("role")} onChange={(e) => patch(u.id, { staffRole: e.target.value || null })}>
                  {["", "moderator", "support", "finance", "admin"].map((r) => <option key={r} value={r}>{r || "—"}</option>)}
                </select>
              )}
            </div>
          )}
        />
      )}
    </div>
  );
}

function Orders() {
  const { ta, money } = useA();
  const { me } = useSession();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api<any>("/api/admin/orders"), []);
  const finance = me?.staffRole === "finance" || me?.staffRole === "admin";
  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  return (
    <div className="stack">
      {!finance && <Notice>{ta("financeOnly")}</Notice>}
      <Table
        rows={data.orders.map((o: any) => ({ ...o, total: money(o.subtotal_cents + o.delivery_fee_cents, o.currency), refunded: money(o.refunded_cents, o.currency) }))}
        cols={["created_at", "status", "items", "total", "refunded", "fulfillment", "buyer_name", "seller_name", "from_offer"]}
        actions={(o) =>
          finance && ["paid", "shipped", "ready_for_pickup", "completed", "disputed"].includes(o.status) ? (
            <RefundButton orderId={o.id} max={o.subtotal_cents + o.delivery_fee_cents - o.refunded_cents} currency={o.currency} onDone={() => { toast(ta("saved")); reload(); }} />
          ) : null
        }
      />
    </div>
  );
}

function RefundButton({ orderId, max, currency, onDone }: { orderId: string; max: number; currency: string; onDone: () => void }) {
  const { ta } = useA();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState<number | null>(max);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  if (!open) return <button className="btn sm" onClick={() => setOpen(true)}>{ta("refund")}</button>;
  return (
    <div className="stack" style={{ minWidth: 220 }}>
      <MoneyInput value={amount} onChange={setAmount} currency={currency} />
      <input className="input" placeholder={ta("reason")} value={reason} onChange={(e) => setReason(e.target.value)} dir="auto" />
      {err && <div className="small" style={{ color: "var(--danger)" }}>{err}</div>}
      <AsyncButton className="btn sm danger" disabled={!amount || reason.length < 3} onClick={async () => {
        setErr(null);
        try {
          await api(`/api/admin/orders/${orderId}/refund`, { body: { amountCents: amount, reason } });
          setOpen(false);
          onDone();
        } catch (e) {
          setErr((e as ApiError).message);
        }
      }}>{ta("refund")}</AsyncButton>
    </div>
  );
}

function Payments() {
  const { ta } = useA();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api<any>("/api/admin/payments"), []);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  return (
    <div className="stack-lg">
      <div className="row">
        <AsyncButton className="btn sm" onClick={async () => { const r = await api<{ delivered: number }>("/api/admin/webhooks/redeliver", { body: {} }); toast(`${r.delivered}`); reload(); }}>{ta("redeliver")}</AsyncButton>
      </div>
      <h3 className="section-title">{ta("payments")}</h3>
      <Table
        rows={data.payments}
        cols={["created_at", "purpose", "status", "amount_cents", "amount_captured_cents", "amount_refunded_cents", "currency", "capture_method", "payer_name", "failure_reason", "provider_ref"]}
        actions={(p) => p.status === "succeeded" ? <AsyncButton className="btn sm" onClick={async () => { await api(`/api/admin/payments/${p.id}/simulate-dispute`, { body: {} }); reload(); }}>{ta("simulateDispute")}</AsyncButton> : null}
      />
      <h3 className="section-title">Disputes</h3>
      <Table
        rows={data.disputes}
        cols={["created_at", "status", "reason", "amount_cents", "order_id", "provider_ref"]}
        actions={(d) => d.status === "open" ? (
          <div className="row">
            <AsyncButton className="btn sm" onClick={async () => { await api(`/api/admin/disputes/${d.id}/simulate-close`, { body: { outcome: "won" } }); reload(); }}>{ta("win")}</AsyncButton>
            <AsyncButton className="btn sm" onClick={async () => { await api(`/api/admin/disputes/${d.id}/simulate-close`, { body: { outcome: "lost" } }); reload(); }}>{ta("lose")}</AsyncButton>
          </div>
        ) : null}
      />
      <h3 className="section-title">Refunds</h3>
      <Table rows={data.refunds} cols={["created_at", "status", "amount_cents", "reason", "order_id", "provider_ref"]} />
      <h3 className="section-title">Payouts</h3>
      <Table rows={data.payouts} cols={["created_at", "status", "amount_cents", "currency", "seller_name", "available_at", "provider_ref"]} />
      <h3 className="section-title">Webhook events</h3>
      <Table rows={data.events} cols={["received_at", "type", "event_id", "processed_at", "error"]} />
    </div>
  );
}

function Settings() {
  const { ta, money } = useA();
  const toast = useToast();
  const { me } = useSession();
  const { data, error, loading, reload } = useAsync(() => api<any>("/api/admin/settings"), []);
  const [fees, setFees] = useState<{ percent_bps: number; fixed_cents: number } | null>(null);
  const [ai, setAi] = useState<{ enabled: boolean; daily_budget_cents: number; user_daily_limit: number } | null>(null);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const f = fees ?? data.settings.fees;
  const a = ai ?? data.settings.ai;
  const admin = me?.staffRole === "admin";
  return (
    <div className="stack-lg" style={{ maxWidth: 520 }}>
      <section className="card stack">
        <strong>{ta("fees")}</strong>
        <label className="field"><span className="label">{ta("percent")} (%)</span>
          <input className="input num" dir="ltr" inputMode="decimal" value={f.percent_bps / 100} disabled={!admin} onChange={(e) => setFees({ ...f, percent_bps: Math.round(Number(e.target.value) * 100) || 0 })} />
        </label>
        <label className="field"><span className="label">{ta("fixed")}</span>
          <MoneyInput value={f.fixed_cents} onChange={(v) => setFees({ ...f, fixed_cents: v ?? 0 })} currency={data.payments.currency} />
        </label>
        {admin && <AsyncButton className="btn primary" onClick={async () => { await api("/api/admin/settings/fees", { method: "PUT", body: f }); toast(ta("saved")); reload(); }}>{ta("save")}</AsyncButton>}
      </section>
      <section className="card stack">
        <strong>{ta("ai")}</strong>
        <div className="small muted">{data.ai.provider}{data.ai.model ? ` · ${data.ai.model}` : ""}</div>
        <div className="small">{ta("spentToday", { c: money(Math.round(Number(data.ai.todayCostMicroUsd) / 10_000), "USD"), n: data.ai.todayCalls })}</div>
        <label className="row"><input type="checkbox" checked={a.enabled} disabled={!admin} onChange={(e) => setAi({ ...a, enabled: e.target.checked })} /> {ta("aiEnabled")}</label>
        <label className="field"><span className="label">{ta("budget")} (USD)</span>
          <MoneyInput value={a.daily_budget_cents} onChange={(v) => setAi({ ...a, daily_budget_cents: v ?? 0 })} currency="USD" />
        </label>
        <label className="field"><span className="label">{ta("perUser")}</span>
          <input className="input num" dir="ltr" inputMode="numeric" value={a.user_daily_limit} disabled={!admin} onChange={(e) => setAi({ ...a, user_daily_limit: Number(e.target.value) || 0 })} />
        </label>
        {admin && <AsyncButton className="btn primary" onClick={async () => { await api("/api/admin/settings/ai", { method: "PUT", body: a }); toast(ta("saved")); reload(); }}>{ta("save")}</AsyncButton>}
      </section>
      <section className="card small">
        <strong>Payments</strong>
        <div>{data.payments.provider} {data.payments.sandbox && "(sandbox)"} · {data.payments.currency}</div>
        <pre className="ltr" style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(data.settings.payments, null, 2)}</pre>
      </section>
    </div>
  );
}

function Jobs() {
  const { ta } = useA();
  const { data, error, loading, reload } = useAsync(() => api<any>("/api/admin/jobs"), []);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  return (
    <Table
      rows={data.jobs}
      cols={["id", "type", "status", "attempts", "max_attempts", "run_at", "last_error"]}
      actions={(j) => j.status === "failed" ? <AsyncButton className="btn sm" onClick={async () => { await api(`/api/admin/jobs/${j.id}/retry`, { body: {} }); reload(); }}>{ta("retry")}</AsyncButton> : null}
    />
  );
}
