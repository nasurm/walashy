-- 017_direct_marketplace: Walashy becomes a free, direct marketplace.
-- Buyers and sellers talk and pay each other directly; Walashy takes no fee and holds no money. What the
-- platform adds is the journey around the deal: direct contact, a deal room per conversation (price agreed,
-- meetup, reservation, handover confirmed by both sides), a bill of sale, two-way reviews, seller insights,
-- saved-search alerts and price-drop alerts.
--
-- Fresh start: every listing, offer, order, payment and conversation is deleted, with the help requests about
-- orders. Accounts, shop registrations, the staff catalog, products (with their new prices), banners, settings,
-- general help requests and the audit log are kept.

-- ---------------------------------------------------------------------------
-- 1. Wipe marketplace data (children first)
-- ---------------------------------------------------------------------------
DELETE FROM support_tickets WHERE kind = 'order_issue';  -- their messages and photos go with them
DELETE FROM reviews;
DELETE FROM refunds;
DELETE FROM disputes;
DELETE FROM payouts;
DELETE FROM order_items;
DELETE FROM orders;
DELETE FROM checkouts;
DELETE FROM offers;
DELETE FROM payment_events;
DELETE FROM payments;
DELETE FROM conversation_reads;
DELETE FROM messages;
DELETE FROM conversations;
DELETE FROM favorites;
DELETE FROM ai_extractions;
DELETE FROM media;
DELETE FROM listings;
DELETE FROM notifications;
DELETE FROM reports WHERE target_type IN ('listing', 'message');
DELETE FROM jobs WHERE type IN ('offers.match', 'offers.expire', 'checkout.expire', 'orders.expire_unpaid', 'payments.reconcile', 'payouts.process', 'ai.extract');
DELETE FROM settings WHERE key IN ('fees', 'payments', 'seeded', 'seed_version');

-- ---------------------------------------------------------------------------
-- 2. Money is gone
-- ---------------------------------------------------------------------------
-- Help requests were about orders; they're about deals from now on (section 9). Dropping the column also drops
-- the order checks and the one-open-problem-per-order index.
ALTER TABLE support_tickets DROP COLUMN order_id;

DROP TABLE reviews, refunds, disputes, payouts, order_items, orders, checkouts, offers, payment_events, payments,
  sandbox_events, sandbox_payments;

ALTER TABLE users DROP COLUMN address_enc, DROP COLUMN payout_enc, DROP COLUMN iban_last4, DROP COLUMN pay_mobile_enc,
  DROP COLUMN payout_changed_at;

-- ---------------------------------------------------------------------------
-- 3. Direct contact. A seller chooses whether buyers may also reach them on WhatsApp or by phone, using the
--    account's verified mobile, or (when phone codes aren't available) a number they type, shown as unverified.
--    Numbers are only ever revealed one at a time, to a signed-in buyer, through the API, and every reveal is
--    recorded.
-- ---------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN contact_whatsapp boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN contact_calls boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN contact_phone_enc text;
ALTER TABLE users ADD COLUMN contact_phone_last4 text CHECK (contact_phone_last4 ~ '^\d{4}$');

-- The public profile gains what buyers need to judge a seller (never the number itself).
CREATE OR REPLACE VIEW public_profiles AS
  SELECT id, display_name, city, seller_status, created_at,
         phone_hash IS NOT NULL AS phone_verified,
         contact_whatsapp AND (phone_hash IS NOT NULL OR contact_phone_enc IS NOT NULL) AS whatsapp,
         contact_calls AND (phone_hash IS NOT NULL OR contact_phone_enc IS NOT NULL) AS calls
  FROM users WHERE status = 'active';

-- ---------------------------------------------------------------------------
-- 4. Listings: no auto-accept; reserved and expired states; freshness and price history
-- ---------------------------------------------------------------------------
ALTER TABLE listings DROP COLUMN auto_accept_enabled, DROP COLUMN auto_accept_min_net_cents,
  DROP COLUMN auto_accept_delivery_only, DROP COLUMN auto_accept_max_quantity;

