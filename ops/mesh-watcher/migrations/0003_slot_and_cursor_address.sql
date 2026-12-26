-- The scheduled time that last advanced a windowed run, so one firing
-- delivered twice counts once; and the address an event position belongs
-- to, so a contract deployed again under the same name is read from its own
-- start. Columns only: the Worker still serving when this lands ignores them.

ALTER TABLE streak_state ADD COLUMN last_slot INTEGER;
ALTER TABLE event_cursor ADD COLUMN address TEXT;
ALTER TABLE event_cursor ADD COLUMN previous_address TEXT;
