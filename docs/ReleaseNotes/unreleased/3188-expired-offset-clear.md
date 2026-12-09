## Cash-out — an expired preclose offset is cleared by the keeper (#3188)

Every preclose offset carries an expiry, the last moment it can still be accepted, and once it passes anyone may cancel it, which unlocks the borrower position, drops the link and returns the offer's principal to its holder. The keeper's expired-teardown pass now sweeps such offsets, so a borrower whose offset lapsed never has to act to free the position and the lender's exits are no longer refused for it. `getLoanOffsetOffer` states the offset linked to a loan. The pass ships disarmed with the rest of the teardown pass.

Closes #3188
