# Keeper: standing top-up recognises basket loans

Advances #4537.

A basket loan's standing collateral top-up adds the reserve to the leg its borrowing names, and the contract states that move in its own event rather than the single-collateral one. The keeper's top-up walk read only the single-collateral event, so a basket top-up that did move collateral would have read as moving nothing: the borrowing would have been held back for half an hour and the move left out of the pass's report.

The walk now counts the basket leg's top-up as a move and reports which leg it went to. A basket loan that cannot be priced is already skipped by the contract with the existing "price could not be read" reason, which the keeper reports as before. The pass stays behind the existing STANDING_TOPUP_ENABLED switch, which ships unset.
