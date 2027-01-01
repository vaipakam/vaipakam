# Rate auctions

An auction lets a borrower solicit funded bids for one borrowing at a uniform
fixed rate. The contract capability ships off and the documented fresh testnet
settings leave it off. Keeper close, settlement and release are separate from
the permissionless protocol actions. [December 22 release notes](../ReleaseNotes/ReleaseNotes-2026-12-22.md)

## Commitments and bidding

- A borrower states target and minimum principal, maximum rate, term,
  closing time and their bounds on the opening liquidation line and
  discount. Collateral covers the target at the highest rate plus the
  required margin. Bids use the rate ladder of up to 256 steps and are
  backed by the bidder's vault funds. A bidder can lower the rate or
  add money. A bid in the last ten minutes extends closing by ten minutes,
  up to one hour beyond the original close.
- Each stake stays in the contributor's own vault on its auction lien.
  Wallet funding first arrives at that vault. Each hold states its funding
  split, and each release states the asset, owner, amount and reason. The
  auction and bid views show closing and settlement limits, ladder totals
  and sets of held funds. A release credits free balance, including funds
  that were drawn from Ready.
- The smallest bid is at least twice the target divided by the recorded
  borrowing cap. A cap of one refuses opening. The minimum loan size,
  settlement window and borrowing cap are recorded at open. Admission
  checks the opening screen, unlocked account, network state and admitted
  fungible assets before funding. Adding auction collateral does not require
  accepting Terms again. Bidders and borrowers cannot cross roles within
  the same auction.

## Close, settle and release

- Anyone can close from the closing time. Below the minimum bid total the
  auction lapses. Otherwise the lowest ladder step that covers the amount
  to fill is the clearing rate. Cheaper bids fill whole, dearer bids are
  released, and bids on the clearing step fill in order of entry to that
  step. An improved bid rejoins at the back. Only one bid can fill partly.
  A remainder below the minimum loan size is dropped and reported, which
  can leave the completed amount slightly below the borrower's minimum.
- Closing fixes the clearing rate, amounts and collateral shares. Anyone
  can name filled bids in any order in bounded batches during settlement.
  Loans join the same borrowing. Unsettled allocations reserve their places.
  Market movement alone does not prevent a bid. Show what would prevent
  opening now. Use the lower of the opening and current access requirements
  for bidders. The minimum size was assessed at auction opening.
- A bidder-specific disqualification can cost that bid its allocation.
  A temporary failure leaves the bid retryable until the deadline and
  does not stop other bids. Apply live sanctions, pause, price and risk
  checks. The borrower may lower the minimum liquidation line or raise
  the maximum discount while loans can still open. Report both changes.
  A tighter bound is refused. No matcher fee is paid.
- Unused stakes can be released without a pause gate. Unfilled, skipped
  and lapsed amounts return to free balance for the owner once eligible.
  At the end time all unsettled amounts can be released. Borrower excess
  collateral can also be released after settlement completes. The indexer
  records each hold and its actual vault owner alongside the auction outcome.
