import { lazy, Suspense, useCallback } from "react";
import { Link, NavLink, Route, Routes, useLocation } from "react-router";
import { api } from "./lib/api";
import { CartProvider, useCart } from "./lib/cart";
import { I18nProvider, useI18n, type Locale } from "./lib/i18n";
import { SessionProvider, useSession } from "./lib/session";
import { IconBox, IconCart, IconChat, IconGlobe, IconSearch, IconTag, IconUser } from "./ui/icons";
import { Loading, ToastProvider } from "./ui/kit";
import { Browse } from "./pages/Browse";
import { ListingPage } from "./pages/Listing";
import { SignIn } from "./pages/SignIn";
import { SellHub, SellNew } from "./pages/SellHub";
import { SellFlow } from "./pages/SellFlow";
import { ManageListing } from "./pages/ManageListing";
import { MakeOffer, MyOffers } from "./pages/Offers";
import { CartPage, CheckoutReturn } from "./pages/Cart";
import { OrderDetail, Orders } from "./pages/Orders";
import { Inbox, Thread } from "./pages/Inbox";
import { Account, Favorites, Notifications } from "./pages/Account";

const Admin = lazy(() => import("./pages/admin/Admin"));

export function App() {
  return (
    <SessionProvider>
      <LocaleBridge />
    </SessionProvider>
  );
}

/** Keeps the signed-in user's saved language and the app's language in sync. */
function LocaleBridge() {
  const { me } = useSession();
  const onChange = useCallback(
    (l: Locale) => {
      if (me) api("/api/me", { method: "PATCH", body: { locale: l } }).catch(() => {});
    },
    [me],
  );
  return (
    <I18nProvider onChange={onChange}>
      <CartProvider>
        <ToastProvider>
          <Shell />
        </ToastProvider>
      </CartProvider>
    </I18nProvider>
  );
}

function Shell() {
  const { t, locale, setLocale } = useI18n();
  const { me } = useSession();
  const { count } = useCart();
  const loc = useLocation();
  const inAdmin = loc.pathname.startsWith("/admin");
  const tabs = [
    { to: "/", label: t("nav.browse"), icon: <IconSearch />, end: true },
    { to: "/sell", label: t("nav.sell"), icon: <IconTag /> },
    { to: "/inbox", label: t("nav.inbox"), icon: <IconChat /> },
    { to: "/orders", label: t("nav.orders"), icon: <IconBox /> },
    { to: "/account", label: t("nav.account"), icon: <IconUser />, badge: me?.unreadNotifications },
  ];
  return (
    <div className="app">
      <a href="#main" className="sr-only">Skip to content</a>
      <header className="topbar">
        <Link to="/" className="brand" aria-label="Walashy">
          <span className="brand-mark" aria-hidden>
            <svg width="18" height="18" viewBox="0 0 64 64"><path d="M14 20l8 26 10-18 10 18 8-26" fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </span>
          Walashy
        </Link>
        <nav className="desktop-nav" aria-label="Main">
          {tabs.map((tab) => (
            <NavLink key={tab.to} to={tab.to} end={tab.end}>
              {tab.label}
              {!!tab.badge && <span className="badge-dot">{tab.badge}</span>}
            </NavLink>
          ))}
        </nav>
        <span className="grow" />
        <button className="btn sm ghost" onClick={() => setLocale(locale === "ar" ? "en" : "ar")} lang={locale === "ar" ? "en" : "ar"} aria-label={t("lang.label")}>
          <IconGlobe size={18} /> {t("lang.switch")}
        </button>
        <Link to="/cart" className="icon-btn" aria-label={`${t("nav.cart")} (${count})`}>
          <IconCart />
          {count > 0 && <span className="badge-dot" style={{ top: 2, insetInlineStart: "auto", insetInlineEnd: 0 }}>{count}</span>}
        </Link>
      </header>

      <main id="main" className="page" style={inAdmin ? { maxWidth: 1280 } : undefined}>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={<Browse />} />
            <Route path="/l/:id" element={<ListingPage />} />
            <Route path="/signin" element={<SignIn />} />
            <Route path="/sell" element={<SellHub />} />
            <Route path="/sell/new" element={<SellNew />} />
            <Route path="/sell/:id" element={<SellFlow />} />
            <Route path="/sell/:id/offers" element={<ManageListing />} />
            <Route path="/offer/new" element={<MakeOffer />} />
            <Route path="/offers" element={<MyOffers />} />
            <Route path="/cart" element={<CartPage />} />
            <Route path="/checkout/:id" element={<CheckoutReturn />} />
            <Route path="/orders" element={<Orders />} />
            <Route path="/orders/:id" element={<OrderDetail />} />
            <Route path="/inbox" element={<Inbox />} />
            <Route path="/inbox/:id" element={<Thread />} />
            <Route path="/account" element={<Account />} />
            <Route path="/favorites" element={<Favorites />} />
            <Route path="/notifications" element={<Notifications />} />
            <Route path="/admin/*" element={<Admin />} />
            <Route path="*" element={<Browse />} />
          </Routes>
        </Suspense>
      </main>

      <nav className="tabbar" aria-label="Main">
        {tabs.map((tab) => (
          <NavLink key={tab.to} to={tab.to} end={tab.end}>
            {tab.icon}
            <span>{tab.label}</span>
            {!!tab.badge && <span className="badge-dot">{tab.badge}</span>}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
