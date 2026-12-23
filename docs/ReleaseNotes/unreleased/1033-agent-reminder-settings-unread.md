## Thread — Payment reminders go out only on settings that were read (#1033)

The agent reminds both parties of a loan before a periodic interest payment is
due. Each wallet can switch these reminders off. The agent now reads both
parties' settings before it messages either of them, and it messages only on
settings it has read.

When either party's settings can't be read, nothing is sent for that loan and
nothing is marked as sent. A later run reads the settings again, well inside
the reminder window. The run's summary counts these loans separately, so an
operator can see that reminders are waiting on the database.

The reader for databases without the reminder switch is gone. Every
deployment has that column, and the agent runs no scheduled work on an older
database. No funds move here.
