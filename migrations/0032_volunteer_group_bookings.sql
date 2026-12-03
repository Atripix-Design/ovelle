CREATE TABLE volunteer_group_bookings (
  organization_id TEXT NOT NULL,
  id TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  reserved_places INTEGER NOT NULL CHECK (reserved_places > 0),
  held_places INTEGER NOT NULL CHECK (held_places BETWEEN 0 AND reserved_places),
  leader_account_id TEXT REFERENCES accounts(id),
  released_at INTEGER CHECK (released_at IS NULL OR held_places=0),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id,id),
  FOREIGN KEY (organization_id,occurrence_id,role_id) REFERENCES volunteer_role_requirements(organization_id,occurrence_id,role_id)
);
CREATE INDEX volunteer_group_bookings_by_shift ON volunteer_group_bookings(organization_id,occurrence_id,role_id);
CREATE INDEX volunteer_group_bookings_by_leader ON volunteer_group_bookings(leader_account_id,organization_id,id);

CREATE TABLE volunteer_group_assignments (
  organization_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,
  PRIMARY KEY (organization_id,assignment_id),
  FOREIGN KEY (organization_id,booking_id) REFERENCES volunteer_group_bookings(organization_id,id),
  FOREIGN KEY (organization_id,assignment_id) REFERENCES volunteer_assignments(organization_id,id)
);
CREATE INDEX volunteer_group_assignments_by_booking ON volunteer_group_assignments(organization_id,booking_id);

CREATE TABLE volunteer_group_booking_events (
  organization_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  actor_account_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reserved','assigned','released','leader_changed')),
  assignment_id TEXT,
  leader_account_id TEXT REFERENCES accounts(id),
  released_places INTEGER CHECK (released_places IS NULL OR released_places >= 0),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id,actor_account_id,idempotency_key),
  FOREIGN KEY (organization_id,booking_id) REFERENCES volunteer_group_bookings(organization_id,id),
  FOREIGN KEY (organization_id,assignment_id) REFERENCES volunteer_group_assignments(organization_id,assignment_id),
  FOREIGN KEY (session_id,actor_account_id) REFERENCES sessions(id,account_id)
);

-- Reuse the existing seat pools. A group hold is the unassigned part of a
-- reservation, so each confirmed group member consumes exactly one seat.
CREATE VIEW volunteer_group_holds AS
SELECT organization_id,occurrence_id,role_id,sum(held_places) AS seats
FROM volunteer_group_bookings
WHERE held_places > 0
GROUP BY organization_id,occurrence_id,role_id;

CREATE TRIGGER volunteer_group_booking_capacity BEFORE INSERT ON volunteer_group_bookings
WHEN NEW.held_places!=NEW.reserved_places OR NEW.released_at IS NOT NULL OR NOT EXISTS (
  SELECT 1 FROM volunteer_occurrences o JOIN volunteer_role_requirements r
    ON r.organization_id=o.organization_id AND r.occurrence_id=o.id AND r.role_id=NEW.role_id
  WHERE o.organization_id=NEW.organization_id AND o.id=NEW.occurrence_id
    AND o.status='published' AND o.ends_at>NEW.created_at
    AND NEW.held_places
      +(SELECT count(*) FROM volunteer_assignments a WHERE a.organization_id=o.organization_id AND a.occurrence_id=o.id AND a.status='confirmed')
      +(SELECT count(*) FROM volunteer_offers x WHERE x.organization_id=o.organization_id AND x.occurrence_id=o.id AND x.state='offered')
      +COALESCE((SELECT sum(h.seats) FROM volunteer_group_holds h WHERE h.organization_id=o.organization_id AND h.occurrence_id=o.id),0)<=o.capacity
    AND NEW.held_places
      +(SELECT count(*) FROM volunteer_assignments a WHERE a.organization_id=o.organization_id AND a.occurrence_id=o.id AND a.role_id=r.role_id AND a.status='confirmed')
      +(SELECT count(*) FROM volunteer_offers x WHERE x.organization_id=o.organization_id AND x.occurrence_id=o.id AND x.role_id=r.role_id AND x.state='offered')
      +COALESCE((SELECT h.seats FROM volunteer_group_holds h WHERE h.organization_id=o.organization_id AND h.occurrence_id=o.id AND h.role_id=r.role_id),0)<=r.capacity
)
BEGIN SELECT RAISE(ABORT,'volunteer_group_capacity_unavailable'); END;

