## Security — opening steps refuse while the sanctions screen cannot be read

Until now every sanctions check let a step through when the screen was set but its read failed, so a step that opened a new position ran unscreened for as long as the screen was down. Now the steps that open a position, take a new commitment or bring new money into a vault (new offers, accepts, matches, loans, refinances, extensions, deposits, Auto-lend slots and consents, perks, the incoming borrower of a handover) ask one strict opening screen. It refuses a flagged wallet, and while the screen is set but cannot be read it refuses with "the sanctions screen cannot be read". Nothing moves.

Everything that helps a position end stays open while the screen is down: repayments, cures, liquidations, close-outs, collections and a wallet's own withdrawals. A setting is screened strictly only when it widens what the wallet commits (turning a consent on, raising a cap). Turning one off or narrowing it is always possible. A network with no screen set checks nothing, as before.

When a vault adopts an asset from a source the screen flags, that source is now registered as confirmed flagged. While the screen cannot be read, the account still cannot move a position. The bar lifts once the source is cleared and refreshed (VLT-173).

Setting the screen address now refuses an address without code, or one whose test read does not return a plain yes or no. The screen is left as it was. A bad address used to make every screened step fail outright instead of following the outage rule.

A new pre-deploy check (step 1d3s) reads every sanctions read in the contracts. Each read of the lenient screen or the raw status must be listed with the reason it may pass while the screen is down, and the confirmed-flag registry is read for an account only through its one reader. A new opening step that asks the lenient screen therefore fails the check.

Previews still report only a flag. While the screen is down, the step itself states the outage when it refuses. A distinct preview code for "screen unreadable" is a follow-up (#4293), because it needs app copy.

Closes #3974
Closes #3929

> Caveat: preview refusal codes do not yet distinguish "screen unreadable" from "flagged"; the entry's own refusal does.
