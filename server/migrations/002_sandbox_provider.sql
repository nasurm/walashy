-- 002_sandbox_provider: state for the built-in SANDBOX payment provider.
-- This simulates what a real provider stores on its side (sessions, captures, refunds, payouts,
-- outgoing webhooks). It is never used when a live provider is configured.

CREATE TABLE sandbox_payments (
  ref              text PRIMARY KEY,
  amount_cents     int NOT NULL,
  currency         text NOT NULL,
  capture_method   text NOT NULL,
  status           text NOT NULL DEFAULT 'open',  -- open, authorized, succeeded, failed, expired, cancelled
  amount_captured_cents int NOT NULL DEFAULT 0,
  amount_refunded_cents int NOT NULL DEFAULT 0,
  fail_on_capture  boolean NOT NULL DEFAULT false,
  description      text NOT NULL DEFAULT '',
  return_url       text NOT NULL,
  metadata         jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sandbox_events (
  id           text PRIMARY KEY,
  type         text NOT NULL,
  payload      jsonb NOT NULL,
  delivered_at timestamptz,
  attempts     int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE sandbox_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY sandbox_payments_system ON sandbox_payments USING (app_is_system()) WITH CHECK (app_is_system());
ALTER TABLE sandbox_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY sandbox_events_system ON sandbox_events USING (app_is_system() OR app_staff_in('{admin,finance}'))
  WITH CHECK (app_is_system());

GRANT SELECT, INSERT, UPDATE ON sandbox_payments, sandbox_events TO :app_role;
