import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { useSession } from "../../lib/session";
import { IconX } from "../../ui/icons";
import { AIconAccount, AIconGlobe, AIconLogout, AIconMenu, AIconStore, NAV_ICONS } from "./icons";
import { Pill, useA } from "./ui";
import type { AKey } from "./strings";

// ---------------------------------------------------------------------------
// Live counts for the sidebar badges: refreshed on every page change, after every staff action
// (pages call refresh()), and quietly every minute while the tab is visible.
// ---------------------------------------------------------------------------
type Counts = Record<string, number>;
/** Payment providers without refund/payout APIs (Paylink): staff record refunds and transfers by hand. */
export type MoneyMode = { provider: string; manualRefunds: boolean; manualPayouts: boolean };
type CountsCtx = { counts: Counts; sandbox: boolean; money: MoneyMode | null; refresh: () => void };
const Ctx = createContext<CountsCtx>({ counts: {}, sandbox: false, money: null, refresh: () => {} });
export const useAdminCounts = () => useContext(Ctx);

export function AdminCountsProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ counts: Counts; sandbox: boolean; money: MoneyMode | null }>({ counts: {}, sandbox: false, money: null });
  const loc = useLocation();
  const refresh = useCallback(() => {
    api<{ counts: Counts; sandbox: boolean; money?: MoneyMode }>("/api/admin/overview")
      .then((r) => setState({ counts: r.counts, sandbox: r.sandbox, money: r.money ?? null }))
      .catch(() => {});
  }, []);
  useEffect(() => { refresh(); }, [refresh, loc.pathname]);
  useEffect(() => {
    const id = setInterval(() => document.visibilityState === "visible" && refresh(), 60_000);
    return () => clearInterval(id);
  }, [refresh]);
  return <Ctx.Provider value={{ ...state, refresh }}>{children}</Ctx.Provider>;
}

// ---------------------------------------------------------------------------
// Navigation model: one list feeds the desktop sidebar and the phone menu sheet.
// ---------------------------------------------------------------------------
type Item = { to: string; label: keyof typeof NAV_ICONS; badge?: number; end?: boolean; roles?: string[] };
type Group = { title: AKey; items: Item[] };

export function useNavGroups(role: string): Group[] {
  const { counts: c } = useAdminCounts();
  const groups: Group[] = [
    { title: "nav.overview", items: [{ to: "/admin", label: "dashboard", end: true }, { to: "/admin/reports", label: "reports" }] },
    {
      title: "nav.operations",
      items: [
        { to: "/admin/support", label: "support", badge: c.open_support },
        { to: "/admin/moderation", label: "moderation", badge: (c.open_reports ?? 0) + (c.pending_verifications ?? 0) },
        { to: "/admin/listings", label: "listings" },
        { to: "/admin/catalog", label: "catalog", badge: c.catalog_review },
        { to: "/admin/banners", label: "banners" },
        { to: "/admin/products", label: "products" },
        { to: "/admin/users", label: "users" },
        { to: "/admin/orders", label: "orders" },
        { to: "/admin/offers", label: "offers" },
      ],
    },
    { title: "nav.finance", items: [{ to: "/admin/finance", label: "payments", badge: c.open_disputes, roles: ["finance", "admin", "support"] }] },
    {
      title: "nav.system",
      items: [
        { to: "/admin/settings", label: "settings" },
        { to: "/admin/audit", label: "audit", roles: ["admin"] },
        { to: "/admin/system", label: "systemHealth", roles: ["admin"] },
      ],
    },
  ];
  return groups.map((g) => ({ ...g, items: g.items.filter((i) => !i.roles || i.roles.includes(role)) })).filter((g) => g.items.length);
}

