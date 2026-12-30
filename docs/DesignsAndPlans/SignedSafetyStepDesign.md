# Signed safety steps: the contract surface and the intake route (#4201)

Status: design for build. Owner decision 2026-12-02: the platform may pay the
network fee for safety steps only (repay, add collateral, claim into the
vault). The card #4201 states the product rule. This document fixes the two
things the builders asked for: the contract surface, and how a signed message
reaches the relayer. Sections 3 and 4 were amended on 2026-12-22, after the
vault-paid repayment (#4211) and the allowed claim (#4736) were built. The
ruling and its reasons are on #4973. The two payout messages of sections 3.3 and
3.4 were added on 2026-12-26.

## 1. What already exists

- **Typed signatures on the Diamond.** Signed offers use a typed-data domain
  computed fresh on each call from the network id and the Diamond's address
  (`LibSignedOffer.domainSeparator`), a used-once nonce map per signer with a
  cancel floor, and one signature checker that accepts a plain wallet's
  signature and a contract wallet's (#3349).
- **Acting for a holder inside one transaction.** The due repayment of the
  standing instructions binds the position holder in transient storage
  (`LibStandingInstructions.bindReserveRepayer`) and self-calls the ordinary
  `RepayFacet.repayLoan`, so every check, split and event is the ordinary one.
- **The ordinary routes pull from the wallet.** `addCollateral` and a hand
  repayment draw from `msg.sender`'s wallet. Both also have a vault-paid form,
  from the free balance of the holder's own vault: `VaultRepayFacet` (#4211)
  and `AddCollateralFacet.addCollateralFromVault`. Both read the acting party
  from the caller, so each needs one more entry for a named party (3.4).
- **A claim another wallet may run.** `runClaim` (#4736) collects a repaid
  loan's side for a holder who allowed it, behind its own switch.
- **Pause and sanctions on the ordinary routes.** Repay and add collateral
  stay open during a pause; a claim does not. The holder is screened as each
  route already screens its caller.

## 2. The rule in one paragraph

A position holder signs one typed message for one step on one loan. Anyone may
submit it. The entry checks the signature, the deadline and the nonce, checks
that the signer holds the position, and then runs the ordinary step with the
signer as the acting party and the signer's own vault as the source. The
signature gives the signer's key nothing it could not already do by sending
the transaction itself, and gives the submitter nothing at all.

A signed step is the signer's own step, whoever sends it. After it, every
balance, lien, claim record and wait on a position token reads as it would had
the signer sent the ordinary step. The one addition is the event that names who
sent it.

## 3. The contract surface

### 3.1 Host

One new facet, `SafetyStepFacet`, and one library, `LibSafetyStep` (the
domain, the type hashes, the digest, the nonce and deadline checks, the
signature check). The facet has no room problem of its own and keeps the
typed-signature code out of `RepayFacet`, `AddCollateralFacet` and
`ClaimFacet`, which sit near the size limit.

### 3.2 The domain

`EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)`
with name `Vaipakam SafetyStep`, version `1`, the network id and the Diamond's
address, computed fresh on each call as the signed-offer domain is. A separate
name is used so a wallet shows the user what kind of message this is, and so
no safety message can ever be read as an offer or the reverse.

### 3.3 The messages

```
SafetyRepay(address signer,uint256 loanId,address asset,uint256 principalAmount,uint256 maxTotal,uint256 nonce,uint256 deadline)
SafetyAddCollateral(address signer,uint256 loanId,address asset,uint256 amount,uint256 nonce,uint256 deadline)
SafetyClaim(address signer,uint256 loanId,uint8 side,uint256 transferCount,uint256 nonce,uint256 deadline)
SafetyCosignPayout(address signer,address account,uint256 payoutId,uint8 kind,address asset,uint256 tokenId,uint256 maxAmount,address recipient,uint256 nonce,uint256 deadline)
SafetyCancelPayout(address signer,address account,uint256 payoutId,uint256 nonce,uint256 deadline)
```

- `SafetyRepay`: `principalAmount` zero means repay the loan in full;
  otherwise it is the principal of a part repayment. `maxTotal` is the most
  the step may take from the signer's vault in all (principal, interest and
  any late fee). The entry refuses when the ordinary route would take more.
- `SafetyAddCollateral`: `amount` is exact.
- `SafetyClaim`: `side` is 0 for the lender position and 1 for the borrower
  position. What the claim pays goes to the holder's vault, never to a wallet.
  It is the plain claim: no retry swap list. `transferCount` is the position
  token's transfer count when the message was signed, as the on-chain allowance
  of `runClaim` stores it. The entry refuses when the count has moved on, so a
  signed claim ends when the token moves and does not return with it (VLT-036).
  A repayment and a top-up do not carry it: a holder who took the position back
  still asked for that exact step.
- `asset` is the asset the signer expects to pay or pledge. The entry refuses
  when it is not the loan's own, so a signature shown as "repay 500 of asset
  X" cannot run against a loan in another asset. On a top-up of a basket loan
  it is one of the basket's assets, and the step is the ordinary basket top-up
  of that asset, with that step's own refusals.
- `SafetyCosignPayout`: a co-signature of one waiting payout. A signer sees only
  this message, so it states the whole payment: whose payout, which one, the
  kind of asset, the token, the token id, the recipient, and the most that may
  still be waiting. The entry refuses when any of them differs, or when more
  waits. A payout that was released in part has less waiting, so it passes.
- `SafetyCancelPayout`: a cancel of one waiting payout. It moves nothing out of
  the vault, so whose payout and which one are enough.
- Amounts are full width. No field is a percentage or a price.

### 3.4 The entries

```
runSafetyRepay(SafetyRepay calldata m, bytes calldata signature)
runSafetyAddCollateral(SafetyAddCollateral calldata m, bytes calldata signature)
runSafetyClaim(SafetyClaim calldata m, bytes calldata signature)
runSafetyCosignPayout(SafetyCosignPayout calldata m, bytes calldata signature)
runSafetyCancelPayout(SafetyCancelPayout calldata m, bytes calldata signature)
```

Five entries, one per message. None has a caller gate. Each does, in this
order:

1. deadline: refuse when `block.timestamp > m.deadline`;
2. nonce: refuse when used or cancelled, then mark it used;
3. signature: the one checker signed offers use, over the typed digest, for
   `m.signer`;
4. party: `m.signer` is the party the step needs, read now and never as it
   stood when the message was signed;
5. the step: a self-call to the entry for a named party, with `m.signer` as
   the acting party.

**Who signs.**

| Step | Signer |
| --- | --- |
| Repay | the holder of the borrower position, whose own vault holds the collateral (VLT-156) |
| Add collateral | the holder of the borrower position; the step first moves the collateral to its vault where it can, as today (VLT-158) |
| Claim | the holder's manager, which is the holder itself unless the account was replaced (VLT-036, VLT-185) |
| Co-sign a payout | one of the account's signers, never the payout's own recipient (VLT-181) |
| Cancel a payout | the account's manager or one of its signers (VLT-512) |

**The entries for a named party.** Four are new. Each is callable only by the
Diamond itself, takes the acting party as an argument and shares its body with
the open entry, so no check is written twice.

- On `VaultRepayFacet`, a vault-paid repayment for a named payer. `maxTotal`
  travels in the one-call payer record (`LibRepaymentPayer`) and is compared
  where the money leaves the vault, because that figure is exact. The open
  entries set no ceiling.
- On `AddCollateralFacet`, a top-up from the vault for a named party. The party
  takes the place of the caller in every check, the spend and the events.
- The claim uses the body `runClaim` uses. The message check stands in the
  place of `runClaim`'s allowance check.
- On `VaultPayoutFacet`, a co-signature and a cancel for a named signer
  (`cosignPayoutFor`, `cancelPayoutFor`). Each shares its rule with the signer's
  own call, so every condition is asked of the signer: who may do it, that the
  payout still waits, and that a co-signer is not on the sanctions list.

**The guard.** The repay entry does not hold the Diamond's reentrancy guard,
because the repayment takes it itself. Its nonce is marked used first, and the
signature check is a static call. The other entries hold it, and the
entries they call do not take it again.

**The acting party.** The wait on a position token after its holder's own move
follows the caller of the guarded step. In a signed step that caller is the
sender. So one function beside the guard names the party a running step acts
for. It may be called only while the guard is held, and only by code that has
checked that party. It carries the entry selector over to the named party, so
every read that asks which entry is running gives the same answer as on the
direct call. `runClaim` uses the same function.

**What a signed claim may collect.** The signature is the allowance of VLT-036
in another form, so its limits are the same: a repaid loan with no fallback
open, while the switch of #4736 is on and the platform is not paused. It pays
the holder's vault and the sender nothing. `ClaimRunFor` names who sent it. It
also clears an on-chain allowance left for that side. A loan that ended by a
default, a liquidation or the fallback stays the holder's own claim.

Pause, the per-asset pause, the sanctions rule and the refusals for a live
intent commit or refinance request are whatever the ordinary route applies,
and apply to the signer. The sender of a repayment or a top-up is not screened:
it moves nothing, receives nothing and is named in no record but the event. The
sender of a claim is screened as `runClaim` screens its caller. The sender of a
payout step is not screened either: it picks nothing and receives nothing. A
cancel works during a pause and for a signer who is on the sanctions list, as
the signer's own cancel does, because it moves nothing out of the vault.

### 3.5 Nonce

A used-once map per signer, `safetyStepNonceUsed[signer][nonce]`, with any
256-bit value as the nonce. It is not a counter: a borrower may sign a
repayment and a top-up together, and neither may block the other or depend on
the order the relayer sends them.

- `cancelSafetyStepNonce(uint256 nonce)`: the signer marks a nonce used
  without running anything. It is the signer's own transaction.
- `isSafetyStepNonceUsed(address signer, uint256 nonce) returns (bool)`.

The map is new storage at the tail of `Storage`. It does not share the
signed-offer map, so an offer nonce and a safety nonce never collide.

### 3.6 Reads

- `safetyStepDomainSeparator() returns (bytes32)`.
- `hashSafetyRepay`, `hashSafetyAddCollateral`, `hashSafetyClaim`,
  `hashSafetyCosignPayout`, `hashSafetyCancelPayout`: the digest the wallet signs, for the app's and the relayer's own check.
- `previewSafetyRepay(m)`, `previewSafetyAddCollateral(m)`,
  `previewSafetyClaim(m)`: whether the step would run now and, if not, the
  first refusal as the encoded error, without a signature. The relayer still
  simulates the real call before it sends.
- `previewSafetyRepay` also reports a lock on the account and the wait of
  VLT-157, with the time the step opens. An app shows that before it asks for a
  signature that would expire first. `previewSafetyClaim` reports the switch, a
  loan that was not repaid and a transfer count that moved on.

### 3.7 Errors and the event

Each error says why and carries the values:

- `SafetyStepExpired(uint256 deadline, uint256 nowTime)`
- `SafetyStepNonceUsed(address signer, uint256 nonce)`
- `SafetyStepBadSignature(address signer)`
- `SafetyStepNotHolder(address signer, uint256 loanId, uint8 side)`
- `SafetyStepAssetMismatch(address expected, address signed)`
- `SafetyStepAboveCeiling(uint256 needed, uint256 maxTotal)`
- `SafetyStepPositionMoved(uint256 loanId, uint8 side, uint256 signedCount, uint256 countNow)`
- `SafetyStepPayoutDiffers(uint256 payoutId, address account, uint8 kind, address asset, uint256 tokenId, address recipient)`:
  what the waiting payout is
- `SafetyStepPayoutAboveMost(uint256 payoutId, uint256 waiting, uint256 most)`

Everything else is the ordinary route's own error, passed through.

One event states the one new fact, that a signed step ran and who sent it:
`SafetyStepRun(address indexed signer, uint256 indexed loanId, uint8 kind, uint256 nonce, address submitter)`,
or for a payout step
`SafetyPayoutStepRun(address indexed signer, address indexed account, uint256 indexed payoutId, uint8 kind, uint256 nonce, address submitter)`.
The repayment, the top-up or the claim emit their ordinary events as they do
today. `SafetyStepNonceCancelled(address indexed signer, uint256 nonce)` for a
cancel.

### 3.8 What the first build leaves out

- **Paying from the wallet with a second signature.** The card allows a wallet
  that has approved the exact-amount signature transfer to pay from the wallet.
  It is built second, as its own typed message, once the vault-paid form is
  live. The first build pays from the vault only.
- **The loan reserve as a source.** The standing instructions already draw the
  reserve. A signed step draws free balance only.

### 3.9 Registration

The facet is registered in every place a new facet goes, it joins the
refresh-together set of `RepayFacet`, `AddCollateralFacet`, `ClaimFacet` and
`VaultRepayFacet`, and its three entries each get a row in
`contracts/permissionless-steps.json` naming the relayer as the service behind
them. The storage-layout golden file is rewritten with the change.

## 4. Threat review

- **Replay.** Bound to the network and the Diamond by the domain, to the loan
  and the step by the message, and to one use by the nonce.
- **A submitter choosing the moment.** Any holder of the signed message can
  send it at any time before the deadline. The effect is the step the signer
  asked for, capped by `maxTotal`. The app sets a short deadline by default
  (ten minutes) and states it.
- **A submitter racing the relayer.** Harmless to the signer: the step runs
  once. The relayer simulates just before sending and stops when the nonce is
  used.
- **A stolen relayer key.** Spends its own fee balance and nothing else. It
  holds no role; the launch check asserts that.
- **A stolen wallet key.** Can sign a safety step, which it could already send
  directly. No new power, including on a protected vault: the vault-paid
  routes of #4211 apply the protected balance rule to the signer.
- **A moved position.** The holder check runs at submission, so a message
  signed by a former holder is refused. A claim also carries the token's
  transfer count, so one signed before the token moved is refused even after the
  same holder takes it back.
- **A co-signature used for another payout.** The message states the account, the
  payout, the asset and the recipient, and the entry compares each with what is
  waiting. A payout with more waiting than the signer approved is refused.
- **A signer removed since signing.** The signer is read at submission, so the
  message of a removed signer does nothing. A signature that is still valid and
  no longer wanted is voided with `cancelSafetyStepNonce`, also in a pause.
- **Someone holding back a cancel.** Whoever is asked to send a cancel may not
  send it. The signer can always send its own, and any other wallet may too.
- **A contract wallet that changes its answer.** The checker asks at
  submission. A wallet that stops approving the digest stops the step.

## 5. The intake route

Ruling: the agent Worker takes the message; the relayer never serves HTTP.

- **POST on the agent**, public, no key, rate-limited per address of origin
  and per signer. It validates the shape, recomputes the digest, checks the
  signature (a contract wallet's through a read call), checks the deadline
  and that the nonce is unused, and only then writes one row to a queue table
  in the shared database. It stores the message, the signature and the time.
  It stores no address of origin.
- **The relayer is its own unit beside the keeper, with its own key.** It
  polls the queue and treats every row as untrusted: it recomputes everything
  the agent checked, applies its limits, simulates, and sends. A row that
  fails is marked with the reason, which the app can read back.
- **The relayer's limits and spend ledger are private to it.** They live
  outside the shared database, so no other Worker can raise a limit or erase a
  spend. It carries the repayment, the top-up and the claim, and refuses the two
  payout messages by name. It writes a display copy (balance, today's spend, the limits) to the
  shared database for the status route.
- **GET on the agent** shows that display copy and the relayer's address.
- **The queue is not the only way in.** The entries are open, so the app
  offers "send it yourself" whenever sponsorship is unavailable, and any third
  party may run a relayer of its own.
- The queue table is an additive shared migration, listed in the shared
  migrations record, and the pass ships disarmed behind its own arming flag.

## 6. Alternatives considered

1. **One entry with a kind and an opaque payload.** Smaller selector surface,
   but the wallet then shows the user a byte string, not the loan and the
   amount. Refused: the user must see what is signed.
2. **One message type with unused fields per kind.** The wallet shows fields
   that mean nothing for the step. Refused for the same reason.
3. **Reuse the signed-offer domain and nonce map.** One domain is tidy, but a
   shared nonce space lets an offer cancel floor wipe safety messages, and a
   shared name tells the user less. Refused.
4. **A counter nonce.** Simple, but two steps signed together would have to be
   sent in order. Refused.
5. **Put the entries on the three ordinary facets.** No new facet, but all
   three sit near the size limit and each would carry its own copy of the
   signature code. Refused.
6. **The relayer serves HTTP itself.** Puts a public port on the machine that
   holds the keeper's keys. Refused.
7. **A keyed intake route.** A key in the app is public, so it guards nothing.
   Refused in favour of rate limits and full checks before the queue write.

## 7. Recommendation

Build `SafetyStepFacet` as above, repay and add collateral first and claim
second. Intake through the agent, the relayer as its own unit with private
limits. The auto-lend builder builds the facet, the keeper thread builds the
relayer, and the app thread builds sign-and-send against the reads in 3.6.
Statement text goes to the owner when the lending domain of the canonical
folder is entered.
