## Cash-out — read when a pair consent or mid-tier acknowledgement takes effect (#3229)

The risk-access facet now returns the stored time at which a wallet's recorded illiquid-pair consent, and its strict-mode mid-tier acknowledgement, start to count (`getPairConsentUnlockAt`, `getMidTierAckUnlockAt`), or zero when none was recorded. An app can now tell a user when their agreement takes effect from any device, instead of only in the session that recorded it.

These are the raw stored times: a revoked consent or one a terms change has made stale keeps its old time, so they are read with the existing "pending" and "has consent" views, which say whether the record is live.

Closes #3229
