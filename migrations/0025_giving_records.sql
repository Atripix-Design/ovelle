-- Manual financial records are organization-owned; schedules never create payments.
CREATE TABLE giving_records (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  id TEXT NOT NULL,
  supporter TEXT NOT NULL CHECK(length(trim(supporter)) BETWEEN 1 AND 200),
  fund TEXT NOT NULL CHECK(length(trim(fund)) BETWEEN 1 AND 200),
  amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents BETWEEN 1 AND 100000000000),
  date TEXT NOT NULL CHECK(length(date)=10),
  status TEXT NOT NULL CHECK(status IN ('received','pledged','scheduled')),
  interval_count INTEGER,
  interval_unit TEXT,
  actor_account_id TEXT NOT NULL REFERENCES accounts(id),
  session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id,id),
  FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id),
  CHECK((status='scheduled' AND typeof(interval_count)='integer' AND interval_unit IS NOT NULL AND interval_count BETWEEN 1 AND 120 AND interval_unit IN ('week','month','year')) OR
        (status IN ('received','pledged') AND interval_count IS NULL AND interval_unit IS NULL))
);
CREATE INDEX giving_records_recent ON giving_records(organization_id,date DESC,id DESC);
CREATE TABLE giving_receipts (
  actor_account_id TEXT NOT NULL REFERENCES accounts(id), organization_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL, request_digest TEXT NOT NULL, record_id TEXT NOT NULL,
  PRIMARY KEY(actor_account_id,organization_id,idempotency_key),
  FOREIGN KEY(organization_id,record_id) REFERENCES giving_records(organization_id,id)
);
CREATE TRIGGER giving_records_no_update BEFORE UPDATE ON giving_records BEGIN SELECT RAISE(ABORT,'giving_record_immutable'); END;
CREATE TRIGGER giving_records_no_delete BEFORE DELETE ON giving_records BEGIN SELECT RAISE(ABORT,'giving_record_immutable'); END;
CREATE TRIGGER giving_receipts_no_update BEFORE UPDATE ON giving_receipts BEGIN SELECT RAISE(ABORT,'giving_receipt_immutable'); END;
CREATE TRIGGER giving_receipts_no_delete BEFORE DELETE ON giving_receipts BEGIN SELECT RAISE(ABORT,'giving_receipt_immutable'); END;

-- Ending a schedule preserves the original commitment and its audit history.
CREATE TABLE giving_schedule_ends (
  organization_id TEXT NOT NULL, record_id TEXT NOT NULL, actor_account_id TEXT NOT NULL REFERENCES accounts(id),
  session_id TEXT NOT NULL, ended_at INTEGER NOT NULL, PRIMARY KEY(organization_id,record_id),
  FOREIGN KEY(organization_id,record_id) REFERENCES giving_records(organization_id,id),
  FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id)
);
CREATE TABLE giving_schedule_end_receipts (
  organization_id TEXT NOT NULL, actor_account_id TEXT NOT NULL REFERENCES accounts(id), request_key TEXT NOT NULL,
  record_id TEXT NOT NULL, PRIMARY KEY(organization_id,actor_account_id,request_key),
  FOREIGN KEY(organization_id,record_id) REFERENCES giving_schedule_ends(organization_id,record_id)
);
CREATE TRIGGER giving_schedule_end_requires_schedule BEFORE INSERT ON giving_schedule_ends
WHEN NOT EXISTS(SELECT 1 FROM giving_records WHERE organization_id=NEW.organization_id AND id=NEW.record_id AND status='scheduled')
BEGIN SELECT RAISE(ABORT,'giving_end_not_schedule'); END;
CREATE TRIGGER giving_schedule_end_no_update BEFORE UPDATE ON giving_schedule_ends BEGIN SELECT RAISE(ABORT,'giving_schedule_end_immutable'); END;
CREATE TRIGGER giving_schedule_end_no_delete BEFORE DELETE ON giving_schedule_ends BEGIN SELECT RAISE(ABORT,'giving_schedule_end_immutable'); END;
CREATE TRIGGER giving_schedule_end_receipt_no_update BEFORE UPDATE ON giving_schedule_end_receipts BEGIN SELECT RAISE(ABORT,'giving_schedule_end_receipt_immutable'); END;
CREATE TRIGGER giving_schedule_end_receipt_no_delete BEFORE DELETE ON giving_schedule_end_receipts BEGIN SELECT RAISE(ABORT,'giving_schedule_end_receipt_immutable'); END;

