import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { api, ApiError } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { useSession } from "../lib/session";
import { useAsync } from "../lib/useAsync";
import { IconBell, IconGlobe, IconHeart, IconNext, IconShield, IconTag } from "../ui/icons";
import { AsyncButton, Empty, ErrorState, Field, Loading, PageHeader, useToast } from "../ui/kit";

export function Account() {
  const { t, locale, setLocale } = useI18n();
  const { me, loading, refresh } = useSession();
  const nav = useNavigate();
  const toast = useToast();
  const [name, setName] = useState("");
  const [city, setCity] = useState("");
  useEffect(() => {
    setName(me?.displayName ?? "");
    setCity(me?.city ?? "");
  }, [me?.displayName, me?.city]);
  if (loading) return <Loading />;
  if (!me) return <Navigate to="/signin?next=/account" replace />;

  return (
    <div style={{ maxWidth: 560, margin: "0 auto" }}>
      <PageHeader title={t("account.title")} />
      <div className="list">
        <Link className="list-item" to="/notifications">
          <IconBell /> <span className="grow">{t("account.notifications")}</span>
          {me.unreadNotifications > 0 && <span className="badge-dot" style={{ position: "static" }}>{me.unreadNotifications}</span>}
          <IconNext size={18} className="muted" />
        </Link>
        <Link className="list-item" to="/favorites"><IconHeart /> <span className="grow">{t("account.favorites")}</span><IconNext size={18} className="muted" /></Link>
        <Link className="list-item" to="/offers"><IconTag /> <span className="grow">{t("account.offers")}</span><IconNext size={18} className="muted" /></Link>
        <div className="list-item">
          <IconGlobe /> <span className="grow">{t("lang.label")}</span>
          <div className="chips">
            <button className="chip" aria-pressed={locale === "en"} onClick={() => setLocale("en")} lang="en">English</button>
            <button className="chip" aria-pressed={locale === "ar"} onClick={() => setLocale("ar")} lang="ar">العربية</button>
          </div>
        </div>
      </div>

      <section className="card" style={{ marginTop: "var(--s5)" }}>
        <Field label={t("account.name")} hint={t("account.nameHint")}>
          {(id, d) => <input id={id} className="input" value={name} onChange={(e) => setName(e.target.value)} aria-describedby={d} maxLength={40} dir="auto" />}
        </Field>
        <Field label={t("account.city")}>
          {(id) => <input id={id} className="input" value={city} onChange={(e) => setCity(e.target.value)} maxLength={60} dir="auto" />}
        </Field>
        <div className="field"><span className="label">{t("account.phone")}</span><span className="ltr muted">{me.phone}</span></div>
        <div style={{ marginTop: "var(--s4)" }}>
          <AsyncButton className="btn primary" onClick={async () => { await api("/api/me", { method: "PATCH", body: { displayName: name.trim(), city: city.trim() } }); await refresh(); toast(t("common.saved")); }}>
            {t("common.save")}
          </AsyncButton>
        </div>
      </section>

      <section className="card row between" style={{ marginTop: "var(--s4)" }}>
        <div className="row"><IconShield /> {me.sellerStatus === "verified" ? t("account.verified") : me.sellerStatus === "pending" ? t("account.verifyPending") : t("account.verify")}</div>
        {(me.sellerStatus === "unverified" || me.sellerStatus === "rejected") && (
          <AsyncButton className="btn sm" onClick={async () => { await api("/api/me/request-seller-verification", { body: {} }); await refresh(); }}>{t("common.continue")}</AsyncButton>
        )}
      </section>

      {me.staffRole && <StaffMfa />}

      <button
        className="btn danger block"
        style={{ marginTop: "var(--s6)" }}
        onClick={async () => {
          await api("/api/auth/logout", { body: {} });
          await refresh();
          nav("/");
        }}
      >
        {t("account.signOut")}
      </button>
    </div>
  );
}

