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
- Closing records allocation without opening loans. Anyone may settle
  during the recorded window under current opening screens and price and
  risk checks, including the borrower's recorded opening bounds. The caller
  chooses a bounded count, one or two with default two at this cutoff,
  and cannot pick bids or alter price. Loans join one borrowing in agreed
  order at the same clearing rate. No matcher fee is paid. The first loan
  creates the borrowing and pending bids reserve places within its cap.
- A bid-specific refusal skips and releases that bid. A condition affecting
  the auction stops at the waiting bid and preserves its place. A sequencer
  outage or recovery refuses settlement. Agreed Terms and risk-access
  consent stand for the auction even after a later change. Each newly opened
  loan still has to pass live sanctions, pause, closing and admission checks.
- Unused stakes can be released without a pause gate. Unfilled, skipped
  and lapsed amounts return to free balance for the owner once eligible.
  At the end time all unsettled amounts can be released. Borrower excess
  collateral can also be released after settlement completes. The indexer
  records each hold and its actual vault owner alongside the auction outcome.
