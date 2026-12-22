-- #4795 — one row per keeper machine, for the operator's status read.
--
-- Keeper-private (#2450): it names runners and their timings, which no other
-- Worker, the app or a public route reads. A runner is named only by its
-- `KEEPER_RUNNER_ID`; no host name or address is stored here, and `signer`
-- is the keeper's own public address.
--
-- Two writers, one row each, different columns:
--   - the keeper's tick (`machineStatus.ts`, behind OPS_STATUS_ENABLED):
--     role, build, signer, tick_at and the updater's last run;
--   - the standby readiness check (`host/readinessHost.ts`, behind
--     STANDBY_READINESS_ENABLED): build, the updater's last run and the
--     ready columns.
-- Per-network figures (last scan, last send, last named skip) are read from
-- the decision record (0012) when the status is asked for, never copied here.
CREATE TABLE IF NOT EXISTS keeper_machine (
  runner_id     TEXT    PRIMARY KEY,
  role          TEXT    CHECK (role IN ('holder', 'declined')), -- NULL: no tick recorded
  role_note     TEXT,             -- declined: whose lease, by runner name
  build         TEXT,             -- the commit the running release was built from
  signer        TEXT,             -- holder only: the keeper address it signs with
  tick_at       INTEGER,          -- unix ms of this runner's last recorded tick
  update_at     INTEGER,          -- unix ms of the updater's last finished run
  update_result TEXT,             -- the updater's own result word ('success', 'exit-code', ...)
  ready         INTEGER,          -- 1 ready, 0 not ready, NULL never checked
  ready_note    TEXT,             -- the failing step by name, or what passed
  ready_at      INTEGER           -- unix ms of the last readiness check
);
