## Auto-lend — one lending balance per lender and lending asset (PR #4096)

A lender's Auto-lend slots no longer each hold their own capital. A lender now
has one lending balance per lending asset: an amount in the lender's own vault,
under one lien, that only that lender's slots on that asset may lend. A slot
holds terms only (rate, term, loan-to-value, exposure limit, smallest fill,
lend-until time). Money added once serves every slot, so a lender with a term
slot and a second slot on the same asset no longer has to split funds between
them, and switching a slot off leaves nothing stranded in it. The first fill is
served; a lender who wants an amount kept for one slot sets the others' exposure
limits so they cannot reach it. Nothing is held together across lenders.

Adding to the balance takes free balance already in the lender's vault first,
then one transfer from the wallet for the rest, and needs no slot to exist.
Withdrawing is open at all times, whatever the state of the slots or the
switches, on the same callers, recovered-account rule and protected delay as
before. A fill draws from the balance and may take no more than the balance or
the slot's unused exposure. The roll of a repaid loan, the re-commit of a held
payment, the backstop seed and the takeover's incoming slot all use the same
balance. A lender may have at most 16 active slots on one lending asset
(governed, 8 to 32) and those slots may close on at most 4 different days
(governed, 2 to 4), so every walk over them is bounded. Each closing day adds
cost to every repayment, slot fill and liquidation of that lender's slot loans,
paid by whoever sends that transaction, which is why the day limit stops at 4.

The keeper feed now lists funded balances instead of slots: a balance is listed
while its owner has an active slot on the asset and the balance covers the
smallest fill of at least one of them, and the reader returns each owner's slots
with what each could fill now. Within one run the keeper draws each fill it
sends from the owner's balance, so a second slot of the same owner is planned
against what the first left, never against the whole balance. The common ledger states, per lending asset, Set
aside (every balance, counted once), Available (per lender, the lesser of the
balance and the open room of its active slots, zero below the smallest fill,
leaving at the end of a slot's closing day with no transaction) and Lent, which
is unchanged. Declared is retired, and the per-pair view keeps Lent only, since
one balance serves several pairs and per-pair availability would count it more
than once. New events state each balance change and each lender's share of the
ledger.

An instant borrow now opens at most as many loans as fit within 80% of the
network's per-transaction gas limit, worked out from the measured cost of a
borrow and of each fill: 2 on Ethereum, Base, OP and any network not named
(EIP-7825), 5 on Arbitrum and Polygon (32M). Governance may set a lower bound,
never a higher one, and a view states the limit, the network limit it assumes
and the two costs it is worked out from. A request may still name more sources,
since a source that refuses is skipped. The app sizes its source list from the
same bound.

The "lend again what comes back" setting from the keeper-approvals design does
not exist yet; until it does, a roll returns money to the balance as before.
Closes #3811. Design: LendingBalanceDesign §3.

> Caveat: storage changed in place of the per-slot capital; reaches a chain by fresh deploy only.