/** Grouped links: each group is a real heading plus a list, so screen readers can jump between groups. */
function NavGroups({ groups, onNavigate }: { groups: Group[]; onNavigate?: () => void }) {
  const { ta } = useA();
  const base = useId();
  return (
    <>
      {groups.map((g, gi) => (
        <section key={g.title} className="admin-nav-group" aria-labelledby={`${base}-${gi}`}>
          <h2 id={`${base}-${gi}`} className="admin-nav-title">{ta(g.title)}</h2>
          <ul>
            {g.items.map((i) => {
              const Icon = NAV_ICONS[i.label];
              return (
                <li key={i.to}>
                  <NavLink to={i.to} end={i.end} onClick={onNavigate}>
                    <Icon />
                    <span>{ta(i.label)}</span>
                    {!!i.badge && <span className="nav-badge num" aria-label={ta("badgeCount", { n: i.badge })}>{i.badge}</span>}
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}

/** Account menu: language, account and 2FA, back to the store, sign out. */
function AccountMenu({ name, role, inSheet }: { name: string; role: string; inSheet?: boolean }) {
  const { ta } = useA();
  const { locale, setLocale } = useI18n();
  const { refresh } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const signOut = async () => {
    await api("/api/auth/logout", { body: {} }).catch(() => {});
    await refresh();
    window.location.assign("/signin");
  };
  const items = (
    <>
      <button type="button" role="menuitem" onClick={() => { setLocale(locale === "ar" ? "en" : "ar"); setOpen(false); }} lang={locale === "ar" ? "en" : "ar"}>
        <AIconGlobe /> {locale === "ar" ? "English" : "العربية"}
      </button>
      <Link role="menuitem" to="/account" onClick={() => setOpen(false)}><AIconAccount /> {ta("accountAnd2fa")}</Link>
      <Link role="menuitem" to="/" onClick={() => setOpen(false)}><AIconStore /> {ta("backToStore")}</Link>
      <hr />
      <button type="button" role="menuitem" className="danger" onClick={signOut}><AIconLogout /> {ta("signOut")}</button>
    </>
  );
  if (inSheet) return <div className="account-menu static" role="menu" aria-label={ta("accountMenu")}>{items}</div>;
  return (
    <div className="admin-account" ref={ref}>
      {open && <div className="account-menu" role="menu" id={menuId} aria-label={ta("accountMenu")}>{items}</div>}
      <button type="button" className="admin-me" aria-haspopup="menu" aria-expanded={open} aria-controls={menuId} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" aria-hidden>{name.slice(0, 1)}</span>
        <span className="grow"><b dir="auto">{name}</b><Pill value={role} /></span>
        <AIconMenu />
        <span className="sr-only">{ta("accountMenu")}</span>
      </button>
    </div>
  );
}

function TestPill() {
  const { ta } = useA();
  const { sandbox } = useAdminCounts();
  if (!sandbox) return null;
  return <span className="test-pill" title={ta("sandbox")} tabIndex={0} aria-label={ta("sandbox")}>{ta("testPill")}</span>;
}

/** Desktop sidebar (≥1000px). */
export function AdminSidebar({ role, name }: { role: string; name: string }) {
  const { ta } = useA();
  const groups = useNavGroups(role);
  return (
    <aside className="admin-side" aria-label={ta("console")}>
      <div className="admin-brand">
        <Link to="/admin" className="wordmark" aria-label={`Walashy · ${ta("dashboard")}`}>Walashy</Link>
        <TestPill />
      </div>
      <nav className="admin-nav" aria-label={ta("console")}><NavGroups groups={groups} /></nav>
      <AccountMenu name={name} role={role} />
    </aside>
  );
}

/** Phone bar (<1000px): wordmark, current section, and a Menu button opening every section in a sheet. */
export function AdminPhoneBar({ role, name }: { role: string; name: string }) {
  const { ta } = useA();
  const groups = useNavGroups(role);
  const loc = useLocation();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const current = groups.flatMap((g) => g.items).find((i) => (i.end ? loc.pathname === i.to : loc.pathname.startsWith(i.to)));
  const badgeTotal = groups.flatMap((g) => g.items).reduce((a, i) => a + (i.badge ?? 0), 0);
  const close = () => ref.current?.close();
  return (
    <div className="admin-phonebar">
      <Link to="/admin" className="wordmark" aria-label={`Walashy · ${ta("dashboard")}`}>Walashy</Link>
      <span className="cur" aria-live="polite">{current ? ta(current.label) : ""}</span>
      <TestPill />
      <button type="button" className="menu-btn" aria-haspopup="dialog" onClick={() => ref.current?.showModal()}>
        <AIconMenu /> {ta("navMenu")}
        {badgeTotal > 0 && <span className="nav-badge num" aria-label={ta("badgeCount", { n: badgeTotal })}>{badgeTotal}</span>}
      </button>
      <dialog ref={ref} className="sheet admin-sheet" aria-labelledby={titleId} onClick={(e) => { if (e.target === ref.current) close(); }}>
        <div className="sheet-head">
          <button className="icon-btn" onClick={close} aria-label={ta("close")}><IconX /></button>
          <h2 id={titleId}>{ta("navMenu")}</h2>
        </div>
        <div className="sheet-body">
          <nav className="admin-nav" aria-label={ta("console")}><NavGroups groups={groups} onNavigate={close} /></nav>
          <AccountMenu name={name} role={role} inSheet />
        </div>
      </dialog>
    </div>
  );
}
