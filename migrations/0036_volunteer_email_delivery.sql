-- Preferences apply to a verified destination and to events recorded after opt-in.
CREATE TABLE volunteer_email_preferences (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id),
  preference_id TEXT NOT NULL UNIQUE,
  recipient_email TEXT NOT NULL,
  opted_in_at INTEGER NOT NULL
);

CREATE VIEW volunteer_email_recipients AS
SELECT p.account_id,p.preference_id,p.recipient_email
FROM volunteer_email_preferences p
JOIN accounts a ON a.id=p.account_id AND a.email=p.recipient_email
WHERE a.email_verified_at IS NOT NULL AND a.disabled_at IS NULL;

-- One row per recipient event. A claimed request can only return to the queue
-- after a definite provider rejection. An interrupted request stays uncertain.
CREATE TABLE volunteer_email_outbox (
  id INTEGER PRIMARY KEY,
  organization_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,
  recipient_account_id TEXT NOT NULL REFERENCES accounts(id),
  preference_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('shift_confirmed','shift_changed','shift_canceled','hours_approved','hours_adjusted','hours_clarification','hours_declined')),
  event_key TEXT NOT NULL,
  shift_title TEXT NOT NULL,
  service_starts_at INTEGER NOT NULL,
  approved_minutes INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','sending','retry','accepted','failed','unknown','skipped')),
  provider_message_id TEXT,
  FOREIGN KEY (organization_id, assignment_id) REFERENCES volunteer_assignments(organization_id,id),
  CHECK ((state='accepted')=(provider_message_id IS NOT NULL))
);
CREATE UNIQUE INDEX volunteer_email_outbox_event ON volunteer_email_outbox(organization_id,assignment_id,kind,event_key);
CREATE INDEX volunteer_email_outbox_ready ON volunteer_email_outbox(state,next_attempt_at,id);
CREATE INDEX volunteer_email_outbox_stale ON volunteer_email_outbox(state,updated_at);
CREATE INDEX volunteer_email_outbox_recipient ON volunteer_email_outbox(recipient_account_id,created_at DESC,id DESC);

CREATE TRIGGER volunteer_email_queue_placement AFTER INSERT ON volunteer_placement_notices
BEGIN
  INSERT INTO volunteer_email_outbox (
    organization_id,assignment_id,recipient_account_id,preference_id,kind,event_key,shift_title,service_starts_at,
    created_at,updated_at,next_attempt_at
  )
  SELECT NEW.organization_id,NEW.assignment_id,p.account_id,p.preference_id,'shift_'||NEW.kind,
    CAST(NEW.sequence AS TEXT),NEW.title,NEW.starts_at,NEW.occurred_at,NEW.occurred_at,NEW.occurred_at
  FROM volunteer_portal_invitations i
  JOIN volunteer_email_recipients p ON p.account_id=i.account_id
  WHERE i.organization_id=NEW.organization_id AND i.assignment_id=NEW.assignment_id;
END;

CREATE TRIGGER volunteer_email_queue_review AFTER INSERT ON volunteer_hours_decisions
BEGIN
  INSERT INTO volunteer_email_outbox (
    organization_id,assignment_id,recipient_account_id,preference_id,kind,event_key,shift_title,service_starts_at,
    approved_minutes,created_at,updated_at,next_attempt_at
  )
  SELECT NEW.organization_id,s.assignment_id,p.account_id,p.preference_id,
    CASE NEW.decision WHEN 'approve' THEN 'hours_approved' WHEN 'adjust' THEN 'hours_adjusted'
      WHEN 'clarify' THEN 'hours_clarification' ELSE 'hours_declined' END,
    NEW.id,o.title,o.starts_at,NEW.approved_minutes,NEW.created_at,NEW.created_at,NEW.created_at
  FROM volunteer_hours_submissions s
  JOIN volunteer_portal_invitations i ON i.organization_id=s.organization_id AND i.assignment_id=s.assignment_id
  JOIN volunteer_occurrences o ON o.organization_id=i.organization_id AND o.id=i.occurrence_id
  JOIN volunteer_email_recipients p ON p.account_id=i.account_id
  WHERE s.organization_id=NEW.organization_id AND s.id=NEW.submission_id;
END;
