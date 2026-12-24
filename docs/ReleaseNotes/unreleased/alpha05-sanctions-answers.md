## alpha05 — the sanctions screen's two answers (PR #5112)

alpha05 takes both of its sanctions answers from the protocol.

For a wallet's own money, and for steps on a loan that is already open, it asks whether the protocol bars the wallet now. A wallet is barred when the screen flags it or a source it declared in an adoption. While the screen can't be read, a wallet confirmed flagged before stays barred. The page says which of these applies, and in both cases it offers that wallet no claim, no reserve withdrawal and no new vault.

For new money, meaning a deposit into the vault, a VPFI deposit or an adoption, it asks the protocol's stricter answer. That answer covers the whole screen, and it refuses while the screen can't be read. The Vault and Rewards pages then say so instead of offering the deposit. A withdrawal or a claim is not affected by the stricter answer.

If the answer for a wallet's own money can't be read, the page says it is unknown and the protocol's own check decides. If the answer for new money can't be read, the review stops before the wallet is asked for an approval.

Taking an offer or a signed order, renting an NFT in or out, lending from Lend now, matching two offers and lending through an Auto-lend setting all ask the opening answer beside the protocol's own preview. Taking an offer asks it for every wallet the protocol screens: the one taking it, the one that made it and the one that holds it now. When the screen cannot be read, the review says that and offers no signature, and it never calls the wallet flagged. A step refused later for the same reason says so in the same words.