-- OAuth attempts are single-use; encrypted credentials remain in an escrow row
-- until a live owner guard atomically links the provider account. No plaintext
-- provider credential or OAuth state is stored in this database.
CREATE TABLE giving_square_attempts (
  state_digest TEXT PRIMARY KEY CHECK(length(state_digest)=64),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  actor_account_id TEXT NOT NULL REFERENCES accounts(id),
  session_id TEXT NOT NULL, transport TEXT NOT NULL CHECK(transport IN ('browser','desktop')),
  environment TEXT NOT NULL CHECK(environment IN ('sandbox','production')), generation INTEGER NOT NULL CHECK(generation>=0),
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
  status TEXT NOT NULL CHECK(status IN ('started','claimed','exchanged','linked')),
  merchant_id TEXT, key_version TEXT, ciphertext TEXT,
  FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id),
  UNIQUE(organization_id,state_digest),
  CHECK((status IN ('started','claimed') AND merchant_id IS NULL AND key_version IS NULL AND ciphertext IS NULL) OR
        (status IN ('exchanged','linked') AND merchant_id IS NOT NULL AND key_version IS NOT NULL AND ciphertext IS NOT NULL))
);
CREATE TABLE giving_square_connections (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  state_digest TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK(environment IN ('sandbox','production')),
  connected_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoking','revoked')),
  revoking_actor_id TEXT REFERENCES accounts(id), revoking_at INTEGER, revoked_at INTEGER,
  FOREIGN KEY(organization_id,state_digest) REFERENCES giving_square_attempts(organization_id,state_digest),
  CHECK((status='active' AND revoking_actor_id IS NULL AND revoking_at IS NULL AND revoked_at IS NULL) OR
        (status='revoking' AND revoking_actor_id IS NOT NULL AND revoking_at IS NOT NULL AND revoked_at IS NULL) OR
        (status='revoked' AND revoking_actor_id IS NOT NULL AND revoking_at IS NOT NULL AND revoked_at IS NOT NULL))
);
CREATE UNIQUE INDEX giving_square_active_org ON giving_square_connections(organization_id) WHERE status != 'revoked';
CREATE UNIQUE INDEX giving_square_active_merchant ON giving_square_connections(environment,merchant_id) WHERE status != 'revoked';
CREATE TRIGGER giving_square_connection_transition BEFORE UPDATE ON giving_square_connections
WHEN NEW.organization_id IS NOT OLD.organization_id OR NEW.state_digest IS NOT OLD.state_digest OR NEW.merchant_id IS NOT OLD.merchant_id OR NEW.environment IS NOT OLD.environment OR NEW.connected_at IS NOT OLD.connected_at OR
 NOT ((OLD.status='active' AND NEW.status='revoking') OR (OLD.status='revoking' AND NEW.status='revoked' AND NEW.revoking_actor_id IS OLD.revoking_actor_id AND NEW.revoking_at IS OLD.revoking_at))
BEGIN SELECT RAISE(ABORT,'square_connection_invalid_transition'); END;
CREATE TRIGGER giving_square_connection_no_delete BEFORE DELETE ON giving_square_connections BEGIN SELECT RAISE(ABORT,'square_connection_immutable'); END;
CREATE TRIGGER giving_square_attempt_no_delete BEFORE DELETE ON giving_square_attempts BEGIN SELECT RAISE(ABORT,'square_attempt_immutable'); END;
CREATE TRIGGER giving_square_attempt_transition BEFORE UPDATE ON giving_square_attempts
WHEN NEW.state_digest IS NOT OLD.state_digest OR NEW.organization_id IS NOT OLD.organization_id OR NEW.actor_account_id IS NOT OLD.actor_account_id OR NEW.session_id IS NOT OLD.session_id OR NEW.transport IS NOT OLD.transport OR NEW.environment IS NOT OLD.environment OR NEW.generation IS NOT OLD.generation OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at OR
 NOT ((OLD.status='started' AND NEW.status='claimed') OR (OLD.status='claimed' AND NEW.status='exchanged') OR (OLD.status='exchanged' AND NEW.status='linked')) OR
 (OLD.status='exchanged' AND (NEW.merchant_id IS NOT OLD.merchant_id OR NEW.key_version IS NOT OLD.key_version OR NEW.ciphertext IS NOT OLD.ciphertext))
