import { useRef, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { api, ApiError } from "../lib/api";
import { suggestEmails } from "../lib/emailDomains";
import { INFO_LINKS } from "./info/Info";
import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/messages";
import { SA_BANKS, SA_CITIES, checkIban, citiesFor, cityName, formatAddress, formatIban, onlyDigits, westernDigits, type Address } from "../lib/saudi";
import { useSession } from "../lib/session";
import { useAsync } from "../lib/useAsync";
import { IconBank, IconBell, IconChat, IconCheck, IconGlobe, IconHeart, IconHome, IconMail, IconNext, IconPhone, IconPin, IconPlus, IconShield, IconTag, IconUser, IconVerified } from "../ui/icons";
import { AsyncButton, Empty, ErrorState, Field, Loading, Notice, PageHeader, useToast } from "../ui/kit";

type Tab = "profile" | "address" | "payout" | "settings";
const TABS: { key: Tab; label: MessageKey }[] = [
  { key: "profile", label: "profile.tab.profile" },
  { key: "address", label: "profile.tab.address" },
  { key: "payout", label: "profile.tab.payout" },
  { key: "settings", label: "profile.tab.settings" },
];

export function Account() {
  const { t, locale } = useI18n();
  const { me, loading } = useSession();
  const [params, setParams] = useSearchParams();
  const profile = useAsync(() => (me ? api<Profile>("/api/me/profile") : Promise.resolve(null)), [me?.id]);
  const [editing, setEditing] = useState<"public" | "address" | "payout" | null>(null);
  if (loading) return <Loading />;
  if (!me) return <Navigate to="/signin?next=/account" replace />;

  // Every section sits one tap away under the header; the open tab lives in the URL (?tab=address).
  const tab = (TABS.some((x) => x.key === params.get("tab")) ? params.get("tab") : "profile") as Tab;
  const open = (next: Tab, edit: typeof editing = null) => {
    setParams(next === "profile" ? {} : { tab: next }, { replace: true });
    setEditing(edit);
  };

  const p = profile.data;
  const isSeller = me.sellerStatus !== "unverified" || !!p?.payout;
  // What a genuine, ready-to-trade profile needs. Each missing item is one tap away.
  const steps: { key: string; tab: Tab; done: boolean; label: MessageKey; open: () => void }[] = [
    { key: "name", tab: "profile", done: !isDefaultName(me.displayName), label: "profile.step.name", open: () => open("profile", "public") },
    { key: "city", tab: "profile", done: !!me.city, label: "profile.step.city", open: () => open("profile", "public") },
    { key: "email", tab: "profile", done: !!me.email, label: "profile.step.email", open: () => open("profile") },
    { key: "phone", tab: "profile", done: !!me.phone, label: "profile.step.phone", open: () => open("profile") },
    { key: "address", tab: "address", done: !!p?.address, label: "profile.step.address", open: () => open("address", "address") },
    ...(isSeller ? [{ key: "payout", tab: "payout" as Tab, done: !!p?.payout, label: "profile.step.payout" as MessageKey, open: () => open("payout", "payout") }] : []),
  ];
  const done = steps.filter((s) => s.done).length;
  const since = me.memberSince ? new Intl.DateTimeFormat(locale === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en", { month: "long", year: "numeric" }).format(new Date(me.memberSince)) : null;

  return (
    <div style={{ maxWidth: 640, margin: "0 auto" }}>
      <PageHeader title={t("account.title")} />

      <section className="card">
        <div className="row" style={{ gap: "var(--s4)" }}>
          <div className="avatar" aria-hidden style={{ width: 52, height: 52, fontSize: 20 }}>{isDefaultName(me.displayName) ? <IconUser /> : initials(me.displayName)}</div>
          <div className="grow" style={{ minWidth: 0 }}>
            <h2 style={{ fontSize: 19, margin: 0 }} dir="auto">{me.displayName}</h2>
            <div className="small muted">{[cityName(me.city, locale), since && t("profile.since", { d: since })].filter(Boolean).join(" · ")}</div>
            <div className="row wrap" style={{ marginTop: 6, gap: 6 }}>
              {me.email && <span className="pill good"><IconCheck size={12} /> {t("profile.emailVerified")}</span>}
              {me.phone && <span className="pill good"><IconCheck size={12} /> {t("profile.phoneVerified")}</span>}
              {me.sellerStatus === "verified" && <span className="pill good"><IconVerified size={12} /> {t("account.verified")}</span>}
            </div>
          </div>
        </div>
        {done < steps.length && (
          <div style={{ marginTop: "var(--s4)" }}>
            <div className="row between small">
              <strong>{t("profile.complete")}</strong>
              <span className="muted num">{t("profile.progress", { n: done, total: steps.length })}</span>
            </div>
            <div className="progress" style={{ marginTop: 6 }} aria-hidden>
              {steps.map((s) => <span key={s.key} className={s.done ? "done" : ""} />)}
            </div>
            <div className="chips" style={{ marginTop: "var(--s2)" }}>
              {steps.filter((s) => !s.done).map((s) => (
                <button key={s.key} type="button" className="chip" style={{ minHeight: 36 }} onClick={s.open}><IconPlus size={14} /> {t(s.label)}</button>
              ))}
            </div>
          </div>
        )}
      </section>

      <div className="seg" role="tablist" aria-label={t("account.title")} style={{ display: "flex", margin: "var(--s4) 0" }}>
        {TABS.map((x) => {
          const missing = steps.some((s) => s.tab === x.key && !s.done);
          return (
            <button key={x.key} role="tab" aria-selected={tab === x.key} aria-pressed={tab === x.key} style={{ flex: 1, justifyContent: "center", minHeight: 40 }} onClick={() => open(x.key)}>
              {t(x.label)}
              {missing && <span aria-hidden style={{ width: 6, height: 6, borderRadius: 3, background: "var(--danger)" }} />}
            </button>
          );
        })}
      </div>

      <div role="tabpanel">
        {tab === "profile" && <ProfileTab editing={editing === "public"} setEditing={(v) => setEditing(v ? "public" : null)} />}
        {tab === "address" && (
          profile.error ? <ErrorState error={profile.error} onRetry={profile.reload} /> : !p ? <Loading rows={2} /> : (
            <AddressTab
              address={p.address}
              editing={editing === "address"}
              setEditing={(v) => setEditing(v ? "address" : null)}
              defaultRecipient={isDefaultName(me.displayName) ? "" : me.displayName}
              defaultCity={me.city}
              reload={profile.reload}
            />
          )
        )}
        {tab === "payout" && (
          profile.error ? <ErrorState error={profile.error} onRetry={profile.reload} /> : !p ? <Loading rows={2} /> : (
            <PayoutTab payout={p.payout} editing={editing === "payout"} setEditing={(v) => setEditing(v ? "payout" : null)} reload={profile.reload} />
          )
        )}
        {tab === "settings" && <SettingsTab />}
      </div>
    </div>
  );
}

function ProfileTab({ editing, setEditing }: { editing: boolean; setEditing: (v: boolean) => void }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  if (!me) return null;
  return (
    <>
      {editing ? (
        <PublicForm onDone={() => setEditing(false)} />
      ) : (
        <div className="card">
          <div className="row between">
            <strong>{t("profile.public")}</strong>
            <button className="btn sm" onClick={() => setEditing(true)}>{t("profile.edit")}</button>
          </div>
          <div className="info-rows" style={{ borderTop: 0, marginTop: "var(--s2)" }}>
            <div className="info-row">
              <IconUser />
              <div className="t"><span>{t("account.name")}</span><b dir="auto">{me.displayName}</b></div>
            </div>
            <div className="info-row" style={{ borderBottom: 0 }}>
              <IconPin />
              <div className="t"><span>{t("account.city")}</span><b>{cityName(me.city, locale) || <span className="muted" style={{ fontWeight: 400 }}>{t("profile.notAdded")}</span>}</b></div>
            </div>
          </div>
        </div>
      )}
      <div className="card" style={{ marginTop: "var(--s3)" }}>
        <strong>{t("profile.contact")}</strong>
        <div className="small muted" style={{ margin: "4px 0 var(--s2)" }}>{t("profile.contactWhy")}</div>
        <ContactRow kind="email" value={me.email} />
        <ContactRow kind="phone" value={me.phone} />
      </div>
    </>
  );
}

function AddressTab({ address, editing, setEditing, defaultRecipient, defaultCity, reload }: { address: Address | null; editing: boolean; setEditing: (v: boolean) => void; defaultRecipient: string; defaultCity: string | null; reload: () => unknown }) {
  const { t, locale } = useI18n();
  if (editing || !address) {
    return <AddressForm initial={address} defaultRecipient={defaultRecipient} defaultCity={defaultCity} onCancel={address ? () => setEditing(false) : undefined} onDone={() => { setEditing(false); reload(); }} />;
  }
  return (
    <div className="card">
      <div className="row" style={{ alignItems: "flex-start" }}>
        <IconHome />
        <div className="grow small" dir="auto" style={{ whiteSpace: "pre-line" }}>{formatAddress(address, locale)}</div>
      </div>
      <div className="small muted" style={{ marginTop: "var(--s3)" }}>{t("profile.addressUsed")}</div>
      <div className="row" style={{ marginTop: "var(--s4)" }}>
        <button className="btn sm" onClick={() => setEditing(true)}>{t("profile.edit")}</button>
        <AsyncButton className="btn sm ghost" onClick={async () => { await api("/api/me/address", { method: "DELETE" }); await reload(); }}>{t("profile.remove")}</AsyncButton>
      </div>
    </div>
  );
}

function PayoutTab({ payout, editing, setEditing, reload }: { payout: Profile["payout"]; editing: boolean; setEditing: (v: boolean) => void; reload: () => unknown }) {
  const { t, locale } = useI18n();
  const { me, refresh } = useSession();
  if (!me) return null;
  return (
    <>
      {editing ? (
        <PayoutForm onDone={() => { setEditing(false); reload(); }} />
      ) : payout ? (
        <div className="card">
          <div className="row">
            <IconBank />
            <div className="grow">
              <div style={{ fontWeight: 600 }}>{SA_BANKS[payout.bankCode]?.[locale] ?? t("profile.bankUnknown")}</div>
              <div className="small muted"><span dir="auto">{payout.holderName}</span> · <span className="ltr num">SA•• •••• {payout.ibanLast4}</span></div>
            </div>
          </div>
          <button className="btn sm" style={{ marginTop: "var(--s4)" }} onClick={() => setEditing(true)}>{t("profile.replace")}</button>
        </div>
      ) : (
        <div className="card">
          <div className="small muted">{t("profile.payoutWhy")}</div>
          <button className="btn sm" style={{ marginTop: "var(--s3)" }} onClick={() => setEditing(true)}><IconPlus size={16} /> {t("profile.addPayout")}</button>
        </div>
      )}
      {me.sellerStatus === "unverified" || me.sellerStatus === "rejected" ? (
        <VerifyRequest onDone={refresh} />
      ) : (
        <div className="card row" style={{ marginTop: "var(--s3)" }}>
          <IconShield /> {me.sellerStatus === "verified" ? t("account.verified") : t("account.verifyPending")}
        </div>
      )}
    </>
  );
}

/** Asking to be verified; shops add their commercial registration and VAT number for staff to check. */
function VerifyRequest({ onDone }: { onDone: () => Promise<unknown> | void }) {
  const { t } = useI18n();
  const [shop, setShop] = useState(false);
  const [name, setName] = useState("");
  const [cr, setCr] = useState("");
  const [vat, setVat] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <section className="card stack" style={{ marginTop: "var(--s3)" }}>
      <div className="row"><IconShield /> <strong>{t("verify.title")}</strong></div>
      <p className="small muted" style={{ margin: 0 }}>{t("verify.body")}</p>
      <label className="row" style={{ cursor: "pointer" }}>
        <input type="checkbox" checked={shop} onChange={(e) => setShop(e.target.checked)} style={{ width: 20, height: 20 }} />
        <span>{t("verify.isShop")}</span>
      </label>
      {shop && (
        <>
          <Field label={t("verify.businessName")}>{(id) => <input id={id} className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} dir="auto" />}</Field>
          <Field label={t("verify.cr")} hint={t("verify.crHint")}>{(id, d) => <input id={id} className="input" inputMode="numeric" value={cr} onChange={(e) => setCr(e.target.value)} maxLength={12} dir="ltr" aria-describedby={d} />}</Field>
          <Field label={t("verify.vat")} hint={t("verify.vatHint")} optional>{(id, d) => <input id={id} className="input" inputMode="numeric" value={vat} onChange={(e) => setVat(e.target.value)} maxLength={17} dir="ltr" aria-describedby={d} />}</Field>
        </>
      )}
      {error && <Notice kind="bad">{error}</Notice>}
      <AsyncButton
        className="btn sm"
        disabled={shop && (name.trim().length < 2 || cr.trim().length < 10)}
        onClick={async () => {
          setError(null);
          try {
            await api("/api/me/request-seller-verification", { body: { business: shop ? { name, crNumber: cr, vatNumber: vat.trim() || null } : null } });
            await onDone();
          } catch (e) {
            setError((e as ApiError).message);
          }
        }}
      >
        {t("verify.send")}
      </AsyncButton>
    </section>
  );
}

