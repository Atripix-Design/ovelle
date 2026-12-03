-- Accepted portal placements keep their calendar identity across changes.
-- A snapshot preserves the last calendar details after a shift is canceled.
CREATE TABLE volunteer_placement_notices (
  organization_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('confirmed', 'changed', 'canceled')),
  title TEXT NOT NULL,
  location TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL CHECK (ends_at > starts_at),
  occurred_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id, assignment_id, sequence),
  FOREIGN KEY (organization_id, assignment_id) REFERENCES volunteer_assignments(organization_id, id)
);

-- Existing placements start from the recorded state at rollout.
INSERT INTO volunteer_placement_notices
SELECT a.organization_id, a.id, CASE WHEN a.status='canceled' THEN 1 ELSE 0 END, a.status,
  o.title, l.name, o.starts_at, o.ends_at, COALESCE(c.created_at, a.created_at)
FROM volunteer_portal_invitations i
JOIN volunteer_assignments a ON a.organization_id=i.organization_id AND a.id=i.assignment_id
JOIN volunteer_occurrences o ON o.organization_id=a.organization_id AND o.id=a.occurrence_id
JOIN locations l ON l.organization_id=o.organization_id AND l.id=o.location_id
LEFT JOIN volunteer_assignment_cancellations c ON c.organization_id=a.organization_id AND c.assignment_id=a.id;

CREATE TRIGGER volunteer_placement_confirmed AFTER UPDATE OF assignment_id ON volunteer_portal_invitations
WHEN OLD.assignment_id IS NULL AND NEW.assignment_id IS NOT NULL
BEGIN
  INSERT INTO volunteer_placement_notices
  SELECT a.organization_id, a.id, 0, 'confirmed', o.title, l.name, o.starts_at, o.ends_at, a.created_at
  FROM volunteer_assignments a
  JOIN volunteer_occurrences o ON o.organization_id=a.organization_id AND o.id=a.occurrence_id
  JOIN locations l ON l.organization_id=o.organization_id AND l.id=o.location_id
  WHERE a.organization_id=NEW.organization_id AND a.id=NEW.assignment_id AND a.status='confirmed';
END;

CREATE TRIGGER volunteer_placement_canceled AFTER INSERT ON volunteer_assignment_cancellations
BEGIN
  INSERT INTO volunteer_placement_notices
  SELECT n.organization_id, n.assignment_id, n.sequence+1, 'canceled',
    n.title, n.location, n.starts_at, n.ends_at, NEW.created_at
  FROM volunteer_placement_notices n
  WHERE n.organization_id=NEW.organization_id AND n.assignment_id=NEW.assignment_id
  ORDER BY n.sequence DESC LIMIT 1;
END;

CREATE TRIGGER volunteer_placement_notice_no_update BEFORE UPDATE ON volunteer_placement_notices
BEGIN SELECT RAISE(ABORT, 'volunteer_placement_notice_immutable'); END;
CREATE TRIGGER volunteer_placement_notice_no_delete BEFORE DELETE ON volunteer_placement_notices
BEGIN SELECT RAISE(ABORT, 'volunteer_placement_notice_immutable'); END;
