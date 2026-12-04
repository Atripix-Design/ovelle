-- Reservations count one provider attempt per organization/request in its UTC month.
CREATE TABLE participation_assistant_turns (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  month_utc TEXT NOT NULL,
  request_key TEXT NOT NULL,
  PRIMARY KEY (organization_id, account_id, request_key)
) STRICT;

CREATE INDEX participation_assistant_turns_month
  ON participation_assistant_turns(organization_id, month_utc);
