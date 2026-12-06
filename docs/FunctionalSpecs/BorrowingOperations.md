# Borrowing Operations

A borrowing is one owner's token loans on one lending and collateral pair,
managed together. This specification consolidates the Borrowing A, payment,
and instruction decisions in the [December 1](../ReleaseNotes/ReleaseNotes-2026-12-01.md)
and [December 2](../ReleaseNotes/ReleaseNotes-2026-12-02.md), 2026 releases and
the approved [borrowing design](../DesignsAndPlans/BorrowingDesign.md).
Approved [canonical sections](../CanonicalSpec/README.md) govern covered rules.

## Loans and membership

- A borrowing holds membership and shared settings, not debt, collateral,
  a common health factor, or a lender pool. Each loan keeps its own lender,
  collateral lien, interest, deadlines, health factor, and position tokens.
  One loan's default does not default the others. Closing a loan cannot depend
  on successfully updating the borrowing's membership list.
- Membership binds the borrower token's identity and transfer count at joining.
  A transferred or handed-over token leaves that membership permanently,
  including a transfer away and back. Its holder must deliberately gather it
  again under current settings. Closed or moved loans are pruned lazily;
  an active or fallback-pending loan remains open for membership purposes.
- The owner may gather a same-pair loan or separate it into its own borrowing.
  A gather checks the settings it would activate and the bounded list's cap
  before movement. Lowering the cap does not truncate an existing borrowing.
  A newly opened borrowing or a loan-page reserve action identifies exactly
  which loans and settings it will affect.
- A protected gather that activates or loosens a collateral sale, rate limit,
  or another delayed setting waits the account's protection delay. It is
  cancellable while waiting; the loan retains its existing settings meanwhile.
  A change that only lessens authority may apply immediately.
- A lock or account replacement cancels waiting gathers and exit changes,
  including matured changes not yet applied. Unlocking cannot revive them.
  An immediate move to another borrowing also ends an earlier waiting gather.
- The borrowing stays with the original account after replacement; its manager
  does not acquire a second copy at the manager's address. A token moved later
  leaves under the ordinary membership rule. Locked or retired accounts retain
  their stated restrictions and manager authority.
- Shared settings and reserves are the delivered foundation. A borrowing label
  alone does not establish that every grouped action, continuation, or joint
  close-out in the broader design is available. Floating-rate loans are not
  adopted for now; the delivered fixed-rate rules do not promise them.

## Reserves and extension limits

- Each borrowing has a payment reserve in its lending asset and a collateral
  reserve in its collateral asset, recorded for the depositor in the depositor's
  own vault. Only the owner funds them. They serve loans that still count as
  members; a loan with no borrowing receives one when the supported funding
  or setting action creates it.
- Unused reserves remain the depositor's property. Taking them back releases
  them to that depositor's free vault balance, even if a loan's token has moved
  to another borrower. A separate Withdraw reaches a wallet. A recovered
  account's unused reserve can be released by anyone for its recovery sweep.
- A collateral reserve is not pledged collateral until a top-up moves it into
  a particular loan's lien. It improves no health factor beforehand and cannot
  be seized as that loan's collateral.
- An instruction spends at most the reserve committed to this borrowing.
  It grants no wallet allowance, withdrawal authority, or caller-selected
  destination. Protected balance and Ready rules remain separate from a label
  saying that a reserve can be funded.
- Borrower renewal limits and instructions apply to all current members. An
  edit from one loan page reviews every affected loan; changing or turning off
  limits is unavailable until that reach is read. The UI distinguishes the
  borrowing's whole payment reserve from what this loan can draw now.
- An extension may draw the reserve only for the earliest-due eligible loan
  that still needs its charge, breaking ties by loan id. It first keeps back
  everything the payment walk can pay now across the borrowing. Only the
  remainder is extension funding; other permitted free balance may cover a
  shortfall. The lender's own extension consent is still required per loan.
- An earlier loan that cannot find a renewal can hold that reserve priority
  until it is repaid or leaves its window. A later loan needs other free funds
  or separation into its own borrowing; the reserve total alone cannot promise
  its extension.
- Claims lists reserves by borrowing and kind, including collateral reserves
  and a reserve whose borrowing has no loan left to draw it. Reading a legacy
  per-loan list cannot establish that all reserves have been found.

