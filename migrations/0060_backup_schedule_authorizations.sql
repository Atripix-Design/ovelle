CREATE TABLE backup_schedule_authorizations (
  id TEXT PRIMARY KEY NOT NULL,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  owner_account_id TEXT NOT NULL REFERENCES accounts(id),
  issued_session_id TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  recipient_key_sha256 TEXT NOT NULL CHECK(length(recipient_key_sha256)=64 AND recipient_key_sha256 NOT GLOB '*[^0-9a-f]*'),
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','rotated','revoked','ownership_transferred')),
  finished_session_id TEXT,
  finished_at INTEGER,
  CHECK((state IN ('rotated','revoked') AND finished_session_id IS NOT NULL AND finished_at IS NOT NULL AND finished_at>=issued_at)
    OR (state IN ('active','ownership_transferred') AND finished_session_id IS NULL AND finished_at IS NULL)),
  FOREIGN KEY(issued_session_id,owner_account_id) REFERENCES sessions(id,account_id),
  FOREIGN KEY(finished_session_id,owner_account_id) REFERENCES sessions(id,account_id)
) STRICT;

CREATE UNIQUE INDEX backup_schedule_active_organization
  ON backup_schedule_authorizations(organization_id) WHERE state='active';

CREATE TRIGGER backup_schedule_authorization_immutable BEFORE UPDATE ON backup_schedule_authorizations
WHEN OLD.state!='active' OR NEW.state='active'
  OR NEW.id!=OLD.id OR NEW.organization_id!=OLD.organization_id OR NEW.owner_account_id!=OLD.owner_account_id
  OR NEW.issued_session_id!=OLD.issued_session_id OR NEW.issued_at!=OLD.issued_at
  OR NEW.recipient_key_sha256!=OLD.recipient_key_sha256
BEGIN SELECT RAISE(ABORT,'backup_schedule_authorization_immutable'); END;

CREATE TRIGGER backup_schedule_authorization_no_delete BEFORE DELETE ON backup_schedule_authorizations
BEGIN SELECT RAISE(ABORT,'backup_schedule_authorization_immutable'); END;

-- A transfer away and back still needs a fresh grant. A mismatch against the
-- current owner alone would allow an old schedule to reactivate.
CREATE TRIGGER backup_schedule_owner_changed AFTER UPDATE OF owner_account_id ON organizations
WHEN NEW.owner_account_id!=OLD.owner_account_id
BEGIN
  UPDATE backup_schedule_authorizations SET state='ownership_transferred'
  WHERE organization_id=NEW.id AND state='active';
END;
