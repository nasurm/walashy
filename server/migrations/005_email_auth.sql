-- 005_email_auth: sign up and sign in with an e-mail code, as well as (or instead of) a phone code.
-- An account needs at least one of the two. Like phone numbers, e-mail addresses are stored as an
-- HMAC lookup hash plus AES-256-GCM ciphertext and are never shown to other users.

ALTER TABLE users ALTER COLUMN phone_hash DROP NOT NULL;
ALTER TABLE users ALTER COLUMN phone_enc DROP NOT NULL;
ALTER TABLE users ALTER COLUMN phone_last4 DROP NOT NULL;
ALTER TABLE users ADD COLUMN email_hash text UNIQUE;
ALTER TABLE users ADD COLUMN email_enc text;
ALTER TABLE users ADD CONSTRAINT users_identity_check CHECK (
  (phone_hash IS NOT NULL AND phone_enc IS NOT NULL) OR (email_hash IS NOT NULL AND email_enc IS NOT NULL));

ALTER TABLE otp_challenges ALTER COLUMN phone_hash DROP NOT NULL;
ALTER TABLE otp_challenges ADD COLUMN email_hash text;
ALTER TABLE otp_challenges ADD CONSTRAINT otp_challenges_target_check CHECK (num_nonnulls(phone_hash, email_hash) = 1);
CREATE INDEX otp_challenges_email_idx ON otp_challenges (email_hash, created_at DESC) WHERE email_hash IS NOT NULL;