/** PDPL rights in the app: a copy of your data, and deleting the account. */
function YourData() {
  const { t } = useI18n();
  const { refresh } = useSession();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [check, setCheck] = useState<{ openOrders: number; pendingPayouts: number } | null>(null);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const blocked = !!check && (check.openOrders > 0 || check.pendingPayouts > 0);
  return (
    <section className="card stack" style={{ marginTop: "var(--s5)" }} aria-labelledby="your-data">
      <strong id="your-data">{t("data.title")}</strong>
      <p className="small muted" style={{ margin: 0 }}>{t("data.body")}</p>
      <a className="btn sm" href="/api/me/export" download>{t("data.download")}</a>
      {!open ? (
        <button
          className="btn ghost sm"
          style={{ color: "var(--danger)" }}
          onClick={async () => {
            setOpen(true);
            setCheck(await api("/api/me/delete-check"));
          }}
        >
          {t("data.delete")}
        </button>
      ) : (
        <div className="stack">
          <Notice kind="warn">{t("data.deleteWarn")}</Notice>
          {blocked && <Notice kind="bad">{t("data.deleteBlocked", { o: check!.openOrders, p: check!.pendingPayouts })}</Notice>}
          {!blocked && (
            <>
              <Field label={t("data.typeDelete")}>
                {(id) => <input id={id} className="input" value={typed} onChange={(e) => setTyped(e.target.value)} dir="ltr" autoComplete="off" />}
              </Field>
              {error && <Notice kind="bad">{error}</Notice>}
              <AsyncButton
                className="btn danger sm"
                disabled={typed !== "DELETE"}
                onClick={async () => {
                  setError(null);
                  try {
                    await api("/api/me/delete", { body: { confirm: typed } });
                    await refresh();
                    nav("/");
                  } catch (e) {
                    setError((e as ApiError).message);
                  }
                }}
              >
                {t("data.deleteConfirm")}
              </AsyncButton>
            </>
          )}
          <button className="btn ghost sm" onClick={() => setOpen(false)}>{t("common.cancel")}</button>
        </div>
      )}
    </section>
  );
}

