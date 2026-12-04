-- A single claim per cron tick. A crash leaves a bounded lease, and the
-- cursor advances across organizations rather than restarting at the first ID.
CREATE TABLE volunteer_calendar_dispatch (
  id INTEGER PRIMARY KEY CHECK(id=1),
  last_tick INTEGER,
  lease_id TEXT,
  lease_until INTEGER,
  cursor TEXT NOT NULL DEFAULT '',
  CHECK((lease_id IS NULL) = (lease_until IS NULL))
);

INSERT INTO volunteer_calendar_dispatch(id) VALUES(1);
