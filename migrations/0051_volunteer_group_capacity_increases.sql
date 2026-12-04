ALTER TABLE volunteer_group_booking_changes ADD COLUMN kind TEXT NOT NULL DEFAULT 'release' CHECK(kind IN ('release','increase'));
ALTER TABLE volunteer_group_booking_changes ADD COLUMN expected_reserved_places INTEGER CHECK(expected_reserved_places>0);
ALTER TABLE volunteer_group_bookings ADD COLUMN capacity_change_id TEXT REFERENCES volunteer_group_booking_changes(id);

DROP TRIGGER volunteer_group_change_transition;
CREATE TRIGGER volunteer_group_change_transition BEFORE UPDATE ON volunteer_group_booking_changes
WHEN NEW.id!=OLD.id OR NEW.organization_id!=OLD.organization_id OR NEW.booking_id!=OLD.booking_id
  OR NEW.leader_account_id!=OLD.leader_account_id OR NEW.leader_session_id IS NOT OLD.leader_session_id
  OR NEW.request_key IS NOT OLD.request_key OR NEW.requested_at!=OLD.requested_at
  OR NEW.requested_places!=OLD.requested_places OR NEW.kind!=OLD.kind
  OR NEW.expected_reserved_places IS NOT OLD.expected_reserved_places
  OR OLD.outcome!='pending' OR NEW.outcome='pending'
BEGIN SELECT RAISE(ABORT,'volunteer_group_change_immutable'); END;

DROP TRIGGER volunteer_group_bookings_keep_history;
CREATE TRIGGER volunteer_group_bookings_keep_history BEFORE UPDATE ON volunteer_group_bookings
WHEN OLD.organization_id!=NEW.organization_id OR OLD.id!=NEW.id OR OLD.occurrence_id!=NEW.occurrence_id
  OR OLD.role_id!=NEW.role_id OR OLD.name!=NEW.name OR OLD.created_at!=NEW.created_at
  OR (OLD.released_at IS NOT NULL AND OLD.released_at IS NOT NEW.released_at)
  OR (OLD.reserved_places=NEW.reserved_places AND OLD.capacity_change_id IS NOT NEW.capacity_change_id)
BEGIN SELECT RAISE(ABORT,'volunteer_group_booking_immutable'); END;

-- Capacity increases add holds without touching any existing roster or service
-- record. The approved request's original count prevents replaying an increase.
CREATE TRIGGER volunteer_group_capacity_increase BEFORE UPDATE OF reserved_places ON volunteer_group_bookings
WHEN NEW.reserved_places!=OLD.reserved_places AND NOT EXISTS(
  SELECT 1 FROM volunteer_group_booking_changes q
  JOIN volunteer_occurrences o ON o.organization_id=q.organization_id AND o.id=OLD.occurrence_id
  JOIN volunteer_role_requirements r ON r.organization_id=o.organization_id AND r.occurrence_id=o.id AND r.role_id=OLD.role_id
  WHERE q.id=NEW.capacity_change_id AND q.organization_id=OLD.organization_id AND q.booking_id=OLD.id
    AND q.kind='increase' AND q.outcome='approved' AND q.leader_account_id=OLD.leader_account_id
    AND OLD.released_at IS NULL AND NEW.released_at IS NULL AND o.status='published' AND o.starts_at>q.decided_at
    AND OLD.reserved_places=q.expected_reserved_places
    AND NEW.reserved_places=OLD.reserved_places+q.requested_places
    AND NEW.held_places=OLD.held_places+q.requested_places
    AND q.requested_places
      +(SELECT count(*) FROM volunteer_assignments a WHERE a.organization_id=o.organization_id AND a.occurrence_id=o.id AND a.status='confirmed')
      +(SELECT count(*) FROM volunteer_offers x WHERE x.organization_id=o.organization_id AND x.occurrence_id=o.id AND x.state='offered')
      +COALESCE((SELECT sum(h.seats) FROM volunteer_group_holds h WHERE h.organization_id=o.organization_id AND h.occurrence_id=o.id),0)<=o.capacity
    AND q.requested_places
      +(SELECT count(*) FROM volunteer_assignments a WHERE a.organization_id=o.organization_id AND a.occurrence_id=o.id AND a.role_id=r.role_id AND a.status='confirmed')
      +(SELECT count(*) FROM volunteer_offers x WHERE x.organization_id=o.organization_id AND x.occurrence_id=o.id AND x.role_id=r.role_id AND x.state='offered')
      +COALESCE((SELECT h.seats FROM volunteer_group_holds h WHERE h.organization_id=o.organization_id AND h.occurrence_id=o.id AND h.role_id=r.role_id),0)<=r.capacity
)
BEGIN SELECT RAISE(ABORT,'volunteer_group_capacity_unavailable'); END;
