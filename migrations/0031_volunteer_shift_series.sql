-- A series links ordinary shifts. Attendance remains attached to each occurrence.
CREATE TABLE volunteer_shift_series (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  time_zone TEXT NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 120),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, program_id) REFERENCES programs(organization_id, id),
  FOREIGN KEY (organization_id, location_id) REFERENCES locations(organization_id, id)
);

CREATE TABLE volunteer_shift_series_members (
  organization_id TEXT NOT NULL,
  series_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 11),
  occurrence_id TEXT NOT NULL,
  PRIMARY KEY (organization_id, series_id, position),
  UNIQUE (organization_id, occurrence_id),
  FOREIGN KEY (organization_id, series_id) REFERENCES volunteer_shift_series(organization_id, id),
  FOREIGN KEY (organization_id, occurrence_id) REFERENCES volunteer_occurrences(organization_id, id)
);

CREATE TABLE volunteer_shift_series_receipts (
  actor_account_id TEXT NOT NULL REFERENCES accounts(id),
  organization_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 128),
  request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
  series_id TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  affected_count INTEGER NOT NULL CHECK (affected_count BETWEEN 1 AND 12),
  action TEXT NOT NULL CHECK (action IN ('create', 'reschedule')),
  session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (actor_account_id, organization_id, idempotency_key),
  FOREIGN KEY (organization_id, series_id) REFERENCES volunteer_shift_series(organization_id, id),
  FOREIGN KEY (organization_id, occurrence_id) REFERENCES volunteer_occurrences(organization_id, id),
  FOREIGN KEY (session_id, actor_account_id) REFERENCES sessions(id, account_id)
);
CREATE TRIGGER volunteer_shift_series_receipt_no_update BEFORE UPDATE ON volunteer_shift_series_receipts
BEGIN SELECT RAISE(ABORT, 'volunteer_receipt_immutable'); END;
CREATE TRIGGER volunteer_shift_series_receipt_no_delete BEFORE DELETE ON volunteer_shift_series_receipts
BEGIN SELECT RAISE(ABORT, 'volunteer_receipt_immutable'); END;
