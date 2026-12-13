-- #3751 — the rate curve's reference half, filled from the rate reference.
--
-- The hourly rate-curve pass now reads the outside-source term average
-- (`RateReferenceReads.termAverage(asset, term)`) and the market's unusual
-- state (`unusual(asset)`) for every asset the reference has a live or
-- pending series for, all at one block, and stores the day's latest
-- reading on that day's rows. These columns carry what the reading adds:
--
--   ref_long_bps          the long average the term average used, whatever
--                         its window (90 days, else the longest available of
--                         60 and 30); NULL when no long average was read.
--   ref_long_window_days  that window in days (90, 60 or 30); NULL with it.
--                         ref_a90_bps stays the 90-day average only, so a
--                         60- or 30-day figure is never shown under it.
--   ref_unusual           'calm' | 'unusual' | 'not-known', as the reference
--                         answers for the asset at the reading.
--   ref_read_at           the read block's timestamp (unix seconds).
--   ref_block             the read block's number.
--
-- Additive: new nullable columns only.
ALTER TABLE rate_curve_daily ADD COLUMN ref_long_bps INTEGER;
ALTER TABLE rate_curve_daily ADD COLUMN ref_long_window_days INTEGER;
ALTER TABLE rate_curve_daily ADD COLUMN ref_unusual TEXT;
ALTER TABLE rate_curve_daily ADD COLUMN ref_read_at INTEGER;
ALTER TABLE rate_curve_daily ADD COLUMN ref_block INTEGER;

-- Rows written before this build took no reading of the reference; they said
-- `not-published` because no read existed. They now say what is true of
-- every one of them: no reading was recorded for that day.
UPDATE rate_curve_daily SET ref_state = 'not-recorded' WHERE ref_state = 'not-published';
