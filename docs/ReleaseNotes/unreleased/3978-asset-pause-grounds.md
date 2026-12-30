## Governance — the per-asset pause names its ground, and the watcher gets a timed one

A per-asset pause now names one ground from a fixed list, and the contract refuses a pause that names none. The three grounds are: the token's own code takes, freezes or blocks what vaults hold, or breaks a close-out; a reading the platform uses for the asset (its price, its liquidity reading, or a limit taken from an outside reading) is shown wrong or manipulated; and the token presents another token's name or symbol while not being that token's contract on the network. Each pause and each lift carries the keccak-256 of its public notice, the block of text committed to the public pause log, so anyone can check a notice against the chain. A pause for a wrong reading must carry its notice at once; the other two may have it attached once afterwards, and the app shows "notice to follow" until then.

A further pause of a paused asset records its own ground and notice and moves the asset's pause count; the time the asset was first paused stays. A lift that names an earlier count can then no longer run.

The watcher can now pause one asset for a short time instead of the whole platform. This timed pause takes no ground: it names a signal (the asset's price sources disagree, or withdrawals of it run at the speed limit), its figures and its end, and it ends by itself. At most three open in one cooldown period (governance can set 1 to 10), and one asset's next timed pause waits a full cooldown after its last one, so the watcher can never keep an asset paused. The last place of a period is kept for a price signal: a pause for fast withdrawals can use one place fewer. It cannot lift anything. One read shows both pauses side by side, and the indexer's `/assets/pauses` lists both.

The app no longer refuses a collateral top-up while the collateral token is paused. The contract leaves top-ups open under a pause, so a borrower can always add backing to an open loan.

Closes #3978.
Closes #4498.
