## Auto-lend's old opt-in switch leaves the index and the app

The platform switch that once let lenders opt in to auto-lend, and the
per-lender opt-in marker behind it, are gone from the contracts (#3691).
The index no longer watches for that switch's changes or files the old
opt-in event as a statement row, and the app's Protocol Console no longer
shows an "Auto-lend" switch row. Its Activity line for the old event is
removed in all locales. The admin runbook now says that slot fills are
stopped by the standing-intent fill switch alone.

Part of #3691.
