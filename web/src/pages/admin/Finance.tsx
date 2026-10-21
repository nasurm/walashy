import { useState } from "react";
import { useSearchParams } from "react-router";
import { api, ApiError } from "../../lib/api";
import { useSession } from "../../lib/session";
import { useAsync } from "../../lib/useAsync";
import { AsyncButton, ErrorState, Notice, useToast } from "../../ui/kit";
import { DataTable, Drawer, Facts, Kpi, Pill, shortId, useA, useReason } from "./ui";
import { useAdminCounts } from "./nav";

type Provider = { name: string; sandbox: boolean; features: { hold: boolean; apiRefunds: boolean; apiPayouts: boolean } };
type FinanceData = { provider?: Provider; payments: any[]; events: any[]; refunds: any[]; disputes: any[]; payouts: any[] };
type Bank = { holderName: string; iban: string; bankCode: string; amountCents: number; currency: string; ibanChangedAt: string | null; holdUntil: string | null };
const TABS = ["payments", "refunds", "disputes", "payouts", "webhooks"] as const;

export function Finance() {
  const { ta, money, moneyCompact, when, num, status } = useA();
  const { me } = useSession();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const tab = (TABS.includes(params.get("tab") as (typeof TABS)[number]) ? params.get("tab") : "payments") as (typeof TABS)[number];
  const { data, error, loading, reload } = useAsync(() => api<FinanceData>("/api/admin/payments"), []);
  const finance = me?.staffRole === "finance" || me?.staffRole === "admin";
  const { sandbox, refresh: refreshCounts } = useAdminCounts();
  const [reasonDialog, askReference] = useReason();
  const [bank, setBank] = useState<Bank | null>(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const d = data;
  const sum = (rows: any[] | undefined, k: string, f: (r: any) => boolean = () => true) => (rows ?? []).filter(f).reduce((a, r) => a + Number(r[k] ?? 0), 0);
  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); toast(ta("saved")); reload(); refreshCounts(); } catch (e) { toast(ta("failed", { m: (e as ApiError).message })); }
  };
  // Providers without refund/payout APIs (Paylink): staff do these by hand and record them here.
  const manualRefunds = d?.provider ? !d.provider.features.apiRefunds : false;
  const manualPayouts = d?.provider ? !d.provider.features.apiPayouts : false;
  const sandboxTools = d?.provider?.name === "sandbox";
  const withReference = async (title: string, prompt: string, confirm: string, call: (reference: string) => Promise<unknown>) => {
    const reference = await askReference({ title, prompt, confirm });
    if (reference) await act(() => call(reference));
  };
  const showBank = async (payoutId: string) => {
    try { setBank(await api<Bank>(`/api/admin/payouts/${payoutId}/bank`)); } catch (e) { toast(ta("failed", { m: (e as ApiError).message })); }
  };

  return (
    <div className={`admin-page${loading ? " is-loading" : ""}`}>
      <div className="admin-head">
        <h1>{ta("payments")}</h1>
        {finance && <AsyncButton className="btn sm" onClick={async () => { const r = await api<{ delivered: number }>("/api/admin/webhooks/redeliver", { body: {} }); toast(ta("doneN", { n: r.delivered })); reload(); }}>{ta("redeliver")}</AsyncButton>}
      </div>
      {sandbox && <div className="sandbox-banner">{ta("sandbox")}</div>}
      {!finance && <Notice>{ta("financeOnly")}</Notice>}
      {finance && (manualRefunds || manualPayouts) && (
        <Notice>
          <div className="stack" style={{ gap: 4 }}>
            <span>{ta("manualMoney", { provider: d!.provider!.name })}</span>
            {manualRefunds && <span>• {ta("manualHowRefund")}</span>}
            {manualPayouts && <span>• {ta("manualHowPayout")}</span>}
          </div>
        </Notice>
      )}
      <section className="kpi-grid">
        <Kpi label={ta("captured")} value={moneyCompact(sum(d?.payments, "amount_captured_cents"))} />
        <Kpi label={ta("refunded")} value={moneyCompact(sum(d?.refunds, "amount_cents", (r) => r.status === "succeeded"))} />
        <Kpi label={ta("openDisputes")} value={num((d?.disputes ?? []).filter((x) => x.status === "open").length)} />
        <Kpi label={ta("pendingPayouts")} value={moneyCompact(sum(d?.payouts, "amount_cents", (p) => ["pending", "on_hold"].includes(p.status)))} />
      </section>
      <div className="seg" role="tablist" style={{ marginBottom: "var(--s4)" }}>
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} aria-pressed={tab === t} onClick={() => setParams({ tab: t }, { replace: true })}>
            {ta(t)} <span className="seg-count">{(t === "webhooks" ? d?.events : d?.[t])?.length ?? 0}</span>
          </button>
        ))}
      </div>
      <section className="panel">
        {tab === "payments" && (
          <DataTable id="fin-payments" rows={d?.payments ?? []} rowKey={(r) => r.id} exportName="payments" initialSort={{ key: "created_at", dir: -1 }} columns={[
            { key: "created_at", label: ta("date"), value: (r) => r.created_at, render: (r) => when(r.created_at), nowrap: true },
            { key: "purpose", label: ta("purpose"), value: (r) => status(r.purpose) },
            { key: "payer_name", label: ta("payer") },
            { key: "amount_cents", label: ta("amount"), align: "end", value: (r) => r.amount_cents, render: (r) => money(r.amount_cents, r.currency) },
            { key: "amount_captured_cents", label: ta("captured"), align: "end", value: (r) => r.amount_captured_cents, render: (r) => money(r.amount_captured_cents, r.currency) },
            { key: "amount_refunded_cents", label: ta("refunded"), align: "end", value: (r) => r.amount_refunded_cents, render: (r) => money(r.amount_refunded_cents, r.currency) },
            { key: "status", label: ta("status"), value: (r) => status(r.status), render: (r) => <Pill value={r.status} /> },
            { key: "provider", label: ta("provider"), hidden: true },
            { key: "provider_ref", label: "Ref", hidden: true },
            { key: "failure_reason", label: ta("lastError"), hidden: true },
            ...(finance && sandboxTools ? [{ key: "tools", label: ta("action"), value: () => "", render: (r: any) => (r.status === "succeeded" ? <button className="btn sm ghost" onClick={() => act(() => api(`/api/admin/payments/${r.id}/simulate-dispute`, { body: {} }))}>{ta("simulateDispute")}</button> : null) }] : []),
          ]} />
        )}
        {tab === "refunds" && (
          <DataTable id="fin-refunds" rows={d?.refunds ?? []} rowKey={(r) => r.id} exportName="refunds" empty={manualRefunds ? `${ta("noRefunds")} ${ta("manualHowRefund")}` : ta("noRefunds")} columns={[
            { key: "created_at", label: ta("date"), value: (r) => r.created_at, render: (r) => when(r.created_at), nowrap: true },
            { key: "order_id", label: "#", render: (r) => <code className="ltr">#{shortId(r.order_id)}</code> },
            { key: "amount_cents", label: ta("amount"), align: "end", value: (r) => r.amount_cents, render: (r) => money(r.amount_cents) },
            { key: "reason", label: ta("reason") },
            { key: "status", label: ta("status"), value: (r) => status(r.status), render: (r) => <Pill value={r.status} /> },
            { key: "provider_ref", label: ta("reference"), hidden: !manualRefunds },
            ...(finance && manualRefunds ? [{ key: "tools", label: ta("action"), value: () => "", render: (r: any) => (r.status === "pending" ? (
              <button className="btn sm" onClick={() => withReference(ta("confirmRefund"), ta("refundRefPrompt"), ta("confirmRefund"), (reference) => api(`/api/admin/refunds/${r.id}/confirm`, { body: { reference } }))}>
                {ta("confirmRefund")}
              </button>
            ) : null) }] : []),
          ]} />
        )}
        {tab === "disputes" && (
          <DataTable id="fin-disputes" rows={d?.disputes ?? []} rowKey={(r) => r.id} exportName="disputes" columns={[
            { key: "created_at", label: ta("date"), value: (r) => r.created_at, render: (r) => when(r.created_at), nowrap: true },
            { key: "reason", label: ta("reason") },
            { key: "amount_cents", label: ta("amount"), align: "end", value: (r) => r.amount_cents, render: (r) => money(r.amount_cents) },
            { key: "status", label: ta("status"), value: (r) => status(r.status), render: (r) => <Pill value={r.status} /> },
            ...(finance && sandboxTools ? [{ key: "tools", label: ta("action"), value: () => "", render: (r: any) => (r.status === "open" ? (
              <div className="row nowrap">
                <button className="btn sm" onClick={() => act(() => api(`/api/admin/disputes/${r.id}/simulate-close`, { body: { outcome: "won" } }))}>{ta("win")}</button>
                <button className="btn sm" onClick={() => act(() => api(`/api/admin/disputes/${r.id}/simulate-close`, { body: { outcome: "lost" } }))}>{ta("lose")}</button>
              </div>
            ) : null) }] : []),
          ]} />
        )}
        {tab === "payouts" && (
          <DataTable id="fin-payouts" rows={d?.payouts ?? []} rowKey={(r) => r.id} exportName="payouts" empty={ta("noPayouts")} columns={[
            { key: "created_at", label: ta("date"), value: (r) => r.created_at, render: (r) => when(r.created_at), nowrap: true },
            { key: "seller_name", label: ta("seller") },
            { key: "amount_cents", label: ta("amount"), align: "end", value: (r) => r.amount_cents, render: (r) => money(r.amount_cents, r.currency) },
            { key: "available_at", label: ta("availableAt"), value: (r) => r.available_at, render: (r) => when(r.available_at) },
            { key: "status", label: ta("status"), value: (r) => status(r.status), render: (r) => <Pill value={r.status} /> },
            { key: "provider_ref", label: ta("reference"), hidden: !manualPayouts },
            ...(finance && manualPayouts ? [{ key: "tools", label: ta("action"), value: () => "", render: (r: any) => (r.status === "pending" ? (
              <div className="row nowrap">
                <button className="btn sm ghost" onClick={() => showBank(r.id)}>{ta("bankDetails")}</button>
                {new Date(r.available_at) <= new Date() && (
                  <button className="btn sm" onClick={() => withReference(ta("markPaid"), ta("transferRefPrompt"), ta("markPaid"), (reference) => api(`/api/admin/payouts/${r.id}/mark-paid`, { body: { reference } }))}>
                    {ta("markPaid")}
                  </button>
                )}
              </div>
            ) : null) }] : []),
          ]} />
        )}
        {tab === "webhooks" && (
          <DataTable id="fin-events" rows={d?.events ?? []} rowKey={(r) => String(r.id)} exportName="payment-events" columns={[
            { key: "received_at", label: ta("date"), value: (r) => r.received_at, render: (r) => when(r.received_at), nowrap: true },
            { key: "type", label: ta("type"), render: (r) => <code className="ltr">{r.type}</code>, value: (r) => r.type },
            { key: "processed_at", label: ta("status"), value: (r) => (r.processed_at ? "done" : "queued"), render: (r) => <Pill value={r.error ? "failed" : r.processed_at ? "done" : "queued"} /> },
            { key: "error", label: ta("lastError") },
            { key: "event_id", label: "ID", hidden: true },
          ]} />
        )}
      </section>
      {reasonDialog}
      <Drawer open={!!bank} title={ta("bankDetails")} onClose={() => setBank(null)}>
        {bank && (
          <div className="stack">
            {bank.holdUntil && <Notice kind="warn">{ta("ibanHold", { when: when(bank.holdUntil) })}</Notice>}
            <Facts items={[
              [ta("holderName"), <span dir="auto">{bank.holderName}</span>],
              ["IBAN", <code className="ltr" style={{ userSelect: "all" }}>{bank.iban}</code>],
              [ta("amount"), money(bank.amountCents, bank.currency)],
              [ta("ibanChanged"), when(bank.ibanChangedAt)],
            ]} />
            <p className="small muted">{ta("bankHint")}</p>
          </div>
        )}
      </Drawer>
    </div>
  );
}
