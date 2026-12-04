-- Share a schedule only when the accepted roster linkage is unambiguous in
-- both directions. Pending invitations and account email alone grant no access.
CREATE VIEW volunteer_availability_links AS
WITH person_links AS (
  SELECT organization_id, person_id, min(account_id) AS account_id
  FROM volunteer_portal_invitations
  WHERE assignment_id IS NOT NULL
  GROUP BY organization_id, person_id
  HAVING count(DISTINCT account_id)=1
)
SELECT links.organization_id, links.person_id, links.account_id
FROM person_links links
WHERE NOT EXISTS (
  SELECT 1 FROM volunteer_portal_invitations other
  WHERE other.organization_id=links.organization_id AND other.account_id=links.account_id
    AND other.assignment_id IS NOT NULL AND other.person_id<>links.person_id
);

CREATE TABLE volunteer_availability (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  revision INTEGER NOT NULL CHECK(revision >= 1),
  settings TEXT CHECK(settings IS NULL OR (length(settings) <= 4096 AND json_valid(settings))),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(organization_id, account_id)
);