function StaffMfa() {
  const { t } = useI18n();
  const { me, refresh } = useSession();
  const [secret, setSecret] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!me) return null;
  return (
    <section className="card stack" style={{ marginTop: "var(--s4)" }}>
      <strong>{t("account.staff")}</strong>
      {me.mfaVerified ? (
        <Link className="btn primary" to="/admin">{t("account.admin")}</Link>
      ) : (
        <>
          <div className="small muted">{t("mfa.body")}</div>
          {!me.totpEnabled && !secret && (
            <AsyncButton className="btn" onClick={async () => setSecret((await api<{ secret: string }>("/api/auth/mfa/setup", { body: {} })).secret)}>{t("mfa.setup")}</AsyncButton>
          )}
          {secret && (
            <div className="small">
              {t("mfa.secret")} <code className="ltr" style={{ wordBreak: "break-all", fontWeight: 700 }}>{secret}</code>
            </div>
          )}
          {(me.totpEnabled || secret) && (
            <>
              <Field label={t("mfa.code")} error={error}>
                {(id) => <input id={id} className="input otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />}
              </Field>
              <AsyncButton
                className="btn primary"
                disabled={code.length !== 6}
                onClick={async () => {
                  setError(null);
                  try {
                    await api("/api/auth/mfa/verify", { body: { code } });
                    await refresh();
                  } catch (e) {
                    setError((e as ApiError).message);
                  }
                }}
              >
                {t("mfa.verify")}
              </AsyncButton>
            </>
          )}
        </>
      )}
    </section>
  );
}

type Fav = { id: string; title: string; priceCents: number; currency: string; available: boolean; coverUrl: string | null };

export function Favorites() {
  const { t, money } = useI18n();
  const { me, loading: sLoading } = useSession();
  const { data, error, loading, reload } = useAsync(() => (me ? api<{ favorites: Fav[] }>("/api/favorites") : Promise.resolve({ favorites: [] })), [me?.id]);
  if (!sLoading && !me) return <Navigate to="/signin?next=/favorites" replace />;
  return (
    <div style={{ maxWidth: 640, margin: "0 auto" }}>
      <PageHeader title={t("account.favorites")} back />
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : !data!.favorites.length ? (
        <Empty title={t("fav.empty")} body={t("fav.emptyBody")} />
      ) : (
        <div className="list">
          {data!.favorites.map((f) => (
            <Link key={f.id} to={`/l/${f.id}`} className="list-item">
              {f.coverUrl ? <img src={f.coverUrl} alt="" /> : <div className="ph" />}
              <div className="grow">
                <div className="t" dir="auto">{f.title}</div>
                <div className="s">{f.available ? money(f.priceCents, f.currency) : t("fav.unavailable")}</div>
              </div>
              <IconNext size={18} className="muted" />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

type Notif = { id: string; type: string; title: string; body: string; link: string | null; read: boolean; createdAt: string };

export function Notifications() {
  const { t, relative } = useI18n();
  const { me, loading: sLoading, refresh } = useSession();
  const { data, error, loading, reload } = useAsync(() => (me ? api<{ notifications: Notif[] }>("/api/notifications") : Promise.resolve({ notifications: [] })), [me?.id]);
  if (!sLoading && !me) return <Navigate to="/signin?next=/notifications" replace />;
  const unread = data?.notifications.some((n) => !n.read);
  return (
    <div style={{ maxWidth: 640, margin: "0 auto" }}>
      <PageHeader
        title={t("account.notifications")}
        back
        actions={unread ? <AsyncButton className="btn sm ghost" onClick={async () => { await api("/api/notifications/read", { body: {} }); await reload(); await refresh(); }}>{t("notif.markRead")}</AsyncButton> : null}
      />
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : !data!.notifications.length ? (
        <Empty title={t("notif.empty")} />
      ) : (
        <div className="list">
          {data!.notifications.map((n) => {
            const inner = (
              <div className="grow">
                <div className={`t ${n.read ? "" : "unread"}`} dir="auto">{n.title}</div>
                {n.body && <div className="s" dir="auto">{n.body}</div>}
                <div className="tiny muted">{relative(n.createdAt)}</div>
              </div>
            );
            return n.link?.startsWith("/") ? (
              <Link key={n.id} to={n.link} className="list-item">{inner}<IconNext size={18} className="muted" /></Link>
            ) : (
              <div key={n.id} className="list-item">{inner}</div>
            );
          })}
        </div>
      )}
    </div>
  );
}