ALTER TABLE listings DROP CONSTRAINT listings_status_check;
ALTER TABLE listings ADD CONSTRAINT listings_status_check
  CHECK (status IN ('draft', 'active', 'reserved', 'paused', 'sold_out', 'expired', 'removed'));

ALTER TABLE listings ADD COLUMN negotiable boolean NOT NULL DEFAULT true;
-- A free "move to the top" once a day; search orders fresh listings by this.
ALTER TABLE listings ADD COLUMN bumped_at timestamptz;
-- Listings stay up 30 days from publishing, renewing or bumping, so the market never fills with stale ads.
ALTER TABLE listings ADD COLUMN expires_at timestamptz;
ALTER TABLE listings ADD COLUMN previous_price_cents int CHECK (previous_price_cents > 0);
ALTER TABLE listings ADD COLUMN price_changed_at timestamptz;
ALTER TABLE listings ADD COLUMN view_count int NOT NULL DEFAULT 0;

CREATE INDEX listings_expiry_idx ON listings (expires_at) WHERE status = 'active';
CREATE INDEX listings_fresh_idx ON listings ((coalesce(bumped_at, published_at)) DESC) WHERE status = 'active';


-- ---------------------------------------------------------------------------
-- 5. Every conversation is a deal: open → agreed → reserved → completed, or cancelled.
--    completed needs both people to confirm the handover. Walashy never touches the money.
-- ---------------------------------------------------------------------------
ALTER TABLE conversations ADD COLUMN source text NOT NULL DEFAULT 'chat' CHECK (source IN ('chat', 'whatsapp', 'call'));
ALTER TABLE conversations ADD COLUMN deal_status text NOT NULL DEFAULT 'open'
  CHECK (deal_status IN ('open', 'agreed', 'reserved', 'completed', 'cancelled'));
ALTER TABLE conversations ADD COLUMN quantity int NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 10000);
ALTER TABLE conversations ADD COLUMN agreed_price_cents int CHECK (agreed_price_cents > 0);
ALTER TABLE conversations ADD COLUMN meetup_place text CHECK (char_length(meetup_place) <= 200);
ALTER TABLE conversations ADD COLUMN meetup_at timestamptz;
-- Units this deal holds off the market (set while reserved, kept once sold).
ALTER TABLE conversations ADD COLUMN units_held int NOT NULL DEFAULT 0 CHECK (units_held >= 0);
ALTER TABLE conversations ADD COLUMN agreed_at timestamptz;
ALTER TABLE conversations ADD COLUMN reserved_at timestamptz;
ALTER TABLE conversations ADD COLUMN seller_confirmed_at timestamptz;
ALTER TABLE conversations ADD COLUMN buyer_confirmed_at timestamptz;
ALTER TABLE conversations ADD COLUMN completed_at timestamptz;
ALTER TABLE conversations ADD COLUMN cancelled_at timestamptz;
ALTER TABLE conversations ADD COLUMN cancelled_by uuid REFERENCES users(id);
ALTER TABLE conversations ADD COLUMN cancel_reason text CHECK (char_length(cancel_reason) <= 300);
-- The buyer's handover checklist (IMEI matches, accounts signed out, battery checked...): {item: true}.
ALTER TABLE conversations ADD COLUMN checklist jsonb NOT NULL DEFAULT '{}'::jsonb;
-- When the seller first answered: the basis of "usually replies within an hour".
ALTER TABLE conversations ADD COLUMN seller_replied_at timestamptz;
ALTER TABLE conversations ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
-- Printed on the bill of sale; anyone holding it can check the sale on walashy.com/r/<code>.
ALTER TABLE conversations ADD COLUMN receipt_code text UNIQUE CHECK (receipt_code ~ '^[A-Z0-9]{10}$');
ALTER TABLE conversations ADD CONSTRAINT conversations_completed_check
  CHECK (deal_status <> 'completed' OR (seller_confirmed_at IS NOT NULL AND buyer_confirmed_at IS NOT NULL));

