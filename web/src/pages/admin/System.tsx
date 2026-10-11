import { useState } from "react";
import { api, ApiError } from "../../lib/api";
import { useSession } from "../../lib/session";
import { useAsync } from "../../lib/useAsync";
import { AsyncButton, ErrorState, MoneyInput, Notice, useToast } from "../../ui/kit";
import { DataTable, Drawer, Facts, Kpi, Pill, RangePicker, StatusFilter, useA, useRange } from "./ui";

// ---------------------------------------------------------------------------
// Settings: fees (with a worked example), AI assistant, payments
// ---------------------------------------------------------------------------
export function Settings() {
  const { ta, money } = useA();
  const toast = useToast();
  const { me } = useSession();
  const { data, error, loading, reload } = useAsync(() => api<any>("/api/admin/settings"), []);
  const [fees, setFees] = useState<{ percent_bps: number; fixed_cents: number } | null>(null);
  const [ai, setAi] = useState<{ enabled: boolean; daily_budget_cents: number; user_daily_limit: number } | null>(null);
  if (loading && !data) return <div className="admin-page is-loading" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const f = fees ?? data.settings.fees;
  const a = ai ?? data.settings.ai;
  const admin = me?.staffRole === "admin";
  const sample = 200_000; // \u20c1 2,000 phone
  const fee = Math.round((sample * f.percent_bps) / 10_000) + f.fixed_cents;
  const save = async (key: "fees" | "ai", body: unknown) => {
    try { await api(`/api/admin/settings/${key}`, { method: "PUT", body }); toast(ta("saved")); setFees(null); setAi(null); reload(); }
    catch (e) { toast(ta("failed", { m: (e as ApiError).message })); }
  };
  return (
    <div className="admin-page">
      <div className="admin-head"><h1>{ta("settings")}</h1></div>
      {!admin && <Notice>{ta("adminOnly")}</Notice>}
      <div className="panel-grid">
        <section className="panel stack">
          <div className="panel-head"><h2>{ta("fees")}</h2></div>
          <label className="field"><span className="label">{ta("percent")}</span>
            <input className="input num" dir="ltr" inputMode="decimal" value={f.percent_bps / 100} disabled={!admin} onChange={(e) => setFees({ ...f, percent_bps: Math.round(Number(e.target.value) * 100) || 0 })} />
          </label>
          <label className="field"><span className="label">{ta("fixed")}</span>
            <MoneyInput value={f.fixed_cents} onChange={(v) => setFees({ ...f, fixed_cents: v ?? 0 })} currency={data.payments.currency} />
          </label>
          <p className="notice">{ta("feeExample", { p: money(sample), f: money(fee), n: money(sample - fee) })}</p>
          {admin && <button className="btn primary" disabled={!fees} onClick={() => save("fees", f)}>{ta("save")}</button>}
        </section>
        <section className="panel stack">
          <div className="panel-head"><h2>{ta("ai")}</h2><span className="pill ltr">{data.ai.provider}{data.ai.model ? ` · ${data.ai.model}` : ""}</span></div>
          <p className="small muted">{ta("spentToday", { c: money(Math.round(Number(data.ai.todayCostMicroUsd) / 10_000), "USD"), n: data.ai.todayCalls })}</p>
          <label className="toggle-row"><span>{ta("aiEnabled")}</span>
            <input type="checkbox" className="switch-input" checked={a.enabled} disabled={!admin} onChange={(e) => setAi({ ...a, enabled: e.target.checked })} />
          </label>
          <label className="field"><span className="label">{ta("budget")}</span>
            <MoneyInput value={a.daily_budget_cents} onChange={(v) => setAi({ ...a, daily_budget_cents: v ?? 0 })} currency="USD" />
          </label>
          <label className="field"><span className="label">{ta("perUser")}</span>
            <input className="input num" dir="ltr" inputMode="numeric" value={a.user_daily_limit} disabled={!admin} onChange={(e) => setAi({ ...a, user_daily_limit: Number(e.target.value) || 0 })} />
          </label>
          {admin && <button className="btn primary" disabled={!ai} onClick={() => save("ai", a)}>{ta("save")}</button>}
        </section>
        <section className="panel stack">
          <div className="panel-head"><h2>{ta("payments")}</h2>{data.payments.sandbox && <Pill value="pending" />}</div>
          <Facts items={[[ta("provider"), data.payments.provider], ["Currency", data.payments.currency]]} />
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Audit log: filter by text, actor type and date; open an entry for its full details
// ---------------------------------------------------------------------------
export function Audit() {
  const { ta, when, status } = useA();
  const [range, setRange] = useRange("30d");
  const [actor, setActor] = useState("");
  const [q, setQ] = useState("");
  const [applied, setApplied] = useState("");
  const [open, setOpen] = useState<any>(null);
  const qs = new URLSearchParams({ from: range.from.toISOString(), to: range.to.toISOString(), ...(actor ? { actorType: actor } : {}), ...(applied ? { q: applied } : {}) });
  const { data, error, loading, reload } = useAsync(() => api<{ entries: any[]; total?: number }>(`/api/admin/audit?${qs}`), [qs.toString()]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  return (
    <div className={`admin-page${loading ? " is-loading" : ""}`}>
      <div className="admin-head">
        <h1>{ta("audit")}</h1>
        <RangePicker range={range} onChange={setRange} />
      </div>
      <section className="panel">
        <DataTable
          id="audit"
          rows={data?.entries ?? []}
          total={data?.total}
          loading={loading}
          rowKey={(r) => String(r.id)}
          onRow={setOpen}
          exportName="audit-log"
          filters={
            <>
              <StatusFilter value={actor} options={["staff", "user", "system", "auto_rule"]} onChange={setActor} />
              <form onSubmit={(e) => { e.preventDefault(); setApplied(q.trim()); }}>
                <input className="input sm" placeholder={`${ta("action")} / ID`} aria-label={ta("action")} value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => setApplied(q.trim())} dir="auto" />
              </form>
            </>
          }
          columns={[
            { key: "created_at", label: ta("date"), value: (r) => r.created_at, render: (r) => when(r.created_at), nowrap: true },
            { key: "actor_name", label: ta("actor"), value: (r) => r.actor_name ?? status(r.actor_type) },
            { key: "actor_type", label: ta("actorType"), value: (r) => status(r.actor_type), render: (r) => <Pill value={r.actor_type} /> },
            { key: "action", label: ta("action"), render: (r) => <code className="ltr">{r.action}</code>, value: (r) => r.action },
            { key: "target_type", label: ta("type"), value: (r) => status(r.target_type) },
            { key: "reason", label: ta("reason"), value: (r) => r.details?.reason ?? r.details?.note ?? r.details?.resolution ?? "" },
            { key: "target_id", label: "ID", hidden: true },
            { key: "ip", label: ta("ip"), hidden: true },
          ]}
        />
      </section>
      <Drawer open={!!open} title={open?.action ?? ""} onClose={() => setOpen(null)}>
        {open && (
          <div className="stack-lg">
            <Facts items={[[ta("date"), when(open.created_at)], [ta("actor"), open.actor_name ?? status(open.actor_type)], [ta("type"), status(open.target_type)], ["ID", <code key="t" className="ltr">{open.target_id}</code>], [ta("ip"), open.ip], ["Request", <code key="r" className="ltr">{open.request_id}</code>]]} />
            <pre className="json ltr">{JSON.stringify(open.details, null, 2)}</pre>
          </div>
        )}
      </Drawer>
    </div>
  );
}

// ---------------------------------------------------------------------------
// System health and the job queue
// ---------------------------------------------------------------------------
export function SystemHealth() {
  const { ta, when, num, status } = useA();
  const toast = useToast();
  const health = useAsync(() => api<any>("/api/admin/health"), []);
  const jobs = useAsync(() => api<{ jobs: any[] }>("/api/admin/jobs"), []);
  const h = health.data;
  return (
    <div className="admin-page">
      <div className="admin-head"><h1>{ta("systemHealth")}</h1><button className="btn sm" onClick={() => { health.reload(); jobs.reload(); }}>{ta("retry")}</button></div>
      {health.error && <ErrorState error={health.error} onRetry={health.reload} />}
      <section className="kpi-grid">
        <Kpi label={ta("database")} value={h ? <span className="row" style={{ gap: 8 }}><Pill value={h.db === "ok" ? "active" : "failed"} /> <span className="ltr">{h.dbMs} ms</span></span> : "—"} />
        <Kpi label={ta("ready")} value={num(h?.queue?.ready)} hint={`${ta("oldest")}: ${h?.queue?.oldest_ready_sec ?? 0}s`} />
        <Kpi label={ta("failedJobs")} value={num(h?.queue?.failed)} />
        <Kpi label={ta("unprocessed")} value={num(h?.queue?.unprocessed_events)} />
        <Kpi label={ta("undelivered")} value={num(h?.queue?.undelivered_webhooks)} />
        <Kpi label={ta("poolWaiting")} value={num(h?.pool?.waiting)} hint={`${num(h?.pool?.idle)} / ${num(h?.pool?.total)}`} />
      </section>
      <section className="panel">
        <div className="panel-head"><h2>{ta("jobs")}</h2></div>
        <DataTable id="jobs" rows={jobs.data?.jobs ?? []} loading={jobs.loading} rowKey={(j) => String(j.id)} exportName="jobs" columns={[
          { key: "id", label: "#", align: "end" },
          { key: "type", label: ta("type"), render: (j) => <code className="ltr">{j.type}</code>, value: (j) => j.type },
          { key: "status", label: ta("status"), value: (j) => status(j.status), render: (j) => <Pill value={j.status} /> },
          { key: "attempts", label: ta("attempts"), align: "end", value: (j) => j.attempts, render: (j) => `${j.attempts}/${j.max_attempts}` },
          { key: "run_at", label: ta("runAt"), value: (j) => j.run_at, render: (j) => when(j.run_at) },
          { key: "last_error", label: ta("lastError") },
          { key: "retry", label: ta("action"), value: () => "", render: (j) => (j.status === "failed" ? <AsyncButton className="btn sm" onClick={async () => { await api(`/api/admin/jobs/${j.id}/retry`, { body: {} }); toast(ta("saved")); jobs.reload(); }}>{ta("retry")}</AsyncButton> : null) },
        ]} />
      </section>
    </div>
  );
}
