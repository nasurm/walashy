import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import type { MessageKey } from "../../lib/messages";
import { useAsync } from "../../lib/useAsync";
import { ErrorState, Grade } from "../../ui/kit";
import { BarList, LineChart } from "./charts";
import { DataTable, Kpi, Pill, RangePicker, useA, useRange } from "./ui";
import { AIconRefresh } from "./icons";
import type { AKey } from "./strings";

export type Kpis = { value_cents: number; completed: number; deals: number; cancelled: number; buyers: number; reveals: number; views: number; new_users: number; new_listings: number };
export type Analytics = {
  range: { from: string; to: string; interval: "day" | "week" | "month" };
  currency: string;
  current: Kpis;
  previous: Kpis;
  series: { bucket: string; value_cents: number; completed: number; deals: number; new_users: number; new_listings: number; reveals: number }[];
  topBrands: { brand: string; deals: number; units: number; value_cents: number }[];
  topProducts: { product: string; deals: number; units: number; value_cents: number }[];
  topSellers: { id: string; display_name: string; seller_status: string; deals: number; value_cents: number; rating: number | null }[];
  byCity: { city: string; deals: number; value_cents: number }[];
  dealsByStatus: { status: string; n: number }[];
  channels: { source: string; n: number }[];
  inventory: { brand: string; listings: number; units: number; min_price_cents: number; avg_price_cents: number }[];
  byCondition: { condition: string; n: number }[];
  attention: Record<string, number>;
};

export const useAnalytics = (query: string, interval?: string) =>
  useAsync(() => api<Analytics>(`/api/admin/analytics?${query}${interval ? `&interval=${interval}` : ""}`), [query, interval]);

/** Bucket label for the chart axis and tables. */
export function useBucketLabel() {
  const { date } = useI18n();
  return (iso: string, interval: string) =>
    interval === "month" ? date(iso, { month: "short", year: "numeric" }) : date(iso, { day: "numeric", month: "short" });
}

const METRICS = [
  ["value_cents", "dealValueShort", true],
  ["completed", "completedDeals", false],
  ["deals", "dealsStarted", false],
  ["reveals", "reveals", false],
  ["new_users", "newUsers", false],
  ["new_listings", "newListings", false],
] as const;

