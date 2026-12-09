## Banned wording removed from public text (#4394)

The website's overview page in every translation no longer carries the old "What protects me?" section, which promised more than the platform can. It now matches the English section: what the protocol does and what risk remains, with the vault described as the user's own vault that only they withdraw from.

The app's activity line for an offer's returned amount no longer says "escrow"; it says the set-aside amount is free in the vault again, in all ten languages. This copy reaches users with the next app release.

Design documents, test scopes, the to-do list and older release notes that described the platform as peer-to-peer, trustless or risk-free were reworded. Notes that quote the wording rule itself were kept. The old docs/OlderDocs folder was removed from the public repository.

The site wording rules now bind the app as well as the website, in every language, and a new check runs over every public document on each pull request, so the words cannot come back unnoticed.

Closes #4394
