## alpha05 — a flagged wallet's refusal is worded for the step it was taken on (PR #4944)

When the protocol refuses a step because the sanctions screen flags a wallet in it, alpha05 showed a text written for matching two parties of an offer. On a withdrawal of a wallet's own lending balance that text made no sense.

alpha05 now says that the screen flags a wallet in the step, and that a flag confirmed earlier still counts while the screen can't be read. Pages that know whose wallet it is keep their own, more exact words.
