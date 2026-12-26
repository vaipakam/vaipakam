## Thread — Deploy settings in a reviewed file (PR #5241)

The settings a deploy uses, such as addresses, limits and chosen options, used to live in a private file on one computer, next to the keys. Nobody could review them, and a second machine could not be sure of using the same ones. They are now in one file in the repository, one for each set of networks, and every change to them goes through review like any other change. The rehearsal, the deploy and the check afterwards all read that same file, and the rehearsal's result is tied to its content.

The private file holds secrets only. The loader refuses any other name in it, and refuses a secret in the public file, so the two cannot drift back together. The example file that ships with the repository now lists only the secrets.

The emergency helper that prepares the calls to pause and resume every network reads the same reviewed file for each network. When it can't read whether a network has been handed over to governance, it refuses to prepare the resume calls. Pausing never waits for a file.

Two parts of the testnet plan that were changed by hand during the last deploy are settings of the plan now: how the reward pool gets its first tokens, and whether a network starts with new timelocks.

There is also a new check for anything a public build machine is about to publish. It searches every file for every secret value, also in the usual encoded forms, and refuses the upload when it finds one. It names the secret and the file, never the value.

> Caveat: there is no settings file for the main networks yet. A main network deploy stops with a clear message until that file has been written and reviewed.