function SettingsTab() {
  const { t, locale, setLocale } = useI18n();
  const { me, refresh } = useSession();
  const nav = useNavigate();
  if (!me) return null;
  return (
    <>
      <div className="list">
        <div className="list-item">
          <IconGlobe /> <span className="grow">{t("lang.label")}</span>
          <div className="chips">
            <button className="chip" aria-pressed={locale === "en"} onClick={() => setLocale("en")} lang="en">English</button>
            <button className="chip" aria-pressed={locale === "ar"} onClick={() => setLocale("ar")} lang="ar">العربية</button>
          </div>
        </div>
        <Link className="list-item" to="/notifications">
          <IconBell /> <span className="grow">{t("account.notifications")}</span>
          {me.unreadNotifications > 0 && <span className="badge-dot" style={{ position: "static" }}>{me.unreadNotifications}</span>}
          <IconNext size={18} className="muted" />
        </Link>
        <Link className="list-item" to="/favorites"><IconHeart /> <span className="grow">{t("account.favorites")}</span><IconNext size={18} className="muted" /></Link>
        <Link className="list-item" to="/offers"><IconTag /> <span className="grow">{t("account.offers")}</span><IconNext size={18} className="muted" /></Link>
        <Link className="list-item" to="/support"><IconChat /> <span className="grow">{t("account.support")}</span><IconNext size={18} className="muted" /></Link>
      </div>
      <div className="card" style={{ padding: 0, marginTop: "var(--s5)" }} aria-label={t("info.more")} role="navigation">
        {INFO_LINKS.map((l) => (
          <Link key={l.to} className="list-item" to={l.to} style={{ minHeight: 56 }}><span className="grow">{t(l.key)}</span><IconNext size={18} className="muted" /></Link>
        ))}
      </div>
      {me.staffRole && <StaffMfa />}
      {!me.staffRole && <YourData />}
      <button
        className="btn danger block"
        style={{ marginTop: "var(--s5)" }}
        onClick={async () => {
          await api("/api/auth/logout", { body: {} });
          await refresh();
          nav("/");
        }}
      >
        {t("account.signOut")}
      </button>
    </>
  );
}

