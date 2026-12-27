## Scheduled checks state how much they judged

The scheduled checks that share one alert job now state, with each result, whether they judged everything, a part, or nothing. An open alert closes only on a complete and healthy result. A dry run of the backup watcher only reports, and leaves the alerts as they are.

A result that judged a part can add to what an open alert records, and takes nothing away from it.

The alert job also records on the issue that the operator chat has taken a message, and sends it on a later run when it has not. On the first run after this change, each alert that is already open sends one more chat message.