BEGIN SELECT RAISE(ABORT,'square_attempt_invalid_transition'); END;
CREATE TRIGGER giving_square_connection_requires_escrow BEFORE INSERT ON giving_square_connections
WHEN NOT EXISTS(SELECT 1 FROM giving_square_attempts a WHERE a.state_digest=NEW.state_digest AND a.organization_id=NEW.organization_id AND a.merchant_id=NEW.merchant_id AND a.environment=NEW.environment AND a.status='exchanged')
BEGIN SELECT RAISE(ABORT,'square_connection_missing_escrow'); END;

-- A claimed refresh blocks all further refreshes until its result is recorded.
-- An ambiguous provider response stays unknown instead of retrying a token.
CREATE TABLE giving_square_refreshes (
  state_digest TEXT NOT NULL REFERENCES giving_square_connections(state_digest), base_version INTEGER NOT NULL CHECK(base_version>=0),
  status TEXT NOT NULL CHECK(status IN ('claimed','completed','unknown')),
  actor_account_id TEXT NOT NULL REFERENCES accounts(id), session_id TEXT NOT NULL,
  started_at INTEGER NOT NULL, finished_at INTEGER,
  PRIMARY KEY(state_digest,base_version), FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id),
  CHECK((status='claimed' AND finished_at IS NULL) OR (status IN ('completed','unknown') AND finished_at IS NOT NULL))
);
CREATE TABLE giving_square_token_versions (
  state_digest TEXT NOT NULL REFERENCES giving_square_connections(state_digest), version INTEGER NOT NULL CHECK(version>0),
  key_version TEXT NOT NULL, ciphertext TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(state_digest,version)
);
CREATE TRIGGER giving_square_refresh_no_delete BEFORE DELETE ON giving_square_refreshes BEGIN SELECT RAISE(ABORT,'square_refresh_immutable'); END;
CREATE TRIGGER giving_square_refresh_transition BEFORE UPDATE ON giving_square_refreshes
WHEN NEW.state_digest IS NOT OLD.state_digest OR NEW.base_version IS NOT OLD.base_version OR NEW.actor_account_id IS NOT OLD.actor_account_id OR NEW.session_id IS NOT OLD.session_id OR NEW.started_at IS NOT OLD.started_at OR OLD.status!='claimed' OR NEW.status NOT IN ('completed','unknown')
BEGIN SELECT RAISE(ABORT,'square_refresh_invalid_transition'); END;
CREATE TRIGGER giving_square_token_no_update BEFORE UPDATE ON giving_square_token_versions BEGIN SELECT RAISE(ABORT,'square_token_immutable'); END;
CREATE TRIGGER giving_square_token_no_delete BEFORE DELETE ON giving_square_token_versions BEGIN SELECT RAISE(ABORT,'square_token_immutable'); END;
CREATE TRIGGER giving_square_token_requires_claim BEFORE INSERT ON giving_square_token_versions
WHEN NOT EXISTS(SELECT 1 FROM giving_square_refreshes WHERE state_digest=NEW.state_digest AND base_version=NEW.version-1 AND status='claimed')
BEGIN SELECT RAISE(ABORT,'square_token_missing_claim'); END;

