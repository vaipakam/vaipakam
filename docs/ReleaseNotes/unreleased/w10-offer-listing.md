## Thread — A collateral listing posted on an offer belongs to one position (PR #5309)

A borrower who posts a loan request against an NFT may also list that NFT for sale, so the request ends in a loan or a sale, whichever comes first, and a sale after the loan opened repays the loan. That listing now belongs to one position token at one point in its transfer history: the request's own token at first, and the loan's borrower token once a loan opens from it.

While the listing's position has not moved, everything works as before. The wallet holding the position is the seller: the protected-account rule and the sanctions screen are asked about that wallet, and the proceeds are that wallet's. When the position is transferred, the listing sells nothing any more. Its fill, its marketplace check, the one-transaction release of the NFT and the settlement all refuse, and anyone may end what is left of it. The new holder can list for themselves without a step in between.

A loan's opening moves a live listing to the loan's borrower position, also when a match gives that position a new token, and ends any other. Handing the loan over to another borrower ends the listings on both sides first, and an ERC-1155 lot held for its listing returns to the vault it came from. The settlement also asks that the item sold is the loan's collateral.

A position has one open route at a time, and a live listing now counts as one. A borrower who wants to open an offset, a sale of the position or a second listing ends this one first.

A listing also ends when its seller locks their account, and unlocking does not bring it back: the seller lists again. Once a loan has opened from the request, a sale through the listing follows the same rule as every other step that takes value out of a position: it waits until the position has been held for the set time, and it does not run while the holder's account is locked. That holds for single tokens and for ERC-1155 lots.

A marketplace sale of a listed NFT that runs inside one of the platform's own transactions is accepted only for the one loan that transaction is selling. A sale of any other listing in the same transaction is refused.

A new read states an offer's listing: the order, whether it can still sell, its seller, the loan opened from the offer, whether it can sell at this moment, and if it is waiting, when it can. The position's own summary names the listing too.
