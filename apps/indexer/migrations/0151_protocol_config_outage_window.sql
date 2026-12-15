-- #3525 — the network's latest sequencer outage window, beside the loan clock.
--
-- A loan's grace end (and a missed interest period's grace end) moves to the
-- end of the latest sequencer outage window when it falls inside it
-- (`LibLoanClock.outageMoved`). The window comes from the price guard's
-- sequencer feed through `LoanClockFacet.getSequencerOutageWindow`, and no
-- event announces it, so the event-gated config refresh cannot keep it. The
-- indexer re-reads it on every chain pass and stores it here:
--
--   outage_window_json   {"downAt": "<unix s>", "windowEnd": "<unix s>"},
--                        decimal strings; "0"/"0" is the definitive "no
--                        outage" (an L1, or a Diamond that predates the
--                        sequencer clock). NULL when not known: never read,
--                        or the last read failed.
--   outage_window_block  the block it was read at; NULL with it.
--
-- Readers that find NULL serve the unmoved grace end and say it can move.
-- Additive: new nullable columns only.
ALTER TABLE protocol_config ADD COLUMN outage_window_json TEXT;
ALTER TABLE protocol_config ADD COLUMN outage_window_block INTEGER;
