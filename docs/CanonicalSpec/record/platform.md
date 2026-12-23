# Record: the platform's rules (PLT)

For each statement: its sources, its mark, and the approval hash of the text the owner
approved. Marks: K kept, C changed, N new. A dropped rule has no statement and is listed
under "Dropped".
The fuller drafting record, with each read of each draft, is kept with the project's records.

Sources that are files were read at commit `eac673217e` of the main branch unless a line says
otherwise. "Owner decision" names the owner's own words on that date.

Short names: PD `docs/DesignsAndPlans/PayoutDestinationRuleDesign.md`,
OP `docs/DesignsAndPlans/VaultOutflowPolicyDesign.md`,
PR `docs/FunctionalSpecs/ProjectDetailsREADME.md`,
D2 `docs/DesignsAndPlans/GlobalPauseD2Design.md`,
TA `docs/DesignsAndPlans/TermsAcceptanceEnforcementDesign.md`,
PK `docs/DesignsAndPlans/ProjectKitDesign.md`,
FL `docs/DesignsAndPlans/FlashLendingDesign.md`.

## Statements

| Id | Mark | Sources | Approved |
| --- | --- | --- | --- |
| PLT-001 | K | Owner decision 2026-11-19 ("all to the vault, one Withdraw"). PD "2. The rule", item 1, and "4.2 Own action, or someone else's", including its third case (an offer's leftover, #3744, owner decision 2026-11-18). The offer sentence added with text approved by the owner on 2026-12-06, 03:10 UTC. | dbf21e15dcf21bb3 |
| PLT-002 | K | PD "2. The rule", item 2; "4.3 One door to a wallet"; "4.6", the rows for the recovery address and a caller's unspent fee. Changed with section 7: an account's recovery address is paid from that account only by the steps of a recovery, which it cites (VLT-624). Confirmed by the owner with section 7 on 2026-11-23, 06:03 UTC. | 43ff89d54575a440 |
| PLT-003 | K | PD "2. The rule", item 3, and "4.6" (the last paragraph for the protected payee). OP "3.7.4", the row for an integrator's or a referred user's share: a budget set from the opening fee, paid to a vault. Changed by the owner decision of 2026-12-02 (15:26 UTC) on the opening fee: the invited borrower's part is a reduction of the fee charged, not a payment. Text approved by the owner on 2026-12-06, 00:12 UTC. Changed: a flagged inviter or integrator is paid nothing, its part stays with the platform's part of the fee and the fee charged is the same, as built (LibReferral, LibIntegrator) and as the integrator share design states. Raised by the PLT-060 tests; the owner approved on 2026-12-09, 03:27 UTC. | 3f36852cd35b2671 |
| PLT-004 | K | PD "4.1": "No step names a payee" | edc27ee9cfde63fe |
| PLT-010 | C | Kept: owner decision 2026-11-19 (idle funds are never routed outside, except a loan that completes in one transaction). FL "2. The rule", item 1, as amended 2026-11-19 (the part not lent of a lending balance). For the treasury: the repository's architecture notes, the treasury row ("deploys nothing into external yield venues"). Changed: a second exception, a holding in a venue from the platform's published list that the owner of an amount set aside to lend chose, with the shares in the owner's own vault; and a sentence that the treasury's balance is never placed. `docs/DesignsAndPlans/OutsideVenueHoldingDesign.md` "2. The rule". The owner approved the text on 2026-12-02, 06:58 UTC. Built by #4168. Changed again: the holding may also be from what backs the owner's open offer, and neither exception places a loan's collateral. `docs/DesignsAndPlans/OutsideVenueOfferBackingDesign.md` "2. The rule". The owner approved the text on 2026-12-10, 00:24 UTC. Built by #4400. | c4db48b5fbe63e1e |
| PLT-011 | K | Owner decisions 2026-11-19 and 2026-11-20. `docs/DesignsAndPlans/BorrowingDesign.md`. OP "3.7.2", "A borrowing holds no lien" | aaa92e54580d28b5 |
| PLT-012 | K | Owner decision 2026-11-19 (no pooling, no shared interest; a third party gathering funds above the platform is outside the rule) | c57e6266d54388cf |
| PLT-013 | K | OP "3.7", "What the vault promises after B3". Restated for the vault as VLT-080. | f5ea99cdf5a94567 |
| PLT-020 | K | Owner decision 2026-11-19, 18:56 UTC (card 19:05 UTC): no campaign, no advice to move, no comparison with another lender's rate, facts the platform can substantiate, neutral ids. `docs/DesignsAndPlans/DefaultPathsDesign.md` for a pre-selected setting shown before signing. | f1e8ae0a6b7e07c6 |
| PLT-030 | K | Owner decisions 2026-11-17 (the fee levels) and 2026-11-19, 17:25 UTC (the same for every loan) | d458e4e81bfbbb89 |
| PLT-031 | N | New. The design card #4525: each fee's ceiling lowered to about half again its level today, fixed in the platform's code and stated beside the fee. Its ceilings are PRM-117 to PRM-125. PRM-126 and PRM-127 state the two ceilings already fixed near their levels in code, the internal match fee's and the late fee's. The owner approved the text and the figures on 2026-12-14, 15:07 UTC. | 1438fb282ebd2838 |
| PLT-040 | K | Owner decision 2026-10-20. D2 "The decision", and "3. Gating": "Everything else stays paused". Changed: it owes a line for who places and who lifts the pause. Approved by the owner on 2026-11-29, 09:31 UTC, with the glossary. | 65d45acf2ba9f3fe |
| PLT-041 | C | D2 "The decision", "Stays open". The exception: PR, "The platform does not support tokens that deliver less than they send". Changed: one exception, for a part repayment while the loan's lien is split. Entered for the owner's confirmation with this folder, under his approval of the section on 2026-11-22, 09:17 UTC. Changed: two more exceptions, a repayment from the borrower's own vault, which may wait (VLT-157), and a repayment or collateral added from that vault while the account is locked (VLT-422); from a wallet both stay open. Raised by the review of #4211; approved by the owner on 2026-12-08, 02:56 UTC. | 1b7cfa5ba0bf1fc4 |
| PLT-042 | K | D2 "The decision", "Time credit", and "2. One loan clock" | 27b33f7062e0baab |
| PLT-043 | K | D2 "5. What the credit does not cover". OP "3.7.2", item 3: interest accrues for as long as a loan is open. | a1e4a0fee4436c9f |
| PLT-050 | K | PK "8. The guards", item 3, the fourth and sixth points (cards #3880, #3887, #3909) | 3fe11b592f290eee |
| PLT-051 | K | PK "8. The guards", item 3, the fourth and fifth points. Changed: one exception, for a part repayment while the loan's lien is split. Entered for the owner's confirmation with this folder, under his approval of the section on 2026-11-22, 09:17 UTC. | def67bb3bd0abae0 |
| PLT-060 | C | PR "16. Regulatory Compliance Considerations": "Address-Level Sanctions Screening", and "Sanctioned Proceeds and Position Freeze" for the position token. Changed: a flagged wallet that sends a step is refused as PLT-066 states. Approved by the owner on 2026-11-29, 09:31 UTC, with the glossary. Changed: a flagged inviter or integrator refuses no loan (PLT-003), and the two leave its "Refused for:". Raised by the PLT-060 tests; the owner approved on 2026-12-09, 03:27 UTC. | 5193747227b652a6 |
| PLT-061 | K | PR same section, "Sanctions Wind-Down Carve-Out". Changed: one exception, for a part repayment while the loan's lien is split. Entered for the owner's confirmation with this folder, under his approval of the section on 2026-11-22, 09:17 UTC. | 019328d7bcf6ebe3 |
| PLT-062 | K | PR same section, "Sanctioned Proceeds and Position Freeze" and "Central Freeze Enforcement" | 046519acf50e53fa |
| PLT-063 | K | PR same section, "Sanctions Wind-Down Carve-Out", its last sentence. | 8d9f8e111aa5acaa |
| PLT-064 | K | PR same section, "Secondary-Market Protection" | 77b197cda0ff54fb |
| PLT-065 | C | Kept: PR same section: "Sanctions Oracle Availability" (#1006), "Fail-Closed Frozen-Proceeds Release", "Confirmed-Flagged Position Movement". Changed: a step that opens a position or takes a new commitment is refused while the screen cannot be read. The owner approved as option 2 on 2026-11-22 09:17 UTC. Changed again: the first sentence also names a step that brings new money into a vault that is not a cure of an open loan, and a step that buys from the platform. The owner approved on 2026-12-02 06:40 UTC. | cd549c1053934a1f |
| PLT-066 | N | New id. Raised by the read of the parties each refusal names: PLT-060 screened the wallet acted for, the payer, the recipient and the holder, and did not say what happens when a flagged wallet only sends the step, while VLT-511, VLT-542 and VLT-632 refused it and VLT-200 and VLT-631 kept it open. The owner approved these sentences for PLT-060 on 2026-11-29, 09:31 UTC. They are placed in a statement of their own to keep PLT-060 within a statement's length, and as a statement of its own it is entered for his confirmation with this folder. | 7a2204d2a1eaea35 |
| PLT-067 | N | New. Raised by the security review of the mainnet sanctions screen (#4319): a second screen on a network is run by others, and its flag alone would hold a wallet's claims, withdrawals and position tokens with no way for the platform's own list to clear it. Approved by the owner on 2026-12-07, 15:02 UTC, with the glossary's "flagged" row. | 1d37120dd97a88eb |
| PLT-070 | K | TA "3. The rule" and "3.1 Where it is checked" | 5535e871508cd5ba |
| PLT-071 | K | TA "3.2 What is never checked" | a84484a4df342ca5 |
| PLT-072 | K | TA "3.2", "A run of a standing instruction", and "3.1", "A refused fill does not cancel anything". Owner ruling 2026-11-20. | e7ed2e105a3c51ba |
| PLT-080 | K | `docs/DesignsAndPlans/PriceGuardDesign.md`. PR "A Distrusted Price Refuses The Close-Out; It Never Gives The Lender Everything" (owner decision 2026-10-22) | 1bad4ed4dc829725 |
| PLT-090 | C | Kept: PR "Loan Deadlines Wait Out An L2 Sequencer Outage (#3410, owner decision 2026-11-09)". The release note of 2026-11-11. Changed: no late fee for time after the due date inside any outage and its recovery window, where it said the latest. Raised by #4404; the owner approved the text on 2026-12-10, 08:14 UTC. Changed: episodes of an unreadable state that touch share one cap. The owner approved the text on 2026-12-23, 02:35 UTC. | 18ac0e3e05703bd4 |
| PLT-091 | C | Kept: the same paragraph of #3410: the due date, the interest and a periodic deadline are not moved; only the latest outage moves an end of grace; a late fee leaves out every outage after the due date (#4404). Changed: the platform keeps its own record of outages from its deployment on, which anyone may bring up to date, and time neither record reaches counts as an outage for at most PRM-106. Raised by #4455; the owner approved on 2026-12-13, 07:31 UTC. Changed: the end of a missed period's grace moves like any other end of grace, and only a period's payment date stays; outages whose windows touch count as one. The owner approved the text on 2026-12-23, 02:35 UTC. | 0132823425b950d6 |
| PLT-100 | N | New. Raised by mistakes VLT-M13, PLT-M01. Approved by the owner on 2026-11-22, 09:17 UTC. | 25bc07ffdec6a7dc |
| PLT-101 | N | New. Raised by mistake VLT-M14. Approved by the owner on 2026-11-22, 09:17 UTC. | 69a275ed34d08d81 |
| PLT-102 | N | New. Raised by mistake VLT-M14. Approved by the owner on 2026-11-22, 09:17 UTC. | 751c493b45e45da6 |
| PLT-110 | N | New. Raised by the security review. Approved by the owner on 2026-11-22, 09:17 UTC. | 7158e0b83a48b355 |
| PLT-111 | K | PR, "Reentrancy Guards: Applied to all functions involving external calls or asset transfers", and "Re-entry and pause protections apply consistently across value-moving flows" | 081cf2fac29246de |
| PLT-112 | N | New. Raised by the security review. Approved by the owner on 2026-11-22, 09:17 UTC. | 643804c642d5c2c6 |
| PLT-120 | K | Owner decision 2026-11-22 on events: one fact, one event, and every skip and fallback. `docs/DesignsAndPlans/RefactorRulesDesign.md`, "6. Rule 2" | 7a944a6484283637 |
| PLT-121 | K | Owner directive 2026-09-09, as `AGENTS.md` records it under "Standing principle": funds and lifecycle state get stated, never implied. | a565c6bf2894a25d |
| PLT-122 | K | The owner's standing rule that a liquidation makes the lender whole first (owner decision 2026-10-20 for the sale routes). PK "8. The guards", item 3: "a lender is made whole first and every close-out stays open" | 1d4c5df852c66ea4 |
| PLT-123 | C | PR, the liquid and illiquid asset rules: an asset with no price is valued at nothing, is handed over whole on a default, and needs both parties' consent. The owner's standing rule that the contracts do not curate assets. Changed: where this statement said that the one step acting on a named asset is its pause, it cites PLT-124. The wording is entered for the owner's confirmation with this folder, under his approval of the price rules on 2026-11-22 (13:30, 15:05 and 16:24 UTC). | 443f90f117e905df |
| PLT-124 | N | New. Raised by threat PLT-T17 and by the conflict read of PLT-123: the owner's principle that no asset is gated, as a never. Entered for his confirmation with this folder, under his adoption of the principles on 2026-11-22. Changed: its Who names governance, the keeper, and each owner, proposer and guardian by the record it belongs to, where it said the guardian. Approved by the owner on 2026-11-29, 09:31 UTC, with the glossary. | cc54629c3fabbc85 |
| PLT-125 | N | New. Raised by the conflict read of PLT-123. Each step it lists was approved by the owner on 2026-11-22 (13:30, 15:05 and 16:24 UTC) with the price rules. As one statement it is entered for his confirmation with this folder. The list stays open until the domains to come are entered: a step they bring joins it by a change the owner confirms. Changed: its Who names governance, the keeper, and each owner, proposer and guardian by the record it belongs to, where it said the guardian. Approved by the owner on 2026-11-29, 09:31 UTC, with the glossary. | 3fc8608fedc791d2 |
| PLT-126 | N | New. Raised by the conflict read of PLT-123. Each step it lists was approved by the owner on 2026-11-22 (13:30, 14:31, 15:05 and 16:24 UTC) with the price rules. As one statement it is entered for his confirmation with this folder. Open in the same way as PLT-125. Changed: its Who names governance, the keeper, and each owner, proposer and guardian by the record it belongs to, where it said the guardian. Approved by the owner on 2026-11-29, 09:31 UTC, with the glossary. | 3980fb74cf351fce |
| PLT-127 | N | New. The owner chose reset-period floating rates before the tag on 2026-12-14 (18:09 UTC), with the settings of PRM-128 to PRM-130 (18:17 UTC), and the rule that a reset is never a due date (18:12 UTC). The design note of 2026-12-14 is its source. The text names every step that changes a rate on an open loan: the in-place extension and the obligation handover already did, and the floating reset is new. The owner approved the text on 2026-12-15, 01:19 UTC. | 6742f954d1312738 |

43 statements. Kept: 29. Changed: 4. New: 10.

## Approvals

- The platform's rules were approved by the owner on 2026-11-22 at 09:17 UTC, with his answers
  to the six questions put to him.
- The glossary's parties, qualifiers and conditions were approved by the owner on 2026-11-29 at
  09:31 UTC, with the changes they brought to statements. In this domain PLT-040, PLT-060,
  PLT-124, PLT-125 and PLT-126 changed. Every refusal gained its "Refused for:" line, and PLT-041
  and PLT-061 their "Holds through:" line. Those two lines are form only: each names what the
  statement's own words, and the statements it cites, already cover.

## Changed after an approval

These changes were made after the approval above, and are entered with this folder for the
owner's confirmation. Each was read for conflict before it was entered.

- PLT-090, on 2026-11-29: time in which the sequencer's state cannot be read counts as an
  outage, for at most a cap in one episode, after which deadlines run again. Approved by the
  owner at 15:34 UTC, with PRC-135.
- PLT-125, on 2026-11-29: the steps of an asset's confidence tier it cites are now PRC-546,
  PRC-547 and PRC-543, since the tier is decided on the chain (the owner's approval of 14:02
  UTC). Form only: the list still names the steps that take from an asset. The glossary's
  keeper cites PRC-528, where the keeper is now named.
- PLT-123 is reworded, and PLT-124, PLT-125 and PLT-126 are new. PLT-123 said that the one
  step which acts on a named asset is its pause. The owner has since approved the steps of the
  price rules that name an asset. PLT-124 states, as a never, that no step names an asset to
  admit it or to give it better terms than its readings earn. PLT-125 lists the steps that
  take from a named asset. PLT-126 lists the steps that give an asset a source for a reading
  or name it as a reference, and says that they admit no asset and refuse none.
- PLT-041, PLT-051 and PLT-061 each name one exception: while a loan's lien is split, only a
  repayment of all the loan owes is taken (VLT-155).
- A keeper pass that a statement owes is cited under the keeper's own code, where the draft he
  read cited it under the authority rules. Form only.
- PLT-066 is a new id. It holds the sentences on a flagged wallet that sends a step, which the
  owner approved for PLT-060 on 2026-11-29, placed in a statement of their own to keep PLT-060
  within a statement's length. PLT-060 cites it, and so do the two cells of the vault's outcome
  tables that name the caller.
- PLT-067 is a new id: a flag from a network's second screen alone counts only for the steps
  PLT-065 refuses, and every other step asks the platform's own list alone. The glossary's
  "flagged" row cites it. Raised by the security review of the mainnet sanctions screen (#4319);
  the owner approved on 2026-12-07, 15:02 UTC.
- PLT-041 adds two exceptions to "stays open": a repayment from the borrower's own vault, which
  may wait (VLT-157), and a repayment or collateral added from that vault while the account is
  locked (VLT-422). From a wallet both stay open. Raised by the review of #4211; the owner
  approved on 2026-12-08, 02:56 UTC.
- PLT-060 no longer refuses a loan whose inviter or integrator is flagged, and PLT-003 says that
  part stays with the platform's part of the fee, the fee charged unchanged. The code and the
  integrator share design already did so. Raised by the PLT-060 tests; the owner approved on
  2026-12-09, 03:27 UTC.
- PLT-010 adds what backs the owner's open offer as a source of the holding in a listed outside
  venue, and says that neither exception places a loan's collateral. The principles page's line
  under what P3 does not say follows it. Raised by the design of a waiting offer's backing held
  in an outside venue; the owner approved on 2026-12-10, 00:24 UTC.
- PLT-090 and PLT-091 leave every outage after the due date out of a late fee, where they left
  out only the latest one: a borrower who could not repay during an earlier outage is not
  charged for it because a later one happened. Time the sequencer's record is not read back
  over counts as an outage, so a fee only comes out lower. An end of grace still moves by the
  latest outage only. Raised by #4404, the same shape as the price guard's wait (PRC-115); the
  owner approved on 2026-12-10, 08:14 UTC.
- PLT-091 adds the platform's own record of sequencer outages, kept from its deployment on, which
  anyone may bring up to date, and caps the time neither record reaches at PRM-106. The sequencer's
  own record can lose its history after a due date (a new version of it, a change of the record
  the platform reads, or more outages than one read walks back), and that time then counted in
  full. PRM-106 now also bounds such a span. Raised by #4455; the owner approved on 2026-12-13,
  07:31 UTC.
- PLT-031 is new: every fee has a ceiling fixed in the platform's code, a higher one needs new
  code, and every surface that states a fee states its ceiling. PRM-117 to PRM-127 hold the
  ceilings. Raised by the study of an outside fixed-rate platform (#4525); the owner approved on
  2026-12-14, 15:07 UTC.
- PLT-127 is new: a loan's rate changes later only by an extension inside both parties' limits,
  an obligation handover at the new borrower's offered rate, or a floating loan's reset inside the
  cap and floor agreed at opening. A reset is never a due date and adds no charge. PRM-128 to
  PRM-130 hold its figures. The owner approved on 2026-12-15, 01:19 UTC.
- PLT-090 gives episodes of an unreadable state that touch one cap together, so the time a lender
  waits stays bounded. The name of PRM-106 says so too. PLT-091 lets the end of a missed period's
  grace move with an outage, as every other end of grace does, since no sale can settle that period
  while no price is vouched for. The period's payment date, the due date and the interest stay.
  Outages whose windows touch count as one. The owner approved both texts on 2026-12-23,
  02:35 UTC.

## Mistakes answered

| Mistake | Answer | Statement |
| --- | --- | --- |
| PLT-M01 | Refuse | PLT-100 |
| VLT-M14 | Warn only | PLT-101 |

## Retired ids

None.

## Owed

References to rules of a domain that is not entered yet. Each is replaced by a statement id
when that domain is entered.

| Owed | Cited by |
| --- | --- |
| APP owed: the tests of each surface | PLT-020, PLT-121 |
| AUT owed: when the per-asset pause may be placed, and how each use is published. | PLT-051 |
| AUT owed: who places and who lifts the platform's pause, and how each use is published. | PLT-040 |
| DPL owed: where that is allowed | PLT-065 |
| FCL owed: the order among the lender's side, the fees and a caller's reward. | PLT-122 |
| FEE owed: the schedule, and how it applies to an NFT rental. | PLT-030 |
| LON owed: the reset step, the reading it uses, and how each route takes a floating loan | PLT-127 |
