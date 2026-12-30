## Keeper: a payout that would arrive short is told to its owner once (keeper)

Some tokens deliver less than is sent. When a queued payout is due and less would arrive than its owner accepted, the platform refuses it and nothing leaves the vault. Until now the keeper would have tried such a payout again every minute.

The keeper now treats that answer as final until the owner acts. It records the payout, stops trying it, and tells the owner once, with the least that has to arrive and what would arrive. The owner can cancel the payout in the app, ask again and accept the smaller amount.

The record is tied to the payout as it stood, so a payout that changed since, for example because a part of it was paid, is tried again. Other payouts are never held back. If the owner alerts are off, the payout is recorded and the owner is told once they are on.