CREATE INDEX conversations_listing_deal_idx ON conversations (listing_id, deal_status);
-- One open deal per buyer and listing; once it's completed or cancelled the same people can start a new one
-- (buy another unit, or try again after a cancellation).
ALTER TABLE conversations DROP CONSTRAINT conversations_listing_id_buyer_id_key;
CREATE UNIQUE INDEX conversations_open_deal_idx ON conversations (listing_id, buyer_id) WHERE deal_status IN ('open', 'agreed', 'reserved');
CREATE INDEX conversations_listing_buyer_idx ON conversations (listing_id, buyer_id, created_at DESC);

-- Messages carry structured kinds: a price proposal, a shared contact card, or a deal event.
ALTER TABLE messages ADD COLUMN kind text NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'proposal', 'contact', 'event'));
ALTER TABLE messages ADD COLUMN meta jsonb NOT NULL DEFAULT '{}'::jsonb;
-- Participants update a proposal's state (accepted, declined, withdrawn). The trigger below keeps them to that.
CREATE POLICY messages_participant_update ON messages FOR UPDATE USING (
  EXISTS (SELECT 1 FROM conversations c WHERE c.id = conversation_id AND (c.buyer_id = app_uid() OR c.seller_id = app_uid())));

-- What a message says, who sent it and when can't be rewritten; only a proposal's state changes, and only staff hide.
CREATE FUNCTION messages_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.body IS DISTINCT FROM OLD.body OR NEW.sender_id IS DISTINCT FROM OLD.sender_id OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.masked IS DISTINCT FROM OLD.masked
     OR (NEW.meta IS DISTINCT FROM OLD.meta AND OLD.kind <> 'proposal')
     OR (NEW.hidden_at IS DISTINCT FROM OLD.hidden_at AND NOT (app_is_staff() OR app_is_system())) THEN
    RAISE EXCEPTION 'messages: this change is not allowed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER messages_guard BEFORE UPDATE ON messages FOR EACH ROW EXECUTE FUNCTION messages_guard();

-- A buyer keeps seeing the listing of a deal they're in, even after the seller pauses it.
DROP POLICY listings_read ON listings;
CREATE POLICY listings_read ON listings FOR SELECT
  USING (status IN ('active', 'reserved', 'sold_out') OR seller_id = app_uid() OR app_is_staff() OR app_is_system()
         OR EXISTS (SELECT 1 FROM conversations c WHERE c.listing_id = listings.id AND c.buyer_id = app_uid()));

-- Stock moves with deals. A buyer cancelling a reservation must put the seller's units back, which their role
-- can't write directly, so these three functions are the only paths, each checking who is calling.

