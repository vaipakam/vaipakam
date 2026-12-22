# alpha05 — a flagged wallet is told it can't send a default or an exit run

The protocol now refuses a default and an exit run from a wallet the sanctions screen flags. alpha05's "Run this step yourself" cards didn't know that: a flagged wallet was offered the review, and only the protocol's own check then refused it.

The card now says so up front. A flagged wallet sees that the protocol refuses this step from it and that anyone the screen does not flag can still send it. No review is offered. A review already open reads the wallet's standing again before anything reaches the wallet.

When the screen can't be read, the step stays open, except for a wallet the protocol had already confirmed as flagged. Settling an interest period, the standing payments and the dated finish of a loan in fallback stay open to every wallet.
