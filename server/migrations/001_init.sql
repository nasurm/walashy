-- 001_init: core schema, constraints, indexes and row-level security.
-- Runs as the database owner. The runtime role (APP_DB_USER, substituted as :app_role by the
-- migration runner) does not own these tables, so every policy below applies to it.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------------------------------------------------------------------------
-- Request context. The server sets these per transaction with set_config(..., true).
-- ---------------------------------------------------------------------------
CREATE FUNCTION app_uid() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION app_staff_role() RETURNS text LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.staff_role', true), '') $$;

CREATE FUNCTION app_is_system() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.system', true), '') = 'on' $$;

CREATE FUNCTION app_is_staff() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app_staff_role() IS NOT NULL $$;

CREATE FUNCTION app_staff_in(roles text[]) RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app_staff_role() = ANY(roles) $$;

CREATE FUNCTION condition_rank(c text) RETURNS int LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE c WHEN 'new' THEN 5 WHEN 'like_new' THEN 4 WHEN 'good' THEN 3
                WHEN 'fair' THEN 2 WHEN 'for_parts' THEN 1 ELSE 0 END $$;

-- ---------------------------------------------------------------------------
-- Users, auth, sessions
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_hash     text NOT NULL UNIQUE,          -- HMAC(pepper, E.164) for lookup
  phone_enc      text NOT NULL,                 -- AES-256-GCM ciphertext; never sent to other users
  phone_last4    text NOT NULL,
  display_name   text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 40),
  city           text CHECK (char_length(city) <= 60),
  staff_role     text CHECK (staff_role IN ('moderator', 'support', 'finance', 'admin')),
  seller_status  text NOT NULL DEFAULT 'unverified'
                 CHECK (seller_status IN ('unverified', 'pending', 'verified', 'rejected')),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  totp_secret_enc text,
  totp_enabled   boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE otp_challenges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_hash  text NOT NULL,
  code_hash   text,                -- null when the provider (e.g. Twilio Verify) holds the code
  provider    text NOT NULL,
  attempts    int NOT NULL DEFAULT 0,
  expires_at  timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX otp_challenges_phone_idx ON otp_challenges (phone_hash, created_at DESC);

CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   text NOT NULL UNIQUE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mfa_verified boolean NOT NULL DEFAULT false,
  ip           text,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE rate_limits (
  key          text NOT NULL,
  window_start timestamptz NOT NULL,
  count        int NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);

-- Public seller profile without private fields. Views run with the owner's rights, so this is
-- the only way other users can read anything from `users`.
CREATE VIEW public_profiles AS
  SELECT id, display_name, city, seller_status, created_at FROM users WHERE status = 'active';