type Profile = {
  address: Address | null;
  payout: { holderName: string; bankCode: string; ibanLast4: string } | null;
};

/** New accounts are named "Member 1234" / "عضو 1234" until the person picks a name. */
const isDefaultName = (name: string) => /^(Member|عضو) \S+$/.test(name);
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0]).join("").toUpperCase() || "?";
const errText = (e: unknown) => (e as ApiError).message;

function FormActions({ onCancel, onSave, disabled }: { onCancel: () => void; onSave: () => Promise<unknown>; disabled?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="row" style={{ marginTop: "var(--s5)" }}>
      <AsyncButton className="btn primary" onClick={onSave} disabled={disabled}>{t("common.save")}</AsyncButton>
      <button type="button" className="btn ghost" onClick={onCancel}>{t("profile.cancel")}</button>
    </div>
  );
}

function CitySelect({ id, value, onChange, describedBy, invalid }: { id: string; value: string; onChange: (v: string) => void; describedBy?: string; invalid?: boolean }) {
  const { t, locale } = useI18n();
  const known = SA_CITIES.some((c) => c.en === value);
  return (
    <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={describedBy} aria-invalid={invalid || undefined} autoComplete="address-level2">
      <option value="" disabled>{t("profile.chooseCity")}</option>
      {value && !known && <option value={value}>{value}</option>}
      {citiesFor(locale).map((c) => <option key={c.en} value={c.en}>{c[locale]}</option>)}
    </select>
  );
}

function PublicForm({ onDone }: { onDone: () => void }) {
  const { t, locale } = useI18n();
  const { me, refresh } = useSession();
  const toast = useToast();
  const [name, setName] = useState(me && !isDefaultName(me.displayName) ? me.displayName : "");
  // Older accounts may hold a free-text city; map it onto the list when it matches.
  const [city, setCity] = useState(SA_CITIES.find((c) => c.en === me?.city || c.ar === me?.city)?.en ?? "");
  const [error, setError] = useState<string | null>(null);
  const clean = name.trim().replace(/\s+/g, " ");
  const nameProblem = !clean ? null : clean.length < 2 ? t("profile.nameShort") : /\d{6,}|@/.test(westernDigits(clean)) ? t("profile.nameContact") : null;
  return (
    <div className="card">
      <Field label={t("account.name")} hint={t("profile.nameHint")} error={nameProblem}>
        {(id, d) => <input id={id} className="input" value={name} onChange={(e) => setName(e.target.value)} aria-describedby={d} aria-invalid={!!nameProblem || undefined} maxLength={40} autoComplete="nickname" dir="auto" autoFocus />}
      </Field>
      <Field label={t("account.city")} hint={t("profile.cityHint")}>
        {(id, d) => <CitySelect id={id} value={city} onChange={setCity} describedBy={d} />}
      </Field>
      {clean.length >= 2 && (
        <div className="small muted" style={{ marginTop: "var(--s4)" }}>
          {t("profile.shownAs")} <strong dir="auto" style={{ color: "var(--ink)" }}>{clean}</strong>{city && ` · ${cityName(city, locale)}`}
        </div>
      )}
      {error && <div style={{ marginTop: "var(--s3)" }}><Notice kind="bad">{error}</Notice></div>}
      <FormActions
        onCancel={onDone}
        disabled={clean.length < 2 || !!nameProblem}
        onSave={async () => {
          setError(null);
          try {
            await api("/api/me", { method: "PATCH", body: { displayName: clean, ...(city ? { city } : {}) } });
            await refresh();
            toast(t("common.saved"));
            onDone();
          } catch (e) {
            setError(errText(e));
          }
        }}
      />
    </div>
  );
}

