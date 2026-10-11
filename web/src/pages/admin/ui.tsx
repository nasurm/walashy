import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { RIYAL, useI18n } from "../../lib/i18n";
import { IconBack, IconDown, IconNext, IconX } from "../../ui/icons";
import { A, BAD, GOOD, STATUS, WARN, type AKey } from "./strings";

// ---------------------------------------------------------------------------
// Strings and formatting
// ---------------------------------------------------------------------------
export function useA() {
  const { locale, money, date } = useI18n();
  const i = locale === "ar" ? 1 : 0;
  const ta = useCallback(
    (k: AKey, vars?: Record<string, string | number>) => A[k][i].replace(/\{(\w+)\}/g, (_, v) => String(vars?.[v] ?? "")),
    [i],
  );
  const status = (s: string | null | undefined) => (s ? (STATUS[s]?.[i] ?? s.replace(/_/g, " ")) : "—");
  const tag = locale === "ar" ? "ar-SA-u-nu-latn" : "en";
  const num = (n: number | null | undefined) => (n == null ? "—" : new Intl.NumberFormat(tag).format(n));
  const compact = (n: number) => new Intl.NumberFormat(tag, { notation: "compact", maximumFractionDigits: 1 }).format(n);
  /** Large amounts in KPI tiles: "\u20c1 12.4K" / "\u20c1 1.2 مليون". */
  const moneyCompact = (cents: number, currency = "SAR") =>
    Math.abs(cents) < 1_000_000 ? money(cents, currency) : currency === "SAR" ? `\u2066${RIYAL}\u00a0${compact(cents / 100)}\u2069` : money(cents, currency);
  const when = (iso: string | null | undefined) => (iso ? date(iso, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
  const day = (iso: string | null | undefined) => (iso ? date(iso, { day: "numeric", month: "short", year: "numeric" }) : "—");
  return { ta, status, money, moneyCompact, num, compact, when, day, locale };
}

export function Pill({ value }: { value: string | null | undefined }) {
  const { status } = useA();
  if (!value) return <span className="muted">—</span>;
  const tone = GOOD.has(value) ? "good" : BAD.has(value) ? "bad" : WARN.has(value) ? "warn" : "";
  return <span className={`pill ${tone}`}>{status(value)}</span>;
}

// ---------------------------------------------------------------------------
// Date range: presets first, custom behind them; kept in the URL so views can be shared
// ---------------------------------------------------------------------------
export type Range = { from: Date; to: Date; preset: string; query: string };
const PRESETS: Record<string, number> = { "7d": 7, "30d": 30, "90d": 90, "12m": 365 };

export function useRange(defaultPreset = "30d"): [Range, (p: Record<string, string | null>) => void] {
  const [params, setParams] = useSearchParams();
  const preset = params.get("range") ?? defaultPreset;
  const range = useMemo(() => {
    const now = new Date();
    if (preset === "custom" && params.get("from") && params.get("to")) {
      const from = new Date(params.get("from")!);
      const to = new Date(new Date(params.get("to")!).getTime() + 86_400_000);
      return { from, to, preset };
    }
    const days = PRESETS[preset] ?? 30;
    const to = new Date(Math.ceil(now.getTime() / 60_000) * 60_000);
    return { from: new Date(to.getTime() - days * 86_400_000), to, preset: PRESETS[preset] ? preset : "30d" };
  }, [preset, params]);
  const query = `from=${range.from.toISOString()}&to=${range.to.toISOString()}`;
  const set = (p: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(p)) {
      if (v == null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };
  return [{ ...range, query }, set];
}

export function RangePicker({ range, onChange }: { range: Range; onChange: (p: Record<string, string | null>) => void }) {
  const { ta } = useA();
  const [from, setFrom] = useState(range.from.toISOString().slice(0, 10));
  const [to, setTo] = useState(new Date(range.to.getTime() - 1).toISOString().slice(0, 10));
  return (
    <div className="range-picker" role="group" aria-label={ta("range")}>
      <select className="input sm range-select" aria-label={ta("range")} value={range.preset} onChange={(e) => onChange({ range: e.target.value, ...(e.target.value === "custom" ? { from, to } : { from: null, to: null }) })}>
        {(["7d", "30d", "90d", "12m", "custom"] as const).map((p) => <option key={p} value={p}>{ta(("range." + p) as AKey)}</option>)}
      </select>
      <div className="seg range-seg">
        {(["7d", "30d", "90d", "12m", "custom"] as const).map((p) => (
          <button key={p} type="button" aria-pressed={range.preset === p} onClick={() => onChange({ range: p, ...(p === "custom" ? { from, to } : { from: null, to: null }) })}>
            {ta(("range." + p) as AKey)}
          </button>
        ))}
      </div>
      {range.preset === "custom" && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); onChange({ range: "custom", from, to }); }}>
          <label className="sr-only" htmlFor="rf">{ta("from")}</label>
          <input id="rf" type="date" className="input sm" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          <span className="muted">–</span>
          <label className="sr-only" htmlFor="rt">{ta("to")}</label>
          <input id="rt" type="date" className="input sm" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          <button className="btn sm">{ta("apply")}</button>
        </form>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// KPI tile: value, then change against the previous period (colour = direction × whether up is good)
// ---------------------------------------------------------------------------
export function Kpi({ label, value, current, previous, prevLabel, upIsGood = true, hero, hint }: { label: string; value: ReactNode; current?: number; previous?: number; prevLabel?: string; upIsGood?: boolean; hero?: boolean; hint?: string }) {
  const { ta } = useA();
  let delta: ReactNode = null;
  if (current != null && previous != null) {
    if (previous === 0 && current === 0) delta = <span className="delta">{ta("noChange")}</span>;
    // Nothing to compare against: say so in neutral grey instead of a green arrow with no number.
    else if (previous === 0) delta = <span className="delta">{ta("noPrev")}</span>;
    else {
      const pct = Math.round(((current - previous) / Math.abs(previous)) * 100);
      const up = pct > 0;
      const tone = pct === 0 ? "" : up === upIsGood ? "good" : "bad";
      delta = (
        <span className={`delta ${tone}`}>
          <span aria-hidden>{pct === 0 ? "•" : up ? "▲" : "▼"}</span> <span className="ltr">{pct > 0 ? "+" : ""}{pct}%</span> {ta("vsPrev")}
        </span>
      );
    }
  }
  return (
    <div className={`kpi-tile${hero ? " hero" : ""}`}>
      <span className="label">{label}</span>
      <b>{value}</b>
      {delta}
      {prevLabel != null && previous != null && previous !== 0 && <span className="delta prev">{ta("prevValue", { v: prevLabel })}</span>}
      {hint && <span className="delta">{hint}</span>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Drawer: a side panel for row details, on <dialog> for focus trapping and Esc
// ---------------------------------------------------------------------------
export function Drawer({ open, title, onClose, children, wide }: { open: boolean; title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { ta } = useA();
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={`drawer${wide ? " wide" : ""}`} aria-labelledby={titleId} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="drawer-head">
        <h2 id={titleId} dir="auto">{title}</h2>
        <button className="icon-btn" onClick={onClose} aria-label={ta("close")}><IconX /></button>
      </div>
      <div className="drawer-body">{open && children}</div>
    </dialog>
  );
}

// ---------------------------------------------------------------------------
// Reason dialog: every staff action records why (replaces window.prompt)
// ---------------------------------------------------------------------------
/** `prompt` replaces "Reason" when the dialog asks for something else, like a transfer reference. */
type Ask = { title: string; confirm: string; danger?: boolean; prompt?: string };
export function useReason(): [ReactNode, (a: Ask) => Promise<string | null>] {
  const { ta } = useA();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [text, setText] = useState("");
  const resolver = useRef<(v: string | null) => void>(undefined);
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    if (ask && !ref.current?.open) ref.current?.showModal();
  }, [ask]);
  const finish = (v: string | null) => {
    resolver.current?.(v);
    setAsk(null);
    setText("");
    ref.current?.close();
  };
  const element = (
    <dialog ref={ref} className="reason-dialog" aria-labelledby={`${id}-t`} onClose={() => ask && finish(null)}>
      {ask && (
        <form onSubmit={(e) => { e.preventDefault(); if (text.trim().length >= 3) finish(text.trim()); }}>
          <h2 id={`${id}-t`}>{ask.title}</h2>
          <label htmlFor={`${id}-r`} className="label">{ask.prompt ?? ta("reasonPrompt")}</label>
          <textarea id={`${id}-r`} className="input" value={text} onChange={(e) => setText(e.target.value)} autoFocus dir="auto" maxLength={300} aria-describedby={`${id}-h`} />
          <p id={`${id}-h`} className="tiny muted">{ta("reasonMin")}</p>
          <div className="row" style={{ justifyContent: "flex-end", marginTop: "var(--s4)" }}>
            <button type="button" className="btn ghost" onClick={() => finish(null)}>{ta("cancel")}</button>
            <button type="submit" className={`btn ${ask.danger ? "danger-solid" : "primary"}`} disabled={text.trim().length < 3}>{ask.confirm}</button>
          </div>
        </form>
      )}
    </dialog>
  );
  const open = (a: Ask) => new Promise<string | null>((res) => { resolver.current = res; setAsk(a); });
  return [element, open];
}

// ---------------------------------------------------------------------------
// CSV export (UTF-8 with BOM so Excel opens Arabic correctly)
// ---------------------------------------------------------------------------
export function downloadCsv(name: string, header: string[], rows: (string | number | null | undefined)[][]) {
  const esc = (v: string | number | null | undefined) => {
    const s = v == null ? "" : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = "﻿" + [header, ...rows].map((r) => r.map(esc).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// DataTable: search, sort, pagination, column choice, CSV export, multi-select with bulk actions
// ---------------------------------------------------------------------------
export type Col<T> = {
  key: string;
  label: string;
  render?: (r: T) => ReactNode;
  /** Plain value for sorting, searching and CSV. Defaults to r[key]. */
  value?: (r: T) => string | number | null | undefined;
  align?: "end";
  hidden?: boolean;
  nowrap?: boolean;
};

const read = (k: string, fallback: unknown) => {
  try {
    const v = localStorage.getItem(k);
    return v ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
};
const write = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* private mode: preferences just aren't remembered */
  }
};

export function DataTable<T extends Record<string, any>>({
  id, rows, columns, rowKey, onRow, filters, bulk, exportName, loading, empty, emptyBody, initialSort, total, persist = true,
}: {
  id: string;
  rows: T[];
  columns: Col<T>[];
  rowKey: (r: T) => string;
  onRow?: (r: T) => void;
  filters?: ReactNode;
  bulk?: (selected: T[], clear: () => void) => ReactNode;
  exportName?: string;
  loading?: boolean;
  empty?: string;
  emptyBody?: string;
  initialSort?: { key: string; dir: 1 | -1 };
  /** Rows the server holds in total; when larger than `rows`, the table says so instead of stopping silently. */
  total?: number;
  /** Keep search, sort and page in the URL (bookmarkable, survives reload and Back). Off for tables inside drawers. */
  persist?: boolean;
}) {
  const { ta, num } = useA();
  const [params, setParams] = useSearchParams();
  const key = (k: string) => `${id}.${k}`;
  const fromUrl = (k: string) => (persist ? params.get(key(k)) : null);
  const [q, setQ] = useState(() => fromUrl("q") ?? "");
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(() => {
    const v = fromUrl("sort");
    if (!v) return initialSort ?? null;
    const [k, d] = v.split(":");
    return { key: k, dir: d === "asc" ? 1 : -1 };
  });
  const [page, setPage] = useState(() => Math.max(0, Number(fromUrl("page") ?? 1) - 1));
  useEffect(() => {
    if (!persist) return;
    const t = setTimeout(() => {
      setParams((cur) => {
        const n = new URLSearchParams(cur);
        const put = (k: string, v: string | null) => (v ? n.set(key(k), v) : n.delete(key(k)));
        put("q", q.trim() || null);
        put("sort", sort && (sort.key !== initialSort?.key || sort.dir !== initialSort?.dir) ? `${sort.key}:${sort.dir === 1 ? "asc" : "desc"}` : null);
        put("page", page > 0 ? String(page + 1) : null);
        return n;
      }, { replace: true, state: window.history.state?.usr });
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, sort, page, persist]);
  const [size, setSize] = useState<number>(() => read("admin-size:" + id, 25));
  const [hidden, setHidden] = useState<string[]>(() => read("admin-cols:" + id, columns.filter((c) => c.hidden).map((c) => c.key)));
  const [sel, setSel] = useState<Set<string>>(new Set());
  const valueOf = (c: Col<T>, r: T) => (c.value ? c.value(r) : r[c.key]);
  const visible = columns.filter((c) => !hidden.includes(c.key));

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let out = needle ? rows.filter((r) => columns.some((c) => String(valueOf(c, r) ?? "").toLowerCase().includes(needle))) : rows;
    if (sort) {
      const c = columns.find((x) => x.key === sort.key);
      if (c) {
        out = [...out].sort((a, b) => {
          const va = valueOf(c, a), vb = valueOf(c, b);
          if (va == null) return 1;
          if (vb == null) return -1;
          return (typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb))) * sort.dir;
        });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q, sort, columns]);
  // A new search or page size starts at page 1; a page restored from the URL is kept when data arrives.
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return; }
    setPage(0);
  }, [q, size]);
  useEffect(() => setSel(new Set()), [rows]);

  const pages = Math.max(1, Math.ceil(filtered.length / size));
  if (page > pages - 1 && !loading && rows.length) setPage(pages - 1);
  const pageRows = filtered.slice(page * size, page * size + size);
  const allOnPage = pageRows.length > 0 && pageRows.every((r) => sel.has(rowKey(r)));
  const selectedRows = rows.filter((r) => sel.has(rowKey(r)));
  const toggle = (k: string) => setSel((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  const nothingAtAll = !loading && rows.length === 0;
  if (nothingAtAll) {
    return (
      <div className="dt">
        {filters && <div className="dt-bar">{filters}</div>}
        <div className="dt-emptystate" role="status">
          <b>{empty ?? ta("emptyGeneric")}</b>
          {emptyBody && <span>{emptyBody}</span>}
        </div>
      </div>
    );
  }
  return (
    <div className="dt">
      <div className="dt-bar">
        <input className="input sm dt-search" type="search" placeholder={ta("search")} aria-label={ta("search")} value={q} onChange={(e) => setQ(e.target.value)} dir="auto" />
        {filters}
        <span className="grow" />
        <details className="dt-cols">
          <summary className="btn sm">{ta("columns")}</summary>
          <div className="dt-cols-menu">
            {columns.map((c) => (
              <label key={c.key} className="check-row">
                <input type="checkbox" checked={!hidden.includes(c.key)} onChange={() => { const n = hidden.includes(c.key) ? hidden.filter((k) => k !== c.key) : [...hidden, c.key]; setHidden(n); write("admin-cols:" + id, n); }} />
                {c.label}
              </label>
            ))}
          </div>
        </details>
        {exportName && (
          <button className="btn sm" onClick={() => downloadCsv(exportName, visible.map((c) => c.label), filtered.map((r) => visible.map((c) => { const v = valueOf(c, r); return typeof v === "object" && v ? JSON.stringify(v) : v; })))}>
            <IconDown size={16} /> {ta("exportCsv")}
          </button>
        )}
      </div>

      {bulk && sel.size > 0 && (
        <div className="dt-bulk" role="region" aria-live="polite">
          <b>{ta("selected", { n: sel.size })}</b>
          {bulk(selectedRows, () => setSel(new Set()))}
          <button className="link" onClick={() => setSel(new Set())}>{ta("clearSelection")}</button>
        </div>
      )}

      {total != null && total > rows.length && <p className="dt-cap" role="status">{ta("capNotice", { n: num(rows.length), total: num(total) })}</p>}

      <div className={`dt-wrap${loading ? " is-loading" : ""}`}>
        <table className="data">
          <thead>
            <tr>
              {bulk && (
                <th className="dt-check">
                  <input type="checkbox" aria-label={ta("selectAll")} checked={allOnPage} onChange={() => setSel((s) => { const n = new Set(s); for (const r of pageRows) { if (allOnPage) n.delete(rowKey(r)); else n.add(rowKey(r)); } return n; })} />
                </th>
              )}
              {visible.map((c) => {
                const active = sort?.key === c.key;
                return (
                  <th key={c.key} className={c.align === "end" ? "end" : undefined} aria-sort={active ? (sort!.dir === 1 ? "ascending" : "descending") : "none"}>
                    <button className="th-sort" onClick={() => setSort(active ? { key: c.key, dir: sort!.dir === 1 ? -1 : 1 } : { key: c.key, dir: -1 })} aria-label={ta("sortBy", { c: c.label })}>
                      {c.label} <span aria-hidden className="sort-mark">{active ? (sort!.dir === 1 ? "↑" : "↓") : ""}</span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {pageRows.map((r) => {
              const k = rowKey(r);
              return (
                <tr key={k} className={onRow ? "clickable" : undefined} onClick={onRow ? () => onRow(r) : undefined} tabIndex={onRow ? 0 : undefined} onKeyDown={onRow ? (e) => { if (e.key === "Enter") onRow(r); } : undefined} aria-selected={bulk ? sel.has(k) : undefined}>
                  {bulk && (
                    <td className="dt-check" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label={ta("selectRow")} checked={sel.has(k)} onChange={() => toggle(k)} />
                    </td>
                  )}
                  {visible.map((c) => (
                    <td key={c.key} className={[c.align === "end" ? "end num" : "", c.nowrap ? "nowrap" : ""].join(" ").trim() || undefined} dir={c.render ? undefined : "auto"}>
                      {c.render ? c.render(r) : (valueOf(c, r) ?? "—")}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!filtered.length && (
          <div className="dt-empty" role="status">
            {loading ? "…" : (
              <>
                <b>{ta("emptyFiltered")}</b>
                <span>{ta("emptyFilteredBody")}</span>
                {q && <button type="button" className="btn sm" onClick={() => setQ("")}>{ta("clearSearch")}</button>}
              </>
            )}
          </div>
        )}
      </div>

      <div className="dt-foot">
        <span className="muted small">{ta("pageOf", { a: num(filtered.length ? page * size + 1 : 0), b: num(Math.min(filtered.length, page * size + size)), n: num(filtered.length) })}</span>
        <span className="grow" />
        <label className="row small muted">
          {ta("rowsPerPage")}
          <select className="input sm" value={size} onChange={(e) => { const n = Number(e.target.value); setSize(n); write("admin-size:" + id, n); }}>
            {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <button className="icon-btn" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} aria-label={ta("prev")}><IconBack size={18} /></button>
        <button className="icon-btn" onClick={() => setPage((p) => Math.min(pages - 1, p + 1))} disabled={page >= pages - 1} aria-label={ta("next")}><IconNext size={18} /></button>
      </div>
    </div>
  );
}

/** Chip row for status filters above a table. */
export function StatusFilter({ value, options, onChange, counts }: { value: string; options: string[]; onChange: (v: string) => void; counts?: Record<string, number> }) {
  const { ta, status } = useA();
  return (
    <div className="seg" role="group" aria-label={ta("status")}>
      {["", ...options].map((o) => (
        <button key={o || "all"} type="button" aria-pressed={value === o} onClick={() => onChange(o)}>
          {o ? status(o) : ta("all")}
          {counts && <span className="seg-count">{o ? (counts[o] ?? 0) : Object.values(counts).reduce((a, b) => a + b, 0)}</span>}
        </button>
      ))}
    </div>
  );
}

/** Definition list for drawers. */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {items.map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd>{v ?? "—"}</dd></div>
      ))}
    </dl>
  );
}

export const shortId = (id: string) => id.slice(0, 8);