-- ---------------------------------------------------------------------------
-- Catalog
-- ---------------------------------------------------------------------------
CREATE TABLE products (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category   text NOT NULL CHECK (category IN ('phone', 'laptop')),
  brand      text NOT NULL,
  model      text NOT NULL,
  storage_gb int,
  slug       text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE listings (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id            uuid NOT NULL REFERENCES users(id),
  product_id           uuid REFERENCES products(id),
  category             text NOT NULL CHECK (category IN ('phone', 'laptop')),
  brand                text NOT NULL DEFAULT '',
  model                text NOT NULL DEFAULT '',
  title                text NOT NULL DEFAULT '',
  specs                jsonb NOT NULL DEFAULT '{}'::jsonb,   -- {key: {value, source: 'ai'|'seller', confidence}}
  condition            text CHECK (condition IN ('new', 'like_new', 'good', 'fair', 'for_parts')),
  defects              text NOT NULL DEFAULT '' CHECK (char_length(defects) <= 1000),
  accessories          text[] NOT NULL DEFAULT '{}',
  description          text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  price_cents          int CHECK (price_cents > 0 AND price_cents <= 100000000),
  currency             text NOT NULL DEFAULT 'USD',
  quantity_total       int NOT NULL DEFAULT 1 CHECK (quantity_total BETWEEN 0 AND 10000),
  quantity_available   int NOT NULL DEFAULT 1 CHECK (quantity_available >= 0),
  city                 text NOT NULL DEFAULT '',
  pickup_available     boolean NOT NULL DEFAULT true,
  delivery_available   boolean NOT NULL DEFAULT false,
  delivery_fee_cents   int NOT NULL DEFAULT 0 CHECK (delivery_fee_cents >= 0),
  delivery_days        int NOT NULL DEFAULT 3 CHECK (delivery_days BETWEEN 0 AND 60),
  status               text NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft', 'active', 'paused', 'sold_out', 'removed')),
  moderation_note      text,
  listing_mode         text NOT NULL DEFAULT 'manual' CHECK (listing_mode IN ('manual', 'ai')),
  draft_state          jsonb NOT NULL DEFAULT '{}'::jsonb,   -- questions, missing views, AI notes
  auto_accept_enabled  boolean NOT NULL DEFAULT false,
  auto_accept_min_net_cents int CHECK (auto_accept_min_net_cents > 0),
  auto_accept_delivery_only boolean NOT NULL DEFAULT false,
  auto_accept_max_quantity  int CHECK (auto_accept_max_quantity > 0),
  version              int NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  published_at         timestamptz,
  search_tsv           tsvector GENERATED ALWAYS AS (
                         to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(brand, '') || ' ' ||
                                     coalesce(model, '') || ' ' || category || ' ' || coalesce(description, ''))
                       ) STORED,
  CHECK (quantity_available <= quantity_total),
  CHECK (status <> 'active' OR (price_cents IS NOT NULL AND condition IS NOT NULL AND product_id IS NOT NULL)),
  CHECK (NOT auto_accept_enabled OR auto_accept_min_net_cents IS NOT NULL)
);
CREATE INDEX listings_public_idx ON listings (status, category, price_cents) WHERE status = 'active';
CREATE INDEX listings_product_idx ON listings (product_id) WHERE status = 'active';
CREATE INDEX listings_seller_idx ON listings (seller_id, created_at DESC);
CREATE INDEX listings_search_idx ON listings USING gin (search_tsv);
CREATE INDEX listings_title_trgm_idx ON listings USING gin (title gin_trgm_ops);

CREATE TABLE media (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid NOT NULL REFERENCES users(id),
  listing_id  uuid REFERENCES listings(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('about', 'photo')),
  view        text,              -- front, back, left, right, screen_on, keyboard, ports, damage, other
  storage_key text NOT NULL,
  is_public   boolean NOT NULL DEFAULT false,
  width       int,
  height      int,
  bytes       int,
  sha256      text NOT NULL,
  blur_score  real,
  is_blurry   boolean NOT NULL DEFAULT false,
  redacted    boolean NOT NULL DEFAULT false,
  position    int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX media_listing_idx ON media (listing_id, position);

CREATE TABLE ai_extractions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id   uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  seller_id    uuid NOT NULL REFERENCES users(id),
  media_id     uuid REFERENCES media(id) ON DELETE SET NULL,
  provider     text NOT NULL,
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'done', 'failed')),
  result       jsonb,
  error        text,
  redactions   int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);

CREATE TABLE ai_usage (
  id          bigserial PRIMARY KEY,
  user_id     uuid REFERENCES users(id),
  provider    text NOT NULL,
  model       text,
  input_tokens  int NOT NULL DEFAULT 0,
  output_tokens int NOT NULL DEFAULT 0,
  cost_microusd bigint NOT NULL DEFAULT 0,
  ok          boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_usage_day_idx ON ai_usage (created_at);

CREATE TABLE favorites (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, listing_id)
);

