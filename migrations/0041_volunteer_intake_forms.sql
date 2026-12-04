-- A new version affects future applicants. Existing applications keep their original questions and answers.
CREATE TABLE volunteer_intake_forms (
  listing_id TEXT NOT NULL REFERENCES volunteer_recruitment_listings(id),
  version INTEGER NOT NULL CHECK (version > 0),
  fields_json TEXT NOT NULL CHECK (json_valid(fields_json) AND length(fields_json) <= 4096),
  saved_at INTEGER NOT NULL,
  actor_account_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  PRIMARY KEY (listing_id, version),
  FOREIGN KEY (session_id, actor_account_id) REFERENCES sessions(id, account_id)
);
CREATE TABLE volunteer_intake_responses (
  listing_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  form_version INTEGER NOT NULL,
  answers_json TEXT NOT NULL CHECK (json_valid(answers_json) AND length(answers_json) <= 4096),
  PRIMARY KEY (listing_id, account_id),
  FOREIGN KEY (listing_id, account_id) REFERENCES volunteer_recruitment_applications(listing_id, account_id),
  FOREIGN KEY (listing_id, form_version) REFERENCES volunteer_intake_forms(listing_id, version)
);
CREATE TRIGGER volunteer_intake_form_no_update BEFORE UPDATE ON volunteer_intake_forms
BEGIN SELECT RAISE(ABORT, 'immutable_volunteer_intake_form'); END;
CREATE TRIGGER volunteer_intake_form_no_delete BEFORE DELETE ON volunteer_intake_forms
BEGIN SELECT RAISE(ABORT, 'immutable_volunteer_intake_form'); END;
CREATE TRIGGER volunteer_intake_response_no_update BEFORE UPDATE ON volunteer_intake_responses
BEGIN SELECT RAISE(ABORT, 'immutable_volunteer_intake_response'); END;
CREATE TRIGGER volunteer_intake_response_no_delete BEFORE DELETE ON volunteer_intake_responses
BEGIN SELECT RAISE(ABORT, 'immutable_volunteer_intake_response'); END;
