-- One independently revocable calendar capability per volunteer account.
CREATE TABLE volunteer_calendar_subscriptions (
  account_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_digest TEXT NOT NULL UNIQUE CHECK (length(token_digest) = 64)
);