-- Explicit human matches do not create a second gift or silently attach a
-- provider customer to an Ovelle donor. The snapshot is evidence, not a claim
-- that Square cannot later update a payment or refund.
CREATE TABLE giving_square_links (
  link_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, payment_id TEXT NOT NULL, record_id TEXT NOT NULL,
  connection_state TEXT NOT NULL REFERENCES giving_square_connections(state_digest),
  merchant_id TEXT NOT NULL, environment TEXT NOT NULL CHECK(environment IN ('sandbox','production')),
  payment_updated_at TEXT NOT NULL, checked_through TEXT NOT NULL,
  net_amount_cents INTEGER NOT NULL CHECK(typeof(net_amount_cents)='integer' AND net_amount_cents>0),
  actor_account_id TEXT NOT NULL REFERENCES accounts(id), session_id TEXT NOT NULL,
  linked_at INTEGER NOT NULL, unlinked_at INTEGER, unlinked_by TEXT REFERENCES accounts(id),
  CHECK((unlinked_at IS NULL AND unlinked_by IS NULL) OR (unlinked_at IS NOT NULL AND unlinked_by IS NOT NULL)),
  FOREIGN KEY(organization_id,record_id) REFERENCES giving_records(organization_id,id),
  FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id)
);
CREATE UNIQUE INDEX giving_square_link_active_payment ON giving_square_links(environment,merchant_id,payment_id) WHERE unlinked_at IS NULL;
CREATE UNIQUE INDEX giving_square_link_active_record ON giving_square_links(organization_id,record_id) WHERE unlinked_at IS NULL;
CREATE TABLE giving_square_link_receipts (
  organization_id TEXT NOT NULL REFERENCES organizations(id), actor_account_id TEXT NOT NULL REFERENCES accounts(id), request_key TEXT NOT NULL,
  payment_id TEXT NOT NULL, record_id TEXT NOT NULL, link_id TEXT NOT NULL REFERENCES giving_square_links(link_id),
  PRIMARY KEY(organization_id,actor_account_id,request_key)
);
CREATE TRIGGER giving_square_link_receipt_no_update BEFORE UPDATE ON giving_square_link_receipts BEGIN SELECT RAISE(ABORT,'square_link_receipt_immutable'); END;
CREATE TRIGGER giving_square_link_receipt_no_delete BEFORE DELETE ON giving_square_link_receipts BEGIN SELECT RAISE(ABORT,'square_link_receipt_immutable'); END;
CREATE TRIGGER giving_square_link_transition BEFORE UPDATE ON giving_square_links
WHEN NEW.link_id IS NOT OLD.link_id OR NEW.organization_id IS NOT OLD.organization_id OR NEW.payment_id IS NOT OLD.payment_id OR NEW.record_id IS NOT OLD.record_id OR NEW.connection_state IS NOT OLD.connection_state OR NEW.merchant_id IS NOT OLD.merchant_id OR NEW.environment IS NOT OLD.environment OR NEW.payment_updated_at IS NOT OLD.payment_updated_at OR NEW.checked_through IS NOT OLD.checked_through OR NEW.net_amount_cents IS NOT OLD.net_amount_cents OR NEW.actor_account_id IS NOT OLD.actor_account_id OR NEW.session_id IS NOT OLD.session_id OR NEW.linked_at IS NOT OLD.linked_at OR OLD.unlinked_at IS NOT NULL OR NEW.unlinked_at IS NULL OR NEW.unlinked_by IS NULL
BEGIN SELECT RAISE(ABORT,'square_link_invalid_transition'); END;
CREATE TRIGGER giving_square_link_no_delete BEFORE DELETE ON giving_square_links BEGIN SELECT RAISE(ABORT,'square_link_immutable'); END;
CREATE TRIGGER giving_square_link_requires_match BEFORE INSERT ON giving_square_links
WHEN NOT EXISTS(SELECT 1 FROM giving_square_connections c JOIN giving_records g ON g.organization_id=c.organization_id
  WHERE c.state_digest=NEW.connection_state AND c.organization_id=NEW.organization_id AND c.merchant_id=NEW.merchant_id AND c.environment=NEW.environment AND c.status='active'
    AND g.id=NEW.record_id AND g.status='received' AND g.amount_cents=NEW.net_amount_cents)
  OR EXISTS(SELECT 1 FROM giving_stripe_links WHERE organization_id=NEW.organization_id AND record_id=NEW.record_id AND unlinked_at IS NULL)
BEGIN SELECT RAISE(ABORT,'square_link_invalid_match'); END;

