-- An invitation is pinned to a single offer. Reissuing the invitation can
-- replace its secret, while the original link and its offer remain auditable.
CREATE TABLE volunteer_replacement_links (
  invitation_id TEXT PRIMARY KEY NOT NULL REFERENCES volunteer_portal_invitations(id),
  organization_id TEXT NOT NULL,
  offer_id TEXT NOT NULL,
  FOREIGN KEY (organization_id,offer_id) REFERENCES volunteer_offers(organization_id,id)
);

CREATE TRIGGER volunteer_replacement_link_matches_offer BEFORE INSERT ON volunteer_replacement_links
WHEN NOT EXISTS (
  SELECT 1 FROM volunteer_portal_invitations i JOIN volunteer_offers x
    ON x.organization_id=i.organization_id AND x.id=NEW.offer_id
    AND x.occurrence_id=i.occurrence_id AND x.role_id=i.role_id AND x.person_id=i.person_id
  WHERE i.id=NEW.invitation_id AND i.organization_id=NEW.organization_id AND x.state='offered'
)
BEGIN SELECT RAISE(ABORT,'volunteer_offer_unavailable'); END;

CREATE TRIGGER volunteer_replacement_link_no_update BEFORE UPDATE ON volunteer_replacement_links
BEGIN SELECT RAISE(ABORT,'volunteer_replacement_link_immutable'); END;
CREATE TRIGGER volunteer_replacement_link_no_delete BEFORE DELETE ON volunteer_replacement_links
BEGIN SELECT RAISE(ABORT,'volunteer_replacement_link_immutable'); END;
