## Secured vault — handover requests and the pause escape for every owner

An obligation handover now checks who holds the incoming takeover request's
position. When that position has moved to a wallet other than the one that
posted the request, the handover is refused with its own error naming both
wallets, and nothing moves: the loan, the request and the position stay as
they were. Whoever holds the request's position can still cancel it and
collect what it holds into their own vault. Letting a handover follow the
position's holder, as loan opening already does, is left to the planned
restructuring.

The escape during a long pause now works the same way for every vault owner,
with protected mode on or off. The owner's ordinary Withdraw and the lending
balance withdrawal read one shared rule: while the platform runs they are
open as before, and under a pause they open once the escape period has
passed, measured from the pause's start with the period in force when the
pause began. Before this, the ordinary Withdraw opened during the escape only
for protected accounts, which left an unprotected owner relying on a separate
escape entry. Lending balance that an Auto-lend slot holds but has not lent is
the owner's own free money and is covered by the same rule.

When an account has a recovery address in force, a withdrawal made through
the escape pays that address on both routes, as the separate escape entry
already did. The clawback and payout release routes read the same shared
rule rather than their own copies of it.

Advances #3744.