export function Dashboard() {
  const { ta, money, moneyCompact, num, status } = useA();
  const { t } = useI18n();
  const [range, setRange] = useRange("90d");
  const [metric, setMetric] = useState<(typeof METRICS)[number][0]>("value_cents");
  const { data, error, loading, reload } = useAnalytics(range.query);
  const bucketLabel = useBucketLabel();
  const { relative } = useI18n();
  // "Updated 2 minutes ago": when the numbers were fetched, plus a quiet refresh every 5 minutes while visible.
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [, tick] = useState(0);
  useEffect(() => { if (data) setFetchedAt(new Date().toISOString()); }, [data]);
  useEffect(() => {
    const id = setInterval(() => { tick((n) => n + 1); if (document.visibilityState === "visible") reload(); }, 300_000);
    const clock = setInterval(() => tick((n) => n + 1), 30_000);
    return () => { clearInterval(id); clearInterval(clock); };
  }, [reload]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const d = data;
  const cur = d?.current;
  const prev = d?.previous;
  const rate = (k?: Kpis) => (k && k.deals ? Math.round((k.completed / k.deals) * 100) : 0);
  /** A count tile with its comparison against the previous period. */
  const countKpi = (label: AKey, k: keyof Kpis, upIsGood = true) => (
    <Kpi label={ta(label)} value={cur ? num(Number(cur[k])) : "—"} current={cur ? Number(cur[k]) : undefined} previous={prev ? Number(prev[k]) : undefined} prevLabel={prev ? num(Number(prev[k])) : undefined} upIsGood={upIsGood} />
  );
  const isMoney = METRICS.find((m) => m[0] === metric)![2];
  const fmt = (v: number) => (isMoney ? moneyCompact(v) : num(v));
  const att = d?.attention ?? {};
  const queue: [AKey, number, string, "bad" | "warn"][] = [
    ["openReports", att.open_reports, "/admin/moderation", "bad"],
    ["pendingVerifications", att.pending_verifications, "/admin/moderation?tab=verify", "warn"],
    ["unconfirmedHandovers", att.unconfirmed_handovers, "/admin/deals?flag=1", "warn"],
    ["failedJobs", att.failed_jobs, "/admin/system", "bad"],
  ];
  const needs = queue.filter(([, n]) => n > 0);

  return (
    <div className={`admin-page${loading ? " is-loading" : ""}`}>
      <div className="admin-head">
        <h1>{ta("dashboard")}</h1>
        <div className="row wrap">
          {fetchedAt && <span className="updated" aria-live="polite">{ta("updatedAgo", { t: relative(fetchedAt) })}</span>}
          <button type="button" className="icon-btn" onClick={reload} aria-label={ta("refresh")} title={ta("refresh")}><AIconRefresh /></button>
          <RangePicker range={range} onChange={setRange} />
        </div>
      </div>

      <section className="attention" aria-labelledby="att">
        <h2 id="att" className="sr-only">{ta("attention")}</h2>
        {d && needs.length === 0 && <p className="muted small">{ta("allClear")}</p>}
        {needs.map(([k, n, to, tone]) => (
          <Link key={k} to={to} className={`att-item ${tone}`}><b className="num">{n}</b><span>{ta(k)}</span></Link>
        ))}
      </section>

      <section className="kpi-grid" aria-label={ta("dashboard")}>
        <Kpi hero label={ta("dealValue")} value={cur ? moneyCompact(Number(cur.value_cents)) : "—"} current={Number(cur?.value_cents ?? 0)} previous={prev ? Number(prev.value_cents) : undefined} prevLabel={prev ? moneyCompact(Number(prev.value_cents)) : undefined} hint={ta("dealValueHint")} />
        {countKpi("completedDeals", "completed")}
        {countKpi("dealsStarted", "deals")}
        <Kpi label={ta("completionRate")} value={cur ? `${rate(cur)}%` : "—"} current={rate(cur)} previous={prev ? rate(prev) : undefined} prevLabel={prev ? `${rate(prev)}%` : undefined} />
        {countKpi("reveals", "reveals")}
        {countKpi("views", "views")}
        {countKpi("buyers", "buyers")}
        {countKpi("newUsers", "new_users")}
        {countKpi("newListings", "new_listings")}
        {countKpi("cancelledDeals", "cancelled", false)}
      </section>

      <section className="panel" aria-labelledby="trend">
        <div className="panel-head">
          <h2 id="trend">{ta("trend")}</h2>
          <div className="seg" role="group" aria-label={ta("trend")}>
            {METRICS.map(([k, label]) => (
              <button key={k} type="button" aria-pressed={metric === k} onClick={() => setMetric(k)}>{ta(label)}</button>
            ))}
          </div>
        </div>
        {d && (
          <LineChart
            title={ta(METRICS.find((m) => m[0] === metric)![1])}
            points={d.series.map((s) => ({ label: bucketLabel(s.bucket, d.range.interval), value: Number(s[metric]) }))}
            format={(v) => (isMoney ? money(v) : num(v))}
            axisFormat={fmt}
          />
        )}
      </section>

      <div className="panel-grid">
        <section className="panel" aria-labelledby="obs">
          <div className="panel-head"><h2 id="obs">{ta("dealsByStatus")}</h2><Link className="link small" to="/admin/deals">{ta("deals")}</Link></div>
          <BarList items={(d?.dealsByStatus ?? []).map((r) => ({ key: r.status, label: status(r.status), value: r.n }))} format={num} />
        </section>
        <section className="panel" aria-labelledby="ch">
          <div className="panel-head"><h2 id="ch">{ta("channels")}</h2></div>
          <BarList items={(d?.channels ?? []).map((r) => ({ key: r.source, label: status(r.source), value: r.n }))} format={num} />
        </section>
        <section className="panel" aria-labelledby="tb">
          <div className="panel-head"><h2 id="tb">{ta("topBrands")}</h2></div>
          <BarList items={(d?.topBrands ?? []).map((r) => ({ key: r.brand, label: r.brand, sub: `${num(r.deals)} ${ta("deals")} · ${num(r.units)} ${ta("units")}`, value: Number(r.value_cents) }))} format={(v) => moneyCompact(v)} />
        </section>
        <section className="panel" aria-labelledby="tp">
          <div className="panel-head"><h2 id="tp">{ta("topProducts")}</h2></div>
          <BarList items={(d?.topProducts ?? []).map((r) => ({ key: r.product, label: r.product, sub: `${num(r.deals)} ${ta("deals")}`, value: Number(r.value_cents) }))} format={(v) => moneyCompact(v)} />
        </section>
        <section className="panel" aria-labelledby="bc">
          <div className="panel-head"><h2 id="bc">{ta("byCity")}</h2></div>
          <BarList items={(d?.byCity ?? []).map((r) => ({ key: r.city, label: r.city, sub: `${num(r.deals)} ${ta("deals")}`, value: Number(r.value_cents) }))} format={(v) => moneyCompact(v)} />
        </section>
        <section className="panel" aria-labelledby="inv">
          <div className="panel-head"><h2 id="inv">{ta("inventory")}</h2><span className="pill">{ta("snapshotNow")}</span></div>
          <BarList items={(d?.inventory ?? []).map((r) => ({ key: r.brand, label: r.brand, sub: `${num(r.units)} ${ta("units")}`, value: r.listings }))} format={num} />
        </section>
        <section className="panel" aria-labelledby="cm">
          <div className="panel-head"><h2 id="cm">{ta("conditionMix")}</h2><span className="pill">{ta("snapshotNow")}</span></div>
          <BarList items={(d?.byCondition ?? []).map((r) => ({ key: r.condition, label: <span className="row" style={{ gap: 6 }}><Grade c={r.condition} />{t(("cond." + r.condition) as MessageKey)}</span>, value: r.n }))} format={num} />
        </section>
      </div>

      <section className="panel" aria-labelledby="ts">
        <div className="panel-head"><h2 id="ts">{ta("topSellers")}</h2><Link className="link small" to={`/admin/reports?report=sellers&${range.query.replace(/&/g, "&")}`}>{ta("reports")}</Link></div>
        <DataTable
          id="dash-sellers"
          rows={d?.topSellers ?? []}
          rowKey={(r) => r.id}
          columns={[
            { key: "display_name", label: ta("seller"), render: (r) => <Link to={`/admin/users?open=${r.id}`} onClick={(e) => e.stopPropagation()}>{r.display_name}</Link>, value: (r) => r.display_name },
            { key: "seller_status", label: ta("status"), render: (r) => <Pill value={r.seller_status} /> },
            { key: "deals", label: ta("completedDeals"), align: "end", value: (r) => r.deals },
            { key: "value_cents", label: ta("dealValueShort"), align: "end", value: (r) => Number(r.value_cents), render: (r) => money(Number(r.value_cents)) },
            { key: "rating", label: ta("rating"), align: "end", value: (r) => r.rating ?? null, render: (r) => (r.rating ? `★ ${r.rating}` : "—") },
          ]}
          exportName="top-sellers"
          initialSort={{ key: "value_cents", dir: -1 }}
        />
      </section>
    </div>
  );
}
