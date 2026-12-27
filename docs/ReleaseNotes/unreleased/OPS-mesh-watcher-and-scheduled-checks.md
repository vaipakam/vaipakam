## The mesh watcher and the scheduled checks look at each other

Once an hour the mesh watcher now reads GitHub's public list of runs for the scheduled checks, and tells the operator chat when one of them is switched off or has not run in time. Its own scheduled run now ends as a failure when it could not do its work, and it reports when a run last did. A scheduled check on GitHub reads that report and tells when the watcher has stopped.

Before publishing the Worker, apply its database migrations. The check of the watcher starts once its address is set as a repository variable.
