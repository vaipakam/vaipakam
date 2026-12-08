## alpha05 — your vault's code version, and keeping it (PR #4338)

The Vault page gains a section on the vault's code version. It states which version the vault runs, whether it follows the platform's current version or keeps one the owner chose, the vault's own change delay, and any request of the owner's still waiting. It reads the platform's code registry directly, so a proposed change to the vault code is stated as what it does to this vault: the vault moves to the new version, stays on the version it keeps, or falls back to the current version because its kept version is being withdrawn.

From the section the owner can keep the version the vault runs now in one tap, move a kept version to the current one, follow the current version again, cancel a request still waiting, or apply one whose delay has passed. Each signed choice reads the registry's signing details and the vault's signing count just before the wallet signs, runs the protocol's dry run, and only then sends. The finish card reads the registry's own events, so a request that waits a delay, a request cancelled and a request that lapsed because its version was withdrawn are each said plainly.

With protected mode on and no version kept, the section says keeping one is open. The home page shows a banner only when the owner has something to look at: a proposed change that would move their vault, a newer version while they keep an older one, or a request of theirs that is due. Every fact the app cannot read is said to be unread, never shown as none.

This advances #3422. The alerts on every channel when a version is proposed or withdrawn (the indexer table and the agent's fan-out) belong to the indexer and agent and are not in this change.
