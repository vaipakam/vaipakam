-- When a scheduled tick last did its work, which GET /health reports so that
-- something outside this Worker can tell when it stopped. One row. A new
-- table only: the Worker still serving when this lands ignores it.

CREATE TABLE IF NOT EXISTS tick_heartbeat (
  id           TEXT PRIMARY KEY,
  completed_at INTEGER NOT NULL
);
