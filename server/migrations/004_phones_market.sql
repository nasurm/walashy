-- 004_phones_market: phones-first marketplace.
-- * products carry the current new (retail) price, so listings can show what a buyer saves;
-- * Arabic is the default language for new accounts (Saudi market);
-- * brand search gets an index.

ALTER TABLE products ADD COLUMN new_price_cents int CHECK (new_price_cents > 0);
CREATE POLICY products_update ON products FOR UPDATE USING (app_is_system());

ALTER TABLE users ALTER COLUMN locale SET DEFAULT 'ar';

CREATE INDEX listings_brand_idx ON listings (lower(brand)) WHERE status = 'active';
CREATE INDEX listings_product_active_idx ON listings (product_id, price_cents) WHERE status = 'active';
