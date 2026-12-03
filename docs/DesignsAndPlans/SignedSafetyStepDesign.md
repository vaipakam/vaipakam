# Signed safety steps: the contract surface and the intake route (#4201)

Status: design for build. Owner decision 2026-12-02: the platform may pay the
network fee for safety steps only (repay, add collateral, claim into the
vault). The card #4201 states the product rule. This document fixes the two
things the builders asked for: the contract surface, and how a signed message
reaches the relayer.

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
  repayment draw from `msg.sender`'s wallet. #4211 adds the vault-paid form of
  both (free balance of the holder's own vault). The signed step stands on
  #4211 and is built after it.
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

## 3. The contract surface

### 3.1 Host

One new facet, `SafetyStepFacet`, and one library, `LibSafetyStep` (the
domain, the three type hashes, the digest, the nonce and deadline checks, the
signature check). The facet has no room problem of its own and keeps the
typed-signature code out of `RepayFacet`, `AddCollateralFacet` and
`ClaimFacet`, which sit near the size limit.

### 3.2 The domain

`EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)`
with name `Vaipakam SafetyStep`, version `1`, the network id and the Diamond's
address, computed fresh on each call as the signed-offer domain is. A separate
name is used so a wallet shows the user what kind of message this is, and so
no safety message can ever be read as an offer or the reverse.

### 3.3 The three messages

```
SafetyRepay(address signer,uint256 loanId,address asset,uint256 principalAmount,uint256 maxTotal,uint256 nonce,uint256 deadline)
SafetyAddCollateral(address signer,uint256 loanId,address asset,uint256 amount,uint256 nonce,uint256 deadline)
SafetyClaim(address signer,uint256 loanId,uint8 side,uint256 nonce,uint256 deadline)
```

- `SafetyRepay`: `principalAmount` zero means repay the loan in full;
  otherwise it is the principal of a part repayment. `maxTotal` is the most
  the step may take from the signer's vault in all (principal, interest and
  any late fee). The entry refuses when the ordinary route would take more.
- `SafetyAddCollateral`: `amount` is exact.
- `SafetyClaim`: `side` is 0 for the lender position and 1 for the borrower
  position. What the claim pays goes to the holder's vault, never to a wallet.
  It is the plain claim: no retry swap list.
- `asset` is the asset the signer expects to pay or pledge. The entry refuses
  when it is not the loan's own, so a signature shown as "repay 500 of asset
  X" cannot run against a loan in another asset.
- Amounts are full width. No field is a percentage or a price.

### 3.4 The entries

```
runSafetyRepay(SafetyRepay calldata m, bytes calldata signature)
runSafetyAddCollateral(SafetyAddCollateral calldata m, bytes calldata signature)
runSafetyClaim(SafetyClaim calldata m, bytes calldata signature)
```

Three entries, one per message. Each has no caller gate and takes the Diamond
reentrancy guard. Each does, in this order:

1. deadline: refuse when `block.timestamp > m.deadline`;
2. nonce: refuse when used or cancelled, then mark it used;
3. signature: the one checker signed offers use, over the typed digest, for
   `m.signer`;
4. holder: `m.signer` holds the position token the step needs (the borrower
   position for a repayment or a top-up, the named side for a claim);
5. the step: a self-call to the `address(this)`-gated vault-paid entry of
   #4211 (repay, add collateral) or to a gated claim entry, with `m.signer`
   as the acting party. Those gated entries carry no guard of their own
   because the caller holds it.

Pause, the per-asset pause, the sanctions rule and the refusals for a live
intent commit or refinance request are whatever the ordinary route applies,
and apply to the signer. The submitter is not screened: it moves nothing,
receives nothing and is named in no record but the event.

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
- `hashSafetyRepay`, `hashSafetyAddCollateral`, `hashSafetyClaim`: the digest
  the wallet signs, for the app's and the relayer's own check.
- `previewSafetyRepay(m)`, `previewSafetyAddCollateral(m)`,
  `previewSafetyClaim(m)`: whether the step would run now and, if not, the
  first refusal as the encoded error, without a signature. The relayer still
  simulates the real call before it sends.

### 3.7 Errors and the event

Each error says why and carries the values:

- `SafetyStepExpired(uint256 deadline, uint256 nowTime)`
- `SafetyStepNonceUsed(address signer, uint256 nonce)`
- `SafetyStepBadSignature(address signer)`
- `SafetyStepNotHolder(address signer, uint256 loanId, uint8 side)`
- `SafetyStepAssetMismatch(address expected, address signed)`
- `SafetyStepAboveCeiling(uint256 needed, uint256 maxTotal)`

Everything else is the ordinary route's own error, passed through.

One event states the one new fact, that a signed step ran and who sent it:
`SafetyStepRun(address indexed signer, uint256 indexed loanId, uint8 kind, uint256 nonce, address submitter)`.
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
the #4211 host, and its three entries each get a row in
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
  signed by a former holder is refused.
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
  spend. It writes a display copy (balance, today's spend, the limits) to the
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

Build `SafetyStepFacet` as above after #4211, repay and add collateral first
and claim second. Intake through the agent, the relayer as its own unit with
private limits. The auto-lend builder builds the facet with #4211, the keeper
thread builds the relayer, and the app thread builds sign-and-send against the
reads in 3.6. Statement text goes to the owner when the lending domain of the
canonical folder is entered.
