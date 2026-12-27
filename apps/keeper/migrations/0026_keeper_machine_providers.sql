-- #4921 — which provider answered last on each network, for the operator.
--
-- Written by the lease holder's machine status step (`machineStatus.ts`,
-- behind OPS_STATUS_ENABLED), read by `--status`. Positions only, never a
-- URL: '84532 2/2, 421614 1/1'. In chain-only mode (#4850) the same text is
-- kept in the machine's own providers.json instead.
ALTER TABLE keeper_machine ADD COLUMN providers TEXT;
