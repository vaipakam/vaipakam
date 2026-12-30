## Every close goes on when a token refuses the holder's vault

A step that closes a loan, sells from it or pays it first moves each side to the vault of the wallet that holds the position. If the token refuses that vault, the side now stays whole where it is and the step goes on from there. The holder claims from that vault. This is one rule for liquidations, defaults, interest sales, repayments, matches and the last sale.

Nothing is moved in part, and any other failure still stops the step. A holder who asks for the move directly is told that the token refused it.
