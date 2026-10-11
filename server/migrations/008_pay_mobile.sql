-- 008_pay_mobile: a contact mobile for payment pages. Some providers (Paylink) put the payer's mobile on the
-- invoice. Accounts without a verified phone (e-mail sign-in) give one here; it's never used to sign in.
-- Encrypted like every other contact detail, readable only by the owner and the platform.

ALTER TABLE users ADD COLUMN pay_mobile_enc text;
