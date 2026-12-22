-- The shortest term an offer can still be taken at, in whole days: 1 with no
-- interest schedule, one day more than the schedule's interval otherwise
-- (the contract refuses an interval at or past the term). A borrower request
-- due by a date loses a day of term each day, so a term that admitted its
-- schedule at posting stops admitting it later, with no event. Every read
-- that ranks or counts offers compares the term now with this figure
-- (`@vaipakam/lib/offerTermSql`), instead of reading the schedule out of the order.
--
--   signed_offers.min_term_days  NULL = not written by the current route. The
--       order was stored in an earlier shape, whose signature the contract no
--       longer accepts, so no read of the book lists or counts it. The Worker
--       still serving while this lands writes such rows until it is replaced,
--       after 0164 has cleared the older ones.
--   offers.min_term_days  NULL = not read yet: only the term rule applies,
--       and the detail heal fills it, as for `due_by` (0163).
--
-- Additive: two nullable columns no earlier code names.
ALTER TABLE signed_offers ADD COLUMN min_term_days INTEGER;
ALTER TABLE offers ADD COLUMN min_term_days INTEGER;

-- Orders 0164 kept are in the current shape; give them their figure, so none
-- of them reads as an older one.
UPDATE signed_offers
   SET min_term_days = CASE json_extract(order_json, '$.periodicInterestCadence')
         WHEN '0' THEN 1
         WHEN '1' THEN 31
         WHEN '2' THEN 91
         WHEN '3' THEN 181
         WHEN '4' THEN 366
       END
 WHERE CASE WHEN json_valid(order_json)
            THEN json_extract(order_json, '$.dueBy') IS NOT NULL
            ELSE 0 END;
