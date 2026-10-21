import { useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { api, ApiError } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import type { MessageKey } from "../../lib/messages";
import { useSession } from "../../lib/session";
import { useAsync } from "../../lib/useAsync";
import { AsyncButton, ErrorState, Grade, MoneyInput, Notice, useToast } from "../../ui/kit";
import { DataTable, Drawer, Facts, Pill, StatusFilter, shortId, useA, useReason, type Col } from "./ui";
import { useAdminCounts } from "./nav";

/**
 * Drawer state lives in the URL (?open=id), so global search and links can open a record directly.
 * Opening adds a history entry, so the browser's Back button closes the panel instead of leaving the page.
 */
function useOpen(): [string | null, (id: string | null) => void] {
  const [params, setParams] = useSearchParams();
  const loc = useLocation();
  const nav = useNavigate();
  const set = (id: string | null) => {
    const n = new URLSearchParams(params);
    if (id) {
      n.set("open", id);
      setParams(n, { state: { drawer: true } });
    } else if ((loc.state as { drawer?: boolean } | null)?.drawer) {
      nav(-1); // we added this entry when opening; going back closes the panel and restores the list's URL
    } else {
      n.delete("open");
      setParams(n, { replace: true });
    }
  };
  return [params.get("open"), set];
}
function useParam(key: string, fallback = ""): [string, (v: string) => void] {
  const [params, setParams] = useSearchParams();
  return [params.get(key) ?? fallback, (v) => { const n = new URLSearchParams(params); if (v) n.set(key, v); else n.delete(key); setParams(n, { replace: true }); }];
}
const countBy = <T,>(rows: T[], f: (r: T) => string) => rows.reduce<Record<string, number>>((a, r) => { const k = f(r); a[k] = (a[k] ?? 0) + 1; return a; }, {});

// ---------------------------------------------------------------------------
// Moderation: report queue and seller verification
// ---------------------------------------------------------------------------
type ReportRow = { id: string; created_at: string; target_type: string; target_id: string; target_label: string | null; reason: string; details: string; reporter_name: string; status: string; resolution?: string };

export function Moderation() {
  const { ta, status, when } = useA();
  const toast = useToast();
  const [tab, setTab] = useParam("tab", "reports");
  const [rstatus, setRstatus] = useParam("rstatus", "open");
  const reports = useAsync(() => api<{ reports: ReportRow[] }>(`/api/admin/reports?status=${rstatus}`), [rstatus]);
  const pending = useAsync(() => api<{ users: any[] }>("/api/admin/users?sellerStatus=pending"), []);
  const [reasonEl, askReason] = useReason();
  const { refresh: refreshCounts } = useAdminCounts();
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      toast(ta("saved"));
      reports.reload();
      pending.reload();
      refreshCounts();
    } catch (e) {
      toast(ta("failed", { m: (e as ApiError).message }));
    }
  };
  const act = async (r: ReportRow, kind: "actioned" | "dismissed") => {
    const title = kind === "dismissed" ? ta("dismiss") : r.target_type === "listing" ? ta("remove") : r.target_type === "message" ? ta("hideMessage") : ta("suspend");
    const resolution = await askReason({ title: `${title}: ${r.target_label ?? ""}`, confirm: title, danger: kind === "actioned" });
    if (!resolution) return;
    await run(async () => {
      if (kind === "actioned" && r.target_type === "listing") await api(`/api/admin/listings/${r.target_id}/moderate`, { body: { action: "remove", note: resolution } });
      if (kind === "actioned" && r.target_type === "message") await api(`/api/admin/messages/${r.target_id}/hide`, { body: {} });
      if (kind === "actioned" && r.target_type === "user") await api(`/api/admin/users/${r.target_id}`, { method: "PATCH", body: { status: "suspended", reason: resolution } });
      await api(`/api/admin/reports/${r.id}/resolve`, { body: { status: kind, resolution } });
    });
  };
  const decide = async (u: any, sellerStatus: "verified" | "rejected") => {
    const reason = await askReason({ title: `${sellerStatus === "verified" ? ta("verify") : ta("reject")}: ${u.display_name}`, confirm: sellerStatus === "verified" ? ta("verify") : ta("reject"), danger: sellerStatus === "rejected" });
    if (reason) await run(() => api(`/api/admin/users/${u.id}`, { method: "PATCH", body: { sellerStatus, reason } }));
  };
  const ageDays = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);

  return (
    <div className="admin-page">
      {reasonEl}
      <div className="admin-head">
        <h1>{ta("moderation")}</h1>
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={tab === "reports"} aria-pressed={tab === "reports"} onClick={() => setTab("reports")}>{ta("reportQueue")} <span className="seg-count">{rstatus === "open" ? (reports.data?.reports.length ?? 0) : ""}</span></button>
          <button role="tab" aria-selected={tab === "verify"} aria-pressed={tab === "verify"} onClick={() => setTab("verify")}>{ta("verifyQueue")} <span className="seg-count">{pending.data?.users.length ?? 0}</span></button>
        </div>
      </div>

      {tab === "reports" ? (
        reports.error ? <ErrorState error={reports.error} onRetry={reports.reload} /> : (
          <section className="panel">
            <DataTable
              id="mod-reports"
              rows={reports.data?.reports ?? []}
              empty={rstatus === "open" ? ta("emptyReports") : ta("emptyGeneric")}
              emptyBody={rstatus === "open" ? ta("emptyReportsBody") : undefined}
              loading={reports.loading}
              rowKey={(r) => r.id}
              exportName="reports"
              filters={<StatusFilter value={rstatus} options={["open", "actioned", "dismissed"]} onChange={(v) => setRstatus(v || "open")} />}
              columns={[
                { key: "created_at", label: ta("date"), value: (r) => r.created_at, render: (r) => when(r.created_at), nowrap: true },
                { key: "age", label: ta("age"), align: "end", value: (r) => ageDays(r.created_at), render: (r) => <span className={ageDays(r.created_at) >= 2 ? "text-bad" : ""}>{ageDays(r.created_at)}d</span> },
                { key: "target_type", label: ta("type"), value: (r) => status(r.target_type), render: (r) => <Pill value={r.target_type} /> },
                { key: "target_label", label: ta("target"), value: (r) => r.target_label, render: (r) => r.target_type === "listing" ? <Link to={`/admin/listings?open=${r.target_id}`}>{r.target_label}</Link> : r.target_type === "user" ? <Link to={`/admin/users?open=${r.target_id}`}>{r.target_label}</Link> : <span dir="auto">{r.target_label}</span> },
                { key: "reason", label: ta("reason"), value: (r) => status(r.reason), render: (r) => <Pill value={r.reason} /> },
                { key: "details", label: ta("details"), value: (r) => r.details },
                { key: "reporter_name", label: ta("reporter"), value: (r) => r.reporter_name },
                ...(rstatus === "open" ? [{
                  key: "actions", label: ta("action"), value: () => "",
                  render: (r: ReportRow) => (
                    <div className="row nowrap">
                      <button className="btn sm danger" onClick={(e) => { e.stopPropagation(); act(r, "actioned"); }}>{r.target_type === "listing" ? ta("remove") : r.target_type === "message" ? ta("hideMessage") : ta("suspend")}</button>
                      <button className="btn sm ghost" onClick={(e) => { e.stopPropagation(); act(r, "dismissed"); }}>{ta("dismiss")}</button>
                    </div>
                  ),
                } as Col<ReportRow>] : [{ key: "resolution", label: ta("reason"), value: (r: ReportRow) => r.resolution ?? "" } as Col<ReportRow>]),
              ]}
            />
          </section>
        )
      ) : (
        <section className="panel">
          <p className="small muted" style={{ margin: "0 0 8px" }}>{ta("verifyCheckHint")}</p>
          <DataTable
            id="mod-verify"
            rows={pending.data?.users ?? []}
            empty={ta("emptyVerify")}
            emptyBody={ta("emptyVerifyBody")}
            loading={pending.loading}
            rowKey={(u) => u.id}
            columns={[
              { key: "display_name", label: ta("name"), render: (u) => <Link to={`/admin/users?open=${u.id}`}>{u.display_name}</Link>, value: (u) => u.display_name },
              { key: "city", label: ta("city") },
              { key: "business_name", label: ta("business"), value: (u) => u.business_name ?? "", render: (u) => (u.business_name ? <span dir="auto">{u.business_name}</span> : <span className="muted">{ta("individual")}</span>) },
              { key: "cr_number", label: ta("crNumber"), value: (u) => u.cr_number ?? "", render: (u) => (u.cr_number ? <span dir="ltr">{u.cr_number}</span> : "—") },
              { key: "vat_number", label: ta("vatNumber"), value: (u) => u.vat_number ?? "", render: (u) => (u.vat_number ? <span dir="ltr">{u.vat_number}</span> : "—") },
              { key: "active_listings", label: ta("activeListings"), align: "end" },
              { key: "sales", label: ta("sales"), align: "end" },
              { key: "created_at", label: ta("joined"), value: (u) => u.created_at, render: (u) => when(u.created_at) },
              {
                key: "actions", label: ta("action"), value: () => "",
                render: (u) => (
                  <div className="row nowrap">
                    <button className="btn sm primary" onClick={() => decide(u, "verified")}>{ta("verify")}</button>
                    <button className="btn sm" onClick={() => decide(u, "rejected")}>{ta("reject")}</button>
                  </div>
                ),
              },
            ]}
          />
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Listings: filters, bulk moderation, detail drawer
// ---------------------------------------------------------------------------
type ListingRow = {
  id: string; title: string; status: string; brand: string | null; model: string | null; condition: string | null; city: string | null; price_cents: number | null; currency: string;
  quantity_available: number; quantity_total: number; listing_mode: string; delivery_available: boolean; moderation_note: string | null; created_at: string; published_at: string | null;
  seller_name: string; seller_id: string; seller_status: string; cover_url: string | null; open_reports: number; saves: number; sold: number;
};

export function Listings() {
  const { ta, money, when, num } = useA();
  const { t } = useI18n();
  const toast = useToast();
  const [st, setSt] = useParam("status");
  const [brand, setBrand] = useParam("brand");
  const [cond, setCond] = useParam("condition");
  const [open, setOpen] = useOpen();
  const { data, error, loading, reload } = useAsync(() => api<{ listings: ListingRow[]; total?: number }>("/api/admin/listings"), []);
  const [reasonEl, askReason] = useReason();
  const { refresh: refreshCounts } = useAdminCounts();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const all = data?.listings ?? [];
  const rows = all.filter((l) => (!st || l.status === st) && (!brand || l.brand === brand) && (!cond || l.condition === cond));
  const brands = [...new Set(all.map((l) => l.brand).filter(Boolean))].sort() as string[];
  const current = all.find((l) => l.id === open);
  const moderate = async (ids: string[], action: "remove" | "restore", done?: () => void) => {
    const note = await askReason({ title: action === "remove" ? ta("removeSelected") : ta("restoreSelected"), confirm: action === "remove" ? ta("remove") : ta("restore"), danger: action === "remove" });
    if (!note) return;
    try {
      const r = await api<{ changed: number }>("/api/admin/listings/bulk", { body: { ids, action, note } });
      toast(ta("doneN", { n: r.changed }));
      done?.();
      reload();
      refreshCounts();
    } catch (e) {
      toast(ta("failed", { m: (e as ApiError).message }));
    }
  };
  const condLabel = (c: string | null) => (c ? t(("cond." + c) as MessageKey) : "—");

  return (
    <div className="admin-page">
      {reasonEl}
      <div className="admin-head"><h1>{ta("listings")}</h1></div>
      <section className="panel">
        <DataTable
          id="listings"
          rows={rows}
          total={!st && !brand && !cond ? data?.total : undefined}
          loading={loading}
          rowKey={(l) => l.id}
          onRow={(l) => setOpen(l.id)}
          exportName="listings"
          filters={
            <>
              <StatusFilter value={st} options={["active", "paused", "sold_out", "removed", "draft"]} onChange={setSt} counts={countBy(all, (l) => l.status)} />
              <select className="input sm" aria-label={ta("brand")} value={brand} onChange={(e) => setBrand(e.target.value)}>
                <option value="">{ta("brand")}: {ta("all")}</option>
                {brands.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
              <select className="input sm" aria-label={ta("condition")} value={cond} onChange={(e) => setCond(e.target.value)}>
                <option value="">{ta("condition")}: {ta("all")}</option>
                {["new", "like_new", "good", "fair", "for_parts"].map((c) => <option key={c} value={c}>{condLabel(c)}</option>)}
              </select>
            </>
          }
          bulk={(sel, clear) => (
            <>
              <button className="btn sm danger" onClick={() => moderate(sel.map((l) => l.id), "remove", clear)}>{ta("removeSelected")}</button>
              <button className="btn sm" onClick={() => moderate(sel.map((l) => l.id), "restore", clear)}>{ta("restoreSelected")}</button>
            </>
          )}
          columns={[
            { key: "title", label: ta("title"), value: (l) => l.title, render: (l) => <span className="cell-media">{l.cover_url ? <img src={l.cover_url} alt="" /> : <span className="ph" />}<span dir="auto">{l.title}</span></span> },
            { key: "brand", label: ta("brand"), hidden: true },
            { key: "condition", label: ta("condition"), value: (l) => condLabel(l.condition), render: (l) => (l.condition ? <span className="row nowrap" style={{ gap: 6 }}><Grade c={l.condition} />{condLabel(l.condition)}</span> : "—") },
            { key: "price_cents", label: ta("price"), align: "end", value: (l) => l.price_cents ?? null, render: (l) => money(l.price_cents, l.currency) },
            { key: "quantity_available", label: ta("qty"), align: "end", value: (l) => l.quantity_available },
            { key: "seller_name", label: ta("seller"), value: (l) => l.seller_name, render: (l) => <Link to={`/admin/users?open=${l.seller_id}`} onClick={(e) => e.stopPropagation()}>{l.seller_name}</Link> },
            { key: "city", label: ta("city") },
            { key: "status", label: ta("status"), value: (l) => l.status, render: (l) => <Pill value={l.status} /> },
            { key: "open_reports", label: ta("reportsCol"), align: "end", value: (l) => l.open_reports, render: (l) => (l.open_reports ? <span className="text-bad">{l.open_reports}</span> : "0") },
            { key: "saves", label: ta("saves"), align: "end" },
            { key: "sold", label: ta("sold"), align: "end" },
            { key: "created_at", label: ta("created"), value: (l) => l.created_at, render: (l) => when(l.created_at), nowrap: true, hidden: true },
          ]}
        />
      </section>

      <Drawer open={!!current} title={current?.title ?? ""} onClose={() => setOpen(null)}>
        {current && (
          <div className="stack-lg">
            {current.cover_url && <img className="drawer-img" src={current.cover_url} alt="" />}
            <div className="row wrap">
              <Pill value={current.status} />
              {current.condition && <span className="row" style={{ gap: 6 }}><Grade c={current.condition} />{condLabel(current.condition)}</span>}
            </div>
            <Facts items={[
              [ta("price"), money(current.price_cents, current.currency)],
              [ta("qty"), `${num(current.quantity_available)} / ${num(current.quantity_total)}`],
              [ta("seller"), <Link key="s" to={`/admin/users?open=${current.seller_id}`}>{current.seller_name}</Link>],
              [ta("city"), current.city],
              [ta("sold"), num(current.sold)],
              [ta("saves"), num(current.saves)],
              [ta("reportsCol"), num(current.open_reports)],
              [ta("created"), when(current.created_at)],
              ...(current.moderation_note ? [[ta("reason"), current.moderation_note] as [string, string]] : []),
            ]} />
            <div className="row wrap">
              <Link className="btn sm" to={`/l/${current.id}`} target="_blank">{ta("viewListing")}</Link>
              {current.status !== "removed"
                ? <button className="btn sm danger" onClick={() => moderate([current.id], "remove")}>{ta("remove")}</button>
                : <button className="btn sm" onClick={() => moderate([current.id], "restore")}>{ta("restore")}</button>}
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Products: new (retail) prices that drive "save X%"
// ---------------------------------------------------------------------------
type ProductRow = { id: string; brand: string; model: string; storage_gb: number | null; new_price_cents: number | null; active_listings: number; lowest_ask_cents: number | null; best_offer_cents: number | null; active_offers: number };

export function Products() {
  const { ta, money } = useA();
  const { me } = useSession();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api<{ products: ProductRow[]; currency: string }>("/api/admin/products"), []);
  const [edits, setEdits] = useState<Record<string, number | null>>({});
  const canEdit = me?.staffRole === "admin" || me?.staffRole === "finance";
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const save = async (p: ProductRow) => {
    try {
      await api(`/api/admin/products/${p.id}`, { method: "PATCH", body: { newPriceCents: edits[p.id] ?? null } });
      toast(ta("saved"));
      setEdits(({ [p.id]: _, ...rest }) => rest);
      reload();
    } catch (e) {
      toast(ta("failed", { m: (e as ApiError).message }));
    }
  };
  const savings = (p: ProductRow) => (p.new_price_cents && p.lowest_ask_cents ? Math.round((1 - p.lowest_ask_cents / p.new_price_cents) * 100) : null);
  return (
    <div className="admin-page">
      <div className="admin-head"><h1>{ta("products")}</h1></div>
      <p className="muted small">{ta("newPriceHint")}</p>
      <section className="panel">
        <DataTable
          id="products"
          rows={data?.products ?? []}
          loading={loading}
          rowKey={(p) => p.id}
          exportName="products"
          columns={[
            { key: "name", label: ta("product"), value: (p) => `${p.brand} ${p.model}`, render: (p) => <b dir="auto">{p.brand} {p.model}</b> },
            { key: "storage_gb", label: ta("storage"), align: "end", value: (p) => p.storage_gb, render: (p) => (p.storage_gb ? `${p.storage_gb} GB` : "—") },
            {
              key: "new_price_cents", label: ta("newPrice"), value: (p) => p.new_price_cents,
              render: (p) => canEdit ? (
                <span className="row nowrap price-edit" onClick={(e) => e.stopPropagation()}>
                  <MoneyInput value={p.id in edits ? edits[p.id] : p.new_price_cents} onChange={(v) => setEdits((s) => ({ ...s, [p.id]: v }))} currency={data!.currency} />
                  {p.id in edits && <button className="btn sm primary" onClick={() => save(p)}>{ta("save")}</button>}
                </span>
              ) : money(p.new_price_cents, data!.currency),
            },
            { key: "lowest_ask_cents", label: ta("lowestAsk"), align: "end", value: (p) => p.lowest_ask_cents, render: (p) => money(p.lowest_ask_cents, data!.currency) },
            { key: "savings", label: ta("savings"), align: "end", value: (p) => savings(p), render: (p) => (savings(p) != null ? <span className="save">{savings(p)}%</span> : "—") },
            { key: "active_listings", label: ta("activeListings"), align: "end" },
            { key: "active_offers", label: ta("activeOffers"), align: "end" },
            { key: "best_offer_cents", label: ta("bestOffer"), align: "end", value: (p) => p.best_offer_cents, render: (p) => money(p.best_offer_cents, data!.currency) },
          ]}
        />
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Users: list, and a full profile drawer with actions
// ---------------------------------------------------------------------------
type UserRow = { id: string; display_name: string; phone_last4: string | null; has_email: boolean; city: string | null; staff_role: string | null; seller_status: string; status: string; totp_enabled: boolean; created_at: string; active_listings: number; sales: number; purchases: number; rating: number | null; reports: number };

export function Users() {
  const { ta, when, status } = useA();
  const [ss, setSs] = useParam("seller");
  const [open, setOpen] = useOpen();
  const { data, error, loading, reload } = useAsync(() => api<{ users: UserRow[]; total?: number }>("/api/admin/users"), []);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const all = data?.users ?? [];
  const rows = all.filter((u) => !ss || u.seller_status === ss || (ss === "staff" && u.staff_role) || (ss === "suspended" && u.status === "suspended"));
  return (
    <div className="admin-page">
      <div className="admin-head"><h1>{ta("users")}</h1></div>
      <section className="panel">
        <DataTable
          id="users"
          rows={rows}
          total={!ss ? data?.total : undefined}
          loading={loading}
          rowKey={(u) => u.id}
          onRow={(u) => setOpen(u.id)}
          exportName="users"
          filters={<StatusFilter value={ss} options={["verified", "pending", "unverified", "suspended"]} onChange={setSs} />}
          columns={[
            { key: "display_name", label: ta("name"), value: (u) => u.display_name, render: (u) => <b dir="auto">{u.display_name}</b> },
            { key: "contact", label: ta("contact"), value: (u) => [u.phone_last4 && `•••${u.phone_last4}`, u.has_email && "email"].filter(Boolean).join(" "), render: (u) => <span className="row nowrap" style={{ gap: 6 }}>{u.phone_last4 && <span className="pill ltr">•••{u.phone_last4}</span>}{u.has_email && <span className="pill">{ta("email")}</span>}</span> },
            { key: "city", label: ta("city") },
            { key: "seller_status", label: ta("seller"), value: (u) => status(u.seller_status), render: (u) => <Pill value={u.seller_status} /> },
            { key: "status", label: ta("status"), value: (u) => status(u.status), render: (u) => <Pill value={u.status} /> },
            { key: "staff_role", label: ta("role"), value: (u) => (u.staff_role ? status(u.staff_role) : ""), render: (u) => (u.staff_role ? <Pill value={u.staff_role} /> : <span className="muted">{ta("noRole")}</span>) },
            { key: "totp_enabled", label: ta("mfa"), value: (u) => (u.totp_enabled ? 1 : 0), render: (u) => (u.totp_enabled ? "✓" : "—"), hidden: true },
            { key: "active_listings", label: ta("activeListings"), align: "end" },
            { key: "sales", label: ta("sales"), align: "end" },
            { key: "purchases", label: ta("purchases"), align: "end" },
            { key: "rating", label: ta("rating"), align: "end", value: (u) => u.rating, render: (u) => (u.rating ? `★ ${u.rating}` : "—") },
            { key: "reports", label: ta("reportsCol"), align: "end", value: (u) => u.reports, render: (u) => (u.reports ? <span className="text-bad">{u.reports}</span> : "0") },
            { key: "created_at", label: ta("joined"), value: (u) => u.created_at, render: (u) => when(u.created_at), nowrap: true },
          ]}
        />
      </section>
      <UserDrawer id={open} onClose={() => setOpen(null)} onChanged={reload} />
    </div>
  );
}

function UserDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const { ta, money, when, num, status } = useA();
  const { me } = useSession();
  const toast = useToast();
  const [tab, setTab] = useState("listings");
  const { data, reload } = useAsync(() => (id ? api<any>(`/api/admin/users/${id}`) : Promise.resolve(null)), [id]);
  const [reasonEl, askReason] = useReason();
  const { refresh: refreshCounts } = useAdminCounts();
  const u = data?.user;
  const patch = async (body: Record<string, unknown>, title: string, danger = false) => {
    const reason = await askReason({ title: `${title}: ${u.display_name}`, confirm: title, danger });
    if (!reason) return;
    try {
      await api(`/api/admin/users/${id}`, { method: "PATCH", body: { ...body, reason } });
      toast(ta("saved"));
      reload();
      onChanged();
      refreshCounts();
    } catch (e) {
      toast(ta("failed", { m: (e as ApiError).message }));
    }
  };
  const self = me?.id === id;
  return (
    <Drawer open={!!id} title={u?.display_name ?? "…"} onClose={onClose} wide>
      {reasonEl}
      {u && (
        <div className="stack-lg">
          <div className="row wrap">
            <Pill value={u.status} /> <Pill value={u.seller_status} /> {u.staff_role && <Pill value={u.staff_role} />}
            {u.has_phone && <span className="pill ltr">{ta("phone")} •••{u.phone_last4}</span>}
            {u.has_email && <span className="pill">{ta("email")}</span>}
          </div>
          <div className="kpi-grid small">
            <div className="kpi-tile"><span className="label">{ta("soldTotal")}</span><b>{money(Number(u.sold_cents))}</b></div>
            <div className="kpi-tile"><span className="label">{ta("boughtTotal")}</span><b>{money(Number(u.bought_cents))}</b></div>
            <div className="kpi-tile"><span className="label">{ta("rating")}</span><b>{u.rating ? `★ ${u.rating}` : "—"}</b><span className="delta">{ta("reviews", { n: u.review_count })}</span></div>
          </div>
          <Facts items={[[ta("city"), u.city], [ta("joined"), when(u.created_at)], [ta("mfa"), u.totp_enabled ? "✓" : "—"], ["ID", <code key="id" className="ltr">{u.id}</code>]]} />
          <div className="row wrap">
            {u.seller_status === "pending" && <button className="btn sm primary" onClick={() => patch({ sellerStatus: "verified" }, ta("verify"))}>{ta("verify")}</button>}
            {u.seller_status === "pending" && <button className="btn sm" onClick={() => patch({ sellerStatus: "rejected" }, ta("reject"), true)}>{ta("reject")}</button>}
            {u.seller_status !== "verified" && u.seller_status !== "pending" && <button className="btn sm" onClick={() => patch({ sellerStatus: "verified" }, ta("verify"))}>{ta("verify")}</button>}
            {!self && (u.status === "active"
              ? <button className="btn sm danger" onClick={() => patch({ status: "suspended" }, ta("suspend"), true)}>{ta("suspend")}</button>
              : <button className="btn sm" onClick={() => patch({ status: "active" }, ta("reactivate"))}>{ta("reactivate")}</button>)}
            {me?.staffRole === "admin" && !self && (
              <select className="input sm" aria-label={ta("role")} value={u.staff_role ?? ""} onChange={(e) => patch({ staffRole: e.target.value || null }, ta("role"))}>
                {["", "moderator", "support", "finance", "admin"].map((r) => <option key={r} value={r}>{r ? status(r) : ta("noRole")}</option>)}
              </select>
            )}
          </div>
          <div className="seg" role="tablist">
            {(["listings", "orders", "offers", "reports", "audit"] as const).map((k) => (
              <button key={k} role="tab" aria-selected={tab === k} aria-pressed={tab === k} onClick={() => setTab(k)}>
                {ta(k === "reports" ? "reportsCol" : k)} <span className="seg-count">{data[k].length}</span>
              </button>
            ))}
          </div>
          {tab === "listings" && <DataTable id="u-listings" persist={false} rows={data.listings} rowKey={(r: any) => r.id} columns={[
            { key: "title", label: ta("title"), render: (r: any) => <Link to={`/admin/listings?open=${r.id}`}>{r.title}</Link>, value: (r: any) => r.title },
            { key: "status", label: ta("status"), render: (r: any) => <Pill value={r.status} /> },
            { key: "price_cents", label: ta("price"), align: "end", render: (r: any) => money(r.price_cents, r.currency) },
            { key: "quantity_available", label: ta("qty"), align: "end" },
          ]} />}
          {tab === "orders" && <DataTable id="u-orders" persist={false} rows={data.orders} rowKey={(r: any) => r.id} columns={[
            { key: "id", label: "#", render: (r: any) => <Link to={`/admin/orders?open=${r.id}`}>#{shortId(r.id)}</Link> },
            { key: "role", label: ta("role"), value: (r: any) => (r.role === "buyer" ? ta("asBuyer") : ta("asSeller")) },
            { key: "items", label: ta("items") },
            { key: "total_cents", label: ta("total"), align: "end", value: (r: any) => r.total_cents, render: (r: any) => money(r.total_cents, r.currency) },
            { key: "status", label: ta("status"), render: (r: any) => <Pill value={r.status} /> },
            { key: "created_at", label: ta("date"), render: (r: any) => when(r.created_at), value: (r: any) => r.created_at },
          ]} />}
          {tab === "offers" && <DataTable id="u-offers" persist={false} rows={data.offers} rowKey={(r: any) => r.id} columns={[
            { key: "product", label: ta("product") },
            { key: "quantity", label: ta("qty"), align: "end" },
            { key: "unit_price_cents", label: ta("price"), align: "end", render: (r: any) => money(r.unit_price_cents, r.currency) },
            { key: "status", label: ta("status"), render: (r: any) => <Pill value={r.status} /> },
          ]} />}
          {tab === "reports" && <DataTable id="u-reports" persist={false} rows={data.reports} rowKey={(r: any) => r.id} columns={[
            { key: "direction", label: ta("type"), value: (r: any) => (r.direction === "by" ? ta("reportsBy") : ta("reportsAgainst")) },
            { key: "reason", label: ta("reason"), render: (r: any) => <Pill value={r.reason} /> },
            { key: "status", label: ta("status"), render: (r: any) => <Pill value={r.status} /> },
            { key: "details", label: ta("details") },
          ]} />}
          {tab === "audit" && <DataTable id="u-audit" persist={false} rows={data.audit} rowKey={(r: any) => String(r.id)} columns={[
            { key: "created_at", label: ta("date"), render: (r: any) => when(r.created_at), value: (r: any) => r.created_at },
            { key: "action", label: ta("action"), render: (r: any) => <code className="ltr">{r.action}</code> },
            { key: "actor_name", label: ta("actor"), value: (r: any) => r.actor_name ?? status(r.actor_type) },
          ]} />}
          <p className="tiny muted">{num(data.listings.length)} · {num(data.orders.length)}</p>
        </div>
      )}
    </Drawer>
  );
}

// ---------------------------------------------------------------------------
// Orders: filters, detail drawer with refund
// ---------------------------------------------------------------------------
type OrderRow = { id: string; status: string; fulfillment: string; subtotal_cents: number; delivery_fee_cents: number; platform_fee_cents: number; seller_net_cents: number; currency: string; created_at: string; paid_at: string | null; from_offer: boolean; buyer_name: string; seller_name: string; items: string; refunded_cents: number };

export function Orders() {
  const { ta, money, when, status } = useA();
  const { me } = useSession();
  const toast = useToast();
  const [st, setSt] = useParam("status");
  const [open, setOpen] = useOpen();
  const { data, error, loading, reload } = useAsync(() => api<{ orders: OrderRow[]; total?: number }>("/api/admin/orders"), []);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const all = data?.orders ?? [];
  const rows = all.filter((o) => !st || o.status === st);
  const current = all.find((o) => o.id === open);
  const finance = me?.staffRole === "finance" || me?.staffRole === "admin";
  const total = (o: OrderRow) => o.subtotal_cents + o.delivery_fee_cents;
  return (
    <div className="admin-page">
      <div className="admin-head"><h1>{ta("orders")}</h1></div>
      <section className="panel">
        <DataTable
          id="orders"
          rows={rows}
          total={!st ? data?.total : undefined}
          loading={loading}
          rowKey={(o) => o.id}
          onRow={(o) => setOpen(o.id)}
          exportName="orders"
          initialSort={{ key: "created_at", dir: -1 }}
          filters={<StatusFilter value={st} options={["pending_payment", "paid", "shipped", "ready_for_pickup", "completed", "refunded", "disputed", "cancelled"]} onChange={setSt} counts={countBy(all, (o) => o.status)} />}
          columns={[
            { key: "id", label: "#", value: (o) => o.id, render: (o) => <code className="ltr">#{shortId(o.id)}</code> },
            { key: "created_at", label: ta("date"), value: (o) => o.created_at, render: (o) => when(o.created_at), nowrap: true },
            { key: "items", label: ta("items") },
            { key: "buyer_name", label: ta("buyer") },
            { key: "seller_name", label: ta("seller") },
            { key: "total", label: ta("total"), align: "end", value: (o) => total(o), render: (o) => money(total(o), o.currency) },
            { key: "platform_fee_cents", label: ta("fee"), align: "end", value: (o) => o.platform_fee_cents, render: (o) => money(o.platform_fee_cents, o.currency) },
            { key: "refunded_cents", label: ta("refunded"), align: "end", value: (o) => o.refunded_cents, render: (o) => (o.refunded_cents ? money(o.refunded_cents, o.currency) : "—") },
            { key: "fulfillment", label: ta("mode"), value: (o) => status(o.fulfillment), hidden: true },
            { key: "status", label: ta("status"), value: (o) => status(o.status), render: (o) => <Pill value={o.status} /> },
          ]}
        />
      </section>
      <Drawer open={!!current} title={current ? `#${shortId(current.id)}` : ""} onClose={() => setOpen(null)}>
        {current && (
          <div className="stack-lg">
            <div className="row wrap"><Pill value={current.status} /><Pill value={current.fulfillment} />{current.from_offer && <span className="pill">{ta("offers")}</span>}</div>
            <Facts items={[
              [ta("items"), current.items],
              [ta("buyer"), current.buyer_name],
              [ta("seller"), current.seller_name],
              [ta("total"), money(total(current), current.currency)],
              [ta("fee"), money(current.platform_fee_cents, current.currency)],
              [ta("net"), money(current.seller_net_cents, current.currency)],
              [ta("refunded"), money(current.refunded_cents, current.currency)],
              [ta("created"), when(current.created_at)],
              ["ID", <code key="i" className="ltr">{current.id}</code>],
            ]} />
            {!finance && <Notice>{ta("financeOnly")}</Notice>}
            {finance && ["paid", "shipped", "ready_for_pickup", "completed", "disputed"].includes(current.status) && total(current) - current.refunded_cents > 0 && (
              <RefundForm order={current} max={total(current) - current.refunded_cents} onDone={() => { toast(ta("saved")); reload(); }} />
            )}
          </div>
        )}
      </Drawer>
    </div>
  );
}

function RefundForm({ order, max, onDone }: { order: OrderRow; max: number; onDone: () => void }) {
  const { ta, money } = useA();
  const { money: mode } = useAdminCounts();
  const manual = !!mode?.manualRefunds; // e.g. Paylink: refund in its dashboard first, then record it here
  const [amount, setAmount] = useState<number | null>(max);
  const [reason, setReason] = useState("");
  const [reference, setReference] = useState("");
  const [err, setErr] = useState<string | null>(null);
  return (
    <section className="refund-box stack">
      <h3>{manual ? ta("recordRefund") : ta("refund")}</h3>
      {manual && (
        <ol className="steps-list small">
          <li>{ta("refundStep1", { provider: mode!.provider })} {mode!.provider === "paylink" && <a href="https://my.paylink.sa" target="_blank" rel="noreferrer">my.paylink.sa</a>}</li>
          <li>{ta("refundStep2")}</li>
        </ol>
      )}
      <label className="field"><span className="label">{ta("amount")} <span className="muted">({ta("refundMax", { p: money(max, order.currency) })})</span></span>
        <MoneyInput value={amount} onChange={setAmount} currency={order.currency} invalid={!!amount && amount > max} />
      </label>
      <label className="field"><span className="label">{ta("reasonPrompt")}</span>
        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} dir="auto" />
      </label>
      {manual && (
        <label className="field"><span className="label">{ta("refundRefOptional")}</span>
          <input className="input" value={reference} onChange={(e) => setReference(e.target.value)} dir="ltr" placeholder={ta("refundRefHint")} />
        </label>
      )}
      {err && <div className="small text-bad" role="alert">{err}</div>}
      <AsyncButton className="btn danger" disabled={!amount || amount > max || reason.trim().length < 3} onClick={async () => {
        setErr(null);
        try {
          await api(`/api/admin/orders/${order.id}/refund`, { body: { amountCents: amount, reason: reason.trim(), ...(manual && reference.trim() ? { reference: reference.trim() } : {}) } });
          onDone();
        } catch (e) {
          setErr((e as ApiError).message);
        }
      }}>
        {manual ? (reference.trim() ? ta("recordRefund") : ta("recordRefundLater")) : ta("refund")} {amount ? money(amount, order.currency) : ""}
      </AsyncButton>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Offers
// ---------------------------------------------------------------------------
type OfferRow = { id: string; status: string; quantity: number; unit_price_cents: number; currency: string; min_condition: string; delivery_mode: string; city: string; expires_at: string; created_at: string; accepted_by: string | null; product: string; buyer_name: string };

export function Offers() {
  const { ta, money, when, status } = useA();
  const { t } = useI18n();
  const [st, setSt] = useParam("status");
  const { data, error, loading, reload } = useAsync(() => api<{ offers: OfferRow[]; total?: number }>("/api/admin/offers"), []);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const all = data?.offers ?? [];
  const rows = all.filter((o) => !st || o.status === st);
  return (
    <div className="admin-page">
      <div className="admin-head"><h1>{ta("offers")}</h1></div>
      <section className="panel">
        <DataTable
          id="offers"
          rows={rows}
          total={!st ? data?.total : undefined}
          loading={loading}
          rowKey={(o) => o.id}
          exportName="offers"
          filters={<StatusFilter value={st} options={["active", "pending_authorization", "accepted", "fulfilled", "expired", "cancelled"]} onChange={setSt} counts={countBy(all, (o) => o.status)} />}
          columns={[
            { key: "product", label: ta("product") },
            { key: "buyer_name", label: ta("buyer") },
            { key: "quantity", label: ta("qty"), align: "end" },
            { key: "unit_price_cents", label: ta("price"), align: "end", value: (o) => o.unit_price_cents, render: (o) => money(o.unit_price_cents, o.currency) },
            { key: "total", label: ta("total"), align: "end", value: (o) => o.unit_price_cents * o.quantity, render: (o) => money(o.unit_price_cents * o.quantity, o.currency) },
            { key: "min_condition", label: ta("minCondition"), value: (o) => t(("cond." + o.min_condition) as MessageKey), render: (o) => <span className="row nowrap" style={{ gap: 6 }}><Grade c={o.min_condition} />{t(("cond." + o.min_condition) as MessageKey)}</span> },
            { key: "delivery_mode", label: ta("mode"), value: (o) => status(o.delivery_mode) },
            { key: "city", label: ta("city") },
            { key: "status", label: ta("status"), value: (o) => status(o.status), render: (o) => <Pill value={o.status} /> },
            { key: "expires_at", label: ta("expires"), value: (o) => o.expires_at, render: (o) => when(o.expires_at), nowrap: true },
            { key: "created_at", label: ta("created"), value: (o) => o.created_at, render: (o) => when(o.created_at), hidden: true },
          ]}
        />
      </section>
    </div>
  );
}
