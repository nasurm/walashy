import { useSearchParams } from "react-router";
import { ErrorState } from "../../ui/kit";
import { BarList, LineChart } from "./charts";
import { useAnalytics, useBucketLabel } from "./Dashboard";
import { DataTable, RangePicker, useA, useRange, type Col } from "./ui";
import type { AKey } from "./strings";

const REPORTS = ["deals", "brands", "products", "sellers", "cities", "inventory", "growth"] as const;
type Report = (typeof REPORTS)[number];

/** Pick a report, a range and a grouping; see it as a chart and a table; export the table. */
export function ReportsPage() {
  const { ta, money, moneyCompact, num } = useA();
  const [params, setParams] = useSearchParams();
  const report = (REPORTS.includes(params.get("report") as Report) ? params.get("report") : "deals") as Report;
  const interval = params.get("interval") ?? "";
  const [range, setRange] = useRange("90d");
  const { data: d, error, loading, reload } = useAnalytics(range.query, interval || undefined);
  const bucketLabel = useBucketLabel();
  const setParam = (k: string, v: string | null) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); setParams(n, { replace: true }); };
  if (error) return <ErrorState error={error} onRetry={reload} />;

  const totalValue = (rows: { value_cents: number }[]) => rows.reduce((a, r) => a + Number(r.value_cents), 0);
  const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "—");
  const moneyCol = <T,>(key: string, label: string, get: (r: T) => number): Col<T & Record<string, any>> => ({ key, label, align: "end", value: (r) => get(r), render: (r) => money(get(r)) });

  let chart: React.ReactNode = null;
  let table: React.ReactNode = null;
  if (d) {
    if (report === "deals" || report === "growth") {
      const rows = d.series.map((s) => ({ ...s, period: bucketLabel(s.bucket, d.range.interval), avg: s.completed ? Math.round(Number(s.value_cents) / s.completed) : 0 }));
      chart = report === "deals"
        ? <LineChart title={ta("dealValue")} points={rows.map((r) => ({ label: r.period, value: Number(r.value_cents) }))} format={(v) => money(v)} axisFormat={(v) => moneyCompact(v)} />
        : <LineChart title={ta("newUsers")} points={rows.map((r) => ({ label: r.period, value: r.new_users }))} format={num} />;
      table = (
        <DataTable
          id={`report-${report}`}
          rows={rows}
          rowKey={(r) => r.bucket}
          exportName={`walashy-${report}`}
          columns={report === "deals"
            ? [
                { key: "period", label: ta("period"), value: (r) => r.period },
                { key: "deals", label: ta("dealsStarted"), align: "end", value: (r) => r.deals },
                { key: "completed", label: ta("completedDeals"), align: "end", value: (r) => r.completed },
                moneyCol("value_cents", ta("dealValueShort"), (r: typeof rows[number]) => Number(r.value_cents)),
                moneyCol("avg", ta("avgDeal"), (r: typeof rows[number]) => r.avg),
              ]
            : [
                { key: "period", label: ta("period"), value: (r) => r.period },
                { key: "new_users", label: ta("newUsers"), align: "end", value: (r) => r.new_users },
                { key: "new_listings", label: ta("newListings"), align: "end", value: (r) => r.new_listings },
                { key: "reveals", label: ta("reveals"), align: "end", value: (r) => r.reveals },
              ]}
        />
      );
    } else if (report === "brands" || report === "products" || report === "cities") {
      const rows = (report === "brands" ? d.topBrands.map((r) => ({ ...r, name: r.brand })) : report === "products" ? d.topProducts.map((r) => ({ ...r, name: r.product })) : d.byCity.map((r) => ({ ...r, name: r.city, units: undefined as number | undefined })));
      const whole = totalValue(rows);
      chart = <BarList items={rows.map((r) => ({ key: r.name, label: r.name, value: Number(r.value_cents) }))} format={(v) => moneyCompact(v)} />;
      table = (
        <DataTable
          id={`report-${report}`}
          rows={rows}
          rowKey={(r) => r.name}
          exportName={`walashy-${report}`}
          initialSort={{ key: "value_cents", dir: -1 }}
          columns={[
            { key: "name", label: report === "cities" ? ta("city") : report === "brands" ? ta("brand") : ta("product"), value: (r) => r.name },
            { key: "deals", label: ta("completedDeals"), align: "end", value: (r) => r.deals },
            ...(report === "cities" ? [] : [{ key: "units", label: ta("units"), align: "end" as const, value: (r: typeof rows[number]) => r.units ?? null }]),
            moneyCol("value_cents", ta("dealValueShort"), (r: typeof rows[number]) => Number(r.value_cents)),
            { key: "share", label: ta("share"), align: "end", value: (r) => (whole ? Number(r.value_cents) / whole : 0), render: (r) => pct(Number(r.value_cents), whole) },
          ]}
        />
      );
    } else if (report === "sellers") {
      const whole = totalValue(d.topSellers);
      chart = <BarList items={d.topSellers.map((r) => ({ key: r.id, label: r.display_name, value: Number(r.value_cents) }))} format={(v) => moneyCompact(v)} />;
      table = (
        <DataTable
          id="report-sellers"
          rows={d.topSellers}
          rowKey={(r) => r.id}
          exportName="walashy-sellers"
          initialSort={{ key: "value_cents", dir: -1 }}
          columns={[
            { key: "display_name", label: ta("seller"), value: (r) => r.display_name },
            { key: "deals", label: ta("completedDeals"), align: "end", value: (r) => r.deals },
            moneyCol("value_cents", ta("dealValueShort"), (r: (typeof d.topSellers)[number]) => Number(r.value_cents)),
            { key: "share", label: ta("share"), align: "end", value: (r) => (whole ? Number(r.value_cents) / whole : 0), render: (r) => pct(Number(r.value_cents), whole) },
            { key: "rating", label: ta("rating"), align: "end", value: (r) => r.rating ?? null, render: (r) => (r.rating ? `★ ${r.rating}` : "—") },
          ]}
        />
      );
    } else {
      chart = <BarList items={d.inventory.map((r) => ({ key: r.brand, label: r.brand, value: r.listings }))} format={num} />;
      table = (
        <DataTable
          id="report-inventory"
          rows={d.inventory}
          rowKey={(r) => r.brand}
          exportName="walashy-inventory"
          initialSort={{ key: "listings", dir: -1 }}
          columns={[
            { key: "brand", label: ta("brand"), value: (r) => r.brand },
            { key: "listings", label: ta("activeListings"), align: "end", value: (r) => r.listings },
            { key: "units", label: ta("units"), align: "end", value: (r) => r.units },
            moneyCol("min_price_cents", ta("minPrice"), (r: (typeof d.inventory)[number]) => r.min_price_cents),
            moneyCol("avg_price_cents", ta("avgPrice"), (r: (typeof d.inventory)[number]) => r.avg_price_cents),
          ]}
        />
      );
    }
  }

  return (
    <div className={`admin-page${loading ? " is-loading" : ""}`}>
      <div className="admin-head">
        <h1>{ta("reports")}</h1>
        <RangePicker range={range} onChange={setRange} />
      </div>
      <p className="muted small">{ta("valueNote")}</p>
      <div className="report-layout">
        <nav className="report-list" aria-label={ta("chooseReport")}>
          {REPORTS.map((r) => (
            <button key={r} type="button" aria-current={report === r ? "page" : undefined} onClick={() => setParam("report", r)}>{ta(("report." + r) as AKey)}</button>
          ))}
        </nav>
        <div className="stack-lg" style={{ minWidth: 0 }}>
          <section className="panel">
            <div className="panel-head">
              <h2>{ta(("report." + report) as AKey)}</h2>
              {(report === "deals" || report === "growth") && (
                <div className="seg" role="group" aria-label={ta("interval")}>
                  {(["", "day", "week", "month"] as const).map((i) => (
                    <button key={i || "auto"} type="button" aria-pressed={interval === i} onClick={() => setParam("interval", i || null)}>{ta(("interval." + (i || "auto")) as AKey)}</button>
                  ))}
                </div>
              )}
              {report === "inventory" && <span className="pill">{ta("snapshotNow")}</span>}
            </div>
            {chart}
          </section>
          <section className="panel">{table}</section>
        </div>
      </div>
    </div>
  );
}
