-- Files are private workflow records in the same authority as the volunteer.
CREATE TABLE volunteer_document_versions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number BETWEEN 1 AND 10),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
  content BLOB NOT NULL CHECK (length(content) BETWEEN 12 AND 262144),
  content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
  actor_account_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (organization_id, actor_account_id, idempotency_key),
  UNIQUE (document_id, version_number),
  UNIQUE (document_id, content_sha256),
  FOREIGN KEY (organization_id, person_id, program_id, location_id)
    REFERENCES volunteer_people_scopes(organization_id, person_id, program_id, location_id),
  FOREIGN KEY (document_id) REFERENCES volunteer_document_versions(id),
  FOREIGN KEY (session_id, actor_account_id) REFERENCES sessions(id, account_id)
);

CREATE INDEX volunteer_document_versions_scope ON volunteer_document_versions
  (organization_id, person_id, program_id, location_id, created_at);

CREATE TABLE volunteer_document_acknowledgements (
  version_id TEXT NOT NULL REFERENCES volunteer_document_versions(id),
  actor_account_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (version_id, actor_account_id),
  FOREIGN KEY (session_id, actor_account_id) REFERENCES sessions(id, account_id)
);

CREATE TRIGGER volunteer_document_version_no_update BEFORE UPDATE ON volunteer_document_versions
BEGIN SELECT RAISE(ABORT, 'volunteer_document_immutable'); END;
CREATE TRIGGER volunteer_document_version_no_delete BEFORE DELETE ON volunteer_document_versions
BEGIN SELECT RAISE(ABORT, 'volunteer_document_immutable'); END;
CREATE TRIGGER volunteer_document_acknowledgement_no_update BEFORE UPDATE ON volunteer_document_acknowledgements
BEGIN SELECT RAISE(ABORT, 'volunteer_document_immutable'); END;
CREATE TRIGGER volunteer_document_acknowledgement_no_delete BEFORE DELETE ON volunteer_document_acknowledgements
BEGIN SELECT RAISE(ABORT, 'volunteer_document_immutable'); END;
