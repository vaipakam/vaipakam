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
  to restore the owner's target. It needs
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
- A reduction sizes the sale to the owner’s target alone. For one asset or
  a basket, the preview and execution compare health before and after using
  all debt, including interest and any late fee. Health cannot fall. The
  opening limit adds no further condition.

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

## Named handover requests and collateral changes

- An obligation handover consumes only a takeover request explicitly naming
  that loan. The incoming borrower pledges collateral and receives no new
  principal. Ordinary borrow offers cannot take over debt, and named requests
  cannot open loans through ordinary acceptance or matching. A request whose
  offer token no longer belongs to its creator cannot be taken in a handover;
  its current holder can cancel and collect backing. Known named requests stay
  out of public demand, rate books and ordinary match counts. The handover
  review verifies the link before approvals. Posting in the app is still owed.
- A refinance opens a new loan with no standing borrowing settings. The
  holder may explicitly add it to the earlier borrowing, identified from
  historical membership, after reviewing all applicable instructions. The
  addition moves no funds and requires the same owner and pair. A protected
  loosening of any instruction, including extension limits, waits the delay;
  a lock cancels it and prevents new delayed loosenings. Missing history is
  unknown, not an absence of prior settings.
- A borrower may swap the whole collateral of an active fixed-rate loan into
  another liquid token if the current lender holder has a seasoned swap-in
  consent on a matching lending slot. The new collateral is held in the same
  vault, under the same loan. The new asset must pass current opening risk
  checks and the slot's terms, limits and calm-price requirements; collateral
  risk settings are restamped. Slot-held loans move to the consenting slot;
  other loans stay outside slots. No new loan or initiation fee, no draw on
  lending capital; the borrower bears the sale cost. The proceeds must meet
  both the borrower's minimum and the protocol floor. Any failure leaves the
  original loan unchanged. A borrowing member, overdue loan, unpaid ended
  interest period, open competing route or lender advance refuses a swap.
  Preview gives output, minimum, projected health and caps; the activity
  records both asset movements and subsequent rows use the new collateral.
- Partial payment previews report the total debit, interest and late fee,
  treasury and lender shares, and remaining principal or rental days. The
  split may change with a lender discount, not the payer's total. They do not
  certify payer authority, balance, approval, health or period settlement.
  Collateral-funded partial previews additionally show expected and minimum
  proceeds, principal retired at the floor, borrower surplus held, and
  post-payment limits; actual sale and health checks remain binding. The term
  does not move. A linked lender sale listing bars taking back collateral.
- The borrower holder or manager can opt out of automatic grace-period
  listings before one exists and later clear that choice. The live safety
  margin (one hour if unset) and eligible listing conduit are readable.
  Anyone may clear an expired offset and return its backing for the holder;
  the keeper's teardown pass can do so when armed.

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

## Repayment sources and effective deadlines

The holder of an ERC-20 loan's borrower side can repay in full or part
from the free balance in their own vault holding the collateral. A
protected account spends Ready. The same conditions permit selling another
free vault asset and applying measured proceeds to repayment atomically.
The sale must meet the owner's minimum and the protocol price floor where
available. When a price is unavailable, the owner must provide a minimum
and explicitly accept that condition. Insufficient proceeds undo the sale.
Surplus is free vault balance in the repayment asset, outside Ready. The
sale has no platform fee. A listed borrower's own debt payment remains
available from the wallet or the borrower's vault under the applicable
funding rules. Proceeds owed to that borrower stay held. Wallet repayment requires no holder wait.

A voluntary outflow or allowance against an owned or previously held
borrower side must wait from the later of loan opening and holder receipt,
including receipt through recovery. It is refused while locked. The
account-specific delay applies when set, otherwise the governed delay
(default 24 hours, bounded from 12 to 72). The read names the blocker and
when it clears. Returning value to the owner's own side, forced settlement
and covered servicing keep their exceptions. Reserve draws and parked-leg
release pass only up to their own lien release. Rental return charges owed
rent and releases the rest as servicing even while locked. Adding collateral
from free balance transfers nothing outside the vault and does not wait.
It requires the holder's own collateral vault and an unlocked account.

Grace ends that fall inside the latest sequencer outage and recovery window
move to its end. Scheduled due and periodic payment dates do not move for
that outage. Pauses follow their separate clock rule. Show an unconfirmed
grace date as movable and hold actions that require a verified boundary
when its read fails. Late fees exclude all outage and recovery time after
the effective due date. Measure from the original due instant, preserving
earlier outage credit when a later pause occurs and counting overlapping
pause and outage seconds only once. Known outages count in full. Unread historical time
counts only up to the configured cap (seven days by default), separate from
the cap for a current unreadable episode. An estimate that charges for all
elapsed time must disclose it as an upper bound. Read launch grace from
the network schedule: under seven days receives six hours where configured,
and the compiled one-hour value applies only without that setting.

## Risk reduction, grace sales, and repayment windows

A borrower can add units of the fungible collateral a loan already holds,
from the wallet or eligible vault funds, even when price or depth is unread.
An NFT is ineligible for this top-up. A reported placeholder for unread
health factor and loan-to-value means those values are unknown. Fallback
returns to active only when both measured values meet the loan's limits.
Automatic top-up still needs a price to size the payment. A cash part payment
needs no price. A part payment funded by a collateral sale still checks the
resulting health.