function ContactRow({ kind, value }: { kind: "email" | "phone"; value: string | null }) {
  const { t } = useI18n();
  const { refresh } = useSession();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [contact, setContact] = useState("");
  const [challenge, setChallenge] = useState<{ challengeId: string; sentTo: string; devCode?: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const isEmail = kind === "email";
  const suggestions = isEmail && !challenge ? suggestEmails(contact) : [];
  const reauth = useReauth();
  const reset = () => { setOpen(false); setContact(""); setChallenge(null); setCode(""); setError(null); };
  const send = () =>
    reauth.guard(async () => {
      setChallenge(await api(`/api/me/contact/${kind}/send`, { body: isEmail ? { email: contact } : { phone: contact } }));
      setCode("");
    }, setError);

  return (
    <div className="info-row" style={{ flexWrap: "wrap" }}>
      {isEmail ? <IconMail /> : <IconPhone />}
      <div className="t">
        <span>{t(isEmail ? "account.email" : "account.phone")}</span>
        {value ? <b className="ltr">{value}</b> : <b className="muted" style={{ fontWeight: 400 }}>{t("profile.notAdded")}</b>}
      </div>
      {value ? (
        <span className="pill good"><IconCheck size={12} /> {t("profile.verified")}</span>
      ) : !open ? (
        <button className="btn sm" onClick={() => setOpen(true)}><IconPlus size={16} /> {t("profile.add")}</button>
      ) : null}

      {open && !value && (
        <div style={{ flexBasis: "100%", paddingBottom: "var(--s3)" }}>
          {reauth.prompt}
          {reauth.prompt ? null : !challenge ? (
            <>
              <Field label={t(isEmail ? "signin.email" : "signin.phone")} hint={t(isEmail ? "signin.emailHint" : "signin.phoneHint")} error={error}>
                {(id, d) => (
                  <input
                    id={id}
                    className="input ltr"
                    type={isEmail ? "email" : "tel"}
                    inputMode={isEmail ? "email" : "tel"}
                    autoComplete={isEmail ? "email" : "tel"}
                    autoCapitalize="none"
                    spellCheck={false}
                    value={contact}
                    onChange={(e) => setContact(e.target.value)}
                    aria-describedby={d}
                    aria-invalid={!!error || undefined}
                    autoFocus
                  />
                )}
              </Field>
              {suggestions.length > 0 && (
                <div className="chips ltr">
                  {suggestions.map((s) => (
                    <button key={s.email} type="button" className="chip" onClick={() => setContact(s.email)}>
                      {s.kind === "typo" ? `${t("signin.didYouMean")} ${s.email}` : `@${s.email.split("@")[1]}`}
                    </button>
                  ))}
                </div>
              )}
              <div className="row" style={{ marginTop: "var(--s3)" }}>
                <AsyncButton className="btn primary sm" onClick={send} disabled={isEmail ? !/^\S+@\S+\.\S+$/.test(contact.trim()) : contact.length < 6}>{t("signin.sendCode")}</AsyncButton>
                <button type="button" className="btn ghost sm" onClick={reset}>{t("profile.cancel")}</button>
              </div>
            </>
          ) : (
            <>
              <Field label={t("signin.code")} hint={t("signin.sentTo", { p: challenge.sentTo })} error={error}>
                {(id, d) => (
                  <input id={id} className="input otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(onlyDigits(e.target.value, 6))} aria-describedby={d} aria-invalid={!!error || undefined} autoFocus />
                )}
              </Field>
              {challenge.devCode && <Notice kind="warn">{t("signin.devCode", { c: challenge.devCode })}</Notice>}
              <div className="row" style={{ marginTop: "var(--s3)" }}>
                <AsyncButton
                  className="btn primary sm"
                  disabled={code.length !== 6}
                  onClick={() =>
                    reauth.guard(async () => {
                      await api(`/api/me/contact/${kind}/verify`, { body: { challengeId: challenge.challengeId, code, ...(isEmail ? { email: contact } : { phone: contact }) } });
                      await refresh();
                      toast(t("profile.contactAdded"));
                      reset();
                    }, setError)
                  }
                >
                  {t("profile.verify")}
                </AsyncButton>
                <button type="button" className="btn ghost sm" onClick={() => setChallenge(null)}>{t(isEmail ? "signin.changeEmail" : "signin.changeNumber")}</button>
                <AsyncButton className="btn ghost sm" onClick={send}>{t("signin.resend")}</AsyncButton>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

const EMPTY_ADDRESS: Address = { recipient: "", city: "", district: "", street: "", buildingNo: "", postalCode: "", additionalNo: null, shortCode: null, notes: null };

// Arabic keyboard → the Latin key in the same place, so "RRRD" typed without switching layout
// (as "ققق ي") still becomes RRRD. Short addresses only use Latin letters.
const AR_KEYS: Record<string, string> = {
  ض: "Q", ص: "W", ث: "E", ق: "R", ف: "T", غ: "Y", ع: "U", ه: "I", خ: "O", ح: "P",
  ش: "A", س: "S", ي: "D", ب: "F", ل: "G", ا: "H", ت: "J", ن: "K", م: "L",
  ئ: "Z", ء: "X", ؤ: "C", ر: "V", ى: "N", ة: "M", أ: "H", إ: "H", آ: "H",
};
const toShortCode = (s: string) =>
  westernDigits(s)
    .replace(/لا/g, "B")
    .replace(/[؀-ۿ]/g, (c) => AR_KEYS[c] ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8);
const SHORT_CODE = /^[A-Z]{4}\d{4}$/;

type Lookup =
  | { state: "idle" | "loading" }
  | { state: "found"; address: Omit<Address, "recipient" | "notes"> }
  | { state: "not_found" | "unavailable" };

function AddressForm({ initial, defaultRecipient, defaultCity, onCancel, onDone }: { initial: Address | null; defaultRecipient: string; defaultCity: string | null; onCancel?: () => void; onDone: () => void }) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const [a, setA] = useState<Address>(
    initial ?? { ...EMPTY_ADDRESS, recipient: defaultRecipient, city: SA_CITIES.find((c) => c.en === defaultCity || c.ar === defaultCity)?.en ?? "" },
  );
  // The short address comes first; the full form opens only if the person doesn't know it or it isn't found.
  const [manual, setManual] = useState(!!initial && !initial.shortCode);
  const [code, setCode] = useState(initial?.shortCode ?? "");
  const [lookup, setLookup] = useState<Lookup>(initial?.shortCode ? { state: "found", address: initial } : { state: "idle" });
  const latest = useRef("");
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const up = (k: keyof Address, v: string) => setA((x) => ({ ...x, [k]: v }));
  const blur = (k: string) => () => setTouched((x) => ({ ...x, [k]: true }));

  const onCode = async (raw: string) => {
    const c = toShortCode(raw);
    setCode(c);
    latest.current = c;
    if (!SHORT_CODE.test(c)) {
      setLookup({ state: "idle" });
      setA((x) => ({ ...x, shortCode: null }));
      return;
    }
    // The 8th character starts the lookup straight away; answers for an older code are ignored.
    setLookup({ state: "loading" });
    try {
      const r = await api<{ found: true; address: Omit<Address, "recipient" | "notes"> } | { found: false; reason: "not_found" | "unavailable" }>(`/api/address/lookup?code=${c}`);
      if (latest.current !== c) return;
      if (r.found) {
        setLookup({ state: "found", address: r.address });
        setA((x) => ({ ...x, ...r.address }));
        setManual(false);
      } else {
        setLookup({ state: r.reason });
        setA((x) => ({ ...x, shortCode: c }));
        setManual(true);
      }
    } catch {
      if (latest.current === c) {
        setLookup({ state: "unavailable" });
        setManual(true);
      }
    }
  };

  const problems: Partial<Record<keyof Address, string>> = {};
  if (a.recipient.trim().split(/\s+/).filter(Boolean).length < 2) problems.recipient = t("addr.err.recipient");
  if (!a.city) problems.city = t("addr.err.city");
  if (a.district.trim().length < 2) problems.district = t("addr.err.district");
  if (a.street.trim().length < 2) problems.street = t("addr.err.street");
  if (!/^\d{4}$/.test(a.buildingNo)) problems.buildingNo = t("addr.err.building");
  if (!/^\d{5}$/.test(a.postalCode)) problems.postalCode = t("addr.err.postal");
  if (a.additionalNo && !/^\d{4}$/.test(a.additionalNo)) problems.additionalNo = t("addr.err.additional");
  if (a.shortCode && !SHORT_CODE.test(a.shortCode)) problems.shortCode = t("addr.err.short");
  const show = (k: keyof Address) => (touched[k] ? problems[k] : undefined);
  const valid = Object.keys(problems).length === 0;
  const found = lookup.state === "found" && !manual;

  const text = (k: "recipient" | "district" | "street", label: MessageKey, opts: { hint?: MessageKey; auto?: string; max: number }) => (
    <Field label={t(label)} hint={opts.hint && t(opts.hint)} error={show(k)}>
      {(id, d) => <input id={id} className="input" value={a[k]} onChange={(e) => up(k, e.target.value)} onBlur={blur(k)} aria-describedby={d} aria-invalid={!!show(k) || undefined} autoComplete={opts.auto} maxLength={opts.max} dir="auto" />}
    </Field>
  );
  const num = (k: "buildingNo" | "postalCode" | "additionalNo", label: MessageKey, len: number, hint: MessageKey, optional?: boolean) => (
    <Field label={t(label)} hint={t(hint)} error={show(k)} optional={optional}>
      {(id, d) => (
        <input id={id} className="input ltr num" inputMode="numeric" placeholder={"0".repeat(len)} value={a[k] ?? ""} onChange={(e) => up(k, onlyDigits(e.target.value, len))} onBlur={blur(k)} aria-describedby={d} aria-invalid={!!show(k) || undefined} autoComplete={k === "postalCode" ? "postal-code" : "off"} />
      )}
    </Field>
  );

  return (
    <div className="card">
      <Field label={t("addr.short")} hint={t("addr.shortWhere")} optional={manual}>
        {(id, d) => (
          <div style={{ position: "relative" }}>
            <input
              id={id}
              className="input ltr"
              placeholder="RRRD2929"
              value={code}
              onChange={(e) => onCode(e.target.value)}
              aria-describedby={d}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              autoFocus={!initial}
              style={{ fontSize: 20, fontWeight: 600, letterSpacing: "0.12em", minHeight: 56, paddingInlineEnd: 44 }}
            />
            <span style={{ position: "absolute", insetInlineEnd: 14, top: "50%", transform: "translateY(-50%)", display: "grid" }} aria-hidden>
              {lookup.state === "loading" ? <span className="spinner" /> : found ? <span style={{ color: "var(--green)", display: "grid" }}><IconCheck size={20} /></span> : null}
            </span>
          </div>
        )}
      </Field>
      <div aria-live="polite">
        {lookup.state === "not_found" && <div style={{ marginTop: "var(--s3)" }}><Notice kind="warn">{t("addr.notFound", { c: code })}</Notice></div>}
        {lookup.state === "unavailable" && <div style={{ marginTop: "var(--s3)" }}><Notice>{t("addr.unavailable")}</Notice></div>}
      </div>

      {found && (
        <div style={{ marginTop: "var(--s3)", padding: "var(--s3) var(--s4)", background: "var(--tile)", borderRadius: "var(--r)" }}>
          <div className="small" dir="auto" style={{ whiteSpace: "pre-line" }}>{formatAddress({ ...a, recipient: "", notes: null }, locale).trim()}</div>
          <button type="button" className="link" style={{ marginTop: "var(--s2)" }} onClick={() => setManual(true)}>{t("addr.notRight")}</button>
        </div>
      )}
      {!manual && !found && (
        <button type="button" className="link" style={{ marginTop: "var(--s3)" }} onClick={() => setManual(true)}>{t("addr.dontKnow")}</button>
      )}

      {manual && (
        <div style={{ marginTop: "var(--s5)", paddingTop: "var(--s4)", borderTop: "1px solid var(--line)" }}>
          <Field label={t("account.city")} error={show("city")}>
            {(id, d) => <CitySelect id={id} value={a.city} onChange={(v) => { up("city", v); blur("city")(); }} describedBy={d} invalid={!!show("city")} />}
          </Field>
          {text("district", "addr.district", { auto: "address-level3", max: 60 })}
          {text("street", "addr.street", { auto: "address-line1", max: 80 })}
          <div className="grid" style={{ marginTop: "var(--s4)" }}>
            <div>{num("buildingNo", "addr.building", 4, "addr.buildingHint")}</div>
            <div>{num("postalCode", "addr.postal", 5, "addr.postalHint")}</div>
          </div>
          <div style={{ marginTop: "var(--s4)" }}>{num("additionalNo", "addr.additional", 4, "addr.additionalHint", true)}</div>
        </div>
      )}

      {(found || manual) && (
        <div style={{ marginTop: "var(--s5)" }}>
          {text("recipient", "addr.recipient", { hint: "addr.recipientHint", auto: "name", max: 60 })}
          <Field label={t("addr.notes")} hint={t("addr.notesHint")} optional>
            {(id, d) => <input id={id} className="input" value={a.notes ?? ""} onChange={(e) => up("notes", e.target.value)} aria-describedby={d} maxLength={120} dir="auto" />}
          </Field>
        </div>
      )}

      {error && <div style={{ marginTop: "var(--s3)" }}><Notice kind="bad">{error}</Notice></div>}
      {(found || manual) && (
        <div className="row" style={{ marginTop: "var(--s5)" }}>
          <AsyncButton
            className="btn primary"
            onClick={async () => {
              setTouched(Object.fromEntries(Object.keys(EMPTY_ADDRESS).map((k) => [k, true])));
              if (!valid) return;
              setError(null);
              try {
                await api("/api/me/address", { method: "PUT", body: { ...a, additionalNo: a.additionalNo || null, shortCode: a.shortCode || (SHORT_CODE.test(code) ? code : null), notes: a.notes?.trim() || null } });
                toast(t("common.saved"));
                onDone();
              } catch (e) {
                setError(errText(e));
              }
            }}
          >
            {t("common.save")}
          </AsyncButton>
          {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>{t("profile.cancel")}</button>}
        </div>
      )}
      {!found && !manual && onCancel && (
        <div className="row" style={{ marginTop: "var(--s4)" }}><button type="button" className="btn ghost" onClick={onCancel}>{t("profile.cancel")}</button></div>
      )}
    </div>
  );
}

function PayoutForm({ onDone }: { onDone: () => void }) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const [holder, setHolder] = useState("");
  const [iban, setIban] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reauth = useReauth();
  const check = checkIban(iban);
  const ibanMsg =
    check.state === "bad_format" ? t("iban.badFormat") : check.state === "bad_checksum" ? t("iban.badChecksum") : null;
  const holderOk = holder.trim().split(/\s+/).length >= 2 && !/\d/.test(holder);
  return (
    <div className="card">
      <div className="small muted" style={{ marginBottom: "var(--s4)" }}>{t("payout.intro")}</div>
      <Field label={t("payout.holder")} hint={t("payout.holderHint")}>
        {(id, d) => <input id={id} className="input" value={holder} onChange={(e) => setHolder(e.target.value)} aria-describedby={d} autoComplete="name" maxLength={80} dir="auto" autoFocus />}
      </Field>
      <Field label={t("payout.iban")} hint={t("payout.ibanHint")} error={ibanMsg}>
        {(id, d) => (
          <input
            id={id}
            className="input ltr num"
            inputMode="text"
            placeholder="SA00 0000 0000 0000 0000 0000"
            value={iban}
            onChange={(e) => setIban(formatIban(e.target.value))}
            aria-describedby={d}
            aria-invalid={!!ibanMsg || undefined}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            style={{ fontVariantNumeric: "tabular-nums", paddingInline: "var(--s3)" }}
          />
        )}
      </Field>
      {(check.bank || check.state === "ok") && (
        <div className="small" style={{ marginTop: "var(--s2)", color: check.state === "ok" ? "var(--green)" : "var(--grey)" }} aria-live="polite">
          {check.state === "ok" && <IconCheck size={14} />} {check.bank ? check.bank[locale] : t("profile.bankUnknown")}
          {check.state === "ok" && ` · ${t("iban.ok")}`}
        </div>
      )}
      <label className="check-row" style={{ marginTop: "var(--s4)" }}>
        <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
        <span className="small">{t("payout.confirm")}</span>
      </label>
      {error && <div style={{ marginTop: "var(--s3)" }}><Notice kind="bad">{error}</Notice></div>}
      {reauth.prompt ? (
        <div style={{ marginTop: "var(--s4)" }}>{reauth.prompt}</div>
      ) : (
        <FormActions
          onCancel={onDone}
          disabled={!holderOk || check.state !== "ok" || !confirm}
          onSave={() =>
            reauth.guard(async () => {
              await api("/api/me/payout", { method: "PUT", body: { holderName: holder, iban, confirm: true } });
              toast(t("payout.saved"));
              onDone();
            }, setError)
          }
        />
      )}
    </div>
  );
}

type ReauthChallenge = { challengeId: string; sentTo: string; devCode?: string };

/**
 * Sign-in details and the payout account change only after a fresh code to the account's own e-mail or phone.
 * `guard(action, setError)` runs the action; when the server asks to confirm it's you, it sends that code, shows
 * `prompt` in place of the form, and runs the action again once the code is confirmed. Other errors go to setError.
 */
function useReauth() {
  const { t } = useI18n();
  const [pending, setPending] = useState<(ReauthChallenge & { retry: () => Promise<void> }) | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  const guard = async (action: () => Promise<unknown>, onError: (msg: string | null) => void): Promise<void> => {
    onError(null);
    try {
      await action();
    } catch (e) {
      if ((e as ApiError).code !== "reauth_required") return onError(errText(e));
      try {
        const ch = await api<ReauthChallenge>("/api/me/reauth/send", { body: {} });
        setCode("");
        setError(null);
        setPending({ ...ch, retry: () => guard(action, onError) });
      } catch (e2) {
        onError(errText(e2));
      }
    }
  };

  const prompt = pending && (
    <div className="card" role="group" aria-label={t("reauth.title")}>
      <Field label={t("reauth.title")} hint={t("reauth.intro", { to: pending.sentTo })} error={error}>
        {(id, d) => (
          <input id={id} className="input otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(onlyDigits(e.target.value, 6))} aria-describedby={d} aria-invalid={!!error || undefined} autoFocus />
        )}
      </Field>
      {pending.devCode && <Notice kind="warn">{t("signin.devCode", { c: pending.devCode })}</Notice>}
      <div className="row" style={{ marginTop: "var(--s3)" }}>
        <AsyncButton
          className="btn primary sm"
          disabled={code.length !== 6}
          onClick={async () => {
            setError(null);
            try {
              await api("/api/me/reauth/verify", { body: { challengeId: pending.challengeId, code } });
            } catch (e) {
              return setError(errText(e));
            }
            setPending(null);
            await pending.retry();
          }}
        >
          {t("reauth.confirm")}
        </AsyncButton>
        <button type="button" className="btn ghost sm" onClick={() => setPending(null)}>{t("profile.cancel")}</button>
      </div>
    </div>
  );
  return { guard, prompt };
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
