import { useRef, useState } from "react";
import { api, ApiError, upload } from "../../lib/api";
import { useSession } from "../../lib/session";
import { useAsync } from "../../lib/useAsync";
import { IconChevronDown, IconChevronUp, IconPlus } from "../../ui/icons";
import { AsyncButton, ConfirmDialog, ErrorState, useToast } from "../../ui/kit";
import { BannerSlide, type Slide } from "../../ui/Banners";
import { Drawer, useA } from "./ui";
import type { AKey } from "./strings";

// The home page slideshow: what's on now, what's scheduled, and an editor that previews each slide exactly
// as the store will show it, in Arabic and English.

type Banner = Slide & { startsAt: string | null; endsAt: string | null; visible: boolean; hasImage: { ar: boolean; en: boolean } };
type Form = {
  titleAr: string; titleEn: string; subtitleAr: string; subtitleEn: string; ctaAr: string; ctaEn: string;
  link: string; theme: Slide["theme"]; showText: boolean; startsAt: string; endsAt: string; visible: boolean;
};

const STATUS_KEY: Record<ReturnType<typeof statusOf>, AKey> = { live: "bn.status.live", scheduled: "bn.status.scheduled", ended: "bn.status.ended", hidden: "bn.status.hidden" };
const THEME_KEY: Record<Slide["theme"], AKey> = { ink: "bn.theme.ink", green: "bn.theme.green", light: "bn.theme.light" };
const EMPTY: Form = { titleAr: "", titleEn: "", subtitleAr: "", subtitleEn: "", ctaAr: "", ctaEn: "", link: "/", theme: "ink", showText: true, startsAt: "", endsAt: "", visible: true };
// Where a banner usually points; any path inside the store works.
const LINKS = ["/", "/sell/new", "/welcome", "/?sort=savings", "/?brand=Apple", "/?brand=Samsung", "/?maxPrice=100000"];

/** datetime-local works in local time without a zone; the API wants ISO with one. */
const toLocal = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "");
const toIso = (local: string) => (local ? new Date(local).toISOString() : null);

function statusOf(b: Banner): "live" | "scheduled" | "ended" | "hidden" {
  const now = Date.now();
  if (!b.visible) return "hidden";
  if (b.startsAt && new Date(b.startsAt).getTime() > now) return "scheduled";
  if (b.endsAt && new Date(b.endsAt).getTime() <= now) return "ended";
  return "live";
}