An eligible lender term can authorize a grace-period sale of fungible
collateral. The holder chooses the amount, price decline and end before grace
ends, and may name a buyer. A holder's own order needs no price feed and must
cover the debt and charges. After due and before grace ends, another wallet
may post only when automatic sale for the loan is allowed and current
default evidence supports it. Such an order ends one second before grace
ends. It follows the amount the default would sell, or offers the whole
collateral when default would deliver it in kind. Price evidence and
forced-sale floors apply where required. Sequencer recovery time is reserved
for the borrower and refuses permissionless posting and filling.

A fill routes measured proceeds into repayment in one transaction. Unsold
collateral and any borrower surplus stay for the borrower in vault. A holder
can cancel either order. Repayment, interest, added collateral, extension,
refinance or an instructed sale removes an order posted by anyone. A
holder's order normally blocks those steps until cancellation or expiry.
During a pause it comes down for anyone's full repayment and for a holder
or manager paying part, paying interest or adding collateral. Withdrawal,
swap and handover wait while an order is live. Expired orders block nothing.
The sale window is at most an hour and the wait at most 24 hours.
Display the seller,
size, price, end, named buyer and relay acknowledgement separately. The
agent submits each live order for a supported network and records
acknowledgement, refusal or expiry. Show relay availability and whether a
retry is armed. The relay covers mainnets at this cutoff. Grace sales
start off and the launch check expects them off on every network.

For a forced sale, the floor uses the higher of the opening tier and the
currently earned tier. Changing depth alone cannot refuse or reroute a
default on a loan that was liquid at opening. The normal sale route still
depends on usable prices, solvency and the established fallback rules. A
borrower may bound the opening liquidation line and discount on an offer or
acceptance. The opening check applies the same limits to matched, instant,
basket, auction and swap-funded loans. An adverse stamp refuses the opening.
Existing terms and a position handover keep the original stamp.

Outage-aware due and grace times use the current network outage history
and recovery interval where applicable. An unread gap is bounded and
reported. A failed grace-schedule read stays unknown. A confirmed deployment
without a schedule can use its documented legacy rule. Extension's due
window opens at the shorter of three days and half the current term.
Standing repayment uses the borrower's chosen lead, capped at one-third of
the extension lead. Both
use the effective grace end when eligible. Fee review excludes time after
the due date where the relevant fee is due-date bounded.

## Changing an open loan

Under [PLT-127](../CanonicalSpec/platform.md), a rate may change through
an extension within both parties' limits, an obligation handover or a
permitted floating-rate reset. The December 30 agreement feature,
including a standalone rate change, awaits owner reconciliation. Its
reported review has two matching, revocable consents lasting at most
14 days and lapsing on transfer. A pending agreement alone supplies
no additional authority to change a rate.

For an eligible extension resolve competing listings and offsets first.
Extend by whole days, keeping the due date ahead and preserving or
lengthening grace coverage. Apply current rate and remaining-term limits.

Show the old and new obligations, available reserve and free funds,
earliest funding time and maximum authorized debit. The borrower pays
unsettled elapsed interest at the old rate, applicable late fees and the
opening fee for added days. The lender pays nothing. Interest restarts
at the change, including the new period for a full-term minimum. Keep
principal, collateral, start, loan identity and position tokens. Both holders receive the reason for an authorized extension.
An extension during grace preserves both sides' earned rewards.

## Grouping and reserve priority

A manager may group eligible loans opened for the account in the same
transaction. Use the sole borrowing opened for it there or create one
with default settings and no reserve. Multiple new borrowings, no new
loans or failed membership checks refuse the grouping. Earlier borrowings
supply neither members nor settings.

A payment reserve takes wallet funds only. A collateral reserve can take
wallet funds or eligible free funds from the owner's collateral vault,
limited to Ready for protected accounts. Vault funding requires all
counted loans to keep their collateral there. A separately enabled
refill rule covers one borrowing's collateral reserve and asset. Check
the signed trigger, shortfall, per-refill and rolling
24-hour limits, minimum free balance and expiry. State the binding limit
or reason for waiting. The owner may end the rule. Expiry, changing the
asset, changing a member's holder, vault replacement or recovery ends it.
Notify the owner when the platform ends it.

Use a due refill and the reserve before any shared top-up. The latter
has its own default-off switch. It moves matching collateral within the
same vault from healthiest to weakest, keeping the source above its
agreed safety margin and within its withdrawal room. Size from the lower
of current and hourly checkpoint prices. A listed loan cannot give and
a receiving loan cannot give back in the same run. Skip a locked account,
flagged party, unread price or unsettled market. Report both loans before
and after. Turning sharing on or reducing the keep level waits under
protection. Turning it off is immediate. A lock generation change ends it.

Under applicable locks or recovery, existing reserved top-ups, interest
payments and due repayments continue from reserved funds alone. Keep the
necessary reserves and instructions while qualifying loans remain open.
Wallet additions and repayment remain possible. Shared draws, exit sales
and automatic extensions stop. Either side's lock can prevent a new term.
See [Loan settlement](LoanSettlement.md) for post-grace eligibility.
