import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError } from "../lib/api";
import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/messages";
import { IconAlert, IconBack, IconCheck, IconInfo, IconMinus, IconPlus, IconScan } from "./icons";

// ---------------------------------------------------------------------------
// Page chrome
// ---------------------------------------------------------------------------
export function PageHeader({ title, back, actions }: { title: string; back?: boolean | string; actions?: ReactNode }) {
  const nav = useNavigate();
  const { t } = useI18n();
  useEffect(() => {
    document.title = `${title} · Walashy`;
  }, [title]);
  return (
    <div className="row" style={{ margin: "var(--s2) 0 var(--s4)", minHeight: 44 }}>
      {back && (
        <button className="icon-btn" aria-label={t("nav.back")} onClick={() => (typeof back === "string" ? nav(back) : nav(-1))} style={{ marginInlineStart: -10 }}>
          <IconBack />
        </button>
      )}
      <h1 style={{ font: "650 26px/1.2 var(--font-display)", margin: 0, flex: 1, letterSpacing: "-0.015em" }}>{title}</h1>
      {actions}
    </div>
  );
}

// ---------------------------------------------------------------------------
// States: every screen shows one of loading / error / empty / content.
// ---------------------------------------------------------------------------
export function Loading({ rows = 3 }: { rows?: number }) {
  const { t } = useI18n();
  return (
    <div aria-busy="true" aria-live="polite" className="stack">
      <span className="sr-only">{t("state.loading")}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton" style={{ height: i === 0 ? 120 : 64 }} />
      ))}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: ApiError | Error | null; onRetry?: () => void }) {
  const { t } = useI18n();
  return (
    <div className="state" role="alert">
      <IconAlert size={32} />
      <h2>{t("state.error")}</h2>
      <p>{error?.message}</p>
      {onRetry && (
        <button className="btn" onClick={onRetry}>
          {t("state.retry")}
        </button>
      )}
    </div>
  );
}

export function Empty({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="state">
      <IconScan size={36} />
      <h2>{title}</h2>
      {body && <p>{body}</p>}
      {action}
    </div>
  );
}

export function Notice({ kind = "info", children }: { kind?: "info" | "warn" | "bad" | "good"; children: ReactNode }) {
  const Icon = kind === "good" ? IconCheck : kind === "info" ? IconInfo : IconAlert;
  return (
    <div className={`notice ${kind === "info" ? "" : kind}`} role={kind === "bad" ? "alert" : undefined}>
      <Icon size={20} />
      <div>{children}</div>
    </div>
  );
}

export function SandboxBanner({ show = true }: { show?: boolean }) {
  const { t } = useI18n();
  return show ? <div className="sandbox-banner">{t("common.sandbox")}</div> : null;
}

// ---------------------------------------------------------------------------
// Toasts (confirm what just happened, using the same verb as the button)
// ---------------------------------------------------------------------------
const ToastCtx = createContext<(msg: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback((m: string) => {
    setMsg(m);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMsg(null), 3200);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <div aria-live="polite">{msg && <div className="toast">{msg}</div>}</div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---------------------------------------------------------------------------
// Form controls
// ---------------------------------------------------------------------------
export function Field({ label, hint, error, children, optional }: { label: string; hint?: string; error?: string | null; optional?: boolean; children: (id: string, describedBy?: string) => ReactNode }) {
  const id = useId();
  const { t } = useI18n();
  const hintId = hint ? `${id}-hint` : undefined;
  const errId = error ? `${id}-err` : undefined;
  return (
    <div className="field">
      <label htmlFor={id}>
        {label} {optional && <span className="muted small">({t("common.optional")})</span>}
      </label>
      {children(id, [hintId, errId].filter(Boolean).join(" ") || undefined)}
      {hint && <div id={hintId} className="hint">{hint}</div>}
      {error && <div id={errId} className="error">{error}</div>}
    </div>
  );
}

export function MoneyInput({ id, value, onChange, currency, describedBy, invalid }: { id?: string; value: number | null; onChange: (cents: number | null) => void; currency: string; describedBy?: string; invalid?: boolean }) {
  const [text, setText] = useState(value != null ? String(value / 100) : "");
  useEffect(() => {
    if (value != null && Math.round(Number(text) * 100) !== value) setText(String(value / 100));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <div className="input-group">
      <span className="addon">{currency}</span>
      <input
        id={id}
        className="input num"
        inputMode="decimal"
        dir="ltr"
        value={text}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onChange={(e) => {
          const raw = e.target.value.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[^\d.]/g, "");
          setText(raw);
          const n = Number(raw);
          onChange(raw && Number.isFinite(n) ? Math.round(n * 100) : null);
        }}
      />
    </div>
  );
}

export function QtyStepper({ value, min = 1, max, onChange, label }: { value: number; min?: number; max?: number; onChange: (n: number) => void; label: string }) {
  const clamp = (n: number) => Math.max(min, max ? Math.min(max, n) : n);
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" aria-label="−" onClick={() => onChange(clamp(value - 1))} disabled={value <= min}>
        <IconMinus size={18} />
      </button>
      <input
        aria-label={label}
        inputMode="numeric"
        dir="ltr"
        value={value}
        onChange={(e) => {
          const n = parseInt(e.target.value.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)), 10);
          if (!Number.isNaN(n)) onChange(clamp(n));
        }}
      />
      <button type="button" aria-label="+" onClick={() => onChange(clamp(value + 1))} disabled={!!max && value >= max}>
        <IconPlus size={18} />
      </button>
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="switch" onClick={() => onChange(!checked)} />;
}

