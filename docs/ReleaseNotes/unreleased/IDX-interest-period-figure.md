## Thread — The indexer keeps the contract's own date for a closed interest period

When a loan's interest period closes, the indexer reads the loan at that block and keeps the date the contract itself stores. That date leaves paused time out, and the places that use it add the paused time themselves. A reminder for the next interest payment therefore goes out in time on a loan that has seen a pause.

If the loan can't be read, the indexer stays at that block and tries again, and an older event read twice never replaces a newer date.