CREATE TRIGGER volunteer_group_bookings_keep_history BEFORE UPDATE ON volunteer_group_bookings
WHEN OLD.organization_id!=NEW.organization_id OR OLD.id!=NEW.id OR OLD.occurrence_id!=NEW.occurrence_id
  OR OLD.role_id!=NEW.role_id OR OLD.name!=NEW.name OR OLD.reserved_places!=NEW.reserved_places OR OLD.created_at!=NEW.created_at
  OR (OLD.released_at IS NOT NULL AND OLD.released_at IS NOT NEW.released_at)
BEGIN SELECT RAISE(ABORT,'volunteer_group_booking_immutable'); END;
CREATE TRIGGER volunteer_group_booking_no_delete BEFORE DELETE ON volunteer_group_bookings
BEGIN SELECT RAISE(ABORT,'volunteer_group_booking_immutable'); END;

CREATE TRIGGER volunteer_group_assignment_matches_booking BEFORE INSERT ON volunteer_group_assignments
WHEN NOT EXISTS (
  SELECT 1 FROM volunteer_group_bookings g JOIN volunteer_assignments a
    ON a.organization_id=g.organization_id AND a.occurrence_id=g.occurrence_id AND a.role_id=g.role_id
  WHERE g.organization_id=NEW.organization_id AND g.id=NEW.booking_id AND g.released_at IS NULL
    AND a.id=NEW.assignment_id AND a.status='confirmed'
    AND g.held_places + (SELECT count(*) FROM volunteer_group_assignments m JOIN volunteer_assignments member
        ON member.organization_id=m.organization_id AND member.id=m.assignment_id AND member.status='confirmed'
      WHERE m.organization_id=g.organization_id AND m.booking_id=g.id) = g.reserved_places-1
)
BEGIN SELECT RAISE(ABORT,'volunteer_group_assignment_unavailable'); END;
CREATE TRIGGER volunteer_group_assignment_no_update BEFORE UPDATE ON volunteer_group_assignments
BEGIN SELECT RAISE(ABORT,'volunteer_group_assignment_immutable'); END;
CREATE TRIGGER volunteer_group_assignment_no_delete BEFORE DELETE ON volunteer_group_assignments
BEGIN SELECT RAISE(ABORT,'volunteer_group_assignment_immutable'); END;
CREATE TRIGGER volunteer_group_event_no_update BEFORE UPDATE ON volunteer_group_booking_events
BEGIN SELECT RAISE(ABORT,'volunteer_group_event_immutable'); END;
CREATE TRIGGER volunteer_group_event_no_delete BEFORE DELETE ON volunteer_group_booking_events
BEGIN SELECT RAISE(ABORT,'volunteer_group_event_immutable'); END;

-- A cancellation exchanges one confirmed assignment for one held place
-- until staff release the booking. The original assignment remains recorded.
CREATE TRIGGER volunteer_group_restore_canceled_place AFTER UPDATE OF status ON volunteer_assignments
WHEN OLD.status='confirmed' AND NEW.status='canceled'
BEGIN
  UPDATE volunteer_group_bookings SET held_places=held_places+1
  WHERE organization_id=NEW.organization_id AND released_at IS NULL AND id=(
    SELECT booking_id FROM volunteer_group_assignments
    WHERE organization_id=NEW.organization_id AND assignment_id=NEW.id
  );
END;

-- These checks extend the existing capacity guards without replacing their
-- readiness, overlap, status or offer-lifecycle rules.
CREATE TRIGGER volunteer_group_hold_assignment BEFORE INSERT ON volunteer_assignments
WHEN NEW.status='confirmed' AND EXISTS (
  SELECT 1 FROM volunteer_occurrences o JOIN volunteer_role_requirements r
    ON r.organization_id=o.organization_id AND r.occurrence_id=o.id AND r.role_id=NEW.role_id
  WHERE o.organization_id=NEW.organization_id AND o.id=NEW.occurrence_id AND (
    (SELECT count(*) FROM volunteer_assignments a WHERE a.organization_id=o.organization_id AND a.occurrence_id=o.id AND a.status='confirmed')
      +(SELECT count(*) FROM volunteer_offers x WHERE x.organization_id=o.organization_id AND x.occurrence_id=o.id AND x.state='offered')
      +COALESCE((SELECT sum(h.seats) FROM volunteer_group_holds h WHERE h.organization_id=o.organization_id AND h.occurrence_id=o.id),0)>=o.capacity
    OR (SELECT count(*) FROM volunteer_assignments a WHERE a.organization_id=o.organization_id AND a.occurrence_id=o.id AND a.role_id=r.role_id AND a.status='confirmed')
      +(SELECT count(*) FROM volunteer_offers x WHERE x.organization_id=o.organization_id AND x.occurrence_id=o.id AND x.role_id=r.role_id AND x.state='offered')
      +COALESCE((SELECT h.seats FROM volunteer_group_holds h WHERE h.organization_id=o.organization_id AND h.occurrence_id=o.id AND h.role_id=r.role_id),0)>=r.capacity
  )
)
BEGIN SELECT RAISE(ABORT,'volunteer_assignment_unavailable'); END;