CREATE TABLE giving_stripe_attempts (
  state_digest TEXT PRIMARY KEY CHECK(length(state_digest)=64), organization_id TEXT NOT NULL REFERENCES organizations(id),
  actor_account_id TEXT NOT NULL REFERENCES accounts(id), session_id TEXT NOT NULL, transport TEXT NOT NULL CHECK(transport IN ('browser','desktop')),
  livemode INTEGER NOT NULL CHECK(livemode IN (0,1)), generation INTEGER NOT NULL CHECK(generation>=0), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
  status TEXT NOT NULL CHECK(status IN ('started','claimed','exchanged','linked')), account_id TEXT, key_version TEXT, ciphertext TEXT,
  FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id), UNIQUE(organization_id,state_digest),
  CHECK((status IN ('started','claimed') AND account_id IS NULL AND key_version IS NULL AND ciphertext IS NULL) OR (status IN ('exchanged','linked') AND account_id IS NOT NULL AND key_version IS NOT NULL AND ciphertext IS NOT NULL))
);
CREATE TABLE giving_stripe_connections (
  organization_id TEXT NOT NULL REFERENCES organizations(id), state_digest TEXT PRIMARY KEY, account_id TEXT NOT NULL,
  livemode INTEGER NOT NULL CHECK(livemode IN (0,1)), authorized_at INTEGER NOT NULL,
  FOREIGN KEY(organization_id,state_digest) REFERENCES giving_stripe_attempts(organization_id,state_digest)
);
CREATE TABLE giving_stripe_retirements (
  state_digest TEXT PRIMARY KEY REFERENCES giving_stripe_connections(state_digest), actor_account_id TEXT NOT NULL REFERENCES accounts(id),
  session_id TEXT NOT NULL, retired_at INTEGER NOT NULL, FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id)
);
CREATE TRIGGER giving_stripe_retirement_no_update BEFORE UPDATE ON giving_stripe_retirements BEGIN SELECT RAISE(ABORT,'stripe_retirement_immutable'); END;
CREATE TRIGGER giving_stripe_retirement_no_delete BEFORE DELETE ON giving_stripe_retirements BEGIN SELECT RAISE(ABORT,'stripe_retirement_immutable'); END;
CREATE TRIGGER giving_stripe_one_active_connection BEFORE INSERT ON giving_stripe_connections
WHEN EXISTS(SELECT 1 FROM giving_stripe_connections c WHERE (c.organization_id=NEW.organization_id OR (c.livemode=NEW.livemode AND c.account_id=NEW.account_id)) AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements r WHERE r.state_digest=c.state_digest))
BEGIN SELECT RAISE(ABORT,'stripe_active_connection_exists'); END;
CREATE TRIGGER giving_stripe_attempt_no_delete BEFORE DELETE ON giving_stripe_attempts BEGIN SELECT RAISE(ABORT,'stripe_attempt_immutable'); END;
CREATE TRIGGER giving_stripe_attempt_transition BEFORE UPDATE ON giving_stripe_attempts
WHEN NEW.state_digest IS NOT OLD.state_digest OR NEW.organization_id IS NOT OLD.organization_id OR NEW.actor_account_id IS NOT OLD.actor_account_id OR NEW.session_id IS NOT OLD.session_id OR NEW.transport IS NOT OLD.transport OR NEW.livemode IS NOT OLD.livemode OR NEW.generation IS NOT OLD.generation OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at OR
 NOT ((OLD.status='started' AND NEW.status='claimed') OR (OLD.status='claimed' AND NEW.status='exchanged') OR (OLD.status='exchanged' AND NEW.status='linked')) OR
 (OLD.status='exchanged' AND (NEW.account_id IS NOT OLD.account_id OR NEW.key_version IS NOT OLD.key_version OR NEW.ciphertext IS NOT OLD.ciphertext))
BEGIN SELECT RAISE(ABORT,'stripe_attempt_invalid_transition'); END;
CREATE TRIGGER giving_stripe_connection_no_update BEFORE UPDATE ON giving_stripe_connections BEGIN SELECT RAISE(ABORT,'stripe_connection_immutable'); END;
CREATE TRIGGER giving_stripe_connection_no_delete BEFORE DELETE ON giving_stripe_connections BEGIN SELECT RAISE(ABORT,'stripe_connection_immutable'); END;
CREATE TRIGGER giving_stripe_connection_requires_escrow BEFORE INSERT ON giving_stripe_connections
WHEN NOT EXISTS(SELECT 1 FROM giving_stripe_attempts a WHERE a.state_digest=NEW.state_digest AND a.organization_id=NEW.organization_id AND a.account_id=NEW.account_id AND a.livemode=NEW.livemode AND a.status='exchanged')
BEGIN SELECT RAISE(ABORT,'stripe_connection_missing_escrow'); END;
CREATE TABLE giving_stripe_refreshes (
  state_digest TEXT NOT NULL REFERENCES giving_stripe_connections(state_digest), base_version INTEGER NOT NULL CHECK(base_version>=0),
  status TEXT NOT NULL CHECK(status IN ('claimed','completed','unknown')), actor_account_id TEXT NOT NULL REFERENCES accounts(id), session_id TEXT NOT NULL,
  started_at INTEGER NOT NULL, finished_at INTEGER, PRIMARY KEY(state_digest,base_version),
  FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id),
  CHECK((status='claimed' AND finished_at IS NULL) OR (status IN ('completed','unknown') AND finished_at IS NOT NULL))
);
CREATE TABLE giving_stripe_token_versions (
  state_digest TEXT NOT NULL REFERENCES giving_stripe_connections(state_digest), version INTEGER NOT NULL CHECK(version>0),
  key_version TEXT NOT NULL, ciphertext TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(state_digest,version)
);
CREATE TRIGGER giving_stripe_refresh_no_delete BEFORE DELETE ON giving_stripe_refreshes BEGIN SELECT RAISE(ABORT,'stripe_refresh_immutable'); END;
CREATE TRIGGER giving_stripe_refresh_transition BEFORE UPDATE ON giving_stripe_refreshes
WHEN NEW.state_digest IS NOT OLD.state_digest OR NEW.base_version IS NOT OLD.base_version OR NEW.actor_account_id IS NOT OLD.actor_account_id OR NEW.session_id IS NOT OLD.session_id OR NEW.started_at IS NOT OLD.started_at OR OLD.status!='claimed' OR NEW.status NOT IN ('completed','unknown')
BEGIN SELECT RAISE(ABORT,'stripe_refresh_invalid_transition'); END;
CREATE TRIGGER giving_stripe_token_no_update BEFORE UPDATE ON giving_stripe_token_versions BEGIN SELECT RAISE(ABORT,'stripe_token_immutable'); END;
CREATE TRIGGER giving_stripe_token_no_delete BEFORE DELETE ON giving_stripe_token_versions BEGIN SELECT RAISE(ABORT,'stripe_token_immutable'); END;
CREATE TRIGGER giving_stripe_token_requires_claim BEFORE INSERT ON giving_stripe_token_versions
WHEN NOT EXISTS(SELECT 1 FROM giving_stripe_refreshes WHERE state_digest=NEW.state_digest AND base_version=NEW.version-1 AND status='claimed')
BEGIN SELECT RAISE(ABORT,'stripe_token_missing_claim'); END;

