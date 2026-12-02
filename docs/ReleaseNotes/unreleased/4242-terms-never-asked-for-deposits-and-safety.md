## Thread — Deposits and account safety settings never ask for the Terms (PR #4243)

The platform's rule is that a wallet that is not current on the Terms is never asked for them when it creates a vault, deposits into it, or changes its account's safety settings. Only steps that open a position, take one over, start a new term or post a standing commitment ask. The contracts already followed this. The connected app did not: it refused vault and VPFI deposits from such a wallet, and it refused the loosening half of the safety settings.

The app's write gate now lets all of these through for a wallet that has not accepted the current Terms:
- deposits: the vault deposit, both VPFI deposits and the Ready balance deposit;
- the vault itself;
- every safety setting, in both directions: locking and unlocking, adding and removing signers and payout addresses, the protection delay, proposing, approving and cancelling an account replacement, switching protection on and off, the recovery address and recovery claims, and the position-token lock delay.

The checks that used to run before a deposit's approval are gone with it. A notice that new Terms exist may still show; it no longer stops anything.

Opening a position still asks. Offers, acceptances, matches and reserve funding are unchanged. A vault protection call the app cannot read is still refused.

Closes #4242
