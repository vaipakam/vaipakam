# Vault and Protected Account Functional Specification

This document consolidates the vault decisions in the November 2–December 3, 2026
release notes, while retaining later recorded intent. It defines intended
behavior; a dated release or a deployed contract does not establish that a keeper duty is armed or an app capability
is available. The keeper's dedicated Cloudflare database and Oracle Cloud VM
remain governed by [Keeper Operations](KeeperOperations.md).

Approved [canonical vault sections](../CanonicalSpec/README.md) govern the
behaviour they cover, including the protected payout queue and its pause rules.
The functional summaries below retain that precedence.

## Deposits, ownership, and free funds

- A vault accepts the owner's ERC-20 tokens, individual NFTs, and multi-token
  balances as deposits without requiring a loan. An asset-specific depository
  record states what the owner deposited or adopted, plus payments credited
  to them, less withdrawals and spending.
- Funds held for loans, offers, intents, rental prepayments, collateral, or a
  position holder's claim are not an owner's deposit merely because they
  physically sit in that vault. Depository withdrawals cannot release them.
- Every payout is bounded by the vault's tracked holding of the exact asset,
  including its kind and token identifier. Marketplace collateral sales
  reduce that holding when they fill. A registered Vaipakam vault may deliver
  an NFT to another registered vault; this does not open receipt to arbitrary
  senders.
- The protocol reports all assets in the depository record and the free
  amount after loans, offers, intents, and queued payouts are accounted for.
  Deposit and withdrawal cards, the desk, accept reviews, fee checks, and
  locked-balance displays use that same figure. A queued payout is not free
  capital that can be spent again.
- A vault takes instructions from one caller only: the protocol contract
  that created it. It does not trust itself, and it has no separate owner
  record that could be handed to someone else.
- Moving an asset out of a vault can hand control to someone else, such as an
  NFT recipient's receiving hook or an approved spender. Every such move
  happens only inside a protocol action that already refuses to be
  re-entered, so a recipient or spender cannot call back into the protocol
  mid-move. A move attempted outside such an action is refused.

- Each vault records its own tracked holdings, liens, and protected queued
  payouts. Platform checks and the vault's withdrawal checks read that one
  record, rather than independent totals that can drift. The free depository
  credit record remains with the platform until the receipt work is delivered;
  this boundary does not prove signed opening terms or complete payment receipts.
- Moving from the earlier ledger requires a fresh deployment. Open liens
  cannot be moved in place into an empty new vault ledger.

## Collect, take back, and Withdraw

- Loan and offer entitlements, unused reserves, rewards, and
  collected salary reach the entitled account's vault. Amounts owed to a
  position follow its current token holder; unused reserves follow their
  depositor. They are not paid to an original party merely because its vault
  funded or held them.
