-- #4425 — which automatic-step notices the keeper has already sent,
-- keeper-private. Additive, like every keeper migration.
--
-- The pre-grace watcher tells a loan's borrower-position holder that an
-- automatic step they set has not run: once when the repayment steps open
-- and a continuation (automatic extension, automatic refinance) is still
-- waiting ('repaymentOpen'), and once at the due date when no automatic step
-- has run ('due'). One row per (loan, due date, stage, holder) records that
-- the notice went, so each goes once.
--
-- Keyed by the Diamond (a fresh deploy restarts loan ids), by the effective
-- due date the contract reported (`due_at`: an extension moves it, so a loan
-- extended and coming due again is told again) and by the holder (a position
-- token that changes hands tells its new holder). A row is written only once a
-- channel took the notice or none can on another try.
CREATE TABLE IF NOT EXISTS keeper_due_notice (
  chain_id   INTEGER NOT NULL,
  diamond    TEXT    NOT NULL,  -- lowercase
  loan_id    INTEGER NOT NULL,
  due_at     INTEGER NOT NULL,  -- unix s, the effective due date
  stage      TEXT    NOT NULL,  -- 'repaymentOpen' | 'due'
  holder     TEXT    NOT NULL,  -- lowercase
  sent_at    INTEGER NOT NULL,
  PRIMARY KEY (chain_id, diamond, loan_id, due_at, stage, holder)
);