## Deterministic standing instructions

- The collateral walk serves the lowest health factor first, then lower loan
  id. The single payment walk covers both ended-period interest and near-due
  repayment in the order each became due, then lower loan id, with interest
  before repayment on the same loan. Callers cannot choose a different loan
  to consume a shared reserve first.
- Repayment is whole or skipped when the reserve cannot cover it. Interest
  can be paid in part under its minimum-payment rule. A loan that cannot run
  is skipped with its reason without turning another loan's valid payment
  into a failure. The plan and execution use the same ordering and amounts.
- Exit before liquidation is a fourth instruction: close by selling the least
  collateral that repays the debt, or reduce where partial repayment is allowed
  to restore the owner's target and the loan's opening risk bound. It needs
  no payment reserve; it uses that loan's collateral and ordinary swap-repayment
  settlement. Surplus remains the borrower position's claim.
- An exit names a health trigger and maximum price tolerance. It normally
  waits for calm prices measured against the last two hourly checkpoints.
  Switching off that wait does not suppress the reading or its disclosure.
  Checkpoint automation must run for a calm-market condition to be satisfiable.
- An exit that could sell more, sooner, or at a worse price waits the protected
  account's delay, including the first exit instruction. A top-up that the
  shared collateral plan would use to restore this loan's level acts first.
- The exit executor names one loan because it spends only that loan's collateral.
  Its caller chooses routes, not the amount or recipient, and receives no
  reward. The reference keeper's lowest-health-first order is a service policy,
  not another caller's authority over a shared reserve.
- A reduction after maturity includes the late fee in sizing its sale. It
  reaches the target and opening bound, using a conservative minimum to within
  one unit where late fees widen the search.

## Payments and borrower authority

- Anyone outside the lender side may fund a full or permitted partial token
  repayment. An outside payer is sanctions-screened; a flagged outsider is
  refused. The borrower holder's own debt-reducing cash payment remains open
  under the wind-down rules. Paying acquires no token, collateral, or claim.
- Interest may be paid at any time in the repayment window on any token loan,
  even when principal cannot be repaid in parts. The charge is no more than
  the payer's ceiling or accrued unpaid interest. A payment below the whole
  interest must meet the asset's minimum part payment. No principal is retired.
- Interest is booked once, against current periods and every later settlement.
  Covering multiple periods closes each; a part day beyond a boundary counts
  in the next. A pause moves deadlines but does not stop interest accruing.
  Restarting the clock credits settled interest and carries valid advance
  credit, including on extension and obligation handover.
- A partial repayment after due charges the live late-fee rate on the principal
  retired, on both wallet and collateral routes. Reviews include it in approval
  and proceeds limits. Partial liquidation remains possible until grace ends,
  paying interest, late fee, then principal. Bonus and handling charges use
  interest and principal, not the late fee. Each part's late fee rounds down;
  splitting cannot exceed a whole-principal settlement at the same time.
- Starting an early close, obligation handover, or offset is the borrower
  holder's or its authorized replacement manager's own action. A keeper's
  former early-close or offset-completion flags confer no authority, even
  where a permission setter still accepts them. Ordinary repayment is the
  route for someone else to pay off a loan. Offset acceptance completes it
  atomically; a failed completion refuses the whole acceptance.

## Pause, support, and activation

- An asset pause permits adding collateral, funding reserves, debt-reducing
  instructions, full or partial repayment including collateral repayment,
  claims, liquidation, and default. It refuses surplus collateral withdrawal,
  extension, obligation handover, refinance, and offset. The withdrawal ceiling
  reads zero; deadlines and saved limits do not change just because an asset
  is paused. A protocol-wide pause has its own stronger guards.
- A locked, retired, or standalone holder-locked account without the protected
  exit qualification cannot sell collateral to repay, including filling an
  order committed before the lock. An unlocked protected account's normal
  payout delay does not itself forbid the qualified route.
- Some app wording still refuses a paused-token top-up; that surface gap does
  not change the intended debt-reducing contract rule. Copy names the paused
  state without inventing who paused it.
- Keeper top-up, payment, exit, and owner-alert services have independent
  switches and ship disarmed. [Keeper Operations](KeeperOperations.md) states
  their schedules and limits; deployment or an instruction on chain alone is
  no promise of execution or timely delivery.
