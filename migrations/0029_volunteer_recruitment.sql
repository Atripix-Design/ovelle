-- Publication is separate from staff scheduling and is off for existing shifts.
CREATE TABLE volunteer_recruitment_listings (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  listed INTEGER NOT NULL CHECK (listed IN (0, 1)),
  updated_at INTEGER NOT NULL,
  actor_account_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  UNIQUE (organization_id, occurrence_id),
  FOREIGN KEY (organization_id, occurrence_id) REFERENCES volunteer_occurrences(organization_id, id),
  FOREIGN KEY (session_id, actor_account_id) REFERENCES sessions(id, account_id)
);
CREATE TABLE volunteer_recruitment_applications (
  listing_id TEXT NOT NULL REFERENCES volunteer_recruitment_listings(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  applied_at INTEGER NOT NULL,
  PRIMARY KEY (listing_id, account_id)
);
CREATE INDEX volunteer_recruitment_account ON volunteer_recruitment_applications(account_id, listing_id);
