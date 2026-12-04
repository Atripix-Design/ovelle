-- The predecessor scheduler only claims volunteer_email_outbox. Keep new
-- kinds separate so a rolling deployment or rollback cannot send them with
-- the previous renderer. The ordinary outbox and its receipts stay intact.
CREATE TABLE volunteer_scheduled_email_outbox (
  id INTEGER PRIMARY KEY,
  organization_id TEXT NOT NULL,
  assignment_id TEXT,
  invitation_id TEXT REFERENCES volunteer_portal_invitations(id),
  -- The reference locates an invitation only for its authenticated recipient.
  offer_reference TEXT UNIQUE CHECK (offer_reference IS NULL OR
    (length(offer_reference)=43 AND offer_reference NOT GLOB '*[^A-Za-z0-9_-]*')),
  recipient_account_id TEXT NOT NULL REFERENCES accounts(id),
  preference_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('shift_reminder','waitlist_offer')),
  event_key TEXT NOT NULL,
  shift_title TEXT NOT NULL,
  service_starts_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','sending','retry','accepted','failed','unknown','skipped')),
  provider_message_id TEXT,
  FOREIGN KEY (organization_id,assignment_id) REFERENCES volunteer_assignments(organization_id,id),
  CHECK ((state='accepted')=(provider_message_id IS NOT NULL)),
  CHECK ((kind='waitlist_offer' AND assignment_id IS NULL AND invitation_id IS NOT NULL AND offer_reference IS NOT NULL)
    OR (kind='shift_reminder' AND assignment_id IS NOT NULL AND invitation_id IS NULL AND offer_reference IS NULL))
);
CREATE UNIQUE INDEX volunteer_scheduled_email_reminder ON volunteer_scheduled_email_outbox(organization_id,assignment_id,kind,event_key)
  WHERE kind='shift_reminder';
CREATE UNIQUE INDEX volunteer_scheduled_email_offer ON volunteer_scheduled_email_outbox(organization_id,event_key,recipient_account_id)
  WHERE kind='waitlist_offer';
CREATE INDEX volunteer_scheduled_email_ready ON volunteer_scheduled_email_outbox(state,next_attempt_at,id);
CREATE INDEX volunteer_scheduled_email_stale ON volunteer_scheduled_email_outbox(state,updated_at);
CREATE INDEX volunteer_scheduled_email_recipient ON volunteer_scheduled_email_outbox(recipient_account_id,created_at DESC,id DESC);
CREATE INDEX volunteer_email_reminder_occurrences ON volunteer_occurrences(starts_at,organization_id,id)
  WHERE status='published';
