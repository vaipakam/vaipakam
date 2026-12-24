## Thread — The chain checker keeps what it knows and compares more (#4430)

The hourly chain checker raises a difference only when two runs in a row see it, so each run depends on the status the last one published. A run now needs that status whole. If the status branch does not exist, it is the first run. If it exists and cannot be read, or this run's own status cannot be published, the run is reported as not completed: it closes no alert and leaves the history as it was.

Anything a run could not compare stands as it was. That now covers a chain with no node configured, a chain that drops out of the indexer's list, and an activity row past the block the run reads at, which is read again once the index has caught up.

How far behind the index is comes from the chain's own block times, so an indexer that writes every minute while working through old blocks is reported as behind, and overdue steps are then counted at the chain's current time.

Two comparisons were added. An active loan must appear in the indexer's active list, not only under its own number. Transfers of position tokens are compared with the position token's own events, and a row that could not be compared is no longer counted as checked.

Failures are described in the platform's own words: which read, what kind of failure, and the numeric code.
