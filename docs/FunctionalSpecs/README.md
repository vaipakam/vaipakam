# Functional Specs — the platform's intended-behaviour specification

`docs/FunctionalSpecs/` is the **code-free specification of what the
Vaipakam platform is *intended* to do**. Together with the approved sections of
[CanonicalSpec](../CanonicalSpec/README.md), it states the platform's functional
behaviour. It is written so it can serve
as a **test oracle** — every behavioural statement should be concrete
enough to turn into a test case.

## The load-bearing rule: this spec is implementation-independent

These docs describe **intended** behaviour, sourced from the project's
**documents** — never transcribed from the contract code. This is
deliberate and non-negotiable:

> A spec used to *test* the code must be independent of the code. If the
> spec were derived from the code, a test written against it could only
> ever confirm "the code does what the code does" — it could not catch a
> bug, and a real bug would be transcribed into the spec as if it were
> correct, then *locked in* by the tests.

The code is the thing **under test**. It is never the **source** of this
spec. Where the code and this spec disagree, that is a finding — see the
divergence audit below.

## What this corpus is — and is not

| Doc family | Question it answers | Genre |
| --- | --- | --- |
| `docs/FunctionalSpecs/` (this folder) | "What is the platform **meant** to do?" | Specification — the test oracle |
| `docs/procedures/FunctionalSpecsCodeVsDocsAudit.md` | "Where does the **code** diverge from the spec?" | Divergence findings |
| `docs/ReleaseNotes/` | "What **changed**, in which PR, and why?" | Change history |
| `docs/DesignsAndPlans/` | "What did we **consider**, and why this choice?" | Design exploration |

Release notes are a changelog — never deleted or rewritten. Design docs
capture intent and rejected alternatives. The Functional Specs are the
distilled statement of intended behaviour.

## Rules for every doc in this folder

1. **Implementation-independent.** Source behaviour from the documents
   (the up-to-date FunctionalSpecs docs, `DesignsAndPlans`, and
   `ReleaseNotes`) — *never* by reading the contract code. (See the
   load-bearing rule above.)
2. **No code.** No Solidity, no TypeScript, no ABIs, no snippets. Plain
   English describing observable behaviour.
3. **Intended behaviour.** Describe what the platform is *meant* to do.
   No "previously X, now Y" — that is what the release notes are for.
4. **Testable.** Prefer enumerated, observable behavioural statements —
   "On accept, the loan initiates only if the health factor is at least
   the configured minimum; otherwise the call is rejected." Each
   statement should map cleanly to a test case.
5. **Audience-neutral.** A new engineer, an auditor, or a QA designer
   should each be able to use these docs without reading the code.

## Resolving conflicts *between documents*

When the source documents disagree about intended behaviour:

1. Approved canonical sections govern the behaviour they cover, as described
   in [CanonicalSpec](../CanonicalSpec/README.md). For uncovered behaviour, the
   up-to-date Functional Specs state current intent; design docs may be stale.
2. On a `FunctionalSpecs` vs `DesignsAndPlans` conflict, consult
   `docs/ReleaseNotes/` to see which is the more recent decision.
3. For behaviour not covered by an approved canonical section, Functional
   Specs hold the final say unless a later recorded owner decision supersedes them.
4. Genuinely ambiguous cases are resolved case-by-case, not by rule.

This precedence decides *which document states the intent*. It is a
separate question from whether the **code** matches that intent — see
the audit.

## The divergence audit

