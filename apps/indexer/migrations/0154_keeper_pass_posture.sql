-- #4584 — the keeper's pass posture, readable outside the keeper.
--
-- The keeper's own run record (`keeper_pass_run`) is in its PRIVATE database,
-- which nothing outside the keeper may read, so the app could only say "not
-- known" for whether a runner (the standing instructions, the exit runner) is
-- on. The keeper machine writes one row here per pass per network each time a
-- pass judges its switch, from the same decision `keeper_pass_run` records:
--
--   armed         1 when the pass's switch was on (its flags on and a key that
--                 can sign), 0 when the keeper's own judgement was off. Never a
--                 flag's value.
--   interval_sec  how often the pass runs, so a reader can tell a stale row
--                 (the indexer's /health/keeper reads a row older than
--                 max(15 minutes, 3 × interval_sec) as unknown).
--   reported_at   unix seconds of the report.
--   build         the keeper build that wrote it.
--
-- Posture only: no figures, no wallet. Chain-scoped, so a Diamond change
-- clears it with the chain's other rows and the next report refills it.
-- Additive: a new table only.
CREATE TABLE IF NOT EXISTS keeper_pass_posture (
  chain_id     INTEGER NOT NULL,
  pass         TEXT    NOT NULL,
  armed        INTEGER NOT NULL,
  interval_sec INTEGER NOT NULL,
  reported_at  INTEGER NOT NULL,
  build        TEXT    NOT NULL,
  PRIMARY KEY (chain_id, pass)
);
