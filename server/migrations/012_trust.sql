-- 012_trust: shop registration details and recorded IMEIs.
-- Shops give their commercial registration (CR) and VAT number when asking to be verified; staff check them against
-- the Ministry of Commerce and ZATCA records, and verified shops show them on their page, as Saudi e-commerce rules expect.
-- Sellers can record a phone's IMEI: kept encrypted, matched by a keyed hash, and never shown in full to buyers.

CREATE TABLE seller_businesses (
  user_id       uuid PRIMARY KEY REFERENCES users(id),
  business_name text NOT NULL CHECK (char_length(business_name) BETWEEN 2 AND 120),
  cr_number     text NOT NULL CHECK (cr_number ~ '^[1-7][0-9]{9}$'),
  vat_number    text CHECK (vat_number IS NULL OR vat_number ~ '^3[0-9]{13}3$'),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE seller_businesses ENABLE ROW LEVEL SECURITY;
-- Public: buyers see a shop's registration on its page.
CREATE POLICY seller_businesses_read ON seller_businesses FOR SELECT USING (true);
CREATE POLICY seller_businesses_write ON seller_businesses FOR ALL USING (user_id = app_uid() OR app_is_system())
  WITH CHECK (user_id = app_uid() OR app_is_system());
GRANT SELECT, INSERT, UPDATE ON seller_businesses TO :app_role;

ALTER TABLE listings
  ADD COLUMN imei_enc   text,
  ADD COLUMN imei_hash  text,
  ADD COLUMN imei_last4 text CHECK (imei_last4 ~ '^[0-9]{4}$');
CREATE INDEX listings_imei_hash_idx ON listings (imei_hash) WHERE imei_hash IS NOT NULL;
