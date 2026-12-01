-- Usernames are optional aliases for accounts. Email remains the verified
-- contact and recovery address, and existing accounts need no backfill.
CREATE TABLE account_usernames (
  account_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(id),
  username TEXT NOT NULL UNIQUE CHECK(username=lower(username) AND length(username) BETWEEN 3 AND 32 AND username NOT GLOB '*[^a-z0-9._-]*' AND substr(username,1,1) GLOB '[a-z]'),
  created_at INTEGER NOT NULL
);
CREATE TRIGGER account_username_no_update BEFORE UPDATE ON account_usernames
BEGIN SELECT RAISE(ABORT,'account_username_immutable'); END;
CREATE TRIGGER account_username_no_delete BEFORE DELETE ON account_usernames
BEGIN SELECT RAISE(ABORT,'account_username_immutable'); END;