export function Banners() {
  const { ta, locale, day } = useA();
  const { me } = useSession();
  const canEdit = me?.staffRole === "admin";
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api<{ banners: Banner[] }>("/api/admin/banners"), []);
  const [editing, setEditing] = useState<Banner | "new" | null>(null);
  const [deleting, setDeleting] = useState<Banner | null>(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const list = data?.banners ?? [];
  const live = list.filter((b) => statusOf(b) === "live").length;

  const run = async (fn: () => Promise<unknown>) => {
    try { await fn(); await reload(); } catch (e) { toast(ta("failed", { m: (e as ApiError).message })); }
  };
  const move = (i: number, by: -1 | 1) => {
    const ids = list.map((b) => b.id);
    [ids[i], ids[i + by]] = [ids[i + by]!, ids[i]!];
    return run(() => api("/api/admin/banners-order", { method: "PUT", body: { ids } }));
  };

  return (
    <div className={`admin-page${loading ? " is-loading" : ""}`}>
      <div className="admin-head">
        <h1>{ta("banners")}</h1>
        {canEdit && <button className="btn primary" onClick={() => setEditing("new")}><IconPlus size={16} /> {ta("bn.new")}</button>}
      </div>
      <p className="muted small">{live ? ta("bn.liveCount", { n: live }) : ta("bn.builtInNote")}</p>

      <ol className="bn-list">
        {list.map((b, i) => {
          const st = statusOf(b);
          return (
            <li key={b.id} className={`bn-item${st === "live" ? "" : " dim"}`}>
              <div className="bn-preview" aria-hidden><BannerSlide slide={b} locale={locale} active={false} /></div>
              <div className="bn-info">
                <div className="row wrap">
                  <span className={`pill${st === "live" ? " good" : st === "scheduled" ? " warn" : ""}`}>{ta(STATUS_KEY[st])}</span>
                  <b dir="auto">{b.title[locale] || b.title[locale === "ar" ? "en" : "ar"]}</b>
                </div>
                <span className="small muted">
                  {b.startsAt || b.endsAt ? ta("bn.dates", { from: b.startsAt ? day(b.startsAt) : ta("bn.now"), to: b.endsAt ? day(b.endsAt) : ta("bn.noEnd") }) : ta("bn.always")}
                  {" · "}<code className="ltr">{b.link}</code>
                </span>
                {canEdit && (
                  <div className="row wrap">
                    <button className="btn sm" onClick={() => setEditing(b)}>{ta("edit")}</button>
                    <button className="btn sm ghost" onClick={() => run(() => api(`/api/admin/banners/${b.id}`, { method: "PATCH", body: { visible: !b.visible } }))}>
                      {b.visible ? ta("bn.hide") : ta("bn.show")}
                    </button>
                    <button className="icon-btn sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label={ta("catalog.up")}><IconChevronUp size={18} /></button>
                    <button className="icon-btn sm" disabled={i === list.length - 1} onClick={() => move(i, 1)} aria-label={ta("catalog.down")}><IconChevronDown size={18} /></button>
                    <button className="btn sm ghost text-bad" onClick={() => setDeleting(b)}>{ta("catalog.delete")}</button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {!loading && !list.length && <p className="muted">{ta("bn.empty")}</p>}

      {editing && (
        <Editor
          banner={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async (keepOpen) => { await reload(); if (!keepOpen) setEditing(null); toast(ta("saved")); }}
          reloadOnly={reload}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        title={ta("bn.deleteTitle")}
        body={ta("bn.deleteBody")}
        confirmLabel={ta("catalog.delete")}
        onClose={() => setDeleting(null)}
        onConfirm={() => run(() => api(`/api/admin/banners/${deleting!.id}`, { method: "DELETE" })).then(() => setDeleting(null))}
      />
    </div>
  );
}

function Editor({ banner, onClose, onSaved, reloadOnly }: { banner: Banner | null; onClose: () => void; onSaved: (keepOpen: boolean) => Promise<void>; reloadOnly: () => Promise<void> }) {
  const { ta } = useA();
  const toast = useToast();
  const [id, setId] = useState<string | null>(banner?.id ?? null);
  const [f, setF] = useState<Form>(
    banner
      ? {
          titleAr: banner.title.ar, titleEn: banner.title.en, subtitleAr: banner.subtitle.ar, subtitleEn: banner.subtitle.en, ctaAr: banner.cta.ar, ctaEn: banner.cta.en,
          link: banner.link, theme: banner.theme, showText: banner.showText, startsAt: toLocal(banner.startsAt), endsAt: toLocal(banner.endsAt), visible: banner.visible,
        }
      : EMPTY,
  );
  const [images, setImages] = useState<Slide["image"]>(banner?.image ?? { ar: null, en: null });
  const [lang, setLang] = useState<"ar" | "en">("ar");
  const [err, setErr] = useState<string | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((s) => ({ ...s, [k]: v }));

  const preview: Slide = {
    id: id ?? "preview",
    title: { ar: f.titleAr, en: f.titleEn },
    subtitle: { ar: f.subtitleAr, en: f.subtitleEn },
    cta: { ar: f.ctaAr, en: f.ctaEn },
    link: "#",
    theme: f.theme,
    showText: f.showText,
    image: images,
  };
  const body = { ...f, startsAt: toIso(f.startsAt), endsAt: toIso(f.endsAt) };
  const save = async (keepOpen = false) => {
    setErr(null);
    try {
      if (id) await api(`/api/admin/banners/${id}`, { method: "PUT", body });
      else setId((await api<{ id: string }>("/api/admin/banners", { body })).id);
      await onSaved(keepOpen);
      return true;
    } catch (e) {
      setErr((e as ApiError).message);
      return false;
    }
  };

  return (
    <Drawer open wide title={banner ? ta("bn.edit") : ta("bn.new")} onClose={onClose}>
      <div className="stack-lg">
        <div className="bn-editor-preview">
          <div className="row between">
            <span className="small muted">{ta("bn.preview")}</span>
            <div className="seg" role="tablist">
              {(["ar", "en"] as const).map((l) => (
                <button key={l} role="tab" aria-selected={lang === l} aria-pressed={lang === l} onClick={() => setLang(l)}>{l === "ar" ? "العربية" : "English"}</button>
              ))}
            </div>
          </div>
          <div dir={lang === "ar" ? "rtl" : "ltr"} lang={lang}><BannerSlide slide={preview} locale={lang} active={false} /></div>
        </div>

        <section className="stack">
          <h3>{ta("bn.pictures")}</h3>
          <p className="small muted">{ta("bn.picturesHint")}</p>
          <div className="bn-pics">
            {(["ar", "en"] as const).map((l) => (
              <PicturePicker
                key={l} lang={l} url={images[l]?.small ?? null} bannerId={id}
                onChange={async () => {
                  await reloadOnly();
                  const fresh = (await api<{ banners: Banner[] }>("/api/admin/banners")).banners.find((b) => b.id === id);
                  if (fresh) setImages(fresh.image);
                }}
                onError={(m) => toast(ta("failed", { m }))}
              />
            ))}
          </div>
          {images.ar || images.en ? (
            <label className="check-row">
              <input type="checkbox" checked={f.showText} onChange={(e) => set("showText", e.target.checked)} />
              <span>{ta("bn.showText")}</span>
            </label>
          ) : null}
        </section>

        <section className="stack">
          <h3>{ta("bn.words")}</h3>
          <div className="bn-grid">
            <Field label={ta("bn.titleAr")} value={f.titleAr} onChange={(v) => set("titleAr", v)} dir="rtl" max={80} />
            <Field label={ta("bn.titleEn")} value={f.titleEn} onChange={(v) => set("titleEn", v)} dir="ltr" max={80} />
            <Field label={ta("bn.subtitleAr")} value={f.subtitleAr} onChange={(v) => set("subtitleAr", v)} dir="rtl" max={160} />
            <Field label={ta("bn.subtitleEn")} value={f.subtitleEn} onChange={(v) => set("subtitleEn", v)} dir="ltr" max={160} />
            <Field label={ta("bn.ctaAr")} value={f.ctaAr} onChange={(v) => set("ctaAr", v)} dir="rtl" max={30} />
            <Field label={ta("bn.ctaEn")} value={f.ctaEn} onChange={(v) => set("ctaEn", v)} dir="ltr" max={30} />
          </div>
          <p className="small muted">{ta("bn.titleHint")}</p>
        </section>

        <section className="stack">
          <h3>{ta("bn.linkAndLook")}</h3>
          <label className="field">
            <span className="label">{ta("bn.link")}</span>
            <input className="input" dir="ltr" list="bn-links" value={f.link} onChange={(e) => set("link", e.target.value)} />
            <datalist id="bn-links">{LINKS.map((l) => <option key={l} value={l} />)}</datalist>
            <span className="small muted">{ta("bn.linkHint")}</span>
          </label>
          <div className="field">
            <span className="label">{ta("bn.theme")}</span>
            <div className="row wrap" role="radiogroup" aria-label={ta("bn.theme")}>
              {(["ink", "green", "light"] as const).map((th) => (
                <button key={th} type="button" role="radio" aria-checked={f.theme === th} className={`bn-swatch theme-${th}${f.theme === th ? " on" : ""}`} onClick={() => set("theme", th)}>
                  {ta(THEME_KEY[th])}
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="stack">
          <h3>{ta("bn.when")}</h3>
          <div className="bn-grid">
            <label className="field"><span className="label">{ta("bn.starts")}</span><input className="input" type="datetime-local" value={f.startsAt} onChange={(e) => set("startsAt", e.target.value)} /></label>
            <label className="field"><span className="label">{ta("bn.ends")}</span><input className="input" type="datetime-local" value={f.endsAt} onChange={(e) => set("endsAt", e.target.value)} /></label>
          </div>
          <p className="small muted">{ta("bn.whenHint")}</p>
          <label className="check-row">
            <input type="checkbox" checked={f.visible} onChange={(e) => set("visible", e.target.checked)} />
            <span>{ta("bn.visible")}</span>
          </label>
        </section>

        {err && <div className="small text-bad" role="alert">{err}</div>}
        <div className="row">
          {/* A new banner stays open after its first save, so its pictures can be added right away. */}
          <AsyncButton className="btn primary" onClick={() => save(!id)}>{id ? ta("save") : ta("bn.saveAndPics")}</AsyncButton>
          <button className="btn ghost" onClick={onClose}>{ta("cancel")}</button>
        </div>
      </div>
    </Drawer>
  );
}

function Field({ label, value, onChange, dir, max }: { label: string; value: string; onChange: (v: string) => void; dir: "rtl" | "ltr"; max: number }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      <input className="input" dir={dir} maxLength={max} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** One picture per language, uploaded as soon as it's chosen. A new banner is saved first. */
function PicturePicker({ lang, url, bannerId, onChange, onError }: {
  lang: "ar" | "en"; url: string | null; bannerId: string | null; onChange: () => Promise<void>; onError: (m: string) => void;
}) {
  const { ta } = useA();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="bn-pic">
      <span className="label">{ta(lang === "ar" ? "bn.picAr" : "bn.picEn")}</span>
      <div className="bn-pic-box">{url ? <img src={url} alt="" /> : <span className="small muted">{ta("bn.noPic")}</span>}</div>
      {!bannerId && <span className="tiny muted">{ta("bn.saveFirst")}</span>}
      <div className="row wrap">
        <input
          ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            if (!bannerId) return;
            setBusy(true);
            try { await upload(`/api/admin/banners/${bannerId}/image/${lang}`, file); await onChange(); } catch (err) { onError((err as ApiError).message); } finally { setBusy(false); }
          }}
        />
        <button type="button" className="btn sm" disabled={busy || !bannerId} onClick={() => input.current?.click()}>{busy ? ta("bn.uploading") : url ? ta("bn.replace") : ta("bn.choose")}</button>
        {url && bannerId && (
          <button type="button" className="btn sm ghost" disabled={busy} onClick={async () => {
            try { await api(`/api/admin/banners/${bannerId}/image/${lang}`, { method: "DELETE" }); await onChange(); } catch (err) { onError((err as ApiError).message); }
          }}>{ta("bn.remove")}</button>
        )}
      </div>
    </div>
  );
}
