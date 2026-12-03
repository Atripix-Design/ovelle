-- CSV imports share the directory records and their existing per-person audit.
-- The batch receipt groups those events by request ID and makes a replay durable.
CREATE TABLE volunteer_import_batches (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  row_count INTEGER NOT NULL CHECK (row_count BETWEEN 1 AND 25),
  actor_account_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (organization_id, program_id, location_id, request_digest),
  UNIQUE (actor_account_id, organization_id, idempotency_key),
  FOREIGN KEY (organization_id, program_id) REFERENCES programs(organization_id, id),
  FOREIGN KEY (organization_id, location_id) REFERENCES locations(organization_id, id),
  FOREIGN KEY (session_id, actor_account_id) REFERENCES sessions(id, account_id)
);

CREATE TRIGGER volunteer_import_batch_no_update BEFORE UPDATE ON volunteer_import_batches
BEGIN SELECT RAISE(ABORT, 'volunteer_import_batch_immutable'); END;
CREATE TRIGGER volunteer_import_batch_no_delete BEFORE DELETE ON volunteer_import_batches
BEGIN SELECT RAISE(ABORT, 'volunteer_import_batch_immutable'); END;