-- Matching is explicit, never an import or donor inference. A recorded gift
-- may have only one active processor match across Square and Stripe.
CREATE TABLE giving_stripe_links (
  link_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, charge_id TEXT NOT NULL, record_id TEXT NOT NULL,
  connection_state TEXT NOT NULL REFERENCES giving_stripe_connections(state_digest), account_id TEXT NOT NULL,
  livemode INTEGER NOT NULL CHECK(livemode IN (0,1)), checked_through INTEGER NOT NULL,
  net_amount_cents INTEGER NOT NULL CHECK(typeof(net_amount_cents)='integer' AND net_amount_cents>0),
  actor_account_id TEXT NOT NULL REFERENCES accounts(id), session_id TEXT NOT NULL, linked_at INTEGER NOT NULL,
  unlinked_at INTEGER, unlinked_by TEXT REFERENCES accounts(id),
  CHECK((unlinked_at IS NULL AND unlinked_by IS NULL) OR (unlinked_at IS NOT NULL AND unlinked_by IS NOT NULL)),
  FOREIGN KEY(organization_id,record_id) REFERENCES giving_records(organization_id,id),
  FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id)
);
CREATE UNIQUE INDEX giving_stripe_link_active_charge ON giving_stripe_links(livemode,account_id,charge_id) WHERE unlinked_at IS NULL;
CREATE UNIQUE INDEX giving_stripe_link_active_record ON giving_stripe_links(organization_id,record_id) WHERE unlinked_at IS NULL;
CREATE TRIGGER giving_stripe_link_transition BEFORE UPDATE ON giving_stripe_links
WHEN NEW.link_id IS NOT OLD.link_id OR NEW.organization_id IS NOT OLD.organization_id OR NEW.charge_id IS NOT OLD.charge_id OR NEW.record_id IS NOT OLD.record_id OR NEW.connection_state IS NOT OLD.connection_state OR NEW.account_id IS NOT OLD.account_id OR NEW.livemode IS NOT OLD.livemode OR NEW.checked_through IS NOT OLD.checked_through OR NEW.net_amount_cents IS NOT OLD.net_amount_cents OR NEW.actor_account_id IS NOT OLD.actor_account_id OR NEW.session_id IS NOT OLD.session_id OR NEW.linked_at IS NOT OLD.linked_at OR OLD.unlinked_at IS NOT NULL OR NEW.unlinked_at IS NULL OR NEW.unlinked_by IS NULL
BEGIN SELECT RAISE(ABORT,'stripe_link_invalid_transition'); END;
CREATE TRIGGER giving_stripe_link_no_delete BEFORE DELETE ON giving_stripe_links BEGIN SELECT RAISE(ABORT,'stripe_link_immutable'); END;
CREATE TRIGGER giving_stripe_link_requires_match BEFORE INSERT ON giving_stripe_links
WHEN NOT EXISTS(SELECT 1 FROM giving_stripe_connections c JOIN giving_records g ON g.organization_id=c.organization_id
  WHERE c.state_digest=NEW.connection_state AND c.organization_id=NEW.organization_id AND c.account_id=NEW.account_id AND c.livemode=NEW.livemode
    AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements r WHERE r.state_digest=c.state_digest)
    AND g.id=NEW.record_id AND g.status='received' AND g.amount_cents=NEW.net_amount_cents)
  OR EXISTS(SELECT 1 FROM giving_square_links WHERE organization_id=NEW.organization_id AND record_id=NEW.record_id AND unlinked_at IS NULL)
