-- 016_security: findings from the October 2026 security review.
-- Changing a sign-in e-mail or phone, or the payout IBAN, needs a fresh code to the account's current address
-- (sessions.reauth_at). Staff MFA expires (sessions.mfa_verified_at). Payouts wait after an IBAN change
-- (users.payout_changed_at), so a stolen session can't quietly redirect a seller's money.
ALTER TABLE sessions ADD COLUMN reauth_at timestamptz;
ALTER TABLE sessions ADD COLUMN mfa_verified_at timestamptz;
UPDATE sessions SET mfa_verified_at = last_seen_at WHERE mfa_verified;

ALTER TABLE users ADD COLUMN payout_changed_at timestamptz;

-- Re-checks are proven with a code sent to the account's own e-mail or phone; the challenge says which account.
ALTER TABLE otp_challenges ADD COLUMN user_id uuid REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE otp_challenges ADD COLUMN purpose text NOT NULL DEFAULT 'signin' CHECK (purpose IN ('signin', 'reauth'));
