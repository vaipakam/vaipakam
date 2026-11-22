-- apps/keeper/migrations/0010_keeper_fallback_alert.sql
--
-- #3865 — which fallback-end notices the keeper has already sent,
-- keeper-private. Additive, like every keeper migration.
--
-- A loan left in the fallback state has a dated end (`getFallbackEnd`), after
-- which anyone may finish it in kind. The `fallbackEnd` pass tells each
-- position holder three times: when the end is set ('entered', rank 1), about
-- a week before it ('week', rank 2) and about a day before it ('day', rank
-- 3). One row per (loan's fallback episode, role, holder) records the highest
-- rank sent, so each notice goes once.
--
-- Keyed by the Diamond (a fresh deploy restarts loan ids) and by the episode's
-- entry time (`entered_at`: a loan cured and later sent into the fallback
-- again is a new episode, told again). Keyed by the holder too: a position
-- token that changes hands tells its new holder from the current stage.
CREATE TABLE IF NOT EXISTS keeper_fallback_alert (
  chain_id   INTEGER NOT NULL,
  diamond    TEXT    NOT NULL,  -- lowercase
  loan_id    INTEGER NOT NULL,
  entered_at INTEGER NOT NULL,  -- unix seconds, from getFallbackEnd
  role       TEXT    NOT NULL,  -- 'lender' | 'borrower'
  holder     TEXT    NOT NULL,  -- lowercase
  stage      INTEGER NOT NULL,  -- 1 entered, 2 week, 3 day
  sent_at    INTEGER NOT NULL,  -- unix seconds
  PRIMARY KEY (chain_id, diamond, loan_id, entered_at, role, holder)
);
