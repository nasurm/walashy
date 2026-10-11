-- 006_profile: a fuller profile. A saved delivery address (Saudi National Address) that prefills
-- checkout, and payout details (IBAN) for sellers. Both are private to the account owner and stored
-- encrypted (AES-256-GCM, JSON inside); only the last 4 IBAN digits are kept in clear for display.

ALTER TABLE users ADD COLUMN address_enc text;
ALTER TABLE users ADD COLUMN payout_enc text;
ALTER TABLE users ADD COLUMN iban_last4 text CHECK (iban_last4 ~ '^\d{4}$');