- A release within that same vault drops its exact lien or reservation and
  credits no more than is physically held unencumbered. Nothing moves to a
  wallet or enters a protected payout queue on an internal release such
  as cancelling or reducing an offer. Taking back lending capital uses
  [Withdraw](LendingBalances.md#renewal-and-withdrawal).
- Held position receipts and past seller interest keep their collection step
  and the entitled party's sanctions screen. A held or refused receipt is
  never described as delivered. A recovered account's unused capital can be
  freed by anyone, then reaches its recovery address through the sweep.
- Only the owner's Withdraw and a matured protected payout's release reach a
  user's wallet. Claiming or freeing value under someone else's transaction
  cannot consume that user's queue room. Ready never refills from a release.
- In a supported batch the final withdrawal can use exactly the caller's net
  credits in that batch per asset, bounded again by what is withdrawable now.
  Debits lower that figure; outside a batch it grants nothing. Existing free
  funds are not swept merely because a claim credited the same asset.
  Protected withdrawals retain their delay and lock.
- The batch capability does not establish that each app already offers one
  confirmation. A refused optional withdrawal leaves the successful collection's
  credit in the vault where the batch permits that failure; the outcome names
  each part separately.
- Non-party service payments retain their explicitly stated exceptions,
  including liquidator, matcher, keeper, and inviter payments, with protected
  redirection where applicable. Recovery sweeps, protocol destinations, and a
  caller's own unspent native fee have their distinct rules. These exceptions
  are not another way to pay a position holder's entitlement to a wallet.

## Independent boundaries on value leaving a vault

- The platform classifies each outflow and records its asset, quantity,
  destination, reason, and associated position. The vault checks the outcome
  independently. Treasury, marketplace, listing conduit, order
  protocol, and price-guard addresses are fixed in its code; changing one
  requires delayed vault code. Launch checks refuse endpoint mismatches, including a conduit key resolving
  to a different conduit. The treasury has one source: the vault code, not a
  second platform setting or registry entry.
- A code version may retain up to two earlier price guards and two earlier
  listing conduits with their keys, so existing loans and listings keep their
  accepted endpoints after an upgrade. Duplicates, unordered entries, current
  endpoints repeated as earlier ones, or missing conduit keys are refused.
  A fresh deployment has no earlier entries. A listing and its approval may
  use any listed conduit; any other endpoint is refused. Guard acceptance is
  readable but does not itself establish independent vault price checks;
  those checks remain the stated follow-up.
- The vault hashes only orders whose terms name itself, or its own listing
  escrow, as seller and its own conduit. It answers signature checks only
  from the named marketplace or order protocol. Teardown withdraws the order.
- No allowance survives a transaction. Swaps have an exact temporary limit,
  measured maximum debit and minimum arrival, and close allowance before
  returning. NFT listing approvals exist only inside a fill; a multi-token
  listing uses a separate escrow for its exact lot and returns its remainder
  at teardown. An open allowance blocks other vault movements.
- Stage B1 establishes these outcome and fixed-endpoint checks. It does not
  establish owner-signed lien amounts, complete payment-leg authorization,
  or a vault-verified fair swap floor. Those remain explicit Stage B follow-ups
  before deployment; the platform still chooses the swap adapter and floor
  until the vault can verify the floor against its own price guard. A claim
  that these independent checks already guarantee every payment is incorrect.
- Ordinary claims, net principal, and repayment credits belong to the current
  position holder's own vault. Stored-party balances held for someone else's
  claim remain reserved and cannot become that stored party's free deposits.
  Open-loan receipts, including partial swap repayments, are reserved for the
  position until its current holder claims; borrower swap surplus is likewise
  claimable. No loan payout bypasses the vault through a wallet exception.

## Adopting or disowning an untracked asset

- An asset delivered outside the ordinary deposit flow is not withdrawable
  until adopted. Adoption credits the verified untracked amount to the
  account without moving it; an ordinary withdrawal then follows the usual
  payout and protection rules. Adoption replaces the old direct stuck-token
  recovery payout.
- The owner declares the source and signs the acknowledgement. The protocol
  accepts ordinary key signatures and standard contract-wallet signatures,
  with the same account nonce and deadline. An invalid or malformed declaration
  is refused by name; a supported contract account is not a single-key-only
  exception. Source
  sanctions screening, the recovery ban, and its automatic lifting remain
  applicable. A replaced account cannot currently adopt, even though its
  replacement controller can manage other assets; the app states that gap.
- The app supports tokens, NFTs, and multi-token balances. It reads the
  protocol's untracked figure for that exact asset on lookup and immediately
  before signing. A wrong NFT standard is refused as a wrong kind, never
  presented as no untracked balance. A single NFT has no typed quantity.
- The acknowledgement, saved attempt, transaction, and result carry the same
  account, network, asset kind, contract, and token identifier. A replacement
  transaction for another asset is reported as that other asset. A missing
  receipt stays unresolved, never a failed payout or permission to retry.
  Concurrent tabs cannot overwrite another unresolved attempt.
- An asset link may fill in its identity, never its source declaration or
  amount. A malformed link opens a blank form.
- Disowning records publicly that an asset is not the account's property.
  It moves nothing and credits nothing. It requires no source declaration,
  acknowledgement signature, or sanctions check, and remains reachable when
  adoption is unavailable. Its result comes from transaction evidence; an
  unknown outcome stays unconfirmed with its transaction link.

## Vault-owned authority and signed changes

- Each vault alone records its protection delay, lock, signers, destinations,
  owner, and pending replacement. The platform reads that record and cannot
  rewrite it. Owner and signer changes require the right key's direct call
  or signature; ordinary and contract wallets are supported by the contract.
  A relayed signature binds network, vault, exact action, and request, works
  once, expires, and can be voided. Request, approval, cancellation, and removal
  signatures cannot substitute for each other or for a later proposal round.
- The vault enforces its destinations and lock independently. Its address is
  derived from its original owner, so a forged owner record in an unrelated
  look-alike vault cannot qualify that vault as a protocol payee.
- Enabling protection, raising delay, locking, unlocking, switching off, and
  replacing the owner apply the platform's corresponding NFT-lock and payout
  effects in the same transaction. A failed platform action or insufficient
  gas refuses the change; it cannot report success with only half applied.
  Each lock cancels the work pending at that lock. A later unlock cannot
  revive it, and late application of an old lock cannot cancel requests made
  after that unlock. Anyone may request reconciliation of the platform side.
- The vault owns the payout queue. Release reads its lock and the individual
  payout verdict; a waiting cancellation cannot make the payout releasable.

## Optional account protection

- The owner may enable protected mode and choose a delay of two to five days.
  Payouts from the vault to the owner's own wallet wait that delay, including
  owner withdrawals. Ordinary net loan proceeds and claims credit the payee's
  own vault whether or not protection is enabled. Open-loan lender receipts
  first remain reserved in the recorded lender's vault, after any seller
  interest, until the current holder claims into their own vault. Withdrawing
  that credit is a separate action. Protected-mode
  rerouting also catches other settlements that would pay the owner's wallet.
  An account's protection never delays payments it owes to counterparties.
- Payout destinations are the owner or up to five allowlisted addresses.
  Up to five secondary signers must each accept the role with their own key;
  they may cancel payouts, co-sign them, and lock the account. A nominee may
  withdraw its nomination; an active signer cannot cancel its own removal.
  Neither the original account wallet nor its current manager can be a signer.
- An allowlisted destination may verify itself by its own call or signature
  bound to this account, platform, and addition request. Cancelling or voiding
  the request clears verification; a later request needs its own proof.
  While signers exist, an unverified destination needs a signer's co-signature.
  The owner's own address needs no such destination proof. A signer cannot
  co-sign a payout to itself; another signer must do so. Removing the last
  signer clears co-signing permanently until the owner enables it again;
  adding a later signer cannot revive an old requirement. All surfaces and
  keeper releases use the protocol's verdict for the individual payout.
- A destination that is itself protected receives its payment in its own
  vault. Verification and destination names saved in a browser are distinct
  from on-chain destination authorization.
- A lock cancels queued payouts, applies the position-NFT holder lock, and
  blocks new payouts and positions, including taking a lender position by sale or a borrower
  obligation by handover. Cash repayment can still reduce debt and a
  settlement remains held in the vault. Selling collateral to repay, including
  an already-committed order, is refused while the account has the applicable
  vault, retired-account, or unqualified holder lock.
- An owner's voluntary Withdraw, including VPFI, ends paid, queued, or refused.
  Releasing surplus collateral instead credits free vault balance; it does
  not itself promise a wallet payment or consume queue room.
  A lock or full queue cannot produce a successful voluntary withdrawal that
  silently pays and queues nothing. A settlement may retain value safely;
  the app distinguishes that hold from a payment or queued withdrawal.
- NFT protection is the position-NFT contract's holder lock (#3205). While it
  is on, plain transfers and outside-market transfers are refused; there is
  no queue of NFT transfers. A protected, unlocked, non-retired account may
  still sell a lender position or hand over a borrower obligation through the
  protocol's protected routes, with proceeds in its own vault. A lender sale
  covers full principal without shortfall and lists at the loan rate or lower;
  earned seller interest remains claimable. A vault lock, retirement, or a
  standalone NFT lock without protected mode does not qualify for this exit. The owner may ask to unlock, which waits the
  delay, without disabling the account's other protection. A lock still applies its own
  payout and new-position restrictions regardless of that setting.
- A protected account's collateral or parallel-sale listing may pay
  marketplace fees only to its owner or allowed destinations. A locked or
  replaced account cannot post it; the protection check runs again at fill.

- Position NFTs accept only per-token approvals; granting a collection-wide
  operator is refused, while revoking one stays available. Locking invalidates
  approvals. A missing standalone position-NFT address makes the deployment
  unavailable; the app cannot substitute the protocol address.
- Each value-out action advances the position's state version and updates its
  metadata. Transfers never occur in that block. Holder-initiated value out
  waits fifteen minutes by default (bounded from one minute to one hour);
  other-party and keeper value out waits sixty seconds (one second to ten
  minutes). A new action cannot shorten an existing wait.
- A retired position receipt carries no rights. Refinance authority binds the
  token identity as well as its transfer count; a new receipt cannot revive a
  prior authority. Position NFTs cannot be collateral, rentals, or user-vault
  deposits, and a claim-capable vault cannot own one.

## Ready balance (protected accounts)

- A protected account's vault holds two parts of each token: the Ready
  balance and the Protected balance. The owner's own actions may spend
  existing vault balance on a protocol step at once only from Ready: a
  vault-backed signed offer, the collateral of an instant-market borrow, and
  an auto-extension charge beyond the loan's own reserve. Money the owner
  sends from the wallet in the same action is new money and is never
  delayed.
- Ready is off until the owner funds it. A deposit from the wallet straight
  into Ready is instant. Moving Protected balance into Ready waits the
  account's delay, and the owner or any signer may cancel it meanwhile.
  Moving Ready back to Protected is instant and may be done by the owner or
  any signer.
- Ready never pays a wallet. A withdrawal reaches only the Protected balance,
  so Ready leaves the vault only after it is moved back to Protected and then
  through the usual delayed payout.
- A lock, a switch-off of protected mode, or an account replacement empties
  Ready and cancels any pending top-up, for good: after an unlock the owner
  funds Ready again.
- The owner may set an idle period of one to thirty days. Ready not spent or
  topped up for that long counts as Protected balance again, at the
  deadline, with no transaction needed. Setting or shortening the period is
  instant; lengthening it or turning it off waits the delay. The owner may
  keep a token's Ready counting for up to thirty days from now at once.
- Returned principal, interest and claims go to the Protected balance; Ready
  never refills itself.
- Every move into, out of, or spent from Ready is reported, with the account,
  token, amount and direction, and the app can read each token's Ready
  balance, any pending top-up and when Ready stops counting, with the reason
  when it counts as nothing. The Protected balance is never called savings.

## Delayed changes and account replacement

- Changes that loosen protection, including switching NFT protection off,
  wait the selected delay and may be cancelled meanwhile. Locks, account
  replacement, and switching protected mode off void
  pending destination and signer changes; replacement also discards the old
  wallet's pending settings. A matured addition expires if not applied within
  one further delay.
- Where three or more recovery signers are configured, their majority may
  move the account to a new wallet after the delay. The new manager cannot also be a recovery signer.
  From completion, only the new wallet manages the account; the old wallet
  and its keepers lose their rights, including control of offers, intent
  capital, payment reserves, vault VPFI, locks, and implementation pinning.
- The replacement manager acts as holder for the account's existing
  positions. Old extension consent stops counting, and managing one's own
  recovered position earns no keeper reward.
- **The old wallet holds positions it can no longer use (#3526).** Its
  position NFTs are locked by the replacement, and it may not ask to unlock
  them. No position may leave the replaced account, whether the old wallet,
  an operator it approved earlier, or a marketplace sends it, except to the
  new wallet. Moving them to the new wallet is a delayed change of the
  account (owner decision 2026-11-18): only the new wallet asks for it, once
  the replacement and its cool-down are complete; it waits the account's
  delay; the new wallet or any signer may cancel it; a lock drops it and
  refuses the move while the account is locked, matured or not; a clawback
  refuses it for good. Once it has waited, anyone may move the position NFTs,
  until one further delay later, when it expires. The NFT contract confirms
  the request and the replacement from the account's own vault record, so
  nobody can direct that move anywhere else. Until they move, the new wallet
  acts on them for the account, and every payout still goes to the account
  under its protected payout rules. Positions that have moved are the new
  wallet's own, covered only by that wallet's own protection; the app says
  so before the request.
- **Who may act on a position is its holder's manager (#3526).** Claims,
  collateral withdrawal and top-ups, swap-to-repay, consolidation, listing
  cancellation, per-loan keeper choices, and refinance and extension consent accept the holder or, once the holder was
  replaced, its new wallet, and never the old wallet. Consent the old wallet
  gave stops counting. The caller pays with its own funds, and proceeds go to
  the position's holder account. A repayment is refused to the lender side,
  including the manager of a replaced lender.
- **A replaced account's open offers can only be cancelled.** They can never
  be accepted, so the new wallet may cancel them (and recover their escrow
  under the payout rules), but neither wallet may change their terms or
  amount, stage them for a sale, or attach a refinance payoff
  permit. An owner-proposed replacement
  is cancelled by a lock. While a signer holds a lock, only a signer can
  cancel the replacement; the owner alert states that restriction.
- Contract authority and app coverage remain distinct: the extension-reserve
  card currently offers only the connected wallet's own reserves, so it does
  not yet expose withdrawing a replaced account's reserve for its controller.

- Replacement is permanent for the original account: it cannot switch off
  protection or add destinations to pay the retired wallet. The new manager
  cannot unlock the original account's position NFTs directly. Listing new
  collateral and funding a reserve still depend on the physical holder where
  those routes lack manager support; recovering the NFTs may be needed first.

## Recovery address and clawback

The exit from a locked protected account (#3246 part 2; design:
[RecoveryAddressClawbackDesign](../DesignsAndPlans/RecoveryAddressClawbackDesign.md)).

- Protected mode needs a recovery address before it switches on, and a
  signer can be finalized only while one is in force. The address proves it
  is controlled (its own call or signature naming the account and the
  platform) and can never be the account's wallets, its vault, the platform,
  a signer, a nominee or an allowlisted destination, from either side.
- A first setting comes into force after twice the account's delay (twice the
  shortest delay while protected mode is off); a change after 30 days, the
  current address staying in force until then. The owner or any signer may
  cancel a pending one; a lock, a replacement, a switch-off or a clawback
  drops it. An address whose wait has already passed is never dropped.
- The address is cleared only while protected mode is off. Switching
  protected mode off keeps it.
- The owner or any signer may claw the account back, while it is locked or
  not, by a direct call or a signature anyone submits. It pays only the
  recovery address in force, which no trigger names, and it moves only what
  the owner could withdraw: liened collateral, claims and offer backing stay
  until released. It does not wait the delay, the queue or the outflow brake.
  A linked-chat trigger is not offered yet; it will need its own permission.
- The first clawback locks the account for good. It opens nothing new, its
  lock never lifts, protected mode cannot be switched off, and its position
  tokens cannot be transferred. Its open offers and Auto-lend funding can no
  longer fill and anyone may release them back into its vault; its Ready
  balance lapses.
- A replacement and a clawback can happen in either order on one account.
  Once the account is recovered, the replacement's move of the retired
  wallet's position tokens to the new wallet is refused as a move out of a
  recovered account; the tokens stay with the account, the current wallet
  still claims, repays, adds collateral and cancels the account's offers on
  them, and what they pay out reaches the recovery address, never either
  wallet.
- Anything that later reaches a recovered account's vault is swept on to the
  recovery address by any caller; the sweep moves only free balance, only to
  that address. A recovery address that is itself a protected account is paid
  into its own vault.
- While a recovery address is in force, the paused-platform escape route pays
  it, not the owner wallet.
- In the app, the recovery address is the step before "Turn on protection",
  which stays unavailable until one is set or waiting. The owner names the
  address and sends it a signing link; the recovery wallet opens it and signs
  its proof without sending a transaction, so a cold wallet needs no gas, and
  gets a link back; the owner opens that link and asks for the address. Before
  asking, the page checks the proof belongs to this account, vault and
  network, is signed by the named wallet, is unexpired and unused, and says
  how long the address will wait. It shows the address in force, a waiting one
  with the time it comes into force, and lets the owner cancel the waiting one.
  It says that starting a clawback is not in the app yet.
- Every setting, change, cancellation, drop, clawback and sweep is recorded
  with the account, the address and the amounts.

## Optional recovery-address claim

- The owner may enable an independent recovery claim. It starts off. Enabling
  or shortening its wait follows the protection delay; disabling or lengthening
  is immediate, including while locked. Switching protected mode off disables
  it. The selected wait is thirty to 365 days.
- Only the recovery address currently in force may request or execute a claim.
  A pending recovery-address change prevents a request. Replacing that address
  invalidates the earlier claim; the new recovery address may request at once,
  with the full selected wait. A request freezes no assets and may be made
  while the account is locked.
- The claim opens after the selected wait and expires thirty days later. Only
  the recovery address may execute it, with the same irreversible retirement,
  free-balance sweep, and later-arrival rules as clawback. Liened funds remain
  reserved. Lapse does not extend because execution was unavailable.
- The owner or an active signer may cancel, including during pause or lock.
  A lock, replacement, or clawback ends a pending claim. A direct owner write
  to the protected account record also cancels it; submission of a stored
  owner signature by a relay does not establish fresh owner liveness.
- Cancellation or dropping the claim requires thirty days before the same
  recovery address can request again; simple lapse adds no such wait. Execution is refused during global pause,
  including pause escape, and until twenty-four hours after the latest
  sequencer-outage window. An unread outage state refuses execution; a network
  without a sequencer has no such sequencer wait.
- A stolen owner key can keep cancelling recovery claims. Recovery signers
  remain the defence against that case. The claim is a contract capability;
  its app setup, alerts, and keeper automation remain follow-ups, off by default.

## Pause escape and implementation pinning

- A continuous administrative pause lasting the escape period opens the
  owner's escape withdrawal route from their own vault. It pays the recovery
  address while one is in force, otherwise the owner's own wallet.
  An automatic pause during that period does not restart the count. Queued
  payouts release only at the later of their own release time and the
  opening of pause escape, to their recorded recipient. A recovery address
  redirects the escape withdrawal itself, not an existing queued payout.
- The escape period is seven days by default; the admin may set it between
  seven and ten days. It is never shorter than the vault code delay, so a
  vault code fix registered when a pause starts is live before the escape
  opens. Each administrative pause keeps the period in force
  when it started, so a change applies only to pauses that start afterwards.
  The time the running pause's escape opens is readable.
- **Which code a vault runs (#3204).** Every vault runs code chosen by one
  central version registry that no part of the Diamond can change. A vault
  runs its owner's pinned version or its reviewed security successor if one
  is recorded; without a pin or successor it follows the current version. So one governance change
  reaches every unpinned vault at once, and no vault is ever left on old code
  because nobody upgraded it.
- Only the governance Timelock may register a new version, make one current,
  or revoke one. Making a version current and revoking one each wait at least
  seven days between proposal and execution, a wait the registry enforces
  itself, so owners can see a change coming and pin before it lands. The
  Pauser Safe may cancel a pending change but never propose or hurry one.
  While the protocol is paused, and only then, it may also revoke a version
  at once, only onto an eligible security patch of the revoked version that
  has been registered for at least seven days.
  Every replacement-code route preserves that registration age; only the
  initial registry bootstrap has its stated exception.
- A pin promises: your vault runs version N until you change the pin, or
  until N is revoked. A revoked pin follows its named security-patch chain
  (at most eight steps), or the current version if no successor is named.
  An emergency revoke cannot force a feature version or fallback to current.
  A revoked version is never restored. A pin to a new version is refused
  until its seven-day registration wait has elapsed; initial bootstrap is
  the only exception. A revoke cancels an incompatible pending code change.
- Pinning, re-pinning and unpinning need the vault owner's own signature,
  checked against the vault's current owner, including a replacement manager,
  and the vault's pin delay. With protected mode on, that delay is raised (by
  the protection settings, to at most two days, so a pin requested as soon as
  a code change is proposed still lands first; only the owner's own signature
  may raise it further), a pending pin change can be cancelled, and none is
  accepted while the account is locked. Lowering the pin delay waits the
  current delay.
- Asset movements retain the platform-only entry boundary; vault protection
  controls additionally accept the authorized owner or signer directly or by
  a valid relay. Every code version preserves the append-only vault layout.
- The seven-day code wait is fixed and must exceed the longest protected
  payout delay, currently five days. Raising that protected maximum requires
  a new version registry with a longer wait. The NFT renderer and transfer
  check retain their separate three-day wait because they cannot move assets.

## App disclosures and keeper service

- The protection page shows settings, the payout queue, the holder lock, request
  codes, pending changes, destinations, and signers at one block. Failed or
  partly read lists are unknown, never empty. Unreadable settings expose no
  write controls; an unsupported deployment is unavailable, not protection off.
- Before a withdrawal the app names whether it will be queued and for how
  long. Results distinguish paid, queued, held settlement, refused, and
  unresolved outcomes. A recovery signer may open another account to accept
  the role or perform authorized protection and recovery actions.
- Terms acceptance never gates vault creation, deposits including VPFI and
  Ready, or any account safety setting in either direction. This includes
  locks and unlocks, delays, signers, payout addresses, protection on or off,
  replacement proposals and approvals or cancellation, recovery addresses and
  claims, and position-lock delays. A new Terms notice can remain informational.
  New positions, standing commitments, and reserve funding retain their own
  gate. An unread protection call still refuses rather than guessing safety.
- Eligible callers can release ready payouts. A change that loosens
  protection is applied individually by the owner within one further
  delay after it matures. The proposed new owner completes an approved
  replacement. The keeper sends reminders. A payout to
  a destination no longer allowed is cancelled with the asset retained;
  a sanctions-refused payout remains held and is retried.
- Telegram lock requests require a current wallet link, keeper permission,
  and an active lock service on that chain. They expire after one hour and
  are not instant. A pending lock request holds back only the keeper's own
  releases of that account's payouts; it does not hold
  anyone else's. Because release stays permissionless, anyone can still
  release a payout already past its delay until the lock lands on
  chain, so protection starts when the lock lands, not when the request is
  sent. The app's own lock is one transaction from the owner and has no keeper
  delay, and every such payout was queued on chain and could have been
  cancelled during its whole delay. The owner's alert of a queued payout is
  best effort, not a guarantee: it is not sent when alerts are off or the
  owner is not subscribed, and a late or undeliverable one can be missed
  (owner decision #3177, 2026-11-05). Lock, payout, and replacement alerts disclose the request code
  and route to the current manager. Detailed limits and retry rules are in
  [Keeper Operations](KeeperOperations.md#locking-a-protected-vault-from-telegram-and-owner-alerts).
- App and keeper protection controls have independent coverage from relay
  support. The authenticated vault-role inbox reads are bounded and can lose
  a range when its inbox write fails; they are not a complete archived replay.
  Keeper owner alerts cover locks, payouts, proposed replacement, and queued
  borrowing gathers under their own disarmed switch. Other delayed settings,
  signer and destination additions, and looser exit settings remain outside
  those alerts. Unread borrowing ownership holds its queued-gather notice
  for retry. [Keeper Operations](KeeperOperations.md) states the limits.
- Protected-mode contracts and the all-asset tracked ledger require a fresh
  deployment; old tracked ERC-20 balances are not migrated. Testnet deployment
  is distinct from arming any keeper protection, lock, or alert duty.

## Deposit protection offers and borrowing changes

- Both apps offer optional protection after the deposit that creates a vault,
  with Set up now and Remind me later. The explanation states Protected balance,
  Ready starting at none, the withdrawal delay, and the recovery address's own
  proof. Choosing an offer alone changes no setting on chain.
- An unprotected wallet receives one later reminder on this network only when
  its vault is known to be worth at least 1,000 numeraire units. A partial sum
  can trigger only if its lower bound already meets that value; otherwise the
  result is unknown. No fast signer-funded Ready route is promised while it
  is not delivered.
- A protected borrowing's delayed gather names the loan, borrowing, changed
  settings, initiator, and earliest time, with cancellation while it waits.
  A lock or replacement cancels waiting gathers and pending exits, including
  matured but unapplied exits; unlocking requires fresh requests.
  [Borrowing Operations](BorrowingOperations.md) supplies the membership rules.
- Alpha05's account-replacement safety screens remain unbuilt at this source
  cutoff. Their future arrival must keep the same Terms-free safety rule.

## Withdrawal limits, safety and version changes

[Canonical vault statements](../CanonicalSpec/vault.md) and their parameters
are authoritative, including the now approved eighth section.

- Ordinary withdrawal and return of unused lending capital follow the same
  long-pause escape rule for protected and unprotected accounts. Only manual
  pauses qualify after launch. Refusals state the escape opening time or that
  no escape applies. A recovery address in force receives escape withdrawals;
  ordinary queued payouts retain their recorded destination. No new payout
  may be queued during the pause; existing payouts follow their own waits
  and the escape boundary. Locks and protected-account delay still apply.
- Wallet withdrawals are subject to a rolling 24-hour threshold, asset room
  per vault and network-wide asset room, and an NFT count. The stage-one
  launch settings are $1,000 per account including queued withdrawals,
  $250,000 per vault per asset, $500,000 shared per asset ($2 million on
  testnets), and 20 NFTs per vault. A withdrawal above the applicable room
  waits in full rather than being refused for size; releases pay only what
  room allows and retain the remaining row and time served. Queue capacity
  is sixteen; a full queue refuses. Claims and credits within vaults do not
  consume wallet-withdrawal room. Unknown price is never treated as zero
  value; unpriced assets have no valued room. NFT count applies separately.
  The escape has its own immediate-release rule and counts toward the rooms.
  Governance tightening is immediate; loosening waits three more days and
  may be cancelled by the guardian. Both the platform and the vault
  independently enforce withdrawal limits.
- The optional signer-majority replacement delay is seven to 28 days, and
  the effective wait is the greater of it and the payout delay. Owner-led
  replacement uses the payout delay alone. An increase applies immediately;
  a decrease waits the current replacement wait, may be withdrawn and is
  cancelled by a lock. No change during a lock or pending replacement;
  turning protection off clears the setting.
- Vault version registration distinguishes feature changes and security
  patches, each patch naming its predecessor and review evidence. A feature
  successor never overrides a noncurrent pinned version. The owner can
  increase the individual code-change delay immediately; a decrease waits
  the old delay and may be cancelled by protection, lock or controller
  replacement. Pin and delay signatures expire; all unused pin, adoption
  and acceptance signatures can be voided, including during a pause.
- Tightening safety stays available in a pause: holder lock, co-sign on,
  pin or unpin request for an existing vault, offer and signature cancellation,
  closure of allowances and waiting-change cancellation. Co-sign off and
  new vault creation remain subject to the pause. Own position tokens cannot
  be used as vault funding or lending or collateral assets; an untracked
  token sent directly may still be adopted for withdrawal.
- A withdrawal wait does not itself lock position tokens. The protection
  offer presents a separate position-lock choice (selected when enabling
  protection unless unticked). Emergency lock locks positions too. The delay
  protects the stated withdrawal routes, not other parties' owed payments;
  all protection levels disclose the long-pause escape and remaining risk.

## Sources

- [November 2](../ReleaseNotes/ReleaseNotes-2026-11-02.md): depository ownership,
  protected mode, account replacement, and voluntary withdrawal outcomes.
- [November 3](../ReleaseNotes/ReleaseNotes-2026-11-03.md): all-asset adoption
  and disowning.
- [November 4](../ReleaseNotes/ReleaseNotes-2026-11-04.md): reserve presentation,
  protected releases and settings, Telegram locks, and owner alerts.
- [November 5](../ReleaseNotes/ReleaseNotes-2026-11-05.md): snapshotted
  pause escape and the permissionless-release race with Telegram LOCK.
- [November 7](../ReleaseNotes/ReleaseNotes-2026-11-07.md): centrally resolved
  vault versions and cancellable, delayed governance changes.
- [November 8](../ReleaseNotes/ReleaseNotes-2026-11-08.md): standalone
  position-NFT ownership, retirement, and holder locks.
- [November 9](../ReleaseNotes/ReleaseNotes-2026-11-09.md) and
  [November 10](../ReleaseNotes/ReleaseNotes-2026-11-10.md): own-vault credits,
  independent outflow checks, and fixed vault endpoints.
- [November 11](../ReleaseNotes/ReleaseNotes-2026-11-11.md): verified NFT
  arrival, swap-route caveats, and isolated agent LOCK state.
- [November 12](../ReleaseNotes/ReleaseNotes-2026-11-12.md): fixed seven-day
  code delay longer than any protected payout delay.
- [November 15](../ReleaseNotes/ReleaseNotes-2026-11-15.md): vault-held
  protection, request-bound verification and signatures, permanent replacement,
  current-manager pin authority, and Stage B3/B4 coverage limits.

Additional sources: [November 19](../ReleaseNotes/ReleaseNotes-2026-11-19.md)
for claim routing and position authority; [November 20](../ReleaseNotes/ReleaseNotes-2026-11-20.md)
for the optional recovery-address claim. The [November 22](../ReleaseNotes/ReleaseNotes-2026-11-22.md)
closing-mode rules are in the [platform specification](ProjectDetailsREADME.md#closing-mode-and-retirement-of-treasury-lending).

Additional sources: [November 29](../ReleaseNotes/ReleaseNotes-2026-11-29.md),
[December 1](../ReleaseNotes/ReleaseNotes-2026-12-01.md),
[December 2](../ReleaseNotes/ReleaseNotes-2026-12-02.md), and
[December 3](../ReleaseNotes/ReleaseNotes-2026-12-03.md).

## Measured credits, creation and safety gates

A transfer into the owner's registered vault books what actually arrived.
Only value the owner may withdraw also increases free balance. A parked leg
remains reserved and its payment record distinguishes arrival from waiting.
Own vault repayments and additions follow the holder delay and lock rules
in [Borrowing Operations](BorrowingOperations.md#repayment-sources-and-effective-deadlines).

New vaults refuse invalid owners including protocol addresses, vaults and
the zero address. Public creation pauses, but an otherwise valid platform
payment may create its caller's vault during a pause. Existing vaults can
still receive allowed settlements. The later missing-payee holding change
is separate. A vault's orders are not fillable while the pause is active
or unread. They resume under their own validity rules after restart.

A version request rechecks the version's completed code wait at application.
A waiting pin lapses if its target is revoked, allowing a new request.
Clawback refuses a flagged owner, trigger or recovery recipient, preserving
outage liveness for wallets never confirmed flagged. A recovered-account
sweep refuses an unread configured screen as well as a flagged participant.
Clawback, sweep and an escape paying a recovery address check the owner's
own listing and screen the fixed recovery destination separately. An absent
recovery address names when the pending one becomes effective, if any.

## Commitments, receipts, and collection

A new commitment is proven to the owner's vault. Depending on the journey,
the owner signs one-use terms, acts directly in the same transaction, or
authorizes the scoped transfer to that vault. Verify the asset, amount,
commitment purpose and vault, including the acceptor's own vault on offer
acceptance. Review lending balances and reserves against the intended loan
or borrowing. Available money, separate liens, auction holds and funds
eligible for withdrawal remain distinct. Vault admission checks the asset
kind; a later change in classification alone cannot block its exit.

The vault enforces [signed renewal terms](LendingBalances.md#renewal-and-withdrawal)
on rolls and re-commitments. A lien may grow up to free funds through
owner authorization, a permitted draw or a proven move of already held
funds. Auction holds have their own records.

An offer's unused funding goes to the entitled current holder's vault.
When direct release fails, the amount is held separately for collection.
An unread holder is retried before recording the entitlement. Unrecognised
arrivals are discovery evidence, with estimates separated from available
money. A smart-contract wallet may prove its own authority to adopt an
eligible arrival. NFT units held by the vault's own listing locker still
count as listed units.

Claim by anyone is a separate, default-off capability for repaid loans.
The holder opts in by side and current ownership period. A transfer away
and back invalidates the consent. Execution consumes it once, screens the
caller and holder, and credits the holder's vault without a caller reward,
swap or wallet redirect. Consent remains revocable while the capability
is paused or switched off. The holder keeps the ordinary claim route.
Collection and withdrawal have separate reviews and outcomes.

Show each waiting payout's remaining amount, destination, earliest time,
and current required and counted co-signatures. Only eligible current
signers with a confirmed clean own-list read count. A permitted caller can
finish a ready row. A disallowed destination is cleared without payment.
A partial release records the actual amount and leaves the measured
remainder. Queue servicing is available with protection on or off under
its applicable rules. Offer protected escape only when the account and
payout qualify.

## Owner settings, limits and signed safety actions

Every vault can lock immediately, including during a platform pause.
The owner may act directly, sign a lock for another sender or authorize
a lock-only keeper. End waiting withdrawals and pending loosenings.
Block new positions, plain position transfers, approvals and withdrawals,
including emergency withdrawals. Incoming funds and eligible repayment,
collection and settlement continue. Without protection the owner requests
unlock under the withdrawal delay in force at request. A later reduction
cannot shorten that wait. Display position-token locks separately.

Under [VLT-094 through VLT-096](../CanonicalSpec/vault.md), raising the
threshold and adding a trusted destination wait even on a new account.
The first-use exceptions in the December 30 note await owner reconciliation.
The initial risk choice is separate. A step bringing in funds identifies
the settings reviewed. Later tightening is immediate. Loosening waits the
longest applicable withdrawal delay and may be cancelled. Replacement
clears personal loosenings and trusted destinations. A trusted destination
can skip the size wait while still consuming applicable room.

Read the price, scale and decimals together. Under the
[canonical vault rules](../CanonicalSpec/vault.md), an ordinary queued
release needs a vouched price for a priced asset and room at both vault
and platform level. Pay only the amount both allow. Keep the remainder
with its original time served. Recheck the recipient, lock and minimum
arrival. An escape withdrawal follows its own qualifying pause rules.

The [December 30 note](../ReleaseNotes/ReleaseNotes-2026-12-30.md)
describes additional exceptions for recent deposits, extended waits and
ended price sources. These await owner reconciliation with VLT-055,
VLT-057 and VLT-702. A date or source failure alone gives no entitlement
to bypass the canonical release checks.

A holder can sign a bounded vault repayment, a vault top-up or collection
of a repaid side into their own vault. Another wallet may pay gas and
submit it. The signer's authority, funds and waits govern. A recovery
signer can also authorize a specific queued payout co-signature or
cancellation for relay. Verify the payout and signed limits at execution.

Under [VLT-200](../CanonicalSpec/vault.md#vlt-200--rule), anyone may use
the dedicated creation step to open an eligible wallet’s vault. Only the
intended owner is screened. Creation moves no funds and gives the caller
no rights. A repeat request returns the existing vault. The December 30
note’s restriction to creating only one’s own vault awaits owner reconciliation.

Other actions can create only the caller’s vault. A payment never opens a
vault for its recipient. A refused payment stays reserved for its beneficiary
until delivery succeeds. Report actual arrivals, including short receipts.
A completed collection leaves the closed position token as a receipt.