export function Choice({ selected, onClick, title, hint, icon }: { selected: boolean; onClick: () => void; title: string; hint?: string; icon?: ReactNode }) {
  return (
    <button type="button" className="choice" aria-pressed={selected} onClick={onClick}>
      {icon}
      <strong>{title}</strong>
      {hint && <span>{hint}</span>}
    </button>
  );
}

/** Button that shows progress and prevents double submits. */
export function AsyncButton({ onClick, children, className = "btn primary", disabled, busyLabel }: { onClick: () => Promise<unknown>; children: ReactNode; className?: string; disabled?: boolean; busyLabel?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={className}
      disabled={disabled || busy}
      aria-busy={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await onClick();
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? (
        <>
          <span className="spinner" aria-hidden /> {busyLabel ?? children}
        </>
      ) : (
        children
      )}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Domain bits
// ---------------------------------------------------------------------------
export function CondTag({ c }: { c: string | null }) {
  const { t } = useI18n();
  if (!c) return null;
  return <span className={`tag ${c === "new" || c === "like_new" ? "good" : c === "for_parts" ? "bad" : ""}`}>{t(`cond.${c}` as MessageKey)}</span>;
}

export type PublicSpec = { key: string; label: string; value: string; fromAboutScreen?: boolean };

/** Signature element: the device's own "About" screen, as a grouped list. */
export function SpecList({ specs, aiAssisted }: { specs: PublicSpec[]; aiAssisted?: boolean }) {
  const { t } = useI18n();
  return (
    <section className="spec-list" aria-label={t("spec.aboutThisDevice")}>
      <div className="head">
        <span>{t("spec.aboutThisDevice")}</span>
        {aiAssisted && (
          <span className="row" style={{ gap: 4, color: "var(--action)" }} title={t("listing.aiAssisted")}>
            <IconScan size={16} /> {t("spec.fromAboutShort")}
          </span>
        )}
      </div>
      {specs.map((s) => (
        <div className="spec-row" key={s.key}>
          <span className="k">{t(`spec.${s.key}` as MessageKey) ?? s.label}</span>
          <span className="v" dir="auto">{s.value}</span>
          {s.fromAboutScreen && (
            <span className="src" title={t("spec.fromAbout")} aria-label={t("spec.fromAbout")}>
              <IconScan size={16} />
            </span>
          )}
        </div>
      ))}
    </section>
  );
}

export type ListingSummary = {
  id: string;
  title: string;
  priceCents: number;
  currency: string;
  condition: string;
  coverUrl: string | null;
  city: string;
  quantityAvailable: number;
  seller: { displayName: string; verified: boolean; rating: number | null; reviewCount: number };
  quote?: { quantity: number; totalCents: number; deliveryFeeCents: number; fulfillment: string };
};

export function ListingCard({ l }: { l: ListingSummary }) {
  const { t, money } = useI18n();
  const multi = l.quote && l.quote.quantity > 1;
  return (
    <Link to={`/l/${l.id}`} className="lcard">
      {l.coverUrl ? <img className="thumb" src={l.coverUrl} alt="" loading="lazy" /> : <div className="thumb" />}
      <div className="body">
        <div className="price">{money(l.priceCents, l.currency)}</div>
        {multi && (
          <div className="tiny muted num">
            {t("browse.totalFor", { total: money(l.quote!.totalCents, l.currency), n: l.quote!.quantity })}
            {l.quote!.deliveryFeeCents > 0 && ` · ${t("browse.inclDelivery")}`}
          </div>
        )}
        <div className="title" dir="auto">{l.title}</div>
        <div className="row wrap" style={{ gap: 6 }}>
          <CondTag c={l.condition} />
          {l.seller.verified && <span className="tag good">{t("browse.verified")}</span>}
        </div>
        <div className="tiny muted" dir="auto">
          {l.city}
          {l.seller.rating ? ` · ${l.seller.rating} ★` : ""}
        </div>
      </div>
    </Link>
  );
}

export function ConfirmDialog({ open, title, body, confirmLabel, onConfirm, onClose, tone = "primary" }: { open: boolean; title: string; body: ReactNode; confirmLabel: string; onConfirm: () => Promise<unknown>; onClose: () => void; tone?: "primary" | "offer" }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = useI18n();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} style={{ border: 0, borderRadius: "var(--r-lg)", padding: "var(--s5)", maxWidth: 420, width: "calc(100% - 32px)", background: "var(--surface)", color: "var(--ink)", boxShadow: "var(--shadow-2)" }}>
      <h2 style={{ font: "650 20px/1.3 var(--font-display)", margin: "0 0 var(--s3)" }}>{title}</h2>
      <div style={{ marginBottom: "var(--s5)" }}>{body}</div>
      <div className="stack">
        <AsyncButton className={`btn ${tone} block`} onClick={async () => { await onConfirm(); onClose(); }}>
          {confirmLabel}
        </AsyncButton>
        <button className="btn block ghost" onClick={onClose}>
          {t("common.cancel")}
        </button>
      </div>
    </dialog>
  );
}