-- Takes the deal's units off the market. Seller (or system) only. False when there aren't enough left.
CREATE FUNCTION app_deal_hold(p_conv uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c conversations%ROWTYPE; need int;
BEGIN
  SELECT * INTO c FROM conversations WHERE id = p_conv FOR UPDATE;
  IF NOT FOUND OR NOT (app_is_system() OR c.seller_id = app_uid()) THEN RAISE EXCEPTION 'app_deal_hold: not allowed'; END IF;
  need := c.quantity - c.units_held;
  IF need <= 0 THEN RETURN true; END IF;
  UPDATE listings SET quantity_available = quantity_available - need WHERE id = c.listing_id AND quantity_available >= need;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE conversations SET units_held = quantity WHERE id = p_conv;
  RETURN true;
END $$;

-- Puts a deal's held units back. Either person in the deal (or system).
CREATE FUNCTION app_deal_release(p_conv uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c conversations%ROWTYPE;
BEGIN
  SELECT * INTO c FROM conversations WHERE id = p_conv FOR UPDATE;
  IF NOT FOUND OR NOT (app_is_system() OR app_uid() IN (c.buyer_id, c.seller_id)) THEN RAISE EXCEPTION 'app_deal_release: not allowed'; END IF;
  IF c.units_held > 0 THEN
    UPDATE listings SET quantity_available = least(quantity_total, quantity_available + c.units_held) WHERE id = c.listing_id;
    UPDATE conversations SET units_held = 0 WHERE id = p_conv;
  END IF;
END $$;

-- The listing's status follows its stock: units left → active; none left but a reservation holds some →
-- reserved; otherwise sold out. Paused, expired and removed listings are left alone.
CREATE FUNCTION app_listing_sync(p_listing uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE result text;
BEGIN
  IF NOT (app_is_system()
          OR EXISTS (SELECT 1 FROM listings WHERE id = p_listing AND seller_id = app_uid())
          OR EXISTS (SELECT 1 FROM conversations WHERE listing_id = p_listing AND buyer_id = app_uid())) THEN
    RAISE EXCEPTION 'app_listing_sync: not allowed';
  END IF;
  UPDATE listings SET status = CASE
      WHEN quantity_available > 0 THEN 'active'
      WHEN EXISTS (SELECT 1 FROM conversations c WHERE c.listing_id = p_listing AND c.deal_status = 'reserved' AND c.seller_confirmed_at IS NULL) THEN 'reserved'
      ELSE 'sold_out' END,
    updated_at = now()
  WHERE id = p_listing AND status IN ('active', 'reserved', 'sold_out')
  RETURNING status INTO result;
  RETURN result;
END $$;

GRANT EXECUTE ON FUNCTION app_deal_hold(uuid), app_deal_release(uuid), app_listing_sync(uuid) TO :app_role;

-- Held units and the people and listing of a deal change only through the functions above (which run as the
-- owner) or the system role; a participant's own UPDATE can't touch them.
CREATE FUNCTION conversations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = session_user AND NOT app_is_system() AND (
       NEW.units_held IS DISTINCT FROM OLD.units_held OR NEW.buyer_id IS DISTINCT FROM OLD.buyer_id
       OR NEW.seller_id IS DISTINCT FROM OLD.seller_id OR NEW.listing_id IS DISTINCT FROM OLD.listing_id
       OR (NEW.receipt_code IS DISTINCT FROM OLD.receipt_code AND OLD.receipt_code IS NOT NULL)) THEN
    RAISE EXCEPTION 'conversations: this change is not allowed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER conversations_guard BEFORE UPDATE ON conversations FOR EACH ROW EXECUTE FUNCTION conversations_guard();

-- Agreed prices of completed deals, for the price guide: product, price and condition only (no people, no deal),
-- so any request can read the market without seeing whose deal it was.
CREATE FUNCTION app_completed_deal_prices(p_products uuid[]) RETURNS TABLE (product_id uuid, price_cents int, condition text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT l.product_id, coalesce(c.agreed_price_cents, l.price_cents), l.condition
  FROM conversations c JOIN listings l ON l.id = c.listing_id
  WHERE l.product_id = ANY(p_products) AND c.deal_status = 'completed' AND c.completed_at > now() - interval '180 days'
$$;
GRANT EXECUTE ON FUNCTION app_completed_deal_prices(uuid[]) TO :app_role;

-- ---------------------------------------------------------------------------
-- 6. Reviews both ways, only from deals both people confirmed
-- ---------------------------------------------------------------------------
CREATE TABLE reviews (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  listing_id      uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  reviewer_id     uuid NOT NULL REFERENCES users(id),
  reviewee_id     uuid NOT NULL REFERENCES users(id),
  reviewer_role   text NOT NULL CHECK (reviewer_role IN ('buyer', 'seller')),
  rating          int NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body            text NOT NULL DEFAULT '' CHECK (char_length(body) <= 1000),
  hidden_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, reviewer_id),
  CHECK (reviewer_id <> reviewee_id)
);
CREATE INDEX reviews_reviewee_idx ON reviews (reviewee_id, created_at DESC);

ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY reviews_read ON reviews FOR SELECT USING (hidden_at IS NULL OR reviewer_id = app_uid() OR app_is_staff() OR app_is_system());
CREATE POLICY reviews_insert ON reviews FOR INSERT WITH CHECK (
  reviewer_id = app_uid() AND EXISTS (
    SELECT 1 FROM conversations c WHERE c.id = conversation_id AND c.deal_status = 'completed'
      AND ((c.buyer_id = reviewer_id AND c.seller_id = reviewee_id) OR (c.seller_id = reviewer_id AND c.buyer_id = reviewee_id))));
CREATE POLICY reviews_moderate ON reviews FOR UPDATE USING (app_staff_in('{admin,moderator}'));

-- ---------------------------------------------------------------------------
-- 7. Tracking: what happens to each listing (views, saves, chats, WhatsApp and call reveals, shares).
--    One row per viewer per kind per day, so counts can't be inflated by refreshing.
-- ---------------------------------------------------------------------------
CREATE TABLE listing_events (
  id          bigserial PRIMARY KEY,
  listing_id  uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  seller_id   uuid NOT NULL REFERENCES users(id),
  actor_id    uuid REFERENCES users(id),
  kind        text NOT NULL CHECK (kind IN ('view', 'save', 'chat', 'whatsapp', 'call', 'share')),
  viewer_key  text NOT NULL,
  day         date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Riyadh')::date,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX listing_events_once_idx ON listing_events (listing_id, kind, viewer_key, day);
CREATE INDEX listing_events_seller_idx ON listing_events (seller_id, day);

ALTER TABLE listing_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY listing_events_read ON listing_events FOR SELECT USING (seller_id = app_uid() OR app_is_staff() OR app_is_system());
CREATE POLICY listing_events_write ON listing_events FOR INSERT WITH CHECK (app_is_system());

-- Price-drop alerts go to the people who saved a listing: the worker (system role) reads saves through
-- favorites_system (015). Staff see save counts in the console. Sellers never see who saved; they see counts
-- from listing_events.
CREATE POLICY favorites_staff_read ON favorites FOR SELECT USING (app_is_staff());

-- ---------------------------------------------------------------------------
-- 8. Saved searches: buyers get told when a matching phone is listed
-- ---------------------------------------------------------------------------
CREATE TABLE saved_searches (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label      text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  query      jsonb NOT NULL,            -- {q, brand[], model[], storage[], maxPriceCents, minCondition, city, delivery}
  alerts     boolean NOT NULL DEFAULT true,
  last_alert_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX saved_searches_user_idx ON saved_searches (user_id, created_at DESC);

ALTER TABLE saved_searches ENABLE ROW LEVEL SECURITY;
CREATE POLICY saved_searches_owner ON saved_searches USING (user_id = app_uid() OR app_is_system())
  WITH CHECK (user_id = app_uid() OR app_is_system());

-- ---------------------------------------------------------------------------
-- 9. Help requests about a deal: the buyer or the seller reports a problem with the other; both can read and
--    reply, staff resolve it. One open problem per deal at a time. The person on the request besides the one
--    who opened it is now "the other person in the deal" (other_id; author_role 'seller' keeps meaning them),
--    since either side can open one.
-- ---------------------------------------------------------------------------
ALTER TABLE support_tickets RENAME COLUMN seller_id TO other_id;
ALTER INDEX support_tickets_seller_idx RENAME TO support_tickets_other_idx;
-- Payments are gone, and a direct deal is never "not sent" by Walashy; the seller not turning up is.
UPDATE support_tickets SET reason = 'other' WHERE reason IN ('payment', 'not_shipped');
ALTER TABLE support_tickets DROP CONSTRAINT support_tickets_reason_check;
ALTER TABLE support_tickets ADD CONSTRAINT support_tickets_reason_check CHECK (reason IN (
  'not_received', 'not_as_described', 'locked', 'not_genuine', 'damaged', 'no_show', 'account', 'selling', 'safety', 'other'));
ALTER TABLE support_tickets DROP CONSTRAINT support_tickets_kind_check;
ALTER TABLE support_tickets ADD CONSTRAINT support_tickets_kind_check CHECK (kind IN ('deal_issue', 'question'));
ALTER TABLE support_tickets ADD COLUMN conversation_id uuid REFERENCES conversations(id);
ALTER TABLE support_tickets ADD CONSTRAINT support_tickets_deal_check CHECK ((kind = 'deal_issue') = (conversation_id IS NOT NULL));
CREATE UNIQUE INDEX support_tickets_one_open_issue ON support_tickets (conversation_id) WHERE status = 'open' AND kind = 'deal_issue';

GRANT SELECT, INSERT, UPDATE, DELETE ON reviews, listing_events, saved_searches TO :app_role;
GRANT USAGE, SELECT ON SEQUENCE listing_events_id_seq TO :app_role;
GRANT SELECT ON public_profiles TO :app_role;
