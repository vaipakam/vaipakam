## Thread — Operator documents and license checks

The operator reference now says when the basket loan switch may be on: only once a network's contracts carry every step of an open basket loan, which the network states itself. The switch and the lowest tier setting are read when an offer or a loan is opened, never on an open loan. The copy on the website says the same.

The license check reads every form of a Solidity import, and compares the list of extra permitted uses with the previous one even when that file moves. The license text beside the interfaces names both kinds of file it does not cover.

The old auto-lend marker, a setting that no contract enforced, is gone: the contracts dropped it in an earlier change, and the app, the indexer and the keeper no longer refer to it. Auto-lend now has one meaning, a lender's funded slots. This closes its card.

Closes #3691.