-- ---------------------------------------------------------------------------
-- Chat, notifications, reports
-- ---------------------------------------------------------------------------
CREATE TABLE conversations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id  uuid NOT NULL REFERENCES listings(id),
  buyer_id    uuid NOT NULL REFERENCES users(id),
  seller_id   uuid NOT NULL REFERENCES users(id),
  last_message_at timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (listing_id, buyer_id),
  CHECK (buyer_id <> seller_id)
);
CREATE INDEX conversations_buyer_idx ON conversations (buyer_id, last_message_at DESC);
CREATE INDEX conversations_seller_idx ON conversations (seller_id, last_message_at DESC);

CREATE TABLE messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id       uuid NOT NULL REFERENCES users(id),
  body            text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  masked          boolean NOT NULL DEFAULT false,
  hidden_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conv_idx ON messages (conversation_id, created_at);

CREATE TABLE conversation_reads (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id),
  last_read_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, user_id)
);

CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       text NOT NULL,
  title      text NOT NULL,
  body       text NOT NULL DEFAULT '',
  link       text,
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);

CREATE TABLE reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL REFERENCES users(id),
  target_type text NOT NULL CHECK (target_type IN ('listing', 'user', 'message')),
  target_id   uuid NOT NULL,
  reason      text NOT NULL CHECK (reason IN ('scam', 'stolen', 'counterfeit', 'wrong_info', 'abuse', 'spam', 'other')),
  details     text NOT NULL DEFAULT '' CHECK (char_length(details) <= 1000),
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
  resolved_by uuid REFERENCES users(id),
  resolution  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX reports_open_idx ON reports (status, created_at);

-- ---------------------------------------------------------------------------
-- Money: payments, offers, checkouts, orders, refunds, disputes, payouts
-- ---------------------------------------------------------------------------
CREATE TABLE payments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider       text NOT NULL,
  provider_ref   text,
  payer_id       uuid NOT NULL REFERENCES users(id),
  purpose        text NOT NULL CHECK (purpose IN ('checkout', 'offer')),
  capture_method text NOT NULL CHECK (capture_method IN ('automatic', 'manual')),
  amount_cents   int NOT NULL CHECK (amount_cents > 0),
  amount_captured_cents int NOT NULL DEFAULT 0,
  amount_refunded_cents int NOT NULL DEFAULT 0,
  currency       text NOT NULL,
  status         text NOT NULL DEFAULT 'created' CHECK (status IN
                 ('created', 'authorized', 'succeeded', 'failed', 'expired', 'cancelled',
                  'refunded', 'partially_refunded', 'disputed')),
  checkout_url   text,
  failure_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_ref)
);

CREATE TABLE payment_events (
  id           bigserial PRIMARY KEY,
  provider     text NOT NULL,
  event_id     text NOT NULL,
  type         text NOT NULL,
  payload      jsonb NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  error        text,
  UNIQUE (provider, event_id)
);

CREATE TABLE offers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_id       uuid NOT NULL REFERENCES users(id),
  product_id     uuid NOT NULL REFERENCES products(id),
  listing_id     uuid REFERENCES listings(id),      -- set when the offer targets one listing
  min_condition  text NOT NULL CHECK (min_condition IN ('new', 'like_new', 'good', 'fair', 'for_parts')),
  quantity       int NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  unit_price_cents int NOT NULL CHECK (unit_price_cents > 0),
  currency       text NOT NULL,
  delivery_mode  text NOT NULL CHECK (delivery_mode IN ('pickup', 'delivery', 'either')),
  city           text NOT NULL DEFAULT '',
  max_delivery_fee_cents int NOT NULL DEFAULT 0 CHECK (max_delivery_fee_cents >= 0),
  status         text NOT NULL DEFAULT 'pending_authorization' CHECK (status IN
                 ('pending_authorization', 'active', 'accepted', 'fulfilled', 'expired', 'cancelled', 'failed')),
  payment_id     uuid REFERENCES payments(id),
  authorized_at  timestamptz,
  expires_at     timestamptz NOT NULL,
  accepted_listing_id uuid REFERENCES listings(id),
  accepted_by    text CHECK (accepted_by IN ('seller', 'auto_rule')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX offers_match_idx ON offers (product_id, status, unit_price_cents DESC, authorized_at) WHERE status = 'active';
CREATE INDEX offers_buyer_idx ON offers (buyer_id, created_at DESC);

CREATE TABLE checkouts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_id        uuid NOT NULL REFERENCES users(id),
  idempotency_key text NOT NULL,
  request_hash    text NOT NULL,
  status          text NOT NULL DEFAULT 'pending_payment' CHECK (status IN ('pending_payment', 'paid', 'cancelled')),
  total_cents     int NOT NULL,
  currency        text NOT NULL,
  payment_id      uuid REFERENCES payments(id),
  delivery_address text CHECK (char_length(delivery_address) <= 300),
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (buyer_id, idempotency_key)
);

