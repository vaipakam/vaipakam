# Release Notes — 2026-12-03

Depositing money and changing account safety settings no longer ask the user to accept the Terms of Service. The Terms are asked for only at a step that opens a new position. Two changes carried this rule: one for the contracts and app, and one for the alpha05 site.

## alpha05 — Depositing and safety settings never ask for the Terms (PR #4244)

The Terms of Service are asked only at a step that takes on a new position
(PLT-071). Depositing moves the wallet's own money into its own vault and
opens nothing, and the protocol's deposit entry points never check the
Terms. alpha05 still asked for them: the Vault page's Deposit and the
Rewards page's Deposit VPFI opened the Terms review first for a wallet not
current on the Terms in force, and the deposit's last check before signing
refused if a newer version had been published. All three are removed, so a
deposit now opens and completes whatever the wallet's Terms standing is.

The account safety settings get the same rule: the recovery address,
turning protected mode on, locking and unlocking, payout addresses and
secondary signers. None of them asked for the Terms in the app before
this change, and they still do not. Their end-to-end tests now run every
step with a Terms version in force that the wallet has not accepted, so a
gate added later fails them.

A wallet that declines the Terms when it connects can still choose to use
the app without accepting. That standing notice, and the Connect step's
own wording, now name depositing and the safety settings alongside repaying,
closing, claiming and withdrawing as the steps that stay open. The Settings
page says the same in its one-line summary of when the Terms are asked.

> Caveat: the connect-time Terms review still opens for such a wallet and
> holds the page until it either accepts or chooses to use the app without
> accepting. That is a choice, not a gate on a deposit, but it is one click.
> Caveat: the safety settings that replace an account's key (propose,
> approve or cancel a replacement) are not in alpha05 yet; when they land
> they must follow the same rule.

Closes #4242

_Committed 2026-12-03 00:54 UTC (5a13e38ad)._
<!-- assembled-fragment: 4242-deposit-terms-gate.md sha256=5c6cf2d527bcc5e08450df86092fe288e6cfade85e1ddf5c59cf8298bcda2e3d -->

## Thread — Deposits and account safety settings never ask for the Terms (PR #4243)

The platform's rule is that a wallet that is not current on the Terms is never asked for them when it creates a vault, deposits into it, or changes its account's safety settings. Only steps that open a position, take one over, start a new term or post a standing commitment ask. The contracts already followed this. The connected app did not: it refused vault and VPFI deposits from such a wallet, and it refused the loosening half of the safety settings.

The app's write gate now lets all of these through for a wallet that has not accepted the current Terms:
- deposits: the vault deposit, both VPFI deposits and the Ready balance deposit;
- the vault itself;
- every safety setting, in both directions: locking and unlocking, adding and removing signers and payout addresses, the protection delay, proposing, approving and cancelling an account replacement, switching protection on and off, the recovery address and recovery claims, and the position-token lock delay.

The checks that used to run before a deposit's approval are gone with it. A notice that new Terms exist may still show; it no longer stops anything.

Opening a position still asks. Offers, acceptances, matches and reserve funding are unchanged. A vault protection call the app cannot read is still refused.

Closes #4242

_Committed 2026-12-03 00:07 UTC (5a072f35d)._
<!-- assembled-fragment: 4242-terms-never-asked-for-deposits-and-safety.md sha256=8ee0aedbbff800a24e0f3297f80f7d16919a828ba4de1bff8bfd70074e87e1d4 -->
