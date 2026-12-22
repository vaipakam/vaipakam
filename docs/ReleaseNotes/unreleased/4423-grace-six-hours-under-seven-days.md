## Deploy — six hours of grace for loans under seven days

Loans shorter than seven days now get six hours of grace after the due date instead of one hour. The owner chose this on 2026-12-13: an hour is too short for a borrower to notice and act, and automatic steps are meant to run before the due date rather than lean on grace. Longer loans keep their grace unchanged, and a one-day minimum grace was considered and not adopted.

The change is a setting, not new code. The compiled default stays one hour; the six-row grace schedule is written through the existing admin setter. Grace is read live, so once the schedule is set it applies to loans already open too. It reaches a network at the next fresh deploy.

On the test networks, the desired-state file gains the schedule as a step on every network, read back at 1, 6 and 7 days (6 hours, 6 hours, 1 day). To carry a schedule, a setting row may now take a list argument (sent as one list to the setter) and extra read-backs of the same getter at other arguments. The check on a row's words is now an allow-list (letters, digits and a few separators), since a word reaches the shell unquoted.

On a mainnet the schedule is an owner step before launch. The launch settings file records the six rows for both classes, and the daily launch check reads the schedule back (the rows and the grace at 1, 6 and 7 days) and reports a network still on the compiled one-hour default as a difference, with its own line in the check's output.

The off-chain readers (the shared loan clock, the indexer's grace window and the app's live grace label) already take the configured rows first. The website's FAQ grace row and one keeper description that names a one-hour shortest grace are updated by their own areas.

Closes #4423
