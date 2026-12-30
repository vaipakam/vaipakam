-- A loan keeps the grace schedule it opened with for its whole life. Each
-- schedule has a number and is never rewritten; number 0 is the one built
-- into the contracts and is not stored here.
--
-- `grace_schedules` holds every numbered schedule of a chain, written from
-- the `GraceScheduleSet` event. `loans.grace_schedule` is the number the
-- loan recorded at its opening (`LoanInitiatedDetails.graceSchedule`, or
-- `getLoanDetails` where that event was missed). NULL = not known, and then
-- no grace end is stated for the loan.
--
-- `protocol_config.grace_buckets_json` (0039) is no longer written or read:
-- the schedule in force now says nothing about a loan that is already open.
CREATE TABLE IF NOT EXISTS grace_schedules (
  chain_id   INTEGER NOT NULL,
  number     INTEGER NOT NULL,
  rows_json  TEXT    NOT NULL,
  PRIMARY KEY (chain_id, number)
);

ALTER TABLE loans ADD COLUMN grace_schedule INTEGER;
