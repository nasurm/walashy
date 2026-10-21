-- 015_account_deletion: people can delete their own account (Saudi PDPL). The account is anonymised rather than
-- removed: contact details, address, bank details and authenticator are erased, while orders, payments and reviews
-- stay as the records the law requires, attached to a nameless "deleted" account.
ALTER TABLE users DROP CONSTRAINT users_status_check;
ALTER TABLE users ADD CONSTRAINT users_status_check CHECK (status IN ('active', 'suspended', 'deleted'));
ALTER TABLE users ADD COLUMN deleted_at timestamptz;

ALTER TABLE users DROP CONSTRAINT users_identity_check;
ALTER TABLE users ADD CONSTRAINT users_identity_check CHECK (
  status = 'deleted' OR (phone_hash IS NOT NULL AND phone_enc IS NOT NULL) OR (email_hash IS NOT NULL AND email_enc IS NOT NULL));

-- Deleting an account removes its shop registration.
GRANT DELETE ON seller_businesses TO :app_role;
-- ...and its saved favourites, which only the owner could otherwise touch.
CREATE POLICY favorites_system ON favorites USING (app_is_system());
