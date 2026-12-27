## Indexer and alerts — what each table does when a network is read again

When a network reorganises past the blocks already indexed, the indexer clears that network's rows and reads the chain again from the deploy block. What happens to each table then is now its own written decision, with a reason: keep the rows, clear them, mark them for their owner to start again, or hand the chain's part back while keeping the user's part.

Work that no replay of the chain brings back stays: queued signed steps, lock requests, the record of which owners were already told about a vault code change, and the measured readings and account notices that no event produced. A new deployment on a network still starts clean.

The agent's vault alerts now wait while the indexer is reading a network again, because the stored rows are partial until it ends. The vault movement alert then takes up at the first movement still inside its age limit, so a movement that waited out the replay is told. A change an owner has been told about is not told again, and one that took its place on the network is.

The question "is this network's index still being read again" now has one answer in the shared library, used by the indexer's own routes and by the agent.

A check in the indexer's typecheck refuses a table that belongs to a network and has no decision, so a new table cannot join without one.

> Caveat: a vault movement told in the last hours before a rebuild may be told once more after it. The alert prefers a repeat to a miss.