CREATE TABLE orders (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  checkout_id        uuid REFERENCES checkouts(id),
  offer_id           uuid UNIQUE REFERENCES offers(id),
  payment_id         uuid REFERENCES payments(id),
  buyer_id           uuid NOT NULL REFERENCES users(id),
  seller_id          uuid NOT NULL REFERENCES users(id),
  status             text NOT NULL DEFAULT 'pending_payment' CHECK (status IN
                     ('pending_payment', 'paid', 'shipped', 'ready_for_pickup', 'completed',
                      'cancelled', 'refunded', 'disputed')),
  fulfillment        text NOT NULL CHECK (fulfillment IN ('pickup', 'delivery')),
  delivery_address   text,
  subtotal_cents     int NOT NULL CHECK (subtotal_cents >= 0),
  delivery_fee_cents int NOT NULL DEFAULT 0 CHECK (delivery_fee_cents >= 0),
  platform_fee_cents int NOT NULL DEFAULT 0 CHECK (platform_fee_cents >= 0),
  seller_net_cents   int NOT NULL,
  currency           text NOT NULL,
  tracking_note      text CHECK (char_length(tracking_note) <= 300),
  reservation_expires_at timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  paid_at            timestamptz,
  shipped_at         timestamptz,
  completed_at       timestamptz,
  cancelled_at       timestamptz,
  CHECK (buyer_id <> seller_id)
);
CREATE INDEX orders_buyer_idx ON orders (buyer_id, created_at DESC);
CREATE INDEX orders_seller_idx ON orders (seller_id, created_at DESC);
CREATE INDEX orders_reservation_idx ON orders (reservation_expires_at) WHERE status = 'pending_payment';

CREATE TABLE order_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  listing_id       uuid NOT NULL REFERENCES listings(id),
  title            text NOT NULL,
  quantity         int NOT NULL CHECK (quantity > 0),
  unit_price_cents int NOT NULL CHECK (unit_price_cents > 0)
);
CREATE INDEX order_items_order_idx ON order_items (order_id);
CREATE INDEX order_items_listing_idx ON order_items (listing_id);

