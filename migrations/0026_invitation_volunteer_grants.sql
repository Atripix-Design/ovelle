-- Workflow permissions are part of the sealed offer, not mutable recipient
-- state. They are copied to a membership only in the guarded acceptance batch.
CREATE TABLE invitation_volunteer_grants (
  invitation_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('people.read','people.create','schedule.manage','assignment.manage','readiness.review','attendance.manage','hours.review')),
  program_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  PRIMARY KEY(invitation_id, action, program_id, location_id),
  FOREIGN KEY(organization_id, invitation_id) REFERENCES staff_invitations(organization_id, id),
  FOREIGN KEY(organization_id, program_id) REFERENCES programs(organization_id, id),
  FOREIGN KEY(organization_id, location_id) REFERENCES locations(organization_id, id)
);
CREATE TRIGGER invitation_volunteer_grant_sealed BEFORE INSERT ON invitation_volunteer_grants
WHEN NOT EXISTS(SELECT 1 FROM staff_invitations i WHERE i.id=NEW.invitation_id AND i.organization_id=NEW.organization_id AND i.offer_sealed=0)
BEGIN SELECT RAISE(ABORT,'invitation_volunteer_grant_sealed'); END;
CREATE TRIGGER invitation_volunteer_grant_no_update BEFORE UPDATE ON invitation_volunteer_grants
BEGIN SELECT RAISE(ABORT,'invitation_volunteer_grant_immutable'); END;
CREATE TRIGGER invitation_volunteer_grant_no_delete BEFORE DELETE ON invitation_volunteer_grants
BEGIN SELECT RAISE(ABORT,'invitation_volunteer_grant_immutable'); END;