BEGIN SELECT RAISE(ABORT,'stripe_link_invalid_match'); END;
CREATE TABLE giving_stripe_link_receipts (
  organization_id TEXT NOT NULL REFERENCES organizations(id), actor_account_id TEXT NOT NULL REFERENCES accounts(id), request_key TEXT NOT NULL,
  charge_id TEXT NOT NULL, record_id TEXT NOT NULL, link_id TEXT NOT NULL REFERENCES giving_stripe_links(link_id),
  PRIMARY KEY(organization_id,actor_account_id,request_key)
);
CREATE TRIGGER giving_stripe_link_receipt_no_update BEFORE UPDATE ON giving_stripe_link_receipts BEGIN SELECT RAISE(ABORT,'stripe_link_receipt_immutable'); END;
CREATE TRIGGER giving_stripe_link_receipt_no_delete BEFORE DELETE ON giving_stripe_link_receipts BEGIN SELECT RAISE(ABORT,'stripe_link_receipt_immutable'); END;

CREATE TABLE giving_justgiving_attempts (
  state_digest TEXT PRIMARY KEY CHECK(length(state_digest)=64), organization_id TEXT NOT NULL REFERENCES organizations(id),
  actor_account_id TEXT NOT NULL REFERENCES accounts(id), session_id TEXT NOT NULL, transport TEXT NOT NULL CHECK(transport IN ('browser','desktop')),
  realm TEXT NOT NULL CHECK(realm IN ('staging','production')), generation INTEGER NOT NULL CHECK(generation>=0), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
  status TEXT NOT NULL CHECK(status IN ('started','claimed','exchanged','linked')), user_id TEXT, environment_id TEXT, key_version TEXT, ciphertext TEXT,
  FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id), UNIQUE(organization_id,state_digest),
  CHECK((status IN ('started','claimed') AND user_id IS NULL AND environment_id IS NULL AND key_version IS NULL AND ciphertext IS NULL) OR
        (status IN ('exchanged','linked') AND user_id IS NOT NULL AND environment_id IS NOT NULL AND key_version IS NOT NULL AND ciphertext IS NOT NULL))
);
CREATE TABLE giving_justgiving_connections (
  organization_id TEXT NOT NULL REFERENCES organizations(id), state_digest TEXT PRIMARY KEY, user_id TEXT NOT NULL, environment_id TEXT NOT NULL,
  realm TEXT NOT NULL CHECK(realm IN ('staging','production')), authorized_at INTEGER NOT NULL,
  FOREIGN KEY(organization_id,state_digest) REFERENCES giving_justgiving_attempts(organization_id,state_digest)
);
CREATE TABLE giving_justgiving_retirements (
  state_digest TEXT PRIMARY KEY REFERENCES giving_justgiving_connections(state_digest), actor_account_id TEXT NOT NULL REFERENCES accounts(id),
  session_id TEXT NOT NULL, retired_at INTEGER NOT NULL, FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id)
);
CREATE TRIGGER giving_justgiving_retirement_no_update BEFORE UPDATE ON giving_justgiving_retirements BEGIN SELECT RAISE(ABORT,'justgiving_retirement_immutable'); END;
CREATE TRIGGER giving_justgiving_retirement_no_delete BEFORE DELETE ON giving_justgiving_retirements BEGIN SELECT RAISE(ABORT,'justgiving_retirement_immutable'); END;
CREATE TRIGGER giving_justgiving_one_active_connection BEFORE INSERT ON giving_justgiving_connections
WHEN EXISTS(SELECT 1 FROM giving_justgiving_connections c WHERE (c.organization_id=NEW.organization_id OR (c.realm=NEW.realm AND c.environment_id=NEW.environment_id)) AND NOT EXISTS(SELECT 1 FROM giving_justgiving_retirements r WHERE r.state_digest=c.state_digest))
BEGIN SELECT RAISE(ABORT,'justgiving_active_connection_exists'); END;
CREATE TRIGGER giving_justgiving_attempt_no_delete BEFORE DELETE ON giving_justgiving_attempts BEGIN SELECT RAISE(ABORT,'justgiving_attempt_immutable'); END;
CREATE TRIGGER giving_justgiving_attempt_transition BEFORE UPDATE ON giving_justgiving_attempts
WHEN NEW.state_digest IS NOT OLD.state_digest OR NEW.organization_id IS NOT OLD.organization_id OR NEW.actor_account_id IS NOT OLD.actor_account_id OR NEW.session_id IS NOT OLD.session_id OR NEW.transport IS NOT OLD.transport OR NEW.realm IS NOT OLD.realm OR NEW.generation IS NOT OLD.generation OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at OR
 NOT ((OLD.status='started' AND NEW.status='claimed') OR (OLD.status='claimed' AND NEW.status='exchanged') OR (OLD.status='exchanged' AND NEW.status='linked')) OR
 (OLD.status='exchanged' AND (NEW.user_id IS NOT OLD.user_id OR NEW.environment_id IS NOT OLD.environment_id OR NEW.key_version IS NOT OLD.key_version OR NEW.ciphertext IS NOT OLD.ciphertext))