CREATE TRIGGER volunteer_group_hold_offer BEFORE INSERT ON volunteer_offers
WHEN NEW.state='offered' AND EXISTS (
  SELECT 1 FROM volunteer_occurrences o JOIN volunteer_role_requirements r
    ON r.organization_id=o.organization_id AND r.occurrence_id=o.id AND r.role_id=NEW.role_id
  WHERE o.organization_id=NEW.organization_id AND o.id=NEW.occurrence_id AND (
    (SELECT count(*) FROM volunteer_assignments a WHERE a.organization_id=o.organization_id AND a.occurrence_id=o.id AND a.status='confirmed')
      +(SELECT count(*) FROM volunteer_offers x WHERE x.organization_id=o.organization_id AND x.occurrence_id=o.id AND x.state='offered')
      +COALESCE((SELECT sum(h.seats) FROM volunteer_group_holds h WHERE h.organization_id=o.organization_id AND h.occurrence_id=o.id),0)>=o.capacity
    OR (SELECT count(*) FROM volunteer_assignments a WHERE a.organization_id=o.organization_id AND a.occurrence_id=o.id AND a.role_id=r.role_id AND a.status='confirmed')
      +(SELECT count(*) FROM volunteer_offers x WHERE x.organization_id=o.organization_id AND x.occurrence_id=o.id AND x.role_id=r.role_id AND x.state='offered')
      +COALESCE((SELECT h.seats FROM volunteer_group_holds h WHERE h.organization_id=o.organization_id AND h.occurrence_id=o.id AND h.role_id=r.role_id),0)>=r.capacity
  )
)
BEGIN SELECT RAISE(ABORT,'volunteer_offer_unavailable'); END;

CREATE TRIGGER volunteer_group_hold_occurrence BEFORE UPDATE OF starts_at,ends_at,capacity,status ON volunteer_occurrences
WHEN EXISTS (SELECT 1 FROM volunteer_group_holds h WHERE h.organization_id=OLD.organization_id AND h.occurrence_id=OLD.id)
  AND (NEW.status!='published' OR NEW.starts_at!=OLD.starts_at OR NEW.ends_at!=OLD.ends_at OR NEW.capacity<
    (SELECT count(*) FROM volunteer_assignments a WHERE a.organization_id=OLD.organization_id AND a.occurrence_id=OLD.id AND a.status='confirmed')
    +(SELECT count(*) FROM volunteer_offers x WHERE x.organization_id=OLD.organization_id AND x.occurrence_id=OLD.id AND x.state='offered')
    +(SELECT sum(h.seats) FROM volunteer_group_holds h WHERE h.organization_id=OLD.organization_id AND h.occurrence_id=OLD.id))
BEGIN SELECT RAISE(ABORT,'volunteer_occurrence_in_use'); END;

CREATE TRIGGER volunteer_group_hold_role BEFORE UPDATE OF capacity ON volunteer_role_requirements
WHEN NEW.capacity<
  (SELECT count(*) FROM volunteer_assignments a WHERE a.organization_id=OLD.organization_id AND a.occurrence_id=OLD.occurrence_id AND a.role_id=OLD.role_id AND a.status='confirmed')
  +(SELECT count(*) FROM volunteer_offers x WHERE x.organization_id=OLD.organization_id AND x.occurrence_id=OLD.occurrence_id AND x.role_id=OLD.role_id AND x.state='offered')
  +COALESCE((SELECT h.seats FROM volunteer_group_holds h WHERE h.organization_id=OLD.organization_id AND h.occurrence_id=OLD.occurrence_id AND h.role_id=OLD.role_id),0)
BEGIN SELECT RAISE(ABORT,'volunteer_role_in_use'); END;