CREATE TABLE refunds (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id   uuid NOT NULL REFERENCES payments(id),
  order_id     uuid NOT NULL REFERENCES orders(id),
  amount_cents int NOT NULL CHECK (amount_cents > 0),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
  provider_ref text,
  reason       text NOT NULL,
  requested_by uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE disputes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id   uuid NOT NULL REFERENCES payments(id),
  order_id     uuid REFERENCES orders(id),
  provider_ref text NOT NULL UNIQUE,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost')),
  reason       text,
  amount_cents int NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payouts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id    uuid NOT NULL REFERENCES users(id),
  order_id     uuid NOT NULL UNIQUE REFERENCES orders(id),
  amount_cents int NOT NULL CHECK (amount_cents >= 0),
  currency     text NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_transit', 'paid', 'failed', 'on_hold')),
  provider_ref text,
  available_at timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reviews (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_item_id uuid NOT NULL UNIQUE REFERENCES order_items(id),
  buyer_id      uuid NOT NULL REFERENCES users(id),
  seller_id     uuid NOT NULL REFERENCES users(id),
  listing_id    uuid NOT NULL REFERENCES listings(id),
  rating        int NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body          text NOT NULL DEFAULT '' CHECK (char_length(body) <= 1000),
  hidden_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reviews_seller_idx ON reviews (seller_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Platform: settings, jobs, audit log
-- ---------------------------------------------------------------------------
CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id)
);

CREATE TABLE jobs (
  id           bigserial PRIMARY KEY,
  type         text NOT NULL,
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  run_at       timestamptz NOT NULL DEFAULT now(),
  attempts     int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 5,
  dedupe_key   text,
  last_error   text,
  locked_at    timestamptz,
  locked_by    text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);
CREATE INDEX jobs_ready_idx ON jobs (run_at) WHERE status = 'queued';
CREATE UNIQUE INDEX jobs_dedupe_idx ON jobs (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'running');

CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  actor_id    uuid REFERENCES users(id),
  actor_type  text NOT NULL CHECK (actor_type IN ('user', 'staff', 'system', 'auto_rule')),
  action      text NOT NULL,
  target_type text,
  target_id   text,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip          text,
  request_id  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_created_idx ON audit_log (created_at DESC);
CREATE INDEX audit_log_target_idx ON audit_log (target_type, target_id);

CREATE FUNCTION audit_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();

-- ---------------------------------------------------------------------------
-- Privileged helpers (SECURITY DEFINER, fixed search_path). These are the only paths
-- through which one user's action writes into another user's rows.
-- ---------------------------------------------------------------------------
CREATE FUNCTION app_notify(p_user uuid, p_type text, p_title text, p_body text, p_link text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO notifications (user_id, type, title, body, link) VALUES (p_user, p_type, p_title, p_body, p_link);
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_self ON users FOR SELECT USING (id = app_uid() OR app_is_staff() OR app_is_system());
CREATE POLICY users_update ON users FOR UPDATE USING (id = app_uid() OR app_staff_in('{admin,moderator}') OR app_is_system());
CREATE POLICY users_insert ON users FOR INSERT WITH CHECK (app_is_system());

ALTER TABLE otp_challenges ENABLE ROW LEVEL SECURITY;
CREATE POLICY otp_system ON otp_challenges USING (app_is_system()) WITH CHECK (app_is_system());
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY sessions_system ON sessions USING (app_is_system() OR user_id = app_uid()) WITH CHECK (app_is_system() OR user_id = app_uid());
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
CREATE POLICY rate_limits_system ON rate_limits USING (app_is_system()) WITH CHECK (app_is_system());

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
CREATE POLICY products_read ON products FOR SELECT USING (true);
CREATE POLICY products_write ON products FOR INSERT WITH CHECK (app_uid() IS NOT NULL OR app_is_system());

ALTER TABLE listings ENABLE ROW LEVEL SECURITY;
CREATE POLICY listings_read ON listings FOR SELECT
  USING (status IN ('active', 'sold_out') OR seller_id = app_uid() OR app_is_staff() OR app_is_system());
CREATE POLICY listings_insert ON listings FOR INSERT WITH CHECK (seller_id = app_uid() OR app_is_system());
CREATE POLICY listings_update ON listings FOR UPDATE
  USING (seller_id = app_uid() OR app_staff_in('{admin,moderator}') OR app_is_system())
  WITH CHECK (seller_id = app_uid() OR app_staff_in('{admin,moderator}') OR app_is_system());
CREATE POLICY listings_delete ON listings FOR DELETE USING (seller_id = app_uid() AND status = 'draft');

ALTER TABLE media ENABLE ROW LEVEL SECURITY;
CREATE POLICY media_read ON media FOR SELECT USING (is_public OR owner_id = app_uid() OR app_is_staff() OR app_is_system());
CREATE POLICY media_write ON media FOR INSERT WITH CHECK (owner_id = app_uid() OR app_is_system());
CREATE POLICY media_update ON media FOR UPDATE USING (owner_id = app_uid() OR app_is_system());
CREATE POLICY media_delete ON media FOR DELETE USING (owner_id = app_uid() OR app_is_system());

ALTER TABLE ai_extractions ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_extractions_owner ON ai_extractions
  USING (seller_id = app_uid() OR app_is_staff() OR app_is_system())
  WITH CHECK (seller_id = app_uid() OR app_is_system());
ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_usage_policy ON ai_usage USING (app_is_staff() OR app_is_system() OR user_id = app_uid())
  WITH CHECK (app_is_system());

ALTER TABLE favorites ENABLE ROW LEVEL SECURITY;
CREATE POLICY favorites_owner ON favorites USING (user_id = app_uid()) WITH CHECK (user_id = app_uid());

ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
CREATE POLICY conversations_member ON conversations FOR SELECT
  USING (buyer_id = app_uid() OR seller_id = app_uid() OR app_is_staff() OR app_is_system());
CREATE POLICY conversations_insert ON conversations FOR INSERT WITH CHECK (buyer_id = app_uid() OR app_is_system());
CREATE POLICY conversations_update ON conversations FOR UPDATE
  USING (buyer_id = app_uid() OR seller_id = app_uid() OR app_is_system());

ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY messages_member ON messages FOR SELECT USING (
  app_is_staff() OR app_is_system() OR EXISTS (
    SELECT 1 FROM conversations c WHERE c.id = conversation_id AND (c.buyer_id = app_uid() OR c.seller_id = app_uid())));
CREATE POLICY messages_insert ON messages FOR INSERT WITH CHECK (
  sender_id = app_uid() AND EXISTS (
    SELECT 1 FROM conversations c WHERE c.id = conversation_id AND (c.buyer_id = app_uid() OR c.seller_id = app_uid())));
CREATE POLICY messages_moderate ON messages FOR UPDATE USING (app_staff_in('{admin,moderator}'));

ALTER TABLE conversation_reads ENABLE ROW LEVEL SECURITY;
CREATE POLICY conversation_reads_owner ON conversation_reads USING (user_id = app_uid()) WITH CHECK (user_id = app_uid());

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY notifications_owner ON notifications USING (user_id = app_uid() OR app_is_system())
  WITH CHECK (user_id = app_uid() OR app_is_system());

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY reports_read ON reports FOR SELECT USING (reporter_id = app_uid() OR app_is_staff());
CREATE POLICY reports_insert ON reports FOR INSERT WITH CHECK (reporter_id = app_uid());
CREATE POLICY reports_update ON reports FOR UPDATE USING (app_staff_in('{admin,moderator,support}'));

ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY payments_read ON payments FOR SELECT
  USING (payer_id = app_uid() OR app_staff_in('{admin,finance,support}') OR app_is_system());
CREATE POLICY payments_write ON payments FOR INSERT WITH CHECK (app_is_system());
CREATE POLICY payments_update ON payments FOR UPDATE USING (app_is_system());

ALTER TABLE payment_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY payment_events_policy ON payment_events
  USING (app_is_system() OR app_staff_in('{admin,finance}')) WITH CHECK (app_is_system());

ALTER TABLE offers ENABLE ROW LEVEL SECURITY;
-- Active offers are visible as anonymous demand (the API never returns buyer identity).
CREATE POLICY offers_read ON offers FOR SELECT
  USING (buyer_id = app_uid() OR status = 'active' OR app_is_staff() OR app_is_system());
CREATE POLICY offers_insert ON offers FOR INSERT WITH CHECK (buyer_id = app_uid() OR app_is_system());
CREATE POLICY offers_update ON offers FOR UPDATE USING (buyer_id = app_uid() OR app_is_system());

ALTER TABLE checkouts ENABLE ROW LEVEL SECURITY;
CREATE POLICY checkouts_owner ON checkouts
  USING (buyer_id = app_uid() OR app_staff_in('{admin,finance,support}') OR app_is_system())
  WITH CHECK (app_is_system());

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY orders_read ON orders FOR SELECT
  USING (buyer_id = app_uid() OR seller_id = app_uid() OR app_is_staff() OR app_is_system());
CREATE POLICY orders_insert ON orders FOR INSERT WITH CHECK (app_is_system());
CREATE POLICY orders_update ON orders FOR UPDATE
  USING (buyer_id = app_uid() OR seller_id = app_uid() OR app_staff_in('{admin,finance,support}') OR app_is_system());

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_items_read ON order_items FOR SELECT USING (
  app_is_staff() OR app_is_system() OR EXISTS (
    SELECT 1 FROM orders o WHERE o.id = order_id AND (o.buyer_id = app_uid() OR o.seller_id = app_uid())));
CREATE POLICY order_items_insert ON order_items FOR INSERT WITH CHECK (app_is_system());

ALTER TABLE refunds ENABLE ROW LEVEL SECURITY;
CREATE POLICY refunds_policy ON refunds USING (app_staff_in('{admin,finance,support}') OR app_is_system())
  WITH CHECK (app_staff_in('{admin,finance}') OR app_is_system());
ALTER TABLE disputes ENABLE ROW LEVEL SECURITY;
CREATE POLICY disputes_policy ON disputes USING (app_staff_in('{admin,finance,support}') OR app_is_system())
  WITH CHECK (app_is_system());
ALTER TABLE payouts ENABLE ROW LEVEL SECURITY;
CREATE POLICY payouts_policy ON payouts USING (seller_id = app_uid() OR app_staff_in('{admin,finance}') OR app_is_system())
  WITH CHECK (app_is_system() OR app_staff_in('{admin,finance}'));

ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY reviews_read ON reviews FOR SELECT USING (hidden_at IS NULL OR buyer_id = app_uid() OR app_is_staff());
CREATE POLICY reviews_insert ON reviews FOR INSERT WITH CHECK (buyer_id = app_uid());
CREATE POLICY reviews_moderate ON reviews FOR UPDATE USING (app_staff_in('{admin,moderator}'));

ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY settings_read ON settings FOR SELECT USING (true);
CREATE POLICY settings_write ON settings FOR ALL USING (app_staff_in('{admin}') OR app_is_system())
  WITH CHECK (app_staff_in('{admin}') OR app_is_system());

ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY jobs_enqueue ON jobs FOR INSERT WITH CHECK (true);
CREATE POLICY jobs_manage ON jobs FOR SELECT USING (app_is_system() OR app_is_staff());
CREATE POLICY jobs_update ON jobs FOR UPDATE USING (app_is_system() OR app_staff_in('{admin}'));
CREATE POLICY jobs_delete ON jobs FOR DELETE USING (app_is_system());

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_insert ON audit_log FOR INSERT WITH CHECK (true);
CREATE POLICY audit_read ON audit_log FOR SELECT USING (app_staff_in('{admin}') OR app_is_system());

-- ---------------------------------------------------------------------------
-- Grants for the runtime role (least privilege: no DDL, no TRUNCATE, no ownership).
-- ---------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO :app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :app_role;
REVOKE UPDATE, DELETE ON audit_log FROM :app_role;
GRANT SELECT ON public_profiles TO :app_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :app_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO :app_role;

INSERT INTO settings (key, value) VALUES
  ('fees', '{"percent_bps": 500, "fixed_cents": 0}'),
  ('ai', '{"enabled": true, "daily_budget_cents": 500, "user_daily_limit": 20}'),
  ('payments', '{"live_enabled": false, "country": null, "currency": null, "provider": "sandbox"}');
