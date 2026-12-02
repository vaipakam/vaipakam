## Secured vault — a limit on withdrawals to a wallet, which waits rather than refuses (stage 1)

A vault's withdrawals to a wallet now pass through a limit. Only three steps pay a wallet: the owner's Withdraw, the release of a queued payout and the escape withdrawal during a long pause. Since the payout rule, everything a loan, an offer or a claim owes a party lands in that party's vault, so repayments, liquidations, claims and every payout into a vault are never limited. The design is `docs/DesignsAndPlans/OutflowLimiterDesign.md`, with the owner's decisions of 2026-11-06 and the rulings of 2026-12-02.

A withdrawal waits when any of these holds. The account's withdrawals to a wallet over the last 24 hours, plus what it already has queued, plus this one, pass $1,000. Or the vault's room for that asset is spent: $250,000 per vault per asset. Or the room all vaults share for that asset is spent: $500,000 on a production chain at launch, $2,000,000 on a testnet. Or, for an NFT, the vault's count of 20 is spent. Or the asset's price is not vouched for. Every room refills over 24 hours.

A waiting withdrawal is queued whole, for every account, protected or not. It is never refused for the limit and the limit never pauses the platform. Its release pays what the rooms allow and keeps the rest in the row, with the time it already served, so the row shows what is left. A run of withdrawals waiting on the shared room is the signal the pause watcher (#4190) reads. No wallet can release a waiting withdrawal early. The escape pays at once and is counted. It still honours a lock and a protected account's own delay. A full queue (16 rows) still refuses by name.

Values are in the unit of account, from the price guard. A price that is not vouched for delays a withdrawal and is never valued at zero. An asset the guard has no price for counts zero and has no room. NFTs count zero toward the threshold and are bound by the count. If the settings are ever in another unit of account than the platform's, valued withdrawals wait until they are set again.

The settings live in a new standalone contract, owned by the governance owner and guarded by the Pauser Safe. The protocol registry names it, and no facet can change it. Every value has a coded floor and ceiling and none can be switched off. The shared room is never below two vault rooms, so one vault can never use the whole line. A tightening applies at once. A loosening waits three more days, and the guardian can cancel it. The reads show the threshold, the account's 24-hour total and what it has queued, the wait, both rooms, and whether a given withdrawal would wait and why.

Closes #3206. The vault's own second line, which also bounds a fault in the platform's code, is #4230: until it lands, this limit does not bound a fault in the Diamond.

> Caveat: until #4230, the limit is enforced by the Diamond only; a fault in the Diamond's code is not bounded by it.
> Caveat: the testnet numbers equal the mainnet defaults except the shared room ($2,000,000 on a testnet), so a testnet withdrawal above $1,000 in 24 hours waits a day.
