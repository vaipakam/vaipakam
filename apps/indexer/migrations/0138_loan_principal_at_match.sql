-- #4145 part 2b — a loan's principal after an internal match, as the chain
-- held it at the end of the match's block.
--
-- A part match reduces a loan's principal by the leg's principal part, which
-- no event states (the leg's notional and debt cleared include its interest
-- and late fee). The indexer already reads the loan pinned to the match's
-- block for every loan a match touches (#760); this table keeps that read,
-- keyed by the match event, so the statement's lender share can state the
-- loan's principal on the days after a part match instead of estimating it.
-- A loan-day after a match with no row here is left out and counted.
--
-- Each row is one read at one event's block and never changes after (a
-- re-scan writes the same value), so the table is replay-derived. Additive:
-- a new table.
CREATE TABLE IF NOT EXISTS loan_principal_at_match (
  chain_id      INTEGER NOT NULL,
  loan_id       INTEGER NOT NULL,
  block_number  INTEGER NOT NULL,   -- the InternalMatchExecuted event's block
  log_index     INTEGER NOT NULL,   -- and its position in the block
  principal     TEXT    NOT NULL,   -- bigint as string, end of that block
  PRIMARY KEY (chain_id, loan_id, block_number, log_index)
);
