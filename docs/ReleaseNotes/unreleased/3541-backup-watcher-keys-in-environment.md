## Thread — Backup watcher keys and unused workflow (PR #5127)

The script that makes the backup watcher's two storage keys now saves them in
the `main-only` environment instead of at repository level, so only jobs that
run on main can read them. This is the rule every other secret already
follows.

It adds new keys beside the old ones and never replaces an old key itself. Each
new key's name ends with the time it was made, so the owner can tell old from
new. The script then prints the order to follow: run the backup check, wait for
it to pass, and only then delete the old copies and revoke the old keys. The
daily backup check keeps working throughout. If a new key cannot be stored
whole, the script revokes it, clears a half-replaced pair and leaves an
unchanged one working. No value is ever printed. A `--new-keys` option makes a later rotation the same single command.

The workflow that answered mentions of an AI assistant in comments is removed,
because nobody uses it, and so is its action from the allowed list. The owner
steps for the review-findings token now name the two environments that hold it,
instead of a repository secret.
