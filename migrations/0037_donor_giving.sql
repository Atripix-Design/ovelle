-- Stripe Checkout attempts bind verified Ovelle accounts to a provider account
-- before the processor receives the immutable attempt reference.
CREATE TABLE donor_checkouts (
  id TEXT PRIMARY KEY NOT NULL,
  donor_id TEXT NOT NULL REFERENCES accounts(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  fund_slug TEXT NOT NULL,
  fund_name TEXT NOT NULL,
  program_id TEXT,
  stripe_account TEXT NOT NULL,
  request_key TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount BETWEEN 100 AND 500000),
  frequency TEXT NOT NULL CHECK(frequency IN ('once','monthly')),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','pending','paid','failed','expired')),
  currency TEXT NOT NULL CHECK(currency='usd'),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
  stripe_session TEXT,
  UNIQUE(donor_id,request_key),
  UNIQUE(stripe_account,stripe_session),
  UNIQUE(stripe_account,id),
  FOREIGN KEY(organization_id,program_id) REFERENCES programs(organization_id,id)
);
CREATE UNIQUE INDEX donor_checkout_open ON donor_checkouts(donor_id,organization_id,fund_slug) WHERE status='open';
CREATE INDEX donor_checkout_history ON donor_checkouts(donor_id,created_at DESC,id);
CREATE TABLE donor_subscriptions (
  stripe_account TEXT NOT NULL,
  id TEXT NOT NULL,
  checkout_id TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('incomplete','incomplete_expired','trialing','active','past_due','canceled','unpaid','paused')),
  next_payment_at INTEGER,
  canceled_at INTEGER,
  event_at INTEGER NOT NULL,
  PRIMARY KEY(stripe_account,id),
  FOREIGN KEY(stripe_account,checkout_id) REFERENCES donor_checkouts(stripe_account,id)
);
CREATE TABLE donor_payments (
  stripe_account TEXT NOT NULL,
  id TEXT NOT NULL,
  checkout_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount>0),
  currency TEXT NOT NULL CHECK(currency='usd'),
  paid_at INTEGER NOT NULL,
  confirmation_url TEXT,
  PRIMARY KEY(stripe_account,id),
  FOREIGN KEY(stripe_account,checkout_id) REFERENCES donor_checkouts(stripe_account,id)
);
CREATE INDEX donor_payments_checkout ON donor_payments(checkout_id,paid_at DESC,id);
CREATE TABLE donor_refunds (
  stripe_account TEXT NOT NULL,
  id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount>0),
  status TEXT NOT NULL CHECK(status IN ('pending','requires_action','succeeded','failed','canceled')),
  event_at INTEGER NOT NULL,
  PRIMARY KEY(stripe_account,id)
);
CREATE INDEX donor_refunds_payment ON donor_refunds(stripe_account,payment_id,status);
CREATE TABLE donor_stripe_events (
  stripe_account TEXT NOT NULL,
  id TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY(stripe_account,id)
);
CREATE TABLE donor_disputes (
  stripe_account TEXT NOT NULL,
  id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  status TEXT NOT NULL,
  event_at INTEGER NOT NULL,
  PRIMARY KEY(stripe_account,id)
);
CREATE INDEX donor_disputes_payment ON donor_disputes(stripe_account,payment_id);