BEGIN SELECT RAISE(ABORT,'justgiving_attempt_invalid_transition'); END;
CREATE TRIGGER giving_justgiving_connection_no_update BEFORE UPDATE ON giving_justgiving_connections BEGIN SELECT RAISE(ABORT,'justgiving_connection_immutable'); END;
CREATE TRIGGER giving_justgiving_connection_no_delete BEFORE DELETE ON giving_justgiving_connections BEGIN SELECT RAISE(ABORT,'justgiving_connection_immutable'); END;
CREATE TRIGGER giving_justgiving_connection_requires_escrow BEFORE INSERT ON giving_justgiving_connections
WHEN NOT EXISTS(SELECT 1 FROM giving_justgiving_attempts a WHERE a.state_digest=NEW.state_digest AND a.organization_id=NEW.organization_id AND a.user_id=NEW.user_id AND a.environment_id=NEW.environment_id AND a.realm=NEW.realm AND a.status='exchanged')
BEGIN SELECT RAISE(ABORT,'justgiving_connection_missing_escrow'); END;
CREATE TABLE giving_justgiving_refreshes (
  state_digest TEXT NOT NULL REFERENCES giving_justgiving_connections(state_digest), base_version INTEGER NOT NULL CHECK(base_version>=0),
  status TEXT NOT NULL CHECK(status IN ('claimed','completed','unknown')), actor_account_id TEXT NOT NULL REFERENCES accounts(id), session_id TEXT NOT NULL,
  started_at INTEGER NOT NULL, finished_at INTEGER, PRIMARY KEY(state_digest,base_version),
  FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id),
  CHECK((status='claimed' AND finished_at IS NULL) OR (status IN ('completed','unknown') AND finished_at IS NOT NULL))
);
CREATE TABLE giving_justgiving_token_versions (
  state_digest TEXT NOT NULL REFERENCES giving_justgiving_connections(state_digest), version INTEGER NOT NULL CHECK(version>0),
  key_version TEXT NOT NULL, ciphertext TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(state_digest,version)
);
CREATE TRIGGER giving_justgiving_refresh_no_delete BEFORE DELETE ON giving_justgiving_refreshes BEGIN SELECT RAISE(ABORT,'justgiving_refresh_immutable'); END;
CREATE TRIGGER giving_justgiving_refresh_transition BEFORE UPDATE ON giving_justgiving_refreshes
WHEN NEW.state_digest IS NOT OLD.state_digest OR NEW.base_version IS NOT OLD.base_version OR NEW.actor_account_id IS NOT OLD.actor_account_id OR NEW.session_id IS NOT OLD.session_id OR NEW.started_at IS NOT OLD.started_at OR OLD.status!='claimed' OR NEW.status NOT IN ('completed','unknown')
BEGIN SELECT RAISE(ABORT,'justgiving_refresh_invalid_transition'); END;
CREATE TRIGGER giving_justgiving_token_no_update BEFORE UPDATE ON giving_justgiving_token_versions BEGIN SELECT RAISE(ABORT,'justgiving_token_immutable'); END;
CREATE TRIGGER giving_justgiving_token_no_delete BEFORE DELETE ON giving_justgiving_token_versions BEGIN SELECT RAISE(ABORT,'justgiving_token_immutable'); END;
CREATE TRIGGER giving_justgiving_token_requires_claim BEFORE INSERT ON giving_justgiving_token_versions
WHEN NOT EXISTS(SELECT 1 FROM giving_justgiving_refreshes WHERE state_digest=NEW.state_digest AND base_version=NEW.version-1 AND status='claimed')
BEGIN SELECT RAISE(ABORT,'justgiving_token_missing_claim'); END;
