import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { api, ApiError } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { useSession } from "../lib/session";
import { Field, Notice, PageHeader } from "../ui/kit";

export function SignIn() {
  const { t } = useI18n();
  const { refresh } = useSession();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const next = params.get("next")?.startsWith("/") ? params.get("next")! : "/";
  const [phone, setPhone] = useState("");
  const [challenge, setChallenge] = useState<{ challengeId: string; sentTo: string; devCode?: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      setChallenge(await api("/api/auth/otp/send", { body: { phone } }));
      setCode("");
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/otp/verify", { body: { challengeId: challenge!.challengeId, phone, code } });
      await refresh();
      nav(next, { replace: true });
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ maxWidth: 440, margin: "0 auto" }}>
      <PageHeader title={t("signin.title")} back />
      <p className="muted">{t("signin.why")}</p>
      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (challenge) verify();
          else send();
        }}
      >
        {!challenge ? (
          <>
            <Field label={t("signin.phone")} hint={t("signin.phoneHint")} error={error}>
              {(id, d) => (
                <input id={id} className="input ltr" type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} aria-describedby={d} aria-invalid={!!error || undefined} required />
              )}
            </Field>
            <button className="btn primary block" disabled={busy || phone.length < 6}>{t("signin.sendCode")}</button>
          </>
        ) : (
          <>
            <Field label={t("signin.code")} hint={t("signin.sentTo", { p: challenge.sentTo })} error={error}>
              {(id, d) => (
                <input
                  id={id}
                  className="input otp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/[٠-٩]/g, (x) => String(x.charCodeAt(0) - 0x0660)).replace(/\D/g, ""))}
                  aria-describedby={d}
                  aria-invalid={!!error || undefined}
                  autoFocus
                />
              )}
            </Field>
            {challenge.devCode && <Notice kind="warn">{t("signin.devCode", { c: challenge.devCode })}</Notice>}
            <button className="btn primary block" disabled={busy || code.length !== 6}>{t("signin.verify")}</button>
            <div className="row between">
              <button type="button" className="btn ghost sm" onClick={() => setChallenge(null)}>{t("signin.changeNumber")}</button>
              <button type="button" className="btn ghost sm" onClick={send} disabled={busy}>{t("signin.resend")}</button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
