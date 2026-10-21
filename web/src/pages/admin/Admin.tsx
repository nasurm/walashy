import { useEffect, useId, useRef, useState } from "react";
import { Link, Navigate, Route, Routes, useNavigate } from "react-router";
import { api } from "../../lib/api";
import { useSession } from "../../lib/session";
import { IconSearch } from "../../ui/icons";
import { Loading, Notice } from "../../ui/kit";
import { Dashboard } from "./Dashboard";
import { ReportsPage } from "./Reports";
import { Listings, Moderation, Products, Users } from "./Operations";
import { Deals } from "./Deals";
import { Catalog } from "./Catalog";
import { Banners } from "./Banners";
import { SupportQueue } from "./Support";
import { Audit, Settings, SystemHealth } from "./System";
import { AdminCountsProvider, AdminPhoneBar, AdminSidebar } from "./nav";
import { Pill, shortId, useA } from "./ui";

/** The staff console: its own frame (sidebar + top bar) inside the app, Arabic first like the store. */
export default function Admin() {
  const { me, loading } = useSession();
  const { ta } = useA();
  useEffect(() => {
    document.title = `${ta("console")} · Walashy`;
  }, [ta]);
  if (loading) return <Loading />;
  if (!me) return <Navigate to="/signin?next=/admin" replace />;
  if (!me.staffRole) return <Navigate to="/" replace />;
  if (!me.mfaVerified) return <Notice kind="warn">{ta("noMfa")} <Link to="/account">{ta("open")}</Link></Notice>;
  return (
    <AdminCountsProvider>
      <Console role={me.staffRole} name={me.displayName} />
    </AdminCountsProvider>
  );
}

function Console({ role, name }: { role: string; name: string }) {
  return (
    <div className="admin">
      <AdminSidebar role={role} name={name} />
      <div className="admin-main">
        <AdminPhoneBar role={role} name={name} />
        <div className="admin-top">
          <GlobalSearch shortcut />
        </div>
        <Routes>
          <Route index element={<Dashboard />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="support" element={<SupportQueue />} />
          <Route path="moderation" element={<Moderation />} />
          <Route path="listings" element={<Listings />} />
          <Route path="catalog" element={<Catalog />} />
          <Route path="banners" element={<Banners />} />
          <Route path="products" element={<Products />} />
          <Route path="deals" element={<Deals />} />
          <Route path="users" element={<Users />} />
          <Route path="settings" element={<Settings />} />
          <Route path="audit" element={<Audit />} />
          <Route path="system" element={<SystemHealth />} />
          <Route path="*" element={<Navigate to="/admin" replace />} />
        </Routes>
      </div>
    </div>
  );
}

type SearchResult = {
  users: { id: string; display_name: string; city: string | null; phone_last4: string | null; seller_status: string; status: string }[];
  listings: { id: string; title: string; status: string; price_cents: number; currency: string }[];
  deals: { id: string; deal_status: string; total_cents: number | null; currency: string; created_at: string; buyer_name: string; title: string }[];
};

/** One box for people, listings and deals (by ID start or bill-of-sale code). Results open the record's drawer in its section. "/" or Ctrl+K focuses it. */
function GlobalSearch({ shortcut }: { shortcut?: boolean }) {
  const { ta, money } = useA();
  const nav = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [res, setRes] = useState<SearchResult | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (q.trim().length < 2) return setRes(null);
    const t = setTimeout(() => {
      api<SearchResult>(`/api/admin/search?q=${encodeURIComponent(q.trim())}`).then(setRes).catch(() => setRes(null));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    if (!shortcut) return;
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if ((e.key === "/" && !typing) || (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shortcut]);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  const items = res
    ? [
        ...res.users.map((u) => ({ key: `u${u.id}`, to: `/admin/users?open=${u.id}`, title: u.display_name, sub: [u.city, u.phone_last4 && `•••${u.phone_last4}`].filter(Boolean).join(" · "), kind: ta("users"), status: u.status })),
        ...res.listings.map((l) => ({ key: `l${l.id}`, to: `/admin/listings?open=${l.id}`, title: l.title, sub: money(l.price_cents, l.currency), kind: ta("listings"), status: l.status })),
        ...res.deals.map((d) => ({ key: `d${d.id}`, to: `/admin/deals?open=${d.id}`, title: `#${shortId(d.id)} · ${d.title}`, sub: [d.buyer_name, d.total_cents != null && money(d.total_cents, d.currency)].filter(Boolean).join(" · "), kind: ta("deals"), status: d.deal_status })),
      ]
    : [];
  const go = (to: string) => { setOpen(false); setQ(""); nav(to); };
  return (
    <div className="gsearch" ref={boxRef}>
      <IconSearch size={18} className="gsearch-icon" />
      <input
        ref={inputRef}
        type="search"
        className="input"
        role="combobox"
        aria-expanded={open && items.length > 0}
        aria-controls={listId}
        aria-activedescendant={open && items[active] ? `${listId}-${active}` : undefined}
        aria-label={ta("searchAll")}
        aria-keyshortcuts={shortcut ? "/ Control+K" : undefined}
        placeholder={ta("searchAll")}
        value={q}
        dir={q ? "auto" : undefined}
        onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(items.length - 1, a + 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
          else if (e.key === "Enter" && items[active]) { e.preventDefault(); go(items[active].to); }
          else if (e.key === "Escape") setOpen(false);
        }}
      />
      {shortcut && !q && <kbd className="gsearch-kbd" title={ta("searchHint")} aria-hidden>/</kbd>}
      {open && q.trim().length >= 2 && res && (
        <ul className="gsearch-list" role="listbox" id={listId}>
          {items.length === 0 && <li className="muted gsearch-empty">{ta("noResults")}</li>}
          {items.map((it, i) => (
            <li key={it.key} id={`${listId}-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); go(it.to); }}>
              <span className="gs-kind">{it.kind}</span>
              <span className="grow"><b dir="auto">{it.title}</b><span className="muted small" dir="auto">{it.sub}</span></span>
              <Pill value={it.status} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
