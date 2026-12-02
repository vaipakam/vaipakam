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