The spec is the intended behaviour; the code is the reality. Comparing
them is how the platform finds **buggy code** (build ≠ intent) and
**stale docs** (intent moved, doc didn't).

- Code behaviour is derived **on demand** for the audit — by reading the
  contracts at audit time. It is **not** kept as a second maintained
  corpus (that would just drift; the code is always there to read).
- The [divergence audit](../procedures/FunctionalSpecsCodeVsDocsAudit.md) records **only the conflicts** — one entry per
  divergence: the behaviour, what the code does, what the spec says, the
  `ReleaseNotes` recency check, a verdict (**code bug** / **stale doc** /
  **ambiguous**), and a proposed fix. Reviewed case-by-case.

The former [_CodeVsDocsAudit.md](_CodeVsDocsAudit.md) is a compatibility
index, so existing section links still lead to their preserved audit records.
Implementation guidance and historical test inventories are kept in
[implementation notes](../procedures/FunctionalSpecImplementationNotes.md),
separate from functional requirements. Moving evidence does not resolve a
finding or endorse an observed behavior.

**The contamination safeguard.** When the audit finds *"the code does X,
the spec is silent"*, X does **not** silently enter the spec. It is
logged as a finding; a human decides "X is intended" (then the spec
gains X *as confirmed intent*) or "X is a bug" (then it is fixed, and the
spec is untouched). **Code-observed behaviour only ever enters the spec
through an explicit human intent-decision** — never by transcription.
That gate is what keeps bugs out of the oracle.

## The doc set

**Existing (platform-wide):**

- `ProjectDetailsREADME.md` — platform behavior, funds flows, lifecycle
  rules, authority, and deployment safety.
- `TokenomicsTechSpec.md` — VPFI token economics, fees, discounts, rewards,
  custody, capacity deposits, and the multi-chain model.
- `WebsiteReadme.md` — website / product UX.
- `Alpha02ConnectedApp.md` — connected-app behaviour (`apps/app`,
  `app.vaipakam.com`), including guided flows, data freshness, Rate Desk,
  token safety, support, alerts, and operational controls. The filename
  still carries the app's former `alpha02` name.

- [Alpha05ConnectedApp.md](Alpha05ConnectedApp.md) — the new app's guided
  journeys, desk and signed orders, transaction evidence, rental actions,
  rewards, protection, and user settings. Its scope remains separate from
  the current app until parity and an explicit cutover.

- [Alpha06ConnectedApp.md](Alpha06ConnectedApp.md) — testnet markets,
  financing and portfolio journeys, with network-specific availability.
- [BasketLoans.md](BasketLoans.md) — multi-asset backing, loan servicing
  and activation requirements.
- [RateAuctions.md](RateAuctions.md) — funded bids, uniform-rate clearing
  and settlement.
- [AlertsAndAccountPreferences.md](AlertsAndAccountPreferences.md) —
  notification availability, protected settings, loan watches and goals.
- [KeeperOperations.md](KeeperOperations.md) — operational duties, independent
  activation, transaction outcomes, reward automation, and deployment adoption.
  The owner's October 27 direction places execution on a separate always-on
  Oracle Cloud VM and operational state in a dedicated Cloudflare database.
  It describes the intended move without claiming migration completion.

- [VaultOperations.md](VaultOperations.md) — depository ownership, all-asset
  adoption, protected payouts, delayed settings, recovery signers, account
  replacement, and the app's disclosures and limitations.

- [PublicDataAndDiagnostics.md](PublicDataAndDiagnostics.md) — public feeds,
  repayment records, rental rights, issuer-power evidence, failure explanations,
  and source and build provenance.

- [LendingBalances.md](LendingBalances.md) — shared Auto-lend capital, slot
  limits, allocation, market depth, and historical lending evidence.
- [BorrowingOperations.md](BorrowingOperations.md) — membership, shared reserves,
  instruction order, extension funding, borrower authority, and pause rules.
- [ActivityStatements.md](ActivityStatements.md) — wallet payments and receipts,
  attribution, valuation gaps, exports, and the wallet's own lending share.

The two cross-cutting **analysis matrices** (action × actor) now live under
`docs/DesignsAndPlans/` — they are code-derived analysis of how the live gates
and the keeper boundary behave per action, not code-independent intended-behavior
specs, so they belong with the design/analysis docs rather than the
test-oracle FunctionalSpecs:

- [`docs/DesignsAndPlans/SanctionsAndTermsGateMatrix.md`](../DesignsAndPlans/SanctionsAndTermsGateMatrix.md)
  — cross-cutting action matrix for the two live compliance gates on the retail
  deploy: address-level sanctions screening (Tier-1 block / Tier-2 wind-down /
  outage rules for exits, strict screening for opening) and the versioned Terms-of-Service gate, per action family, plus
  the UI banner / Terms-prompt rules.
- [`docs/DesignsAndPlans/KeeperAuthorityMatrix.md`](../DesignsAndPlans/KeeperAuthorityMatrix.md)
  — cross-cutting matrix of keeper delegation authority: the allowed delegated
  lifecycle surface vs. the no-custody boundary (a keeper, even with
  `KEEPER_ACTION_ALL`, can never claim, withdraw, transfer position NFTs, or
  redirect funds), plus the permissionless-trigger exception.

**Planned — per-domain functional specs** (authored by the baseline
epic; see below). One doc per functional domain:

- Offers — creation, acceptance, cancellation, range-order matching
- Loans — initiation, lifecycle, loan-detail reads
- Repayment — full / partial repay, NFT daily deductions, late fees,
  periodic interest settlement
- Defaults & Liquidation — time-based default, HF-based liquidation,
  internal-match liquidation, the flash-loan liquidation path
- Risk, Oracle & Liquidity — health factor / LTV, price feeds, liquidity
  classification, depth-tiered LTV
- Position NFTs — offer / loan position NFTs and their metadata
- VPFI Token, Discounts, Staking & Rewards — fee discounts, staking
  rewards, interaction rewards
- Cross-Chain — the CCIP messenger, mirror token, reward messenger and the
  remittance receivers (the fixed-rate buy adapter/receiver was removed in
  #687-A)
- Treasury & Founder Distribution
- Compliance — sanctions screening (KYC / country-pair gates are dormant
  on the retail deploy — see the project CLAUDE.md)
- Admin, Governance & Config — timelock, pause / guardian, kill-switches,
  protocol configuration

This list is a starting proposal; the baseline epic may re-slice it.

## Sections replaced by the canonical specification

[`docs/CanonicalSpec/`](../CanonicalSpec/README.md) states intended
behaviour one numbered statement at a time. Where one of its sections is
canonical, it wins over this folder for what that section covers; this
folder stays in force for everything else, until every domain is
canonical and these files move to `docs/OlderDocs/`.

**Every row is "in part".** The canonical folder wins for what the
statements named in the row state. Anything else under the same heading
stays in force here. A section is marked replaced whole only when its
domain's closing check has mapped everything in it (CanonicalSpecDesign
sections 15 and 23); none is yet.

The heading is where the cited paragraph sat when the list was made,
resolved from the name the canonical record gives. Headings move, so check
a row against the document before relying on its heading. A long cited
phrase is shown by its first seventy characters.

### PLT, the platform's rules

| Document | Heading | Paragraph or phrase cited | Statements | Replaced |
| --- | --- | --- | --- | --- |
| ProjectDetailsREADME.md | 16. Regulatory Compliance Considerations | 16. Regulatory Compliance Considerations | PLT-060 | in part |
| ProjectDetailsREADME.md | Funds Received, Held, and Paid | The platform does not support tokens that deliver less than they send | PLT-041 | in part |
| ProjectDetailsREADME.md | Measures for Phase 1 | Sanctions Wind-Down Carve-Out | PLT-061, PLT-063 | in part |
| ProjectDetailsREADME.md | Measures for Phase 1 | Sanctioned Proceeds and Position Freeze | PLT-062 | in part |
| ProjectDetailsREADME.md | Measures for Phase 1 | Secondary-Market Protection | PLT-064 | in part |
| ProjectDetailsREADME.md | Measures for Phase 1 | Sanctions Oracle Availability | PLT-065 | in part |
| ProjectDetailsREADME.md | Processes | A Distrusted Price Refuses The Close-Out; It Never Gives The Lender Ev | PLT-080 | in part |
| ProjectDetailsREADME.md | Protocol Responsibilities and Safety | Loan Deadlines Wait Out An L2 Sequencer Outage (#3410, owner decision  | PLT-090 | in part |
| ProjectDetailsREADME.md | Protocol Responsibilities and Safety | Reentrancy Guards: Applied to all functions involving external calls o | PLT-111 | in part |

### VLT, vaults, sections 1 to 3

| Document | Heading | Paragraph or phrase cited | Statements | Replaced |
| --- | --- | --- | --- | --- |
| ProjectDetailsREADME.md | Claiming Funds/Assets | Liquidation fallback | VLT-147 | in part |
| ProjectDetailsREADME.md | Funds Received, Held, and Paid | The platform does not support tokens that deliver less than they send | VLT-070 | in part |
| ProjectDetailsREADME.md | Lending and Collateral Assets | Backstop | VLT-212 | in part |
| ProjectDetailsREADME.md | Processes | Standing Instructions | VLT-140 | in part |
| ProjectDetailsREADME.md | Protocol Responsibilities and Safety | Tracked Vault Holdings (every asset kind) | VLT-110 | in part |
| ProjectDetailsREADME.md | Protocol Responsibilities and Safety | Depository Vault | VLT-111, VLT-112, VLT-115 | in part |
| ProjectDetailsREADME.md | Protocol Responsibilities and Safety | Tracked-Holding Display and Utility Rule | VLT-114 | in part |
| ProjectDetailsREADME.md | Protocol Responsibilities and Safety | Protected Account Mode | VLT-115, VLT-183 | in part |
| ProjectDetailsREADME.md | Protocol Responsibilities and Safety | Tracked Vault Holdings | VLT-162 | in part |
| ProjectDetailsREADME.md | Protocol Responsibilities and Safety | Adopting and Disowning Untracked Assets | VLT-170 | in part |
| ProjectDetailsREADME.md | Protocol Responsibilities and Safety | An adoption can never exceed the untracked part | VLT-171 | in part |
| ProjectDetailsREADME.md | Protocol Responsibilities and Safety | Sanctions-Aware Adoption | VLT-172, VLT-173 | in part |
| ProjectDetailsREADME.md | Protocol Responsibilities and Safety | Adopting and Disowning | VLT-176 | in part |
| ProjectDetailsREADME.md | Protocol Responsibilities and Safety | any registered, non-revoked version | VLT-231 | in part |
| ProjectDetailsREADME.md | Standing lending intents (v1) | Treasury | VLT-242 | in part |
| ProjectDetailsREADME.md | Treasury Fees | Moving the treasury is a vault code change | VLT-224 | in part |
| VaultOperations.md | Adopting or disowning an untracked asset | Adopting or disowning an untracked asset | VLT-170 | in part |
| VaultOperations.md | Adopting or disowning an untracked asset | Adopting or disowning | VLT-175 | in part |
| VaultOperations.md | Deposits, ownership, and free funds | Deposits, ownership, and free funds | VLT-006, VLT-100 | in part |
| VaultOperations.md | Deposits, ownership, and free funds | Deposits | VLT-014, VLT-101, VLT-161 | in part |
| VaultOperations.md | Independent boundaries on value leaving a vault | Independent boundaries on value leaving a vault | VLT-039, VLT-068 | in part |
| VaultOperations.md | Independent boundaries on value leaving a vault | An open allowance blocks other vault movements | VLT-062 | in part |
| VaultOperations.md | Independent boundaries on value leaving a vault | Independent boundaries | VLT-066 | in part |
| VaultOperations.md | Optional account protection | Optional account protection | VLT-050, VLT-053, VLT-092 | in part |
| VaultOperations.md | Pause escape and implementation pinning | Pause escape and implementation pinning | VLT-050, VLT-091 | in part |
| VaultOperations.md | Pause escape and implementation pinning | no part of the Diamond can change | VLT-220 | in part |
| VaultOperations.md | Pause escape and implementation pinning | A revoked version is never restored | VLT-226 | in part |
| VaultOperations.md | Vault-owned authority and signed changes | Vault-owned authority and signed changes | VLT-032, VLT-101, VLT-180, VLT-201 | in part |
| VaultOperations.md | Vault-owned authority and signed changes | can be voided | VLT-183 | in part |
| VaultOperations.md | Vault-owned authority and signed changes | Its address is derived from its original owner, so a forged owner reco | VLT-210 | in part |
| VaultOperations.md | Pause escape and implementation pinning | no vault is ever left on old code because nobody upgraded it | VLT-221 | in part |
| VaultOperations.md | Pause escape and implementation pinning | a pending pin change can be cancelled, and none is accepted while the  | VLT-233 | in part |

### PRC, prices, sections 1 to 7

| Document | Heading | Paragraph or phrase cited | Statements | Replaced |
| --- | --- | --- | --- | --- |
| ProjectDetailsREADME.md | Asset Viability, Oracles, and Liquidity Determination | except where the other leg has no usable price at all: there the missi | PRC-011 | in part |
| ProjectDetailsREADME.md | Asset Viability, Oracles, and Liquidity Determination | A price of zero must be refused rather than used | PRC-103 | in part |
| ProjectDetailsREADME.md | Asset Viability, Oracles, and Liquidity Determination | Peg-Aware Stable Staleness | PRC-104 | in part |
| ProjectDetailsREADME.md | Asset Viability, Oracles, and Liquidity Determination | Secondary Oracle Quorum | PRC-121 | in part |
| ProjectDetailsREADME.md | Asset Viability, Oracles, and Liquidity Determination | Secondary Oracle Identity Comes With the Feed Registration | PRC-140 | in part |
| ProjectDetailsREADME.md | Asset Viability, Oracles, and Liquidity Determination | Liquidity Determination Process | PRC-501 | in part |
| ProjectDetailsREADME.md | Asset Viability, Oracles, and Liquidity Determination | Illiquid Assets | PRC-503, PRC-530 | in part |
| ProjectDetailsREADME.md | Asset Viability, Oracles, and Liquidity Determination | Slippage and Depth-Tiered LTV Risk Model | PRC-510 | in part |
| ProjectDetailsREADME.md | Asset Viability, Oracles, and Liquidity Determination | On-Chain Precedence | PRC-531 | in part |
| ProjectDetailsREADME.md | Asset Viability, Oracles, and Liquidity Determination | On-Chain Verification | PRC-532 | in part |
| ProjectDetailsREADME.md | Asset Viability, Oracles, and Liquidity Determination | Explicit Storage | PRC-533 | in part |
| ProjectDetailsREADME.md | Current Functional Consolidation Through 2026-11-15 | Progressive Risk Access | PRC-512 | in part |
| ProjectDetailsREADME.md | Frontend Warnings (Reiteration) | a forced sale's slippage floor is tighter where the sale is safe to ti | PRC-650 | in part |
| ProjectDetailsREADME.md | Lending and Collateral Assets | A price read never depends on the caller's gas | PRC-040 | in part |
| ProjectDetailsREADME.md | Lending and Collateral Assets | carries on without one that fails | PRC-135 | in part |
| ProjectDetailsREADME.md | Processes | Oracle-Unavailable Fallback Branch | PRC-010 | in part |
| ProjectDetailsREADME.md | Processes | Discount Fixed at Loan Start | PRC-525, PRC-620 | in part |
| ProjectDetailsREADME.md | Processes | Per-Tier Liquidation Thresholds | PRC-610, PRC-614 | in part |
| ProjectDetailsREADME.md | Processes | Collateral Concentration | PRC-630 | in part |
| ProjectDetailsREADME.md | Triggers | LTV Breach | PRC-601 | in part |

This table changes only with the canonical folder, by the thread that
keeps it.

## How the corpus stays current — the maintenance rule

**Pull requests do not edit this folder.** Intended behaviour changes
first in a design the owner approves. Where a canonical section covers the
behaviour, the design brings its statement changes and the thread that
keeps the canonical folder writes them. Where none does, a line found out
of date here goes on the owner's list of specification lines, which the
design thread keeps (CanonicalSpecDesign §15).

A behaviour-changing pull request names the canonical statements it
implements in its description, or says "No behaviour change", or "No
canonical section covers this change". A non-blocking check
(`.github/workflows/release-notes-drift.yml`) reads the merged pull
request's description and warns in the Actions tab when none of the three
is there. The release-note fragment stays the "what changed" lens.

## Baseline

Except for the keeper and vault operations specs, the proposed per-domain specs above
do not exist yet. Authoring them **from the
documents** — the up-to-date FunctionalSpecs docs, `DesignsAndPlans`, and
`ReleaseNotes` (per the conflict-precedence above), **not** from the
contract code — is a tracked epic, **Issue #76**, done domain by domain
(one focused PR per domain). Each domain's internal divergence-audit section
is produced alongside its spec, by comparing the new spec against the
code at that time. Until a domain's spec exists, its intended behaviour
is described — less tidily — across the release notes and the
`DesignsAndPlans/` docs.

<a id="release-note-consolidation-august-13-through-november-4-2026"></a>

<a id="release-note-consolidation-august-13-through-november-11-2026"></a>

## Release-note consolidation: August 13 through November 15, 2026

The following source map accounts for every dated file present in the inclusive
range. It identifies where functional decisions belong, rather than copying
change history into the requirements. The dated release notes remain unchanged.
A historical correction is read with its later superseding decision; later
owner decisions already recorded in the specs are retained.

The October 22–27 continuation reconciles all six dated reference files. It
retains newer intent already recorded in the specs, including October 28 keeper
backstops and reward-part safety requirements. Tooling-only entries, build
commands, code layout, and test transcripts are not functional requirements.
Superseded reward-compatibility descriptions are preserved in the
[implementation reference](../procedures/FunctionalSpecImplementationNotes.md#reward-compatibility-material-retired-in-the-october-2227-consolidation).
The notification-fee denomination and routing divergence remains an open
[audit finding](../procedures/FunctionalSpecsCodeVsDocsAudit.md); this
consolidation does not decide it by rewriting the intended fee model.

The October 27–28 continuation includes the unchanged October 27 reference
and the October 28 release. It reconciles retained seller-interest claims,
grouped loan actions, contract-led exit and schedule admission, one-network
analytics with two named sources, actual-body-language indexing, independent
backup verification, and permissionless keeper backstops. Later October 28
decisions supersede that day's earlier caveats: schedule admission runs again
at loan opening, and an independently armed keeper step can retry owed tier
pushes from the protocol budget. Deployment caveats remain explicit.

The October 28–November 4 continuation preserves the overlapping October 28
source and adds all six later dated files present in the range; there is no
October 30 dated file. It reconciles single-use netted refinance, protected
accounts and depository assets, automatic-extension reserves, one-day delivery
ingress, independent acknowledgement activation, keeper upkeep, actual rental
days, offline-key backups, and the recorded fresh testnet deployments.
Later same-day decisions control: BNB was redeployed, the app adopted the
proxy, recorded repatriations follow their issuer, and protocol upkeep gets
independent send shares. Existing later intent, including keeper use of the
protocol's close-out progress flag, remains in force. Tooling-only layout,
build, test-driver, and interface-relocation details are not product rules.

The November 4–11 continuation preserves the overlapping November 4 source
and includes all seven later daily files. It reconciles per-second interest,
armed illiquid consent, standalone position ownership and retirement, own-vault
credits, delayed vault and price controls, offer timing and price guards,
bounded reward claims, caps on every reward chain, closed-day returns, treasury
floors, isolated keeper and Telegram state, sequencer recovery, and alpha05.
Later same-day decisions supersede earlier slices: signed fills and paid tier
delivery are available in alpha05, guarded offers receive checkpoint coverage,
and mirrors carry the fee-linked cap. Deployment and activation caveats remain
explicit. Later intent already present, including tier-LTV defaults and ceilings,
is retained. Build commands, code layout, and test scripts are not copied into
functional requirements.

The November 11–15 continuation uses the November 11 overlap and the
November 12 and 15 files present on main; there are no dated November 13 or
14 files. It reconciles vault-owned protection, permanent replacement,
request-bound signatures, treasury ownership by vault code, fixed gas budgets,
signed-offer protections and sets, cross-term pro-rata matches, fresh-offer
priority, Auto-lend windows, and alpha05's new read and transaction flows.
Earlier same-day gaps are superseded where later entries complete them:
alpha05 edits offers in place, the keeper considers cross-term pairs, and
all positive-flow modules are staged. Rehearsal scripts and code layout are
not copied into the requirements. Later recorded Auto-lend intent already
present on main remains in force.

In this table, Platform means [ProjectDetailsREADME.md](ProjectDetailsREADME.md),
App means [Alpha02ConnectedApp.md](Alpha02ConnectedApp.md), Website means
[WebsiteReadme.md](WebsiteReadme.md), Tokenomics means
[TokenomicsTechSpec.md](TokenomicsTechSpec.md), and Keeper means
[KeeperOperations.md](KeeperOperations.md). Vault means
[VaultOperations.md](VaultOperations.md); alpha05 means
[Alpha05ConnectedApp.md](Alpha05ConnectedApp.md). Internal notes identify supporting
verification or tooling history, not additional product requirements.

| Release source | Functional home | Decisions reconciled |
| --- | --- | --- |
| [2026-08-13](../ReleaseNotes/ReleaseNotes-2026-08-13.md) | App; tokenomics | Navigation, disclosure-bound consent, tariff ceilings, compensation recovery |
| [2026-08-14](../ReleaseNotes/ReleaseNotes-2026-08-14.md) | Platform; app | Service trust boundaries and advisory transaction simulation |
| [2026-08-15](../ReleaseNotes/ReleaseNotes-2026-08-15.md) | App; platform; tokenomics | Identity-scoped reads, live expiry, authenticated cross-chain peers, surplus-read authority |
| [2026-08-16](../ReleaseNotes/ReleaseNotes-2026-08-16.md) | Platform; website; tokenomics | Offer deadlines, live worked examples, retirement of an unbuilt cross-chain check |
| [2026-08-17](../ReleaseNotes/ReleaseNotes-2026-08-17.md) | Platform | Loan status observability and unchanged atomicity across component splits |
| [2026-08-18](../ReleaseNotes/ReleaseNotes-2026-08-18.md) | Platform; app; website | Sale settlement, seller bounds, configuration provenance and existing-loan fee snapshots |
| [2026-08-19](../ReleaseNotes/ReleaseNotes-2026-08-19.md) | Platform; app; website | Sale and transfer bookkeeping, reward migration, event identity and source metadata |
| [2026-08-20](../ReleaseNotes/ReleaseNotes-2026-08-20.md) | Tokenomics; platform; app; website | Claim and expiry parity, coordinated mirror claims, allocation headroom, wallet privacy |
| [2026-08-21](../ReleaseNotes/ReleaseNotes-2026-08-21.md) | App; website; tokenomics | Lender choices and loading states; historical rebate handling, later removed by #1980 |
| [2026-08-22](../ReleaseNotes/ReleaseNotes-2026-08-22.md) | Platform; app; tokenomics | Stale sale refusal, acceptance preflight, historical rebates and activation conditions |
| [2026-08-23](../ReleaseNotes/ReleaseNotes-2026-08-23.md) | Platform; app; website; keeper | Bounded offset holds, buyer-authored sale terms, published live rates and keeper workload |
| [2026-08-24](../ReleaseNotes/ReleaseNotes-2026-08-24.md) | Platform | Inherited treasury-fee admission and screening the current borrower |
| [2026-08-25](../ReleaseNotes/ReleaseNotes-2026-08-25.md) | Platform; tokenomics; website | Reviewed sale bounds, exact size and remaining term, transparent backing and unpriced launch |
| [2026-08-26](../ReleaseNotes/ReleaseNotes-2026-08-26.md) | Tokenomics; platform | Lender entitlement across settlement routes, activation evidence and binding operator choices |
| [2026-08-27](../ReleaseNotes/ReleaseNotes-2026-08-27.md) | Tokenomics; app; keeper | Claimable-time expiry, day-application reads, matcher share and connected-app identity |
| [2026-08-28](../ReleaseNotes/ReleaseNotes-2026-08-28.md) | App; keeper; platform | Versioned Terms gate, bounded scans and acknowledgement discovery |
| [2026-08-29](../ReleaseNotes/ReleaseNotes-2026-08-29.md) | App; website | Local data rights, preference-only updates, cross-tab Terms and signed server erasure |
| [2026-08-30](../ReleaseNotes/ReleaseNotes-2026-08-30.md) | App; website | Accurate collection disclosure, immutable Terms text and smart-wallet signed controls |
| [2026-08-31](../ReleaseNotes/ReleaseNotes-2026-08-31.md) | App; website; tokenomics; platform | Support redaction, session erasure, effective-tier meaning and preserved deployment settings |
| [2026-09-01](../ReleaseNotes/ReleaseNotes-2026-09-01.md) | App; website; tokenomics | Report preview, late-answer identity, perk absorption and broadcast safety |
| [2026-09-07](../ReleaseNotes/ReleaseNotes-2026-09-07.md) | App; website | Canonical app links and same-origin legacy recovery boundary |
| [2026-09-09](../ReleaseNotes/ReleaseNotes-2026-09-09.md) | Tokenomics; platform | Recorded reward roles and evidence-qualified custody observations |
| [2026-09-10](../ReleaseNotes/ReleaseNotes-2026-09-10.md) | App; website; platform | Public analytics and console, legacy-route recovery and lender close-out |
| [2026-09-11](../ReleaseNotes/ReleaseNotes-2026-09-11.md) | Platform; internal notes | Deployment verification refinements; no new user action |
| [2026-09-12](../ReleaseNotes/ReleaseNotes-2026-09-12.md) | App | Forced-close decision states and the block supporting them |
| [2026-09-13](../ReleaseNotes/ReleaseNotes-2026-09-13.md) | Tokenomics; app | Measured delivered-funding ledger and honest multilingual close-out disclosures |
| [2026-09-14](../ReleaseNotes/ReleaseNotes-2026-09-14.md) | Tokenomics; app; platform | Dedicated reward custody, protected ingress and reconciliation of loan status |
| [2026-09-15](../ReleaseNotes/ReleaseNotes-2026-09-15.md) | Tokenomics; app; platform | Legacy reconciliation epoch and chain-proven settlement points |
| [2026-09-17](../ReleaseNotes/ReleaseNotes-2026-09-17.md) | App; platform; keeper | Reminder integrity, deadline order, measured request limits and disclosed held records |
| [2026-09-20](../ReleaseNotes/ReleaseNotes-2026-09-20.md) | App; website; platform | Working push delivery and explicit maintenance unavailability |
| [2026-09-21](../ReleaseNotes/ReleaseNotes-2026-09-21.md) | Tokenomics; app; platform | Epoch custody and all-or-nothing shared-data migration |
| [2026-09-22](../ReleaseNotes/ReleaseNotes-2026-09-22.md) | Platform; internal notes | Read-only recovery evidence for a database move; assembly-only changes add no product rule |
| [2026-09-23](../ReleaseNotes/ReleaseNotes-2026-09-23.md) | Internal notes | Release-note validation only; no functional product change |
| [2026-09-24](../ReleaseNotes/ReleaseNotes-2026-09-24.md) | Internal notes | Release-note heading validation only; no functional product change |
| [2026-09-25](../ReleaseNotes/ReleaseNotes-2026-09-25.md) | Tokenomics; platform; app | Epoch draws, accurate failure reasons and debt-sized collateral repayment |
| [2026-09-26](../ReleaseNotes/ReleaseNotes-2026-09-26.md) | Internal notes | Assembly and deployment/test tooling only; no new user-facing behavior |
| [2026-09-28](../ReleaseNotes/ReleaseNotes-2026-09-28.md) | Platform; tokenomics; app | Transferred VPFI reservations and direct acceptance of authorized refinance requests |
| [2026-09-29](../ReleaseNotes/ReleaseNotes-2026-09-29.md) | Platform; tokenomics | Retired fixed-rate purchase surface remains absent |
| [2026-10-02](../ReleaseNotes/ReleaseNotes-2026-10-02.md) | Platform; tokenomics | Transferred-position tier accounting and reserved-balance consolidation |
| [2026-10-03](../ReleaseNotes/ReleaseNotes-2026-10-03.md) | Tokenomics; app | Staged wide-day claims, plain-language market flows and excess-collateral withdrawal |
| [2026-10-04](../ReleaseNotes/ReleaseNotes-2026-10-04.md) | Platform; app | Consented illiquid refinance, collateral bounds, signed-book coverage and exact input amounts |
| [2026-10-05](../ReleaseNotes/ReleaseNotes-2026-10-05.md) | App; platform | Committed collateral ranges, meaningful activity amounts and correctly scaled pair LTV |
| [2026-10-06](../ReleaseNotes/ReleaseNotes-2026-10-06.md) | Platform; app | Recorded default debt, standing-refinance holds and authoritative request discovery |
| [2026-10-07](../ReleaseNotes/ReleaseNotes-2026-10-07.md) | Platform; app | Recorded internal-match debt discharge and labelled sanctions test lists |
| [2026-10-13](../ReleaseNotes/ReleaseNotes-2026-10-13.md) | Tokenomics; platform; app | Capacity deposits, custody eras, claim domains, epoch release, rooted funding and report readiness |
| [2026-10-14](../ReleaseNotes/ReleaseNotes-2026-10-14.md) | Platform; app; keeper | Grace-ended state, lender and keeper close-out, safe route discovery and ordered sends |
| [2026-10-15](../ReleaseNotes/ReleaseNotes-2026-10-15.md) | Platform; app; keeper | Settled indexed positions, single runner, internal-match sends and expected no-health-factor cases |
| [2026-10-16](../ReleaseNotes/ReleaseNotes-2026-10-16.md) | Tokenomics; platform; app | Sanctions reward holds, claim notice and countdown, signed Full opt-in, custody and public backing |
| [2026-10-17](../ReleaseNotes/ReleaseNotes-2026-10-17.md) | Platform; internal notes | Fresh testnet deployment status; deployment alone activates no reward program |
| [2026-10-18](../ReleaseNotes/ReleaseNotes-2026-10-18.md) | Keeper; tokenomics; platform | Dedicated keeper state and runtime, delivery proofs, capacity fee bounds and sanctions automation |
| [2026-10-19](../ReleaseNotes/ReleaseNotes-2026-10-19.md) | Keeper; tokenomics; platform | Testnet capacity and perk activation, deadlines, published escrow and delisting readiness |
| [2026-10-20](../ReleaseNotes/ReleaseNotes-2026-10-20.md) | Keeper; platform; tokenomics | Upgrade safety, finalized sanctions evidence, labelled clearance rehearsal and observation alerts |
| [2026-10-21](../ReleaseNotes/ReleaseNotes-2026-10-21.md) | Keeper; platform; tokenomics | Measured forced sales, remittance route records, reward-day automation and retired shared state |
| [2026-10-22](../ReleaseNotes/ReleaseNotes-2026-10-22.md) | Platform; app; tokenomics; keeper | Measured arrivals, lender-first settlement, zero-valued claims, report inclusion, fee ceilings and sanctions digests |
| [2026-10-23](../ReleaseNotes/ReleaseNotes-2026-10-23.md) | App; platform; website; tokenomics; keeper | Agreed Rate Desk terms, bounded listing consent, tab-safe erasure, wallet-free verification, rooted deliveries, Push readiness and launch safeguards |
| [2026-10-24](../ReleaseNotes/ReleaseNotes-2026-10-24.md) | Platform; app; tokenomics; keeper | Verified release installation, payer consent and screening, vault-version safety and the corrected BNB perk activation record |
| [2026-10-25](../ReleaseNotes/ReleaseNotes-2026-10-25.md) | Platform; app; website; tokenomics; keeper | Pause-credit deadlines, sell-to-need closes, periodic settlement, bounded matching and reminders, optional asset ceilings, report clocks and one funded day per send |
| [2026-10-26](../ReleaseNotes/ReleaseNotes-2026-10-26.md) | Platform; app; website; tokenomics; keeper | Per-leg floors, extension windows, interest credits, collateral evidence, signed alert changes, safe proxy limits, restore ownership and retirement of migration-only states |
| [2026-10-27](../ReleaseNotes/ReleaseNotes-2026-10-27.md) | Platform; app; website; tokenomics; keeper | Reviewed acceptance terms, matching parity, rental shape, asset-specific metadata, neutral collateral sales, bridged-feed evidence, partial-day funding and retired-mirror returns |
| [2026-10-28](../ReleaseNotes/ReleaseNotes-2026-10-28.md) | Platform; app; website; tokenomics; keeper | Retained seller-interest claims, grouped actions, live schedule admission, exit verdicts, single-network analytics, locale indexing, independent backups, reward-part recovery, and bounded keeper upkeep |
| [2026-10-29](../ReleaseNotes/ReleaseNotes-2026-10-29.md) | Platform; app; vault; keeper | Seller claims and individual collection, extension reserve ownership and funding checks |
| [2026-10-31](../ReleaseNotes/ReleaseNotes-2026-10-31.md) | Platform; app; website | Request-specific single-use refinance permits and disclosed historical approval route |
| [2026-11-01](../ReleaseNotes/ReleaseNotes-2026-11-01.md) | Platform; app; website; tokenomics | Atomic netted refinance, actual lending counters, short-delivery match refusal, retirement of external treasury yield |
| [2026-11-02](../ReleaseNotes/ReleaseNotes-2026-11-02.md) | Vault; app; website; keeper | Depository assets, protected payouts and replacement, permissionless service coverage |
| [2026-11-03](../ReleaseNotes/ReleaseNotes-2026-11-03.md) | Tokenomics; keeper; vault; app | One funded day on arrival, proof-pass retirement, all-asset adoption and disowning; unchanged backstop withdrawal intent |
| [2026-11-04](../ReleaseNotes/ReleaseNotes-2026-11-04.md) | Platform; app; website; tokenomics; keeper; vault | Fresh testnets, proxy reads, extension UX, offline-key backups, mesh observations, protected and reward upkeep, issuer-bound returns and agreed rental days |
| [2026-11-05](../ReleaseNotes/ReleaseNotes-2026-11-05.md) | Platform; vault; keeper; alpha05 | Per-second interest, rental fees, snapshotted escape, direct extension, LOCK races, alpha05 foundation and reward activation evidence |
| [2026-11-06](../ReleaseNotes/ReleaseNotes-2026-11-06.md) | Platform; tokenomics; keeper; alpha05 | Whole reward days, armed pair consent, direct risk settings, protected unlink, launch funding, acknowledgement retries, guided deal review |
| [2026-11-07](../ReleaseNotes/ReleaseNotes-2026-11-07.md) | Vault; platform; keeper; website; alpha05 | Central vault versions, public governance queue, sanctions limits, served-build controls, offer bounds, fair matching, private routing |
| [2026-11-08](../ReleaseNotes/ReleaseNotes-2026-11-08.md) | Platform; vault; keeper; website; alpha05 | Standalone position NFTs, retirement and holder locks, moved routes, fixed refinance reviews, durable depth, adaptive sale floor, indigo palette, claims and vault UX |
| [2026-11-09](../ReleaseNotes/ReleaseNotes-2026-11-09.md) | Platform; vault; keeper; website; alpha05 | Classified outflows, own-vault credits, independent price guard, backup automation, snapshotted discount liquidation, alerts and user controls, wallet-gated books |
| [2026-11-10](../ReleaseNotes/ReleaseNotes-2026-11-10.md) | Platform; vault; tokenomics; keeper; alpha05 | Bounded claim work and windows, guarded offers, Base cap, deadlines and seasoning, NFT cooldowns, fixed vault endpoints, seven-day pricing, treasury room and keeper pause |
| [2026-11-11](../ReleaseNotes/ReleaseNotes-2026-11-11.md) | Platform; vault; tokenomics; keeper; website; alpha05 | Budget-paid tier drops, private lease and Telegram state, signed-order previews and desk, largest matches, mirror caps and returns, private fallback, outage clocks, reorg coverage, treasury floors and entry-capped discounts |
| [2026-11-12](../ReleaseNotes/ReleaseNotes-2026-11-12.md) | Vault; platform; tokenomics; alpha05 | Seven-day code governance, stop-only source muting, tier defaults and ceilings, reward venues, waiting reasons and paid history |
| [2026-11-15](../ReleaseNotes/ReleaseNotes-2026-11-15.md) | Vault; platform; tokenomics; keeper; app; website; alpha05 | Vault-held protection and replacement, sole treasury source, bounded price reads, signed protections and sets, cross-term matches, fresh priority, Auto-lend bounds, public transparency, claims, activity, recovery and risk disclosure |

A source release is not a live-deployment guarantee. The October 27–28 caveat
that the contract wave had not reached testnets was superseded by the November
4 record of fresh Base Sepolia, Arbitrum Sepolia, and BNB testnet deployments.
Those dated facts do not establish that later changes were deployed or that
independent keeper duties are armed. The keeper database and VM destination
remains intended deployment architecture, not a migration-completion claim.
Feature defaults, dated activations, and current observations stay distinct.

## Release-note consolidation: November 15 through November 22, 2026

This continuation preserves the earlier August–November consolidation and later
recorded owner decisions. A release describes intent and delivery boundaries;
it does not establish current deployment, keeper activation, or complete data.
The release notes remain unchanged. Approved canonical sections retain their
precedence; this consolidation does not change them or runtime behaviour.

| Reference | Functional homes |
| --- | --- |
| [November 15](../ReleaseNotes/ReleaseNotes-2026-11-15.md) | Existing platform, vault, app, keeper, and reward baseline retained |
| [November 16](../ReleaseNotes/ReleaseNotes-2026-11-16.md) | Alpha05 Auto-lend setup and management; NFT image hosting |
| [November 17](../ReleaseNotes/ReleaseNotes-2026-11-17.md) | Alpha05 asset-separated summaries and approval read freshness |
| [November 18](../ReleaseNotes/ReleaseNotes-2026-11-18.md) | Frozen Terms and publication versus network activation |
| [November 19](../ReleaseNotes/ReleaseNotes-2026-11-19.md) | Platform matching, claims, fees, risk and Terms; vault and position authority; keeper capability limits; public evidence |
| [November 20](../ReleaseNotes/ReleaseNotes-2026-11-20.md) | Vault recovery claim; Alpha05 embedded use, approvals, disclosures, and vault-only rewards |
| [November 21](../ReleaseNotes/ReleaseNotes-2026-11-21.md) | Alpha05 multisig alert authorization and safe token labels |
| [November 22](../ReleaseNotes/ReleaseNotes-2026-11-22.md) | Closing mode and backstop limits; reward caps and transport; public feeds, failure records, provenance, and operational assurance |

The intended outcomes belong in these domain specs. Command examples, ABI
fragments, implementation recipes, test inventories, and dated change history
remain outside this folder.

## Release-note consolidation: November 22 through December 3, 2026

This continuation retains the earlier consolidations and later approved intent.
The eight dated files below exist on main; there are no dated release files for
November 24–27. Every file under ReleaseNotes remains unchanged. Canonical
coverage is determined by its [current status](../CanonicalSpec/README.md),
including the vault sections approved at that time; the partial replacement
rows above are cross-references, not a replacement for that status.

| Reference | Functional homes |
| --- | --- |
| [November 22](../ReleaseNotes/ReleaseNotes-2026-11-22.md) | Earlier consolidated baseline retained; later decisions qualify its capability limits |
| [November 23](../ReleaseNotes/ReleaseNotes-2026-11-23.md) | Public Data and Diagnostics: complete row provenance, service references, rehearsal evidence; app failure displays; plain website funds wording |
| [November 28](../ReleaseNotes/ReleaseNotes-2026-11-28.md) | Public Data and Diagnostics: reusable pre-deploy evidence and fresh mainnet regression |
| [November 29](../ReleaseNotes/ReleaseNotes-2026-11-29.md) | Vault and both apps: optional protection offers and protocol liquidity labels; Alpha05: instant fill bound |
| [November 30](../ReleaseNotes/ReleaseNotes-2026-11-30.md) | Activity Statements; explicit old-deployment abandonment in rehearsal and launch assurance |
| [December 1](../ReleaseNotes/ReleaseNotes-2026-12-01.md) | Lending Balances; Borrowing Operations; rate reference and observed curves; fallback dated finish; keeper duties and decisions; pause, Terms, governance and launch posture |
| [December 2](../ReleaseNotes/ReleaseNotes-2026-12-02.md) | Vault-owned balances and free releases; offer-holder rights; current internal-match settlement; lending evidence; passkeys, private links and signatures; retired backstop posture |
| [December 3](../ReleaseNotes/ReleaseNotes-2026-12-03.md) | Both apps and vault: deposits and all safety settings remain Terms-free |

A functional rule has one domain home; overview and app docs point to it.
Runtime snippets, interface changes, test recipes, structural refactors, and
dated implementation history remain in their source documents. A built
contract, app screen, configured test source, deployment declaration, and armed
keeper are separate facts. Unknown evidence never establishes activation.

The later approved borrowing-design decision that floating loans are not
adopted remains in force; cap and floor preparation is not an offered floating
loan. The December 14 fresh deployment removes the retired treasury
origination and fallback buyout routes.

## Release-note consolidation: December 3 through December 10, 2026

December 3 is the preceding consolidation's baseline. The dated notes on
main at this cutoff are December 3, 6, 7, 8 and 9; no dated files for December
4, 5 or 10 were present. Unreleased fragments remain in their own folder.
The [canonical status](../CanonicalSpec/README.md) now includes all eight vault
sections. Canonical rules and approved parameters govern their covered domains.

| Reference | Functional homes |
| --- | --- |
| [December 3](../ReleaseNotes/ReleaseNotes-2026-12-03.md) | Existing Terms-free safety and adding assets baseline |
| [December 6](../ReleaseNotes/ReleaseNotes-2026-12-06.md) | Lender cash access, named handover, protection checkup, keeper authority and price evidence, access links, route verdicts and rehearse coverage |
| [December 7](../ReleaseNotes/ReleaseNotes-2026-12-07.md) | Flash lending and network limits, launch governance, keeper services, review estimates, wording and Terms restart |
| [December 8](../ReleaseNotes/ReleaseNotes-2026-12-08.md) | Owner notifications, version choices, observed rate reference, grace-window partials, public position lookup and website project information |
| [December 9](../ReleaseNotes/ReleaseNotes-2026-12-09.md) | Withdrawal limits and protection, cash-out reads and collateral swap, sanctions and keeper stop, capital waiting evidence, launch checks and optional analytics |

The fresh prelive Terms start again at version one, served first and then
published and verified on the chain. Earlier test editions are no longer
served; the rule that published versions stay immutable remains. No contract
refactoring, source examples, test recipes or deployment commands are imported
as functional rules. Feature reads, app surfaces and operator activation remain
separate facts.

## December 10–15, 2026 release-note consolidation

| Reference | Functional homes |
| --- | --- |
| [December 10](../ReleaseNotes/ReleaseNotes-2026-12-10.md) | Lender receipts and parked legs, vault-funded repayment, protection and cross-check readings, trusted position identity |
| [December 13](../ReleaseNotes/ReleaseNotes-2026-12-13.md) | Sale and manual servicing reviews, index fallback, protection settings, support and incidents |
| [December 14](../ReleaseNotes/ReleaseNotes-2026-12-14.md) | Measured vault balances, loan clocks, extension and re-lending, backstop removal, fees, confidence and exposure, watcher, Lend now and cost review |
| [December 15](../ReleaseNotes/ReleaseNotes-2026-12-15.md) | Configured grace, entry wizard, dashboard, waiting money, reported keeper posture and artwork |

December 11 and 12 have no dated files on main at this cutoff. December 10
is now available and closes the preceding consolidation's source gap.
Canonical statements remain authoritative for their covered rules. Tooling
changes for CI, translations, release-note assembly and ABI organization
belong to the release notes and operating documents.

## December 15–28, 2026 release-note consolidation

[Alpha06](Alpha06ConnectedApp.md), [Basket loans](BasketLoans.md),
[Rate auctions](RateAuctions.md) and
[Alerts and account preferences](AlertsAndAccountPreferences.md) have
dedicated functional specs. Existing domain specs own the common rules
used by those features. [Canonical statements](../CanonicalSpec/README.md)
govern the domains they cover. Launch switches, deployment capability and
confirmed runtime activity are reported separately.

| Reference | Functional homes |
| --- | --- |
| [December 15](../ReleaseNotes/ReleaseNotes-2026-12-15.md) | Previous consolidation baseline |
| [December 16](../ReleaseNotes/ReleaseNotes-2026-12-16.md) | Wallet delegation, unknown vault and claim values, testnet readiness |
| [December 18](../ReleaseNotes/ReleaseNotes-2026-12-18.md) | Alpha06 launch and scope |
| [December 19](../ReleaseNotes/ReleaseNotes-2026-12-19.md) | Alpha06 order book, claims, instant lending and combined borrowing |
| [December 20](../ReleaseNotes/ReleaseNotes-2026-12-20.md) | Chain-only Alpha02, contacts, batch repayment, scans and grouped reminders |
| [December 21](../ReleaseNotes/ReleaseNotes-2026-12-21.md) | Keeper failover, database outage mode, fees, service scope and testnet fill limits |
| [December 22](../ReleaseNotes/ReleaseNotes-2026-12-22.md) | Basket loans, rate auctions, vault commitments, loan clocks, signed offers, sanctions and confidence |
| [December 23](../ReleaseNotes/ReleaseNotes-2026-12-23.md) | Alpha06 financing and servicing, protected payouts, top-ups and launch switches |
| [December 24](../ReleaseNotes/ReleaseNotes-2026-12-24.md) | Vault repayment, moving value between loans, notices, readback and diagnostics |
| [December 25](../ReleaseNotes/ReleaseNotes-2026-12-25.md) | Loan watches, wallet goals, Telegram linking, billing off and wave 9 |
| [December 26](../ReleaseNotes/ReleaseNotes-2026-12-26.md) | Confirmed receipts, partial periods, index recovery, launch and signed rehearsal |
| [December 27](../ReleaseNotes/ReleaseNotes-2026-12-27.md) | Protected alert settings, payout evidence, monitoring and signed deployment |
| [December 28](../ReleaseNotes/ReleaseNotes-2026-12-28.md) | Complete rehearsal and the live testnet address plan |

December 17 has no dated release note on main at this cutoff. Build, test
and deployment implementation details remain in the release notes.

## December 28–30, 2026 release-note consolidation

[December 28](../ReleaseNotes/ReleaseNotes-2026-12-28.md) is the rehearsal
and live address baseline from the preceding consolidation. There is
no dated December 29 note on main at this cutoff.

[December 30](../ReleaseNotes/ReleaseNotes-2026-12-30.md) updates
[loan settlement](LoanSettlement.md), borrowing, Auto-lend, baskets,
auctions and vault controls. The connected apps, keeper, public data
and activity specs describe the corresponding reviews, service duties
and receipts. The platform overview covers opening risk and fee changes.
Deployment capability and individual service activation remain separate.
