### alpha05: keeper settings stop offering the four retired actions

Advances #3790.

The keeper settings in alpha05 offered eight actions. Four of them no longer let a keeper do anything: finishing a sale of a lender position, finishing an early close by a new lender, starting a sale of a lender position, and starting an early close. Those steps are now the holder's own, or run through the holder's own sale instruction, and the contracts refuse to grant those four. Settings now offers only the four actions a keeper can still be given: extending a loan, filling standing lending offers, rolling repaid money back into them, and locking a protected account.

A keeper that still holds one of the retired actions from an older grant has them named in its row, marked as doing nothing. When the wallet saves that keeper's actions, they are cleared, and the review says so. The Auto-lend setup's re-lend step clears them the same way when it adds the roll, because the contracts would refuse a change that sent them back. The "what a keeper can and cannot do" text now uses extension as its example. It also says that closing early and selling need no keeper permission.
