## Cash-out — opt out of the automatic grace-period listing before it starts (#3182)

A borrower-position holder (or its manager) can now opt the loan out of the automatic sale listing the keeper posts during the grace period, at any time, with `optOutOfAutoList`. Until now the only way to opt out was to cancel a listing that had already been posted. The opt-out is stated by a new event, `AutoListOptedOut`, which the indexer, the activity feed and both apps name. `clearAutoListOptOut` still turns automatic listing back on.

Closes #3182
