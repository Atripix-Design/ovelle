-- An operational shift-email preference never grants appreciation consent.
CREATE TABLE volunteer_recognition_preferences (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id),
  preference_id TEXT NOT NULL UNIQUE,
  recipient_email TEXT NOT NULL,
  opted_in_at INTEGER NOT NULL
);

-- There must be exactly one accepted roster identity for private recognition.
CREATE VIEW volunteer_recognition_accounts AS
SELECT organization_id, person_id, min(account_id) AS account_id
FROM volunteer_portal_invitations
WHERE account_id IS NOT NULL AND assignment_id IS NOT NULL
GROUP BY organization_id, person_id
HAVING count(DISTINCT account_id)=1;

CREATE VIEW volunteer_recognition_recipients AS
SELECT l.organization_id,l.person_id,p.account_id,p.preference_id,p.recipient_email
FROM volunteer_recognition_accounts l
JOIN volunteer_recognition_preferences p ON p.account_id=l.account_id
JOIN accounts a ON a.id=p.account_id AND a.email=p.recipient_email
WHERE a.email_verified_at IS NOT NULL AND a.disabled_at IS NULL;

CREATE VIEW volunteer_recognition_approved AS
SELECT a.organization_id,a.person_id,sum(d.approved_minutes) AS minutes
FROM volunteer_hours_submissions h
JOIN volunteer_assignments a ON a.organization_id=h.organization_id AND a.id=h.assignment_id
JOIN volunteer_hours_decisions d ON d.organization_id=h.organization_id AND d.submission_id=h.id
  AND d.rowid=(SELECT latest.rowid FROM volunteer_hours_decisions latest
    WHERE latest.organization_id=h.organization_id AND latest.submission_id=h.id ORDER BY latest.rowid DESC LIMIT 1)
WHERE h.state='approved' AND d.decision IN ('approve','adjust')
GROUP BY a.organization_id,a.person_id;

CREATE TABLE volunteer_recognition_outbox (
  id INTEGER PRIMARY KEY,
  organization_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  milestone_hours INTEGER NOT NULL CHECK (milestone_hours IN (10,25,50)),
  recipient_account_id TEXT NOT NULL REFERENCES accounts(id),
  preference_id TEXT NOT NULL,
  actor_account_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','sending','retry','accepted','failed','unknown','skipped')),
  provider_message_id TEXT,
  FOREIGN KEY (organization_id,person_id) REFERENCES volunteer_people(organization_id,id),
  FOREIGN KEY (session_id,actor_account_id) REFERENCES sessions(id,account_id),
  CHECK ((state='accepted')=(provider_message_id IS NOT NULL))
);

CREATE UNIQUE INDEX volunteer_recognition_milestone ON volunteer_recognition_outbox(organization_id,person_id,milestone_hours);
CREATE UNIQUE INDEX volunteer_recognition_contact_milestone ON volunteer_recognition_outbox(organization_id,recipient_account_id,milestone_hours);
CREATE INDEX volunteer_recognition_ready ON volunteer_recognition_outbox(state,next_attempt_at,id);
CREATE INDEX volunteer_recognition_stale ON volunteer_recognition_outbox(state,updated_at,id);

CREATE TRIGGER volunteer_recognition_preserve_receipt BEFORE UPDATE ON volunteer_recognition_outbox
WHEN NEW.organization_id<>OLD.organization_id OR NEW.person_id<>OLD.person_id OR NEW.milestone_hours<>OLD.milestone_hours
  OR NEW.recipient_account_id<>OLD.recipient_account_id OR NEW.preference_id<>OLD.preference_id
  OR NEW.actor_account_id<>OLD.actor_account_id OR NEW.session_id<>OLD.session_id OR NEW.created_at<>OLD.created_at
  OR OLD.state IN ('accepted','failed','unknown','skipped')
BEGIN SELECT RAISE(ABORT,'recognition receipt is immutable'); END;

CREATE TRIGGER volunteer_recognition_keep_receipt BEFORE DELETE ON volunteer_recognition_outbox
BEGIN SELECT RAISE(ABORT,'recognition receipt cannot be deleted'); END;
