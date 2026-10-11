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

export type Kpis = { gmv_cents: number; fees_cents: number; orders: number; buyers: number; refunds_cents: number; new_users: number; new_listings: number; offers: number; offers_accepted: number };
export type Analytics = {
  range: { from: string; to: string; interval: "day" | "week" | "month" };
  currency: string;
  current: Kpis;
  previous: Kpis;
  series: { bucket: string; gmv_cents: number; orders: number; fees_cents: number; new_users: number; new_listings: number; offers: number }[];
  topBrands: { brand: string; orders: number; units: number; gmv_cents: number }[];
  topProducts: { product: string; orders: number; units: number; gmv_cents: number }[];
  topSellers: { id: string; display_name: string; seller_status: string; orders: number; gmv_cents: number; rating: number | null }[];
  byCity: { city: string; orders: number; gmv_cents: number }[];
  ordersByStatus: { status: string; n: number }[];
  fulfillment: { fulfillment: string; n: number }[];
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
  ["gmv_cents", "gmv", true],
  ["orders", "ordersCount", false],
  ["fees_cents", "revenue", true],
  ["new_users", "newUsers", false],
  ["new_listings", "newListings", false],
  ["offers", "offersPlaced", false],
] as const;

export function Dashboard() {
  const { ta, money, moneyCompact, num, status } = useA();
  const { t } = useI18n();
  const [range, setRange] = useRange("90d");
  const [metric, setMetric] = useState<(typeof METRICS)[number][0]>("gmv_cents");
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
  const aov = (k?: Kpis) => (k && k.orders ? Math.round(Number(k.gmv_cents) / k.orders) : 0);
  const rate = (k?: Kpis) => (k && k.offers ? Math.round((k.offers_accepted / k.offers) * 100) : 0);
  const isMoney = METRICS.find((m) => m[0] === metric)![2];
  const fmt = (v: number) => (isMoney ? moneyCompact(v) : num(v));
  const att = d?.attention ?? {};
  const queue: [AKey, number, string, "bad" | "warn"][] = [
    ["openReports", att.open_reports, "/admin/moderation", "bad"],
    ["pendingVerifications", att.pending_verifications, "/admin/moderation?tab=verify", "warn"],
    ["openDisputes", att.open_disputes, "/admin/finance?tab=disputes", "bad"],
    ["lateShipments", att.late_shipments, "/admin/orders?status=paid", "warn"],
    ["pendingPayouts", att.pending_payouts, "/admin/finance?tab=payouts", "warn"],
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
        <Kpi hero label={ta("gmv")} value={cur ? moneyCompact(Number(cur.gmv_cents)) : "—"} current={Number(cur?.gmv_cents ?? 0)} previous={prev ? Number(prev.gmv_cents) : undefined} prevLabel={prev ? moneyCompact(Number(prev.gmv_cents)) : undefined} />
        <Kpi label={ta("revenue")} value={cur ? moneyCompact(Number(cur.fees_cents)) : "—"} current={Number(cur?.fees_cents ?? 0)} previous={prev ? Number(prev.fees_cents) : undefined} prevLabel={prev ? moneyCompact(Number(prev.fees_cents)) : undefined} />
        <Kpi label={ta("ordersCount")} value={cur ? num(cur.orders) : "—"} current={cur?.orders} previous={prev?.orders} prevLabel={prev ? num(prev.orders) : undefined} />
        <Kpi label={ta("buyers")} value={cur ? num(cur.buyers) : "—"} current={cur?.buyers} previous={prev?.buyers} prevLabel={prev ? num(prev.buyers) : undefined} />
        <Kpi label={ta("aov")} value={cur ? money(aov(cur)) : "—"} current={aov(cur)} previous={prev ? aov(prev) : undefined} prevLabel={prev ? money(aov(prev)) : undefined} />
        <Kpi label={ta("newUsers")} value={cur ? num(cur.new_users) : "—"} current={cur?.new_users} previous={prev?.new_users} prevLabel={prev ? num(prev.new_users) : undefined} />
        <Kpi label={ta("newListings")} value={cur ? num(cur.new_listings) : "—"} current={cur?.new_listings} previous={prev?.new_listings} prevLabel={prev ? num(prev.new_listings) : undefined} />
        <Kpi label={ta("acceptRate")} value={cur ? `${rate(cur)}%` : "—"} current={rate(cur)} previous={prev ? rate(prev) : undefined} prevLabel={prev ? `${rate(prev)}%` : undefined} />
        <Kpi label={ta("refunds")} value={cur ? money(Number(cur.refunds_cents)) : "—"} current={Number(cur?.refunds_cents ?? 0)} previous={prev ? Number(prev.refunds_cents) : undefined} prevLabel={prev ? money(Number(prev.refunds_cents)) : undefined} upIsGood={false} />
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
          <div className="panel-head"><h2 id="obs">{ta("ordersByStatus")}</h2></div>
          <BarList items={(d?.ordersByStatus ?? []).map((r) => ({ key: r.status, label: status(r.status), value: r.n }))} format={num} />
        </section>
        <section className="panel" aria-labelledby="tb">
          <div className="panel-head"><h2 id="tb">{ta("topBrands")}</h2></div>
          <BarList items={(d?.topBrands ?? []).map((r) => ({ key: r.brand, label: r.brand, sub: `${num(r.units)} ${ta("units")}`, value: Number(r.gmv_cents) }))} format={(v) => moneyCompact(v)} />
        </section>
        <section className="panel" aria-labelledby="tp">
          <div className="panel-head"><h2 id="tp">{ta("topProducts")}</h2></div>
          <BarList items={(d?.topProducts ?? []).map((r) => ({ key: r.product, label: r.product, value: Number(r.gmv_cents) }))} format={(v) => moneyCompact(v)} />
        </section>
        <section className="panel" aria-labelledby="bc">
          <div className="panel-head"><h2 id="bc">{ta("byCity")}</h2></div>
          <BarList items={(d?.byCity ?? []).map((r) => ({ key: r.city, label: r.city, sub: `${num(r.orders)} ${ta("ordersCount")}`, value: Number(r.gmv_cents) }))} format={(v) => moneyCompact(v)} />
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
            { key: "orders", label: ta("ordersCount"), align: "end", value: (r) => r.orders },
            { key: "gmv_cents", label: ta("gmv"), align: "end", value: (r) => Number(r.gmv_cents), render: (r) => money(Number(r.gmv_cents)) },
            { key: "rating", label: ta("rating"), align: "end", value: (r) => r.rating ?? null, render: (r) => (r.rating ? `★ ${r.rating}` : "—") },
          ]}
          exportName="top-sellers"
          initialSort={{ key: "gmv_cents", dir: -1 }}
        />
      </section>
    </div>
  );
}
