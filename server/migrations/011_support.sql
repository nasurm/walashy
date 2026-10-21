-- 011_support: help requests. A buyer reports a problem with an order (the seller joins the thread), or anyone asks
-- support a question. Staff answer and resolve them in the admin panel. While an order has an open problem it doesn't
-- complete automatically, so the seller isn't paid until it's settled.

CREATE TABLE support_tickets (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref_no       bigint GENERATED ALWAYS AS IDENTITY UNIQUE,  -- the number people quote ("request #1042")
  user_id      uuid NOT NULL REFERENCES users(id),          -- who opened it
  kind         text NOT NULL CHECK (kind IN ('order_issue', 'question')),
  order_id     uuid REFERENCES orders(id),
  seller_id    uuid REFERENCES users(id),                   -- order problems: the seller can read and reply
  reason       text NOT NULL CHECK (reason IN ('not_received', 'not_as_described', 'locked', 'not_genuine', 'damaged',
                                               'not_shipped', 'payment', 'account', 'selling', 'other')),
  subject      text NOT NULL DEFAULT '' CHECK (char_length(subject) <= 120),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'closed')),
  resolution   text CHECK (char_length(resolution) <= 1000),
  resolved_by  uuid REFERENCES users(id),
  resolved_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'order_issue') = (order_id IS NOT NULL))
);
CREATE INDEX support_tickets_user_idx ON support_tickets (user_id, last_message_at DESC);
CREATE INDEX support_tickets_seller_idx ON support_tickets (seller_id, last_message_at DESC);
CREATE INDEX support_tickets_open_idx ON support_tickets (status, created_at);
-- One open problem per order at a time.
CREATE UNIQUE INDEX support_tickets_one_open_issue ON support_tickets (order_id) WHERE status = 'open' AND kind = 'order_issue';

CREATE TABLE support_messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id   uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  author_id   uuid REFERENCES users(id),
  author_role text NOT NULL CHECK (author_role IN ('customer', 'seller', 'staff', 'system')),
  body        text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_messages_ticket_idx ON support_messages (ticket_id, created_at);

-- Photos of the problem. Private: only the people on the request and staff can see them.
CREATE TABLE support_photos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id   uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  uploaded_by uuid NOT NULL REFERENCES users(id),
  storage_key text NOT NULL,
  width       int,
  height      int,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_photos_ticket_idx ON support_photos (ticket_id);

-- A reminder before an order completes on its own; sent once.
ALTER TABLE orders ADD COLUMN confirm_reminded_at timestamptz;

ALTER TABLE support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_photos ENABLE ROW LEVEL SECURITY;

CREATE POLICY support_tickets_read ON support_tickets FOR SELECT
  USING (user_id = app_uid() OR seller_id = app_uid() OR app_is_staff() OR app_is_system());
CREATE POLICY support_tickets_insert ON support_tickets FOR INSERT WITH CHECK (user_id = app_uid() OR app_is_system());
CREATE POLICY support_tickets_update ON support_tickets FOR UPDATE
  USING (user_id = app_uid() OR app_staff_in('{admin,support,moderator,finance}') OR app_is_system());

CREATE POLICY support_messages_read ON support_messages FOR SELECT USING (
  app_is_staff() OR app_is_system() OR EXISTS (
    SELECT 1 FROM support_tickets t WHERE t.id = ticket_id AND (t.user_id = app_uid() OR t.seller_id = app_uid())));
CREATE POLICY support_messages_insert ON support_messages FOR INSERT WITH CHECK (
  app_is_system() OR (author_id = app_uid() AND (app_is_staff() OR EXISTS (
    SELECT 1 FROM support_tickets t WHERE t.id = ticket_id AND (t.user_id = app_uid() OR t.seller_id = app_uid())))));

CREATE POLICY support_photos_read ON support_photos FOR SELECT USING (
  app_is_staff() OR app_is_system() OR EXISTS (
    SELECT 1 FROM support_tickets t WHERE t.id = ticket_id AND (t.user_id = app_uid() OR t.seller_id = app_uid())));
CREATE POLICY support_photos_insert ON support_photos FOR INSERT WITH CHECK (
  app_is_system() OR (uploaded_by = app_uid() AND EXISTS (
    SELECT 1 FROM support_tickets t WHERE t.id = ticket_id AND (t.user_id = app_uid() OR t.seller_id = app_uid()))));

GRANT SELECT, INSERT, UPDATE ON support_tickets, support_messages, support_photos TO :app_role;
