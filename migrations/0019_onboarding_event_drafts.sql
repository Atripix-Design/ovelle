-- Onboarding can capture an event before its schedule is known. It remains an
-- unpublished draft until a later scheduling operation supplies dates and roles.
CREATE TABLE onboarding_event_drafts (
  id TEXT NOT NULL,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  program_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 120),
  address TEXT NOT NULL CHECK(length(trim(address)) BETWEEN 1 AND 120),
  description TEXT NOT NULL CHECK(length(description) <= 2000),
  banner_data_url TEXT CHECK(banner_data_url IS NULL OR length(banner_data_url) <= 1400000),
  occurrence_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id,id),
  FOREIGN KEY (organization_id,program_id) REFERENCES programs(organization_id,id),
  FOREIGN KEY (organization_id,location_id) REFERENCES locations(organization_id,id),
  FOREIGN KEY (organization_id,occurrence_id) REFERENCES volunteer_occurrences(organization_id,id)
);
