# Record: vaults (VLT)

For each statement: its sources, its mark, and the approval hash of the text the owner
approved. Marks: K kept, C changed, N new. A dropped rule has no statement and is listed
under "Dropped".
The fuller drafting record, with each read of each draft, is kept with the project's records.

Sources that are files were read at commit `eac673217e` of the main branch unless a line says
otherwise. "Owner decision" names the owner's own words on that date.

Short names: OP `docs/DesignsAndPlans/VaultOutflowPolicyDesign.md`;
OI is OP's list "The open items, as the builder's scout answered them (2026-11-20)";
B1 is OP's "Build notes, part 2 Stage B1";
PD `docs/DesignsAndPlans/PayoutDestinationRuleDesign.md`;
VO `docs/FunctionalSpecs/VaultOperations.md` (in section 3, its part "Pause escape and
implementation pinning" unless another is named);
FL `docs/DesignsAndPlans/FlashLendingDesign.md`;
PR `docs/FunctionalSpecs/ProjectDetailsREADME.md`;
RB `docs/DesignsAndPlans/ReadyBalanceDesign.md`;
RA `docs/DesignsAndPlans/RecoveryAddressClawbackDesign.md`;
PT `docs/DesignsAndPlans/ProtectionThresholdDesign.md`;
LK the owner's decision of 2026-11-22 on what a lock ends;
SP `docs/DesignsAndPlans/ScheduledPaymentsDesign.md`;
OL `docs/DesignsAndPlans/OutflowLimiterDesign.md`;
RC `docs/DesignsAndPlans/RecoveryClaimDesign.md`.
The sources of section 5 were read at commit `4ce59b35aa` of the main branch, those of
section 6 at commit `4d50b6c542`, those of section 7 at commit `142401bf75`, and those of
section 8 at commit `fd82367df8`.

## Statements

| Id | Mark | Sources | Approved |
| --- | --- | --- | --- |
| VLT-001 | K | Owner decision 2026-11-06, OP "2. The decisions", "One policy". The one exception named, VLT-043: PD "4.6" | bcf192be67426314 |
| VLT-002 | K | OP "3.1 One door in the vault": "There is no other way out of a vault". The exception named as in VLT-001. | ed562c357184d37b |
| VLT-003 | K | OP "3.2", item 7. PD "4.1", last paragraph, for a release that moves nothing. The exception named as in VLT-001. | 46407f29251d60b2 |
| VLT-004 | K | Owner decision 2026-11-06, OP "2", "Two keys" | 6ca571dad3ea834e |
| VLT-005 | K | OP "3.7", "Every vault check is an outer bound" | f73dc2b53901c751 |
| VLT-006 | K | VO "Deposits, ownership, and free funds", last item. | 1f6713a39ae2c99f |
| VLT-010 | K | VO same section, third item. | 8d0ae11c7e6f50f5 |
| VLT-011 | K | VO same section, first, second and fourth items. OP "3.7.2", item 1. PD "2.1 Terms" | 4a72ab3717c08207 |
| VLT-012 | K | OP "3.3", the Owner row, layer 2. Mistakes VLT-M15, M18, M21, M42. | 65338026e03bd572 |
| VLT-013 | N | New. Raised by mistakes VLT-M15 and VLT-M21: a refusal that says what holds the rest. Approved by the owner on 2026-11-22, 09:17 UTC. | 6401a5aa890c1aa6 |
| VLT-014 | K | VO "Deposits", second item. OP "3.3", the Owner row. Changed with section 4: the watch reads a multi-unit NFT's holding as VLT-354 states. Confirmed by the owner with section 4 on 2026-11-23, 01:42 UTC. | 5f3ea3e8067b8e98 |
| VLT-015 | K | Owner decision 2026-11-06, OP "2", "A vault-held lien record". OP "3.3", Counterparty. | b7b14f4a32941939 |
| VLT-016 | K | OP "3.7.2", item 3, "The ceiling is computed at the moment of each step" (ruled 2026-11-20). The carried-interest bound: OP "3.7.2", item 3, its second paragraph. | dc438a4d10414cbd |
| VLT-017 | K | OP "3.7.4", the payment to the other side. The valuation made once, when the split is recorded: OP's open items answered 2026-11-20, "The backstop's buyout" | e590a4412baf7aa6 |
| VLT-018 | K | OP "3.7.4", same row, last sentence. | 1fe50cbf7c936035 |
| VLT-019 | K | OP "3.3", Incentive, Treasury, Backstop. OP "3.7.4", the budget rows. An inviter's and an integrator's amounts are written as parts of the opening fee, PLT-003. | 393d97e7f9502f2e |
| VLT-020 | K | OP "3.7.4", the non-party row. | ac23fbb851e449c3 |
| VLT-030 | K | Owner decision 2026-11-06, OP "2", "Own wallet only". PD "2", item 2. Changed with section 6: a scheduled payment pays the same addresses (VLT-540). Confirmed by the owner with section 6 on 2026-11-23, 05:16 UTC. | c46da6689dbe09c3 |
| VLT-031 | K | Same. Mistake VLT-M16. | 2fb81acf37f04dc8 |
| VLT-032 | K | VO "Vault-owned authority and signed changes". OP "3.7.9". Mistake VLT-M17. | 44677c8a5ffa0e29 |
| VLT-033 | K | OP "2", "A vault-held lien record". OP "3.3", Counterparty, layer 2. OP "3.7.5", first paragraph. Restated to say where the amount rests, PD "4.2". Changed after the approval of section 5: the release goes to the holder's own vault, whose owner record names that holder or, once that holder has been replaced there as owner, the owner wallet on record, and never to a wallet. Raised by the review of this folder. Entered for the owner's confirmation with this folder. | fe2ff9d4acec5354 |
| VLT-034 | K | PD "4.2", second item. OP "3.7.2", item 5. | f66339ae53745aeb |
| VLT-035 | K | PD "4.2", first item. | 9624ceaf5d3ba45e |
| VLT-036 | N | New. The opt-in collection run by another after repayment (#4722, rebuilt in parts as #4736): the holder of a position's token allows anyone to run one side's collection of one repaid loan, into the holder's own vault, for nothing; the allowance names the holder and lapses when the token moves; a switch offers it. Raised by the claim's build; the owner approved the text on 2026-12-20, 00:50 UTC. | 4b8b80cd5d39f114 |
| VLT-037 | K | OP "3.7.2", item 5. PD "2.1", "Held for a position". Changed after the approval of section 5: an amount held for a position becomes free balance in the same vault only if that vault is the holder's own vault, and is otherwise paid to the holder's own vault. Raised by the review of this folder. Entered for the owner's confirmation with this folder. | 3364a51edb4a3bb4 |
| VLT-038 | K | PD "4.1", the own-balance release. | 3cd7a713bc54c0dd |
| VLT-039 | K | VO "Independent boundaries on value leaving a vault", first item. | 6b45328308c401d2 |
| VLT-040 | K | VO same section, third item. OP "3.7.4", the swap row. | c2682f7685096935 |
| VLT-041 | K | OP "3.7.4", the non-party row. OP "3.7.8", third item. Worded as in VLT-019. | 8cf44bab3e22ea1c |
| VLT-042 | K | OP "3.7.4", the platform-token fee row (ruled 2026-11-20). The last sentence, that the treasury is never the platform's own address, is new and belongs to the deploy domain. | e1c4910379f84357 |
| VLT-043 | K | PD "4.6", the paragraph on a loan for one transaction. FL "2", "4.2", "4.3", "4.7" to "4.9": the own record, the measured return and the screens. | d11c2f2a6fd756b0 |
| VLT-044 | K | OP "3.3" and "3.7.4", the seller's claim. | 9b90fcd1331b1197 |
| VLT-045 | K | OP "3.3", Consolidation. OP "3.7.4", custody moved to a new holder. | 3c38d26d52608837 |
| VLT-046 | N | New, with VLT-036: anyone but the holder is refused a collection with no allowance in force, while its switch is off, or on a loan that was not repaid; a loan ended by a default, a liquidation or the fallback is collected only by its holder. The owner approved on 2026-12-20, 00:50 UTC. Changed: a collection run by another needs no allowance and no switch where the holder's account is recovered (VLT-048); the owner approved the text on 2026-12-23, 05:23 UTC. | 5d1a64a8694da6f0 |
| VLT-047 | N | New, with VLT-167 and VLT-168: anyone but the owner is refused a refill of a group's collateral reserve when none is due, naming the group and the reason. The design for funding a reserve from one's own vault and the refill folded into it (#4534, from #4722), and the security review's conditions; the owner approved the text on 2026-12-20, 04:00 UTC. Changed: a refill is not due when the least of VLT-167's limits leaves nothing to move, which also covers the owner's most for the refill window being used. Raised by the review of the text's pull request; the owner approved on 2026-12-20, 04:40 UTC. | b6a19c58c38db6cd |
| VLT-048 | N | New. Owner decision 2026-12-23 (05:23 UTC): once a loan has ended, anyone may run the collection of a side whose token a recovered account holds, into that account's own vault, for nothing, with no allowance and no switch. It goes further than the answer of 2026-12-20, which opened a collection by others for a repaid loan only, with the holder's allowance. Raised by the design of the recovery page (#5097). Approved by the owner on 2026-12-23, 05:23 UTC. | 106e40b6ba4d7508 |
| VLT-050 | C | New as a statement. Its parts are kept: VO "Pause escape and implementation pinning", VO "Optional account protection", and PLT-060. Approved by the owner on 2026-11-22, 09:17 UTC. Changed with section 6: it cites VLT-500 for protection's delay. Form only, entered with section 6, which the owner approved on 2026-11-23, 05:16 UTC. Changed with the withdrawal limit: its exceptions name the limit's delay. Approved by the owner on 2026-12-02, 16:21 UTC. Changed: the limit's exception says it never applies to the escape withdrawal, as VLT-093 states; no behaviour change. Approved by the owner on 2026-12-14, 17:25 UTC. | d7f6e945309eae23 |
| VLT-051 | K | PD "4.4" | ac51a16884d12e07 |
| VLT-052 | N | New. Raised by mistake VLT-M18. Approved by the owner on 2026-11-22, 09:17 UTC. | e3e8e51597f465c7 |
| VLT-053 | C | VO "Optional account protection", the item on voluntary withdrawals. Changed with the withdrawal limit: a withdrawal the limit holds ends as queued. Approved by the owner on 2026-12-02, 16:21 UTC. | 332e8bd228e469cf |
| VLT-054 | N | New. Owner decisions 2026-11-06 and 2026-12-02 on the design `docs/DesignsAndPlans/OutflowLimiterDesign.md`, "1", decision 2, and "8". Approved by the owner on 2026-12-02, 16:21 UTC. Changed with the owner's own settings: it cites VLT-094 and VLT-095. Approved by the owner on 2026-12-02, 18:28 UTC. | f87507661aa39e92 |
| VLT-055 | N | New. Owner decisions 2026-11-06 and 2026-12-02 on the design `docs/DesignsAndPlans/OutflowLimiterDesign.md`, "1", decisions 3 and 4 as changed on 2026-12-02 (an outflow past the line waits), and "7". Approved by the owner on 2026-12-02, 16:21 UTC. | 6ec2cba06d64db1a |
| VLT-056 | N | New. Owner decisions 2026-11-06 and 2026-12-02 on the design `docs/DesignsAndPlans/OutflowLimiterDesign.md`, "1", decision 2, and "3". Raised by threat VLT-T45. Approved by the owner on 2026-12-02, 16:21 UTC. | 0be812bf523dbdca |
| VLT-057 | N | New. Owner decisions 2026-11-06 and 2026-12-02 on the design `docs/DesignsAndPlans/OutflowLimiterDesign.md`, "5": a price that is not vouched for delays and is never valued at nothing. A held withdrawal is released only on a price vouched for; an escape withdrawal never waits for one. Approved by the owner on 2026-12-02, 16:21 UTC; the release sentences on 2026-12-05, 23:54 UTC. | be86d03ded49cacf |
| VLT-058 | N | New. Owner decision 2026-12-02: the line calls no pause. Raised by threat VLT-T46. Approved by the owner on 2026-12-02, 16:21 UTC. | 071e4c76a431ddfa |
| VLT-059 | N | New. Owner decisions 2026-11-06 and 2026-12-02 on the design `docs/DesignsAndPlans/OutflowLimiterDesign.md`, "9". The floor of the platform's room: the design thread's ruling of 2026-12-02 with the approved figures. Approved by the owner on 2026-12-02, 16:21 UTC. | c0501e06bbd874df |
| VLT-060 | K | Owner decision 2026-11-06, OP "2", "Just-in-time approvals". OP "3.5", rule 2, for the bound to one lien. OP "7", the residual it names: an allowance a fault leaves open. | 6e0a48c70b5bfa2e |
| VLT-061 | K | OP "3.5", rule 2. | adeef54dbc739024 |
| VLT-062 | K | OP "3.5", rule 2, the two bullets. VO: "An open allowance blocks other vault movements" | a2b2aba2d63aa643 |
| VLT-063 | K | OP "3.5", rule 2, "Cleanup reconciles it" | 8ec76123f166dd02 |
| VLT-064 | K | OP "3.5", rule 2: "an open entry any caller may use" | cc70998690d20eae |
| VLT-065 | K | OP "3.5", rule 3. | 35ac1d8b700ce7fd |
| VLT-066 | K | OP "3.5", rule 1. OP "4. Pause". VO "Independent boundaries", second item. | 674f3fba179b8ad5 |
| VLT-067 | K | OP "3.7.4", the order row. | 22a3322a15f4a1d7 |
| VLT-068 | K | VO "Independent boundaries on value leaving a vault": "No allowance survives a transaction". OP "3.5", rule 2, "Cleanup reconciles it" | 9a437f168ad1451e |
| VLT-070 | K | PR, the paragraph beginning "The platform does not support tokens that deliver less than they send" | d22afb7dbc495feb |
| VLT-071 | K | Same paragraph, its first two items. Mistake VLT-M08. | 5a585c8cf3e527d1 |
| VLT-072 | K | OP "3.7.2", item 5. OP "3.7.6" | c7b73606741b97e3 |
| VLT-073 | K | OP "3.7.2", item 5: "An opening or a purchase that cannot be delivered reverts" | 721e7cac9d566175 |
| VLT-080 | K | OP "3.7", "What the vault promises after B3" | 2c72df9d49d3f32c |
| VLT-081 | K | OP "3.7.1", "A wallet never approves the Diamond" and "An NFT is sent, never pulled". Owner decision 2026-11-20, "sign, then send". Restated as what no step of the platform does. A contract's own send is VLT-116. | 0761e1d24d917af4 |
| VLT-082 | K | OP "3.7.8" | 257052c158c5244d |
| VLT-090 | C | Kept: OP "4. Pause", and PLT-040. Changed: the refusal also states when the escape route opens. Changed with the owner's approval of 2026-11-22, 09:17 UTC. | 0faecefa499768ba |
| VLT-091 | K | VO "Pause escape and implementation pinning", first and second items, with the recovery address. Mistake VLT-M20. Changed: a ban from an adoption (VLT-173) does not stop the escape while it pays a recovery address; the code follows in #4379. Raised by the vault's tag pass; the owner approved on 2026-12-09, 08:26 UTC. | 4d89dff9cc4d7711 |
| VLT-092 | C | Owner decision 2026-11-06, OP "2", "The owner's allowlist never gates protocol classes". VO "Optional account protection": "never delays payments it owes to counterparties", and "A settlement to a locked owner stays in the vault". Changed: its watch excepts the repayment VLT-422 refuses from a locked account's own vault, and its tests add a repayment from a wallet while the payer's account is locked. Raised by the review of #4211; approved by the owner on 2026-12-08, 02:56 UTC. | 966507ab044f9ade |
| VLT-093 | N | New. The design thread's ruling of 2026-12-02 on the escape withdrawal under the limit: it pays at once and is counted. VLT-091 and VLT-050 for what else applies. Approved by the owner on 2026-12-02, 16:21 UTC. Changed: an escape of an asset with a price and none vouched for counts as the whole threshold and empties the vault's and the platform's room for that asset (OL "5"), raised by the third review of section 8. Changed with the owner's approval of 2026-12-07, 00:04 UTC. | d8affcc9aa23358c |
| VLT-094 | N | New. Owner decision 2026-12-02 (18:27 UTC): the owner may adjust the vault's own withdrawal limit; tightening applies at once and loosening waits. The vault's own threshold, delay and room. Approved by the owner on 2026-12-02, 18:28 UTC. | aec34d1c5fe2b2a3 |
| VLT-095 | N | New. Owner decision 2026-12-02 (18:27 UTC): the owner may adjust the vault's own withdrawal limit; tightening applies at once and loosening waits. Trusted withdrawal addresses. Approved by the owner on 2026-12-02, 18:28 UTC. | 59241286898b4dcb |
| VLT-096 | N | New. Owner decision 2026-12-02 (18:27 UTC): the owner may adjust the vault's own withdrawal limit; tightening applies at once and loosening waits. Raised by threat VLT-T47. Approved by the owner on 2026-12-02, 18:28 UTC. | d72dcd4d06a65204 |
| VLT-097 | N | New. Owner decision 2026-12-02 (18:27 UTC): the owner may adjust the vault's own withdrawal limit; tightening applies at once and loosening waits. A lock ends what waits, as VLT-414 states; each is asked for again. Approved by the owner on 2026-12-02, 18:28 UTC; the lock wording on 2026-12-03, 02:08 UTC. | 4e43159a38043ab1 |
| VLT-098 | N | New. Owner decision 2026-12-02 (18:27 UTC): the owner may adjust the vault's own withdrawal limit; tightening applies at once and loosening waits. The number of trusted addresses. Approved by the owner on 2026-12-02, 18:28 UTC. | 0c32ac440f446899 |
| VLT-100 | K | VO "Deposits, ownership, and free funds", first two items. PLT-012. Changed with section 5: a wallet may manage a second vault, one it owns by a replacement. Confirmed by the owner with section 5 on 2026-11-23, 01:42 UTC. | c88a158c48dd1a21 |
| VLT-101 | C | Kept: OP "3.7.1", OP "3.7.9", VO "Vault-owned authority and signed changes", first item. OP "3.7.5", first paragraph, and PD "4.7" for the holder's voice. Changed: the old line that a vault "takes instructions from one caller only" and "has no separate owner record" (VO "Deposits", fifth item) is dropped, because the later decisions gave the vault its own owner record. Changed with the owner's approval of 2026-11-22, 09:56 UTC. Changed with section 5: after a replacement the authority is the owner of VLT-455. Confirmed by the owner with section 5 on 2026-11-23, 01:42 UTC. Changed with section 7: no other caller chooses where an asset goes, and a step one of them may run pays only the payee the vault's own record names. Confirmed by the owner with section 7 on 2026-11-23, 06:03 UTC. | 4536903f1c32307d |
| VLT-102 | N | New. Raised by mistake VLT-M01; the conflict read. Approved by the owner on 2026-11-22, 09:56 UTC. | c99107d25b7c4953 |
| VLT-103 | K | OP "3.7.2", "One record, not two", which also names the pledged total. The market's lending figures are the instant market's ledger. | b6965fe0dbc6c969 |
| VLT-110 | K | OP "3.7.2", item 1. PR "Tracked Vault Holdings (every asset kind)" | 806601436e113d78 |
| VLT-111 | K | OP "3.7.2", item 1. PR "Depository Vault", for a reward and a payment put into the vault. The fee of a loan for one transaction: the one-transaction loan design, as VLT-043. Changed with section 7: it no longer says that section 7 adds ways of an arrival, for a recovery adds none. Confirmed by the owner with section 7 on 2026-11-23, 06:03 UTC. | 05dd51266043a1f4 |
| VLT-112 | K | OP "3.7.2", item 1, "It falls by a withdrawal or a new commitment", and item 4 for a repayment and a purchase paid from free balance, item 5 for an amount held in the paying vault. PR "Depository Vault", for a fee A payment under a standing commitment: the due-date plan design, "the payment reserve first, then other free vault balance". Changed with section 6: a scheduled payment lowers the free balance, and it cites VLT-325 and VLT-510 where it cited sections 4 and 6. Confirmed by the owner with section 6 on 2026-11-23, 05:16 UTC. Changed with section 7: the clawback and the sweep lower the free balance. Confirmed by the owner with section 7 on 2026-11-23, 06:03 UTC. | 1b3f389b219f9309 |
| VLT-113 | N | New. Raised by the security review. Approved by the owner on 2026-11-22, 09:56 UTC. Changed with section 4: the watch reads a multi-unit NFT's holding as VLT-354 states. Confirmed by the owner with section 4 on 2026-11-23, 01:42 UTC. | dd05c63d2f5139cb |
| VLT-114 | K | PR "Tracked-Holding Display and Utility Rule" | 3037e12193dac678 |
| VLT-115 | K | OP "3.7.2", item 1, for the releases and the adoption. PR "Depository Vault", for a cancelled payout. The return from the Ready balance: PR "Protected Account Mode". Changed with section 6: it cites VLT-512 and VLT-326 where it cited sections 4 and 6. Confirmed by the owner with section 6 on 2026-11-23, 05:16 UTC. | fe108fad7a22fea9 |
| VLT-116 | K | OI "Which vault makes the pull for a payer that is no party to the loan": a contract caller "may send the tokens to its vault's address in the same transaction and pay from free balance under its own call". | 75f65344f8772bf1 |
| VLT-120 | C | OP "3.7.2", item 3, first paragraph, and "The lien therefore records". Changed: a basket's lien names each of its assets with its amount, and a collateral lien records a loan-to-value limit for each (VLT-164). The basket collateral design (#4537). The owner approved on 2026-12-14, 16:15 UTC. Changed: each asset's limit as it opened or was added (VLT-165). The owner approved on 2026-12-15, 02:00 UTC. | 27d26f2de4d3efac |
| VLT-121 | C | OP "3.7.2", item 3, last paragraph: "A lien never opens on the Diamond's word alone". An open offer is named as a commitment drawn on, for a match with no owner present. A top-up from a loan reserve: OP "3.7.2", item 2 "Authorized earlier by the one then entitled". Changed with VLT-159: a lien also grows by a move under a shared top-up (#4534). Entered for the owner's confirmation. | 3960a6aa25ca0665 |
| VLT-122 | K | OP "3.7.3", "Each side's token" | fc1dffe3971f79c0 |
| VLT-123 | K | OP "3.7.3", "The paying side". The last sentence: OP "3.7.2", item 5, "An opening or a purchase that cannot be delivered reverts", with VLT-034. | 54c079146b594e20 |
| VLT-124 | C | OP "3.7.7". OP "3.7.3", "The paying side", last sentence. Changed: a basket slot fills only in the assets it names, each asset covering at the slot's limit for it, and a pair slot never fills a basket (VLT-164). The basket collateral design (#4537). The owner approved on 2026-12-14, 16:15 UTC. | 63f196214b7e59b1 |
| VLT-125 | K | OP "3.7.3", "The locking side" The release of an unbound lien cites VLT-131. | 7fbdf09a0ba23bab |
| VLT-126 | K | OP "3.7.3", last paragraph. | 946009d52d654a62 |
| VLT-127 | K | OP "3.7.2", item 3, last paragraph. Item 4: "So the principal a lien records as owed" | ee61a21f93b6ec0e |
| VLT-128 | C | OP "3.7.4", the row "A lien released into free balance", for a collateral lien. Changed: anyone running a shared top-up the holder turned on may release part of a loan's collateral lien, into the own lien of another loan that holder holds in the same vault (VLT-159). The design note on a shared top-up from spare collateral, and the security review's conditions on it (#4534). The owner approved on 2026-12-14, 15:01 UTC. | f589920c89cb408b |
| VLT-129 | K | OP "3.7.2", "A borrowing holds no lien" (ruled 2026-11-20) | 7c1a5ccc97cebe75 |
| VLT-130 | K | Same paragraph, its reason. Owner decisions 2026-11-19 and 2026-11-20 against a shared collateral holding. PLT-011. | 09677a800616ef9c |
| VLT-131 | K | OP "3.7.5", first paragraph. | 7b90ecf200a7ae14 |
| VLT-132 | K | OP "3.7.5", first item: "A lien's other side is replaced only by a record the leaving side made". | f07254535ee942f8 |
| VLT-133 | K | OP "3.7.5", second item. | aec6917c9303df79 |
| VLT-134 | K | OP "3.7.5", third item. | 8857bb088a7e6412 |
| VLT-135 | K | OP "3.7.5", fourth item. | 81330d2c9fc1fec6 |
| VLT-136 | K | OP "3.7.5", fifth item. | af602e8e954f18c2 |
| VLT-137 | K | OP "3.7.3", "A loan that pays off another". OP "3.7.2", item 4, the payment with two purposes. OP "3.7.7" | f688238fee0206e6 |
| VLT-138 | K | Same three places. | ecb9d022946ab557 |
| VLT-139 | K | OP "3.7.3", "An NFT rental". OI "The NFT rental", for the daily rent. | a653b9bc317fa40f |
| VLT-140 | C | OP "3.7.2", item 2, last sentence, and OP "3.7.4", the row on a mandate or a reserve: "the owner's own call". A loan reserve: PR "Standing Instructions", "The reserve belongs to whoever deposited it .. whether or not they still hold the position .. an extension draws only the current holder's reserve". Drawn only while its owner holds the token: the same line, the due-date plan design ("live for the current holder") and the exit instruction's skip "the holder is no longer the wallet that set it". Changed: the statement lists the commitments it covers. Entered for the owner's confirmation with this folder, under his approval of the section on 2026-11-22, 09:56 UTC. Changed again with section 5, and after its approval: after a replacement the holding of the wallet whose own vault it is counts as the owner's. The owner confirmed the clause with section 5 on 2026-11-23, 01:42 UTC; its present words, raised by the review of this folder, are entered for his confirmation with this folder. Changed with section 7: on a recovered account anyone may also release an amount set aside to lend. Confirmed by the owner with section 7 on 2026-11-23, 06:03 UTC. | 63f720ff9f9d8098 |
| VLT-141 | C | OP "3.7.2", item 2 (the lending mandate, a loan's two reserves) and "A borrowing holds no lien". Changed: an amount set aside to lend grows without its owner only by a renewal its commitment allows, from what its own loans returned, up to the most its owner named, before its end date. Raised by the vault's build (#3379); the owner approved on 2026-12-15, 11:36 UTC. | 391f4f33b7306d8d |
| VLT-142 | K | OP "3.7.4", the rows "A lien released into free balance", "A payment to the other side" and "What is left of a lien". OP "3.7.6". OI "The backstop's buyout". Changed with section 7: a recovery ends no collateral lien, so it is no longer named among the ways one ends. Confirmed by the owner with section 7 on 2026-11-23, 06:03 UTC. | 7ac02c727fc16d82 |
| VLT-143 | K | OI "The held-amount families" (the custody after a failed sale stays under the collateral lien) and "The backstop's buyout" (the split, the slice, valued once when the split is recorded). Changed: the record keeps the price read and the amount owed that the slice was valued against. Entered for the owner's confirmation with this folder, under his approval of the section on 2026-11-22, 09:56 UTC. Changed: it names VLT-178 among the statements to see, for a basket. The owner approved on 2026-12-21, 00:39 UTC. | 9e4830cd099b1fcc |
| VLT-144 | K | OI "The backstop's buyout", all of it. | a9d74d00dc452037 |
| VLT-145 | N | New. Raised by the conflict read. Approved by the owner on 2026-11-22, 09:56 UTC. Changed with section 4: it cites VLT-333 for the Ready balance. Confirmed by the owner with section 4 on 2026-11-23, 01:42 UTC. Changed: beyond its reserve, nothing is drawn while the borrower's side is newly held (VLT-157) or the account is locked (VLT-422). Raised by the review of #4211 (repaying from one's own vault). The owner approved on 2026-12-08, 01:51 UTC. | 3ea84a9598fca526 |
| VLT-146 | K | OI "The ceiling and the date", last sentence. `docs/DesignsAndPlans/LendingBalanceDesign.md` "6.2": who gives notice, the date as the earlier of the notice date and the term's end, what clears a notice, and that it is not withdrawn. | 5ed0056ef53f9e92 |
| VLT-147 | K | PR "Liquidation fallback": the collateral leaves the vault "only to settle the fallback (the lender claim, a retry, an internal match or the keeper backstop)", "or returns to the ordinary collateral lock if the borrower cures first"; "if the borrower adds collateral .. and the loan again satisfies the required LTV and Health Factor thresholds, the loan may continue as an active loan". Changed: a scaled slice is bounded by a ceiling the vault works out itself, the repayment of a split lien moved to VLT-155, and the cure to VLT-149. Entered for the owner's confirmation with this folder, under his approval of the section on 2026-11-22, 09:56 UTC. | d42a1ca3a096677b |
| VLT-148 | K | OI "The NFT rental", for the close. | 788dcaea90d33ad6 |
| VLT-149 | N | New id. The cure of a split lien, and collateral added short of a cure, moved here from VLT-147 with no change of rule. PR "Liquidation fallback": "if the borrower adds collateral .. and the loan again satisfies the required LTV and Health Factor thresholds, the loan may continue as an active loan". The owner approved these sentences in VLT-147 on 2026-11-22, 09:56 UTC. As a statement of its own it is entered for his confirmation with this folder. | f6c68ddd2eb91a74 |
| VLT-155 | N | New. The refusal of a part repayment while a lien is split, raised by the review of this folder and by the conflict read of VLT-147; mistake VLT-M51. PR "Liquidation fallback": the borrower "may still either add collateral or fully repay the loan". Entered for the owner's confirmation with this folder, under his approval of the section on 2026-11-22, 09:56 UTC. | 0851b0ee46f4f4a8 |
| VLT-156 | N | New. #4211, the builder's design for repaying and adding collateral from the holder's own vault, and the design ruling on it with its amendment after the security review. Approved by the owner on 2026-12-08, 01:51 UTC. | a67ba36bc4048e47 |
| VLT-157 | N | New. The wait and the lock apply to every step at the holder's own choice that pays the lender's side from the holder's vault, by its free balance or by a sale of the collateral. #4211, the builder's design for repaying and adding collateral from the holder's own vault, and the design ruling on it with its amendment after the security review. Approved by the owner on 2026-12-08, 01:51 UTC. Changed before it was merged: every such step waits by whatever route it is taken, a listing of NFT collateral named among them, and the steps that never wait are every step the platform takes to settle the loan, a periodic settlement included. Approved by the owner on 2026-12-08, 02:56 UTC. Changed: rent from a rental's prepayment paid before its day is such a step, and a rental's return, which pays only the rent then owed (VLT-148), and a day's rent never wait. Raised by the build of #4211; approved by the owner on 2026-12-08, 05:12 UTC. Changed: a sale of the collateral for another asset (the swap of a loan's collateral, #4191) is such a step, so it waits while the side is newly held and a lock refuses it (VLT-422). Raised by the build of #4211; the owner approved on 2026-12-09, 12:32 UTC. | 174b1b4bdab30364 |
| VLT-158 | N | New. #4211, the builder's design for repaying and adding collateral from the holder's own vault, and the design ruling on it with its amendment after the security review. Approved by the owner on 2026-12-08, 01:51 UTC. | 7c573c95e41cffc5 |
| VLT-159 | N | New. The design note on a shared top-up from spare collateral (#4534): part of one loan's collateral moves into another loan's own lien, on need only and down to the owner's keep level, and the source loan's lender is shown it. The security review's conditions on it. The owner approved on 2026-12-14, 15:01 UTC. | dd11132a8622028b |
| VLT-164 | N | New. The basket collateral design (#4537): a loan's collateral of two or three assets under one lien, each asset with its own amount and loan-to-value limit, its assets fixed while the loan is open, valued as the sum of each asset's value times its own limit, and no part release while any asset has no price or one the guard does not vouch for. The owner approved on 2026-12-14, 16:15 UTC. Changed: an asset may be added while the loan is open as VLT-165 allows, up to three, and a loan with one collateral asset becomes a basket that way. The owner approved on 2026-12-15, 02:00 UTC. | f3635cdd8f220f94 |
| VLT-165 | N | New. The owner approved adding a collateral asset to a live loan on 2026-12-15 (01:51 UTC): only the borrower's side's holder adds one, of an asset the lender's side accepts for adding, under that loan's lien alone. The security review's conditions (01:58 UTC) are in its text: the vault verifies the holder's own call, one exact pull from a wallet, a calm pair at the add, and no part release until the next two hourly checkpoints are calm. The design note of 2026-12-15 is its source (#4537). The owner approved the text on 2026-12-15, 02:00 UTC. Changed: the wait after an add ends once the pair is calm on two hourly checkpoints both written after it, where before it could last for good if a checkpoint was not calm; the security review confirmed the full calm test and that each add starts the count again. The owner approved on 2026-12-15, 02:08 UTC. | d1ca6ab5a085fd84 |
| VLT-166 | N | New. The owner-run bridge of #4534: the owner of a group of loans funds the group's collateral reserve from their own vault's free balance, which does not leave the vault, with the Ready balance only on a protected account. A loan's payment reserve stays funded from a wallet only, because a draw on it pays the lender's side without the wait of VLT-157: the builder's design note on #4534 and the design ruling on it. The owner approved the text on 2026-12-20, 04:00 UTC. | 1706c8197aa23e80 |
| VLT-167 | N | New. The refill of #4534 (folded in from #4722): anyone may refill a group's collateral reserve from the owner's vault under the owner's rule while the reserve is below its trigger, by the least of four limits, at most once in the refill spacing and not within it after an unlock, never while the account is locked, for nothing, and before any shared top-up. The security review confirmed the limits and their reading at run time. The owner approved the text on 2026-12-20, 04:00 UTC. Changed: only a refill that would move an amount holds back a shared top-up. Raised by the review of the text's pull request; the owner approved on 2026-12-20, 04:40 UTC. | 4d6180295c3bee7c |
| VLT-168 | N | New, with VLT-167: what the owner's signed refill rule names, that the owner may withdraw it at any time, and when it ends. A lock does not end it (VLT-425): the security review accepted that, on condition that a change of the owner wallet or a signer, a clawback and an escape withdrawal each end it, and that no refill runs while locked or within the spacing after an unlock. The owner approved the text on 2026-12-20, 04:00 UTC. | 19f59bf8d5a547a5 |
| VLT-169 | N | New. Grouping the loans one transaction opens (#4786, from the grouped-opening brief `docs/DesignsAndPlans/Alpha06GroupedOrigination.md`, whose native engine was not taken): the loans opened for one holder in one transaction may join one group in that transaction, the group the transaction opened or a fresh one, never an older group, copying nothing, all or none. VLT-129 is unchanged: each loan keeps its own lien. The owner approved the text on 2026-12-20, 11:18 UTC. Changed: only the loans and the group that the holder's own steps opened count, and what anyone else's step opens for the holder in that transaction stays out (#4786). The owner approved on 2026-12-22, 08:54 UTC. | 34efba9578f4a7e1 |
| VLT-177 | N | New, with VLT-168: a refill rule is refused when it is recorded with its trigger not below its target, a limit of zero, an end date already passed, or a group that is not the signer's. Raised by the refill's brief (`docs/DesignsAndPlans/Alpha06BoundedAutomation.md`, adopted for #4534 part 3). The owner approved the text on 2026-12-20, 11:18 UTC; the "Refused as" and "Refused for" lines are form only. | ac3cf034ac13f1c7 |
| VLT-178 | N | New. A basket's close-out in kind (#4537 part C4): the split is final, since no retried sale, internal match, cure or repayment is offered for a basket; in the call that records it the treasury's share of each asset leaves and the rest is released, so a lender who never claims holds up no one else; only the lender's side's slice waits under the lien for its holder's claim, and an asset whose token refuses a move stays recorded. The lien model gains the step and its refusals. The owner approved the text on 2026-12-21, 00:39 UTC. Changed: a rest owed to a flagged holder also stays under the lien (PLT-062), and each item leaves only at a claim by the holder of the side it is owed to, never past the record; the lien model gains the release of a held rest and its refusals. The owner approved on 2026-12-21, 01:22 UTC. | 956b0e02dd7bc42e |
| VLT-179 | N | New. The lowest liquidity tier an asset may have to enter a basket (#4537, card #4829): asked when an offer or slot names basket assets, at each fill and at an add, never on an open loan; a narrowing refuses a later fill of an offer or slot posted before it. Governance widens it after the delay of the setting; governance or the pauser narrows it at once (PRM-133). The lien model names it on Record and Add to it. The owner approved the text on 2026-12-21, 00:52 UTC. | a7a2add7307cebd5 |
| VLT-150 | K | OP "3.7.2", item 4, first paragraph. The backstop's vault as a payer: OI "The backstop's buyout" "The backstop's fixed address": as a lender the backstop acts through an ordinary vault it owns (VLT-210, the re-read's E1). | 60aa67d617db94ce |
| VLT-151 | K | OP "3.7.2", item 4, "The purpose is set by the paying vault". | 20ddbb8a46e333f5 |
| VLT-152 | K | OP "3.7.2", item 5, last sentence. | f647cca085b0b246 |
| VLT-153 | K | OP "3.7.2", item 4, first paragraph, from "What arrives is held for the position" | 96a6ebc0bd1f8e83 |
| VLT-154 | K | PD "4.1" and "4.2": what is released to a position's holder goes to the holder's vault. OP "3.7.2", item 4, names purposes only for a payment for a position, so a release carries none. | 04284a17f34193db |
| VLT-160 | N | New. Raised by mistake VLT-M13. Approved by the owner on 2026-11-22, 09:56 UTC. | f85698653abdca56 |
| VLT-161 | K | VO "Deposits", third item: a vault may deliver an NFT to another vault and "this does not open receipt to arbitrary senders". OP "3.7.1", "An NFT is sent, never pulled", for the owner's own send. OI "The receive hooks", for the listing-locker and the rental return. Mistake VLT-M12. Changed with section 4: from the vault's own listing-locker, only the return of a listed lot up to the lot left is tracked. Confirmed by the owner with section 4 on 2026-11-23, 01:42 UTC. | 0cedca58c0b2d762 |
| VLT-162 | K | PR "Tracked Vault Holdings" and "Adopting and Disowning Untracked Assets". Changed with section 4: anything else from the vault's own listing-locker arrives untracked. Confirmed by the owner with section 4 on 2026-11-23, 01:42 UTC. | 6cc10b5335991b8d |
| VLT-163 | N | New. Raised by mistake VLT-M11. Approved by the owner on 2026-11-22, 09:56 UTC. | 8a5a95d081ce919e |
| VLT-170 | K | PR "Adopting and Disowning Untracked Assets". VO "Adopting or disowning an untracked asset", first two items. | f381a4c83a522c7b |
| VLT-171 | K | PR same paragraph: "An adoption can never exceed the untracked part". VO same section, third item, for the wrong standard. Mistake VLT-M38. | 5437cbaa16f5cb61 |
| VLT-172 | K | PR "Sanctions-Aware Adoption": "an unset, unavailable or failing list refuses the adoption". Mistake VLT-M40. | 01500078b2a9fa8f |
| VLT-173 | K | PR "Sanctions-Aware Adoption", from "A flagged source credits nothing". Mistake VLT-M39. Changed: the ban stops none of the steps that pay the account's recovery address (VLT-624); the code follows in #4379. Raised by the vault's tag pass; the owner approved on 2026-12-09, 08:26 UTC. | 060d552789163728 |
| VLT-174 | N | New. Raised by mistake VLT-M41. Approved by the owner on 2026-11-22, 09:56 UTC. | a17cadc364f885b9 |
| VLT-175 | C | Old: VO "Adopting or disowning", second item: "A replaced account cannot currently adopt", which the same line calls a gap. Changed to: the owner wallet in force may adopt. Changed with the owner's approval of 2026-11-22, 09:56 UTC. | bde7bd180de491af |
| VLT-176 | K | PR "Adopting and Disowning", last sentence. VO same section, last item. | a85f29596bb1196f |
| VLT-180 | K | VO "Vault-owned authority and signed changes", first and second items. OP "3.7.9" | fe1a325a5d51814c |
| VLT-181 | K | OP "3.7.1", first paragraph and the table. VO same section, first item. | e7e444fd970236fd |
| VLT-182 | K | OP "3.7.1", "An NFT is sent, never pulled" | c5356fe667e21eec |
| VLT-183 | K | VO same section, first item: "can be voided". PR "Protected Account Mode", first paragraph. Mistake VLT-M32. | d86a826ec77e7df3 |
| VLT-184 | K | VO same section, third item. Changed: a lock alone is never refused for the platform's side; the vault applies it and that side follows whole when brought in line (VLT-710), raised by the second review of section 8. Changed with the owner's approval of 2026-12-06, 23:58 UTC. | 5b13d6a8e0188834 |
| VLT-185 | C | OP "3.7.5", first paragraph: a lien's "actions need the new holder's authorization". Its first item: a record "accepted only from the replaced token's holder or that holder's genuine vault". PD "4.7". The three forms are written here: the sources give the rule and not the form. Changed with the owner's approval of 2026-11-22, 09:56 UTC. Changed with section 5: once the holder's wallet was replaced, the key is the owner the holder's own vault records. Confirmed by the owner with section 5 on 2026-11-23, 01:42 UTC. | 36d953e6b20ac6cb |
| VLT-200 | N | New. Raised by mistake VLT-M03; the conflict read. Approved by the owner on 2026-11-22, 09:56 UTC. Changed with section 5: a wallet's own vault is the one its address gives, and one owned by a replacement is a second one. Confirmed by the owner with section 5 on 2026-11-23, 01:42 UTC. Changed again after that approval: wherever a statement speaks of a wallet's, a holder's or a caller's vault, it means its own vault. Raised by the review of this folder. Entered for the owner's confirmation with this folder. | cebf04bb4ed190f3 |
| VLT-201 | K | OI "Which vault makes the pull": "A vault's address is known before the vault exists". VO "Vault-owned authority and signed changes": the address follows from the first owner. OP "3.7.9": a replacement owner wallet controls the same vault. | 57be11f861062259 |
| VLT-202 | N | New. Raised by the conflict read. Approved by the owner on 2026-11-22, 09:56 UTC. | 96afdd3838e1ba1c |
| VLT-210 | K | OP "3.4". The sentence on the backstop's vault: OI "The backstop's buyout", "at its address fixed in the vault code" The address half: OP's build notes for #3393 and VO, "Its address is derived from its original owner, so a forged owner record in an unrelated look-alike vault cannot qualify that vault as a protocol payee". | 191a414cff943376 |
| VLT-211 | K | OP "3.4", last two sentences. OP "7", the stated residual. | 18fad7de7a67904b |
| VLT-212 | K | OI "The backstop's buyout", "at its address fixed in the vault code". PR "Backstop": it "holds it in its own isolated vault", lends from its first slot, and its claim "pays its vault". The treasury's vault: the owner's answer of 2026-11-22 09:16 UTC, a treasury vault with its own code. Its own rules are owed to the fee domain. | c848a31baa7a997f |
| VLT-220 | C | VO, third item VO: "no part of the Diamond can change". What the platform can do at the registry: the version registry's design (#3204), its request, capped raise and void entries. Changed by the owner's answer of 2026-11-22 11:03 UTC on the unit of account design: the fourth thing the platform can do at the registry, and the one thing the registry reads of the platform's. | 37d65bd59ed8bb33 |
| VLT-221 | K | VO, third item: "no vault is ever left on old code because nobody upgraded it" | a714ec684e30aa76 |
| VLT-222 | C | VO, fourth item One change at a time, anyone applying a change that has waited, and governance's own cancel: the version registry's design (#3204). Changed by the owner's answer of 2026-11-22 11:03 UTC on the unit of account design: the change that retires a price guard is applied by the replacement step alone. | 54050b32ee296c6b |
| VLT-223 | K | VO, fourth item and last item. | c4b972924414bfbd |
| VLT-224 | C | VO, fourth item, last sentence The successor the pauser names, and either kind of pause: the version registry's design (#3204), "3.3". "At least the wait earlier": PR "Moving the treasury is a vault code change" (#3436). Changed by the owner's answer of 2026-11-22 11:03 UTC on the unit of account design: the successor names the platform's price guard and no other. | b1655f553f8b07e4 |
| VLT-225 | K | VO, fourth item, read with the last: both routes move vaults only onto code that was registered for the full wait. | 5eb0dd2f76a098de |
| VLT-226 | C | VO, fifth item ("A revoked version is never restored") and seventh ("Every code version preserves the append-only vault layout"). That a version must report itself as vault code: the version registry's design (#3204). Changed: the most live versions [PRM-008], so the change that retires a price guard walks a bounded number. Follows from VLT-229. Changed with the owner's approval of 2026-11-22, 09:56 UTC. | 526c6958dd769d33 |
| VLT-227 | N | New. Raised by the conflict read. Approved by the owner on 2026-11-22, 09:56 UTC. | 226f55b5d5e3fde8 |
| VLT-228 | N | New. Raised by threat VLT-T30; the conflict read; the owner's answer of 2026-11-22, 11:03 UTC, on the design `docs/DesignsAndPlans/UnitOfAccountChangeDesign.md`. Approved by the owner on 2026-11-22, 11:03 UTC. | 60c45c8a9d768131 |
| VLT-229 | N | New. Raised by the conflict read; the owner's answer of 2026-11-22, 11:03 UTC, on the design `docs/DesignsAndPlans/UnitOfAccountChangeDesign.md`. Approved by the owner on 2026-11-22, 11:03 UTC. | b8340e59c4962b8b |
| VLT-230 | K | VO, fifth item. Mistake VLT-M37. | 0f8e2b63b558db2f |
| VLT-231 | C | Mistake VLT-M37, "A version that is not live is refused". Changed: a version registered less than the vault code wait ago is refused too. PR lets a pin name "any registered, non-revoked version". Changed with the owner's approval of 2026-11-22, 09:56 UTC. | 3d71ca85277eb99e |
| VLT-232 | K | VO, sixth item No delay applies at once and anyone applies after a delay: the registry's design (#3204). A pin change as a safety setting that stays open in a pause: P1, point 5, approved 2026-11-22. | 06010c2401f40ed0 |
| VLT-233 | K | VO, sixth item: "a pending pin change can be cancelled, and none is accepted while the account is locked". The registry's design (#3204): one pending pin change per vault, a signer's cancel, "Entering or leaving protected state voids everything pending" (owner decision 2026-11-07), and a pending pin whose target is revoked lapses. | e971440ea8cde7db |
| VLT-234 | N | New. Raised by the conflict read; the owner's answer of 2026-11-22, 11:03 UTC, on the design `docs/DesignsAndPlans/UnitOfAccountChangeDesign.md`. Approved by the owner on 2026-11-22, 11:03 UTC. | 48391178cc581617 |
| VLT-240 | K | OP "3.6", its superseding note, and B1: the endpoints a vault may pay or approve are constants in its own code. | 4976833482ce13c9 |
| VLT-241 | C | B1, the earlier conduits a version may list. Changed by the owner's answer of 2026-11-22 11:03 UTC on the unit of account design: a version lists no earlier price guard and names one. B1 let a version list earlier price guards too. | 3e2e9226b19f1032 |
| VLT-242 | K | PR "Treasury": the vault code is the only place the treasury is named (#3569) | 889cf4c33553c03e |
| VLT-243 | K | Same paragraph: a fee is never sent to an empty address. | 11dfb90a53b5bb19 |
| VLT-244 | K | VO, fourth item, read with VLT-224: a registered version can take effect at once in a pause. The launch check is owed to the deploy domain "Registered at least the wait earlier, and not revoked". | 2d2aa84f5a793008 |
| VLT-245 | N | New. Raised by the owner's answer of 2026-11-22, 11:03 UTC, on the design `docs/DesignsAndPlans/UnitOfAccountChangeDesign.md`. Approved by the owner on 2026-11-22, 11:03 UTC. | b9ee2175e0dec5da |
| VLT-246 | N | New. Raised by threat PRC-T20. Approved by the owner on 2026-11-22, 14:31 UTC. | b9e1d78aa7928e20 |
| VLT-300 | K | VO "Deposits, ownership, and free funds", first item. How each kind of asset arrives: VLT-081, VLT-116 and VLT-161, approved. The first deposit creating the vault: VLT-200. | bfa890c7e8badfbf |
| VLT-301 | N | New. Raised by mistake VLT-M04. Approved by the owner on 2026-11-23, 01:42 UTC. | d6b77967f635c02a |
| VLT-302 | N | New. Raised by mistake VLT-M05. Approved by the owner on 2026-11-23, 01:42 UTC. Changed after the approval: the refusal is of a deposit the vault takes, and a contract owner's send inside its own step is booked as a deposit under VLT-116 and needs no permit. Raised by the review of this folder. Entered for the owner's confirmation with this folder. | 9a2879ec76c547bf |
| VLT-303 | N | New. Raised by mistake VLT-M06. Approved by the owner on 2026-11-23, 01:42 UTC. | 963d84f6788e25df |
| VLT-304 | N | New. Raised by mistake VLT-M07. Approved by the owner on 2026-11-23, 01:42 UTC. | 3a9a7e0beaa0014f |
| VLT-305 | N | New. Raised by mistake VLT-M09. Approved by the owner on 2026-11-23, 01:42 UTC. | c8ccff09c4a0fe2a |
| VLT-306 | C | PLT-040, PLT-050, PLT-060, PLT-065 and PLT-071, applied to a deposit. PR "Sanctions Oracle Availability". PR "Terms Acceptance Enforced by the Contracts": "A vault deposit, a vault opening and an account-safety setting are not checked either". VO "Optional account protection" says a deposit remains subject to the Terms, which is out of date against PR and PLT-071.  Changed: a deposit is refused while the screen cannot be read, following the first sentence of PLT-065 as the owner approved it on 2026-12-02 06:40 UTC. | e4145224b1192a98 |
| VLT-320 | C | Kept: VO "Ready balance (protected accounts)", first, second and sixth items. RB "3", rule 9 (no automatic refill). Changed: RB "3", rule 1, makes the Ready balance a mark on the free balance, read each time. The approved statements VLT-014, VLT-112 and VLT-115 hold it apart from the free balance, and this section follows them. A free balance that fell below the mark and rises again does not bring the Ready balance back. Changed with the owner's approval of 2026-11-23, 01:42 UTC. | 5dd290a1a69ec04e |
| VLT-321 | C | VO "Ready balance", first item. RB "2", the table of spends. Changed: five such steps, with a repayment and collateral added from the vault (#4211). The owner approved on 2026-12-08, 01:51 UTC. Changed: six such steps, with a group's collateral reserve funded from the vault (#4534). Raised by the review of the text's pull request; the owner approved on 2026-12-20, 04:40 UTC. | 328e2803cbe5a87c |
| VLT-333 | C | RB "2", the table of spends, for the three steps and for why a renewal's charge beyond the reserve is held to the Ready balance. Where a draw goes: VLT-121 and VLT-151, approved. Changed: five steps, adding a repayment from the vault (VLT-156) and collateral added from the vault (VLT-158), with where each draw goes (#4211). The owner approved on 2026-12-08, 01:51 UTC. Changed: six steps, adding a group's collateral reserve funded from the vault by its owner or under a refill rule (VLT-166, VLT-167), which draws into the group's reserve (#4534). Raised by the review of the text's pull request; the owner approved on 2026-12-20, 04:40 UTC. | 7d5ee9fe8b0927c8 |
| VLT-322 | C | RB "3", rule 6. Changed: a repayment or collateral added from the vault is refused the same way (#4211). The owner approved on 2026-12-08, 01:51 UTC. | eeb827afa610e539 |
| VLT-323 | C | Kept: RB "2", "Not covered, with the reason", which names the fee paid from the vault in the platform's token. Changed: under RB "3", rule 1, what a fee took from the Ready balance comes back when the free balance rises. Held apart, it does not. Changed with the owner's approval of 2026-11-23, 01:42 UTC. | c75e1902d7c9834c |
| VLT-324 | K | VO "Ready balance", second item. RB "3", rule 4. | b1b1c86736cd1391 |
| VLT-325 | C | Kept: VO "Ready balance", second item. RB "3", rule 2. Mistake VLT-M22. Changed: under RB "3", rule 1, a move that came to count for more than was free keeps counting up as the free balance rises. Held apart, it is fixed at the moment it comes to count. Changed with the owner's approval of 2026-11-23, 01:42 UTC. | 3cd5e8cc53f20a55 |
| VLT-326 | K | VO "Ready balance", second item. RB "3", rules 2 and 3. Open in a pause: follows from VLT-014 and VLT-091 (the escape withdrawal reaches only the protected balance), as VLT-183 keeps a void open. | d80ecc11b9f8d0fa |
| VLT-327 | K | VO "Ready balance", third item. RB "3", rule 5. Changed with section 6: it cites VLT-500 where it cited the payout of a protected account in the owed form. Form only, entered with section 6, which the owner approved on 2026-11-23, 05:16 UTC. | 3451ae3827d0c49d |
| VLT-328 | K | VO "Ready balance", fourth item. RB "3", rule 7. VLT-184 for the one transaction. Changed: the return happens with the platform's side of the change (VLT-184), where it said in the same transaction, with the lock's exception. Changed with the owner's approval of 2026-12-06, 23:58 UTC. | 3ada11a24cad85cb |
| VLT-329 | K | VO "Ready balance", fifth item. RB "3", rule 8. | e320472424be4bf4 |
| VLT-330 | K | VO "Ready balance", fifth item. RB "3", rule 8. | a7d76f6775d77ea8 |
| VLT-331 | K | RB "3", rule 8, for the bounds. Mistake VLT-M23. | cccf65fcd3063287 |
| VLT-332 | K | VO "Ready balance", seventh item. RB "5" | 174183f08c4a6642 |
| VLT-350 | K | OP "3.5", item 3: a listing of a multi-unit NFT first moves exactly the listed id and amount out of the vault, against its lien, into a minimal contract for that one listing, created by the vault with a known code hash. The design names that contract with another word. | c85efde29029f7f0 |
| VLT-351 | K | OP "3.5", item 3: the contract holds nothing else, and it is the listing's offerer. OP, the build notes on spender rights and on order signatures, for the conduit and for whom the contract answers. VLT-066, VLT-067. | bc7c8acb0c64ac2c |
| VLT-352 | K | OP "3.5", item 3: "On cancel or expiry it returns what is left to the vault, which re-opens the lien for it". The lien is stated as never leaving the lot (VLT-350), which is the same outcome in the approved words of VLT-061. Refused by no condition: follows from PLT-041, since a full repayment in a pause ends the lien. | 698fb14812698654 |
| VLT-353 | N | New. Raised by mistakes VLT-M48, VLT-M50. Approved by the owner on 2026-11-23, 01:42 UTC. | 71f28dd6b93b26f0 |
| VLT-354 | K | The reading of what a vault holds of a multi-unit NFT is written once here, for VLT-011, VLT-038, VLT-113 to VLT-115 and VLT-162. OP, the build notes, "The free-balance check reads the tracked holding for NFTs": a lot in the vault's own listing-locker is still the vault's and still under its lien. VLT-014 and VLT-013 for the withdrawal. Mistake VLT-M47. | 46ac393f8ccdeaa1 |
| VLT-355 | N | New. Raised by mistake VLT-M49. The listing-locker obeying only its vault: OP "3.5", item 3. Naming the true source: VLT-170 and VLT-173. Approved by the owner on 2026-11-23, 01:42 UTC. | f2d2e0598142f49a |
| VLT-400 | K | VO "Optional account protection", first item. VO "Recovery address and clawback", first item, and RA "3.5": switching on needs a recovery address set, in force or waiting. The pin delay: VLT-232. Mistake VLT-M33. Changed with section 6: it cites VLT-500 where it cited the payout of a protected account in the owed form. Form only, entered with section 6, which the owner approved on 2026-11-23, 05:16 UTC. Changed with section 7: it cites VLT-600 where it cited it in the owed form. Form only, entered with section 7, which the owner approved on 2026-11-23, 06:03 UTC. | a50478b8fd1739c0 |
| VLT-401 | K | VO "Optional account protection", first item, for the bounds. RA "3.5". Mistake VLT-M25. | 07546a98967e2e47 |
| VLT-402 | C | VO "Delayed changes and account replacement", first item. Mistake VLT-M26. Changed: a change that already waits takes the longer of its own wait and a delay raised since, which no document states. Raised by the security review. Approved by the owner on 2026-11-23, 01:42 UTC. | 96209409eee84539 |
| VLT-403 | K | VO "Delayed changes and account replacement", first item. RA "3.4": switching off removes the signers and keeps the address. VO "Recovery address and clawback": never on a recovered account. Changed with section 6: it cites VLT-515 where it cited the payout queue in the owed form. Form only, entered with section 6, which the owner approved on 2026-11-23, 05:16 UTC. Changed with section 7: the recovery address in force stays set, a setting or a change of it that waits ends, and it cites VLT-630 where it cited a recovered account in the owed form. Confirmed by the owner with section 7 on 2026-11-23, 06:03 UTC. Changed: it is refused for good on an account whose owner wallet was replaced, as built (the account's payouts keep their protection, VLT-454), and the Ready balance model's refusal row says so. Raised by the vault's refusal tests; the owner approved on 2026-12-09, 03:29 UTC. Changed: once it is applied the account has no destinations, and a replacement of the owner wallet that waits ends, as built. Raised by the vault's refusal tests; the owner approved on 2026-12-09, 04:19 UTC. | c1f0a8f07053d57c |
| VLT-410 | K | VO "Delayed changes and account replacement", first item. The list is gathered from VO "Optional account protection", VO "Ready balance" and the position move's item. Changed with section 6: switching co-signing off, and setting a scheduled payment or a change that can make it pay more, are loosening changes. Confirmed by the owner with section 6 on 2026-11-23, 05:16 UTC. Changed with section 7: switching the recovery claim on, and shortening its wait, are loosening changes. Confirmed by the owner with section 7 on 2026-11-23, 06:03 UTC. | f3a2fe4237a9ba4f |
| VLT-411 | C | VO "Delayed changes and account replacement", first item: "may be cancelled meanwhile", "A matured addition expires if not applied within one further delay". VO states the lapse for an addition and for the position move. Here it holds for every loosening change, measured by the delay in force when the wait ended. Changed with the owner's approval of 2026-11-23, 01:42 UTC. | 9723687f60bcd6fc |
| VLT-412 | K | VO "Delayed changes and account replacement", first item. VLT-184, approved. | de284afe31f5fb11 |
| VLT-413 | N | New. Raised by mistake VLT-M28, the conflict read and the security review. An unlock stays open in a pause so that VLT-091 keeps its promise to a locked account. A void in a pause: VLT-183. The Ready balance in a pause: VLT-326. Approved by the owner on 2026-11-23, 01:42 UTC. | da004225c033e313 |
| VLT-414 | N | New. Raised by threat VLT-T39 and the security review. VO "Vault-owned authority and signed changes": "Each lock cancels the work pending at that lock. A later unlock cannot revive it". VLT-184. Approved by the owner on 2026-11-23, 01:42 UTC. Changed with section 7: a lock ends a recovery address or a change of it that waits, and a recovered account's change of its recovery address comes into force while it is locked. Confirmed by the owner with section 7 on 2026-11-23, 06:03 UTC. | 4771f925f0b137d6 |
| VLT-420 | C | VO "Optional account protection", second item. VO "Vault-owned authority and signed changes" for the relayed signature. RA "2", the decision of 2026-11-18, for an approval that can only lock. Changed: a keeper whose address governance has stopped for every account cannot lock (#4325). The owner approved on 2026-12-07, 15:02 UTC. | 0803792f6d43b6b4 |
| VLT-421 | K | VO "Optional account protection": "A lock cancels queued payouts, applies the position-NFT holder lock, and blocks new payouts and positions". VLT-184 and VLT-328, approved. Mistake VLT-M30. Changed with section 6: a lock ends every scheduled payment (VLT-543), and it cites VLT-513 where it cited the payout queue in the owed form. Confirmed by the owner with section 6 on 2026-11-23, 05:16 UTC. Changed: what a lock ends is applied with the platform's side of the lock (VLT-184), where it said in the same transaction, with the lock's exception. Changed with the owner's approval of 2026-12-06, 23:58 UTC. | fcf44a02876a45a5 |
| VLT-422 | C | VO "Optional account protection", the lock's item. The four steps not refused, and the refusal of a part release of collateral and of a deposit into the Ready balance, are stated nowhere: the conflict read and the security review. Changed: each step of VLT-157 and collateral added from the account's own vault are refused while it is locked (#4211). The owner approved on 2026-12-08, 01:51 UTC. Changed: a reserve funded from the account's own vault, by its owner or under a refill rule, is refused while it is locked, and funding a loan's reserve from a wallet stays open (#4534); the owner approved the text on 2026-12-20, 04:00 UTC. | db52dc922fe2682c |
| VLT-423 | C | VO "Optional account protection": "It does not block loan servicing. A settlement to a locked owner stays in the vault instead of preventing settlement". LK for the setting that keeps running. Changed: what a wallet pays and every default, liquidation and claim stay open; only the steps of VLT-422 that draw on the locked account's own vault (a payment, or collateral added from it) or sell its collateral at its own choice are refused, and a setting keeps running drawing on its reserve (#4211). The owner approved on 2026-12-08, 01:51 UTC, and the words on collateral added from the vault on 2026-12-08, 03:00 UTC. Changed: the steps refused name a reserve funded from the locked account's own vault (#4534); the owner approved the text on 2026-12-20, 04:00 UTC. | 81eddbe6145acccd |
| VLT-424 | K | VO "Optional account protection": "The owner may ask to unlock, which waits the delay". RA "2", the decision of 2026-11-18: a lock stays firm, no lock lapses by time, and the clawback is the exit. Mistake VLT-M30. Changed with section 7: it cites VLT-620 where it cited it in the owed form. Form only, entered with section 7, which the owner approved on 2026-11-23, 06:03 UTC. | 7e5d18a981a67103 |
| VLT-425 | K | LK, whole. | 7e4f3078d484b79d |
| VLT-430 | K | VO "Optional account protection", second item. RA "3.5". Mistake VLT-M29. Changed with section 7: it cites VLT-600 where it cited it in the owed form. Form only, entered with section 7, which the owner approved on 2026-11-23, 06:03 UTC. | 4c4f5c135a7a186d |
| VLT-431 | K | VO "Optional account protection", second item. VO "Delayed changes and account replacement", second item, for the majority. VLT-326. Changed with section 6: a signer may also co-sign the setting of a scheduled payment or a change that can make it pay more, and end one, and it cites VLT-512 for the cancel of a payout. Confirmed by the owner with section 6 on 2026-11-23, 05:16 UTC. Changed with section 7: a signer may also cancel a waiting change of the recovery address or an open recovery claim, and claw the account back; a signer moves value only by the clawback. Confirmed by the owner with section 7 on 2026-11-23, 06:03 UTC. | 3eefe1e4a43001ff |
| VLT-440 | K | VO "Optional account protection", second item. VO "Vault-owned authority and signed changes": "The vault enforces its destinations and lock independently". VLT-050, VLT-180. Mistake VLT-M27. | f120e009d0612693 |
| VLT-441 | K | VO "Optional account protection", third item. Changed with section 6: it cites VLT-520 where it cited co-signing in the owed form. Form only, entered with section 6, which the owner approved on 2026-11-23, 05:16 UTC. | b960170449f11af3 |
| VLT-442 | K | VO "Optional account protection", fourth item. | 8d91d3e2b7ecd1fc |
| VLT-450 | C | VO "Delayed changes and account replacement", second item, and its item on an owner-proposed replacement. Mistake VLT-M31. Changed: that the new wallet completes it with its own key, and that it lapses, is stated nowhere. Raised by the conflict read. Approved by the owner on 2026-11-23, 01:42 UTC. | eddf2c5921292d31 |
| VLT-451 | K | VO "Delayed changes and account replacement": "An owner-proposed replacement is cancelled by a lock. While a signer holds a lock, only a signer can cancel the replacement". Mistake VLT-M31. | f05d99f0c90ad07f |
| VLT-452 | K | VO "Delayed changes and account replacement", second and third items. VLT-180, VLT-181. Changed with section 6: every destination is removed at completion, and every payout that waits is cancelled. Raised by the conflict read and agreed by the security review. Confirmed by the owner with section 6 on 2026-11-23, 05:16 UTC. | 011d2497862f4417 |
| VLT-453 | N | New. VO names the cool-down ("once the replacement and its cool-down are complete") and states neither its length nor what it refuses. Approved by the owner on 2026-11-23, 01:42 UTC. | 8b13e19e164ea273 |
| VLT-454 | K | VO "Delayed changes and account replacement": "The old wallet holds positions it can no longer use". Mistake VLT-M43. Changed after the approval: the account's position tokens are those held by the wallet whose own vault the account is, so a later replacement never holds fast another wallet's tokens. Raised by the review of this folder. Entered for the owner's confirmation with this folder. | 3b5ca81d38615d6e |
| VLT-455 | K | VO "Delayed changes and account replacement": "Who may act on a position is its holder's manager", and "managing one's own recovered position earns no keeper reward". It adds a case to VLT-185. | 0cd30abdb5f837d2 |
| VLT-456 | K | VO "Delayed changes and account replacement": "A replaced account's open offers can only be cancelled". VO "Optional account protection": "A locked or replaced account cannot post it". That a replaced account opens no position is gathered from both. That it takes no deposit is stated nowhere. Changed with section 6: a replaced account adds no destination. Raised by the conflict read and agreed by the security review. Confirmed by the owner with section 6 on 2026-11-23, 05:16 UTC. | 8612039d74cef483 |
| VLT-457 | C | VO "Delayed changes and account replacement", the position move, the owner's decision of 2026-11-18. Mistake VLT-M44. Changed: it states that a flagged wallet cannot run the move, which the section's table of outcomes already said. Approved by the owner on 2026-11-29, 09:31 UTC, with the glossary. | e0aa180d1dcba307 |
| VLT-458 | K | VO "Delayed changes and account replacement", the position move. VO "Recovery address and clawback" for a recovered account. Mistakes VLT-M45 and VLT-M46. Changed with section 7: it cites VLT-630 where it cited it in the owed form. Form only, entered with section 7, which the owner approved on 2026-11-23, 06:03 UTC. | 22ecec699666090d |
| VLT-459 | K | VO "Delayed changes and account replacement", the position move, its last sentence. | f0fb4465c3c8c670 |
| VLT-460 | C | PT "1" stated a rule that refused an owner's step above a value until the account had decided on protection. The owner took that rule out of the platform on 2026-11-08: the asking and its record are the app's. The statement keeps what is left for the vault. | e8cb64271842b149 |
| VLT-470 | K | VO "Optional account protection": "NFT protection is the position-NFT contract's holder lock", "there is no queue of NFT transfers", "The owner may ask to unlock, which waits the delay, without disabling the account's other protection". The owner's choice of 2026-11-19: the lock is a choice of its own, offered already chosen when protection is switched on. | 1e8e41c9e7ebfc94 |
| VLT-500 | K | PR "Protected Account Mode", first item: every payout to the owner's own wallet waits the delay, and a payment to the owner's wallet from elsewhere is credited to the vault. VO "Optional account protection", first item. PD for the routes left. PR "Escape Route During a Long Pause" and VLT-091 for the escape. SP 2 for a scheduled payment's period, and SP 4.1 for its setting, which waits. PR "Escape Route During a Long Pause": the escape is "bounded exactly as a depository withdrawal", so a protected owner's escape is queued, and only the escape to a recovery address in force pays at once (VLT-091). The clawback pays at once by the owner's decision of 2026-11-18 (section 7). The outflow limits: OL, for section 8. Changed with section 7: it cites VLT-620 where it cited it in the owed form. Form only, entered with section 7, which the owner approved on 2026-11-23, 06:03 UTC. With section 8 entered, it cites VLT-054 and VLT-703 in place of the owed form (form only). | 327599b9edd1e8a5 |
| VLT-501 | K | PR "Protected Account Mode": a payment to the owner's wallet from elsewhere is credited to the vault. VLT-092 for what is owed another party. VLT-442 for a protected destination. PR "Protected Account Mode", "COLLATERAL AND PARALLEL-SALE LISTINGS", for a listing's fee recipients, owed to the exits domain. | 56766eabf7547ca0 |
| VLT-502 | N | New. Raised by the conflict read: VLT-413 states the pause for section 5 only. VLT-090 and PLT-040 for what a pause refuses. Approved by the owner on 2026-11-23, 05:16 UTC. | 3352d4c672f0dd0a |
| VLT-510 | C | VO "Optional account protection" and PR "Depository Vault" for the queue and the hold. OP 3.7.9: the vault holds the amount while the payout waits. That a payout waits the longer of its own wait and a delay raised since is new, by VLT-402, approved. Changed with the owner's approval of 2026-11-23, 05:16 UTC. | 507f3e76b8560123 |
| VLT-511 | K | PR "Protected Account Mode". OL 2: a payout is released by anyone once due. PR "Escape Route During a Long Pause" and VLT-091 for the pause: a protected account's queued payouts keep releasing. Section 1's table of conditions for a flagged sender, and PLT-060 for the owner. Changed: it says caller for whoever sends the step's transaction, where it said sender. Approved by the owner on 2026-11-29, 09:31 UTC, with the glossary. | 2ecd424be7e40020 |
| VLT-512 | K | VO "Optional account protection", second item. PR: "Secondary signers may cancel any queued payout". VLT-413 for a pause. Mistake VLT-M28. | 4ad428ffed34e192 |
| VLT-513 | K | PR "LOCK": a lock cancels every queued payout, and payouts from before a lock stay dead in any case. PR "REPLACEMENT": every queued row is cancelled. SP 4.2: a removed destination ends what it was queued for, as a queued payout does. VLT-184, approved, for the lock and the replacement. The clawback and the recovery claim: section 7. Changed with section 7: it cites VLT-620 and VLT-644 where it cited them in the owed form. Form only, entered with section 7, which the owner approved on 2026-11-23, 06:03 UTC. | 680f4c34a17cdfb5 |
| VLT-514 | N | New. Raised by threat VLT-T40. Approved by the owner on 2026-11-23, 05:16 UTC. | 6ca30b904a61d331 |
| VLT-515 | K | PR, the item on loosening changes: switching off needs no queued payout to remain, waits while one does, and never holds back another change that is due. VLT-411 for the lapse. | b054394c38c5176b |
| VLT-520 | K | PR "VERIFIED DESTINATIONS". VO "Optional account protection", third item. PR: co-signing is required for release when the owner switches it on. | bb41c4d4a92c5e3f |
| VLT-521 | C | PR, the signers' item and "VERIFIED DESTINATIONS": the last signer's removal clears co-signing for good, and co-signing off is a loosening change. Changed: when it may be switched on, with the owner's approval of 2026-11-23, 05:16 UTC. | 64748a333cd8228a |
| VLT-522 | C | VO "Optional account protection", third item: a signer never co-signs a payout to itself. PLT-060 and PLT-065 for a flagged signer, raised by the security review. Changed: when a co-signature counts, with the owner's approval of 2026-11-23, 05:16 UTC. | a25cf2ba0c863309 |
| VLT-530 | K | PR "Depository Vault": a full queue refuses the owner's own withdrawal, and only a settlement payment to the account is kept in the vault. OL 8: the bound stays, and a full queue refuses only the owner's own new withdrawal, never a counterparty. | eac900314d174b8f |
| VLT-540 | N | New. SP 2 and 4.1, the design of the feature the owner approved for design and build on 2026-11-19. That a destination must have shown it is controlled: the security review. Approved by the owner on 2026-11-23, 05:16 UTC. | e3df597822157d20 |
| VLT-541 | N | New. SP 3 rule 4, 4.1 and 4.2. A signer's own address and its signature's standing: the conflict read and the security review. Mistakes VLT-M52, VLT-M55 and VLT-M56. Approved by the owner on 2026-11-23, 05:16 UTC. | 673eafd5dc4fd08f |
| VLT-542 | N | New. SP 4.3 and 5. PLT-051 for a token's pause: the conflict read. Mistakes VLT-M53, VLT-M54 and VLT-M57. Approved by the owner on 2026-11-23, 05:16 UTC. Changed: it says caller for whoever sends the step's transaction, where it said sender. Approved by the owner on 2026-11-29, 09:31 UTC, with the glossary. | 79cf8a96be0f6341 |
| VLT-543 | N | New. SP 4.2: a lock, a replacement, a switch-off, a clawback, a recovery claim and a removed destination each end it, by the vault's own record. The report before such a change: mistake VLT-M58 and the conflict read. Approved by the owner on 2026-11-23, 05:16 UTC. Changed with section 7: it cites VLT-620 and VLT-644 where it cited them in the owed form. Form only, entered with section 7, which the owner approved on 2026-11-23, 06:03 UTC. | 355ac6ebcb12a318 |
| VLT-544 | N | New. SP 2, 3 rule 3 and 4.3, as a never. Raised by threat VLT-T41. Approved by the owner on 2026-11-23, 05:16 UTC. | 780652a7255e325c |
| VLT-545 | N | New. SP 4.1 and 4.2, the refusals of a setting gathered as one refusal that names which holds. Mistakes VLT-M59 and VLT-M60. Approved by the owner on 2026-11-23, 05:16 UTC. | 82977260befa0695 |
| VLT-600 | K | RA "3.1", "3.2", "3.3". VO, first and second items. That twice the delay is the delay as it stands when asked is stated nowhere. The alerts: RA "3.3" and "6". With protection off, the lower bound of PRM-005: the conflict read. Mistake VLT-M62. Changed: a new setting or change asked while one waits replaces it, and waits in full from its own ask, as built. Raised by the vault's tag pass; the owner approved on 2026-12-09, 08:07 UTC. | 3645d8039e037d50 |
| VLT-601 | K | RA "3.1", both sides, at the request and when finalized. RA "3.2", third Default: nothing can become one of the roles while an address waits. VO, first item. Changed: it says a waiting owner, where it said the nominee of a replacement that waits. Approved by the owner on 2026-11-29, 09:31 UTC, with the glossary. | cf68e292207a3e22 |
| VLT-602 | C | RA "3.2" and "3.5": what a waiting setting counts for, its cancel, and an account left with no clawback. VO, second item, for the switch-off. VLT-184 for the change's own transaction. Changed: on a recovered account the recovery address in force may also cancel a change, and each step of it is announced to that address and the signers, raised by the conflict read and the security review; the cancel is open in a pause. Changed with the owner's approval of 2026-11-23, 06:03 UTC. Changed: a clear (VLT-604) also ends a first setting or a change that waits, as built. Raised by the vault's tag pass; the owner approved on 2026-12-09, 08:07 UTC. | ff623774a8fa13cc |
| VLT-603 | K | RA "3.2", first and second Defaults: a dropped setting never comes into force by time, and a matured one is never dropped. RA test 10. VO, second item. Changed: an address that a new ask replaced never comes into force by time either, and the record of the new ask names the address it replaced, as built. Raised by the vault's tag pass; the owner approved on 2026-12-09, 08:07 UTC. | f99ebe1edee6c4bc |
| VLT-604 | K | RA "3.4" and its Default. VO, third item. That clearing applies at once is stated nowhere. Changed: clearing also ends a first setting or a change that waits, as built. Raised by the vault's tag pass; the owner approved on 2026-12-09, 08:07 UTC. | e22c097cb60ea76e |
| VLT-605 | K | The refusals of RA "3.1", "3.4" and "4.4", fourth Default: a change after recovery stays open. RA "4.5": a change after a replacement waits the same time. The pause: PLT-040, stated nowhere for this step. That neither a setting nor a change is a change of VLT-410: the conflict read. Mistakes VLT-M34, VLT-M61 and VLT-M65. | 64b21a912aa39fdf |
| VLT-620 | K | RA "2" (2026-11-08, 2026-11-18, 2026-11-19) and "4.1". RC "3" and "4.5" for the claim. The linked chat's own grant: RA "2", 2026-11-18. That the owner's own trigger waits for nothing: the mistake list's question Q3, with its recommendation. That a lock does not end the linked chat's grant: the conflict read. Mistake VLT-M35. | f14983365093a811 |
| VLT-621 | C | RA "4.2". VO, fourth item. The outflow limits: section 8. Changed: in a pause it is refused until the escape route opens, and a flagged trigger is refused, as a flagged signer's co-signature is (VLT-522). The payee screened, and PLT-065's default kept for the owner's and a signer's clawback: the security review. Changed with the owner's approval of 2026-11-23, 06:03 UTC. With section 8 entered, it cites VLT-056 in place of the owed form (form only). Changed: a ban from an adoption does not make the owner flagged here; the code follows in #4379. Raised by the vault's tag pass; the owner approved on 2026-12-09, 08:26 UTC. | 5a81e38c27c5db7e |
| VLT-622 | K | RA "4.3" and its Defaults, "4.4", "5". VO, fourth and fifth items. A lock's effects: VLT-421. What keeps running on a locked account: VLT-423 and VLT-425 (LK), in place of RA's Default that standing instructions are dead. The Ready balance the lock returns (VLT-328): the conflict read. Mistake VLT-M63. | 30fed263678d3d31 |
| VLT-623 | N | New. The refusals of RA "4.1" and "4.2", and of VLT-621, gathered as one refusal that names which holds. It answers the owed line of section 2's model of a vault. Mistake VLT-M66. Approved by the owner on 2026-11-23, 06:03 UTC. | a48833b40ee337cb |
| VLT-624 | N | New. RA "4.1": the clawback pays only the recovery address in force, which no trigger can choose. RA "4.3" and "5" for the sweep. VLT-091 for the escape. Raised by threat VLT-T42 and the conflict read. A flagged recovery address, and the screen unreadable at a sweep or a claim's run: the security review. Approved by the owner on 2026-11-23, 06:03 UTC. | b34d99ef9963cd3e |
| VLT-630 | C | RA "4.4" and its Default, "4.5". VO, fifth and sixth items. VLT-422, VLT-423, VLT-185 and VLT-455 for what a locked account still does. VLT-425's limit restated for the recovered state: the security review and the conflict read. Changed: the recovery address in force may cancel a change of itself, raised by the conflict read and the security review. Mistake VLT-M64. Changed with the owner's approval of 2026-11-23, 06:03 UTC. | 5c5e512577b79135 |
| VLT-631 | K | RA "4.3", first Default, "4.4" and "4.5", and RA's Default of 2026-11-18. VO, fifth and sixth items. Which tokens are the account's: VLT-454's reading. The release open to a flagged caller: the conflict read. Mistake VLT-M71. | a37af16d0d33076f |
| VLT-632 | K | RA "5", Default, and "4.3", third Default. VO, seventh item. The pause: refused until the escape route opens, with the owner's approval of 2026-11-23, 06:03 UTC. Refused while the screen cannot be read: the security review. A flagged owner, recovery address or caller refused, as for the release and the scheduled payment (VLT-511, VLT-542): the conflict read and the security review. Mistake VLT-M70. Changed: a ban from an adoption does not make the owner flagged here; the code follows in #4379. Raised by the vault's tag pass; the owner approved on 2026-12-09, 08:26 UTC. | 4163d121cc959960 |
| VLT-633 | N | New. RA "4.4" and "4.5" gathered as a never. PLT-060 for the platform's own retirement of a token. Raised by threat VLT-T43. The Auto-lend slot, the buy offer, the takeover and the sale: the security review. Approved by the owner on 2026-11-23, 06:03 UTC. | 4532c7ab4c1d7e44 |
| VLT-640 | K | RC "4.1". RC "4.6" for the statement of whether alerts are sent. Mistake VLT-M36. | c092e2d0dcfdc12c |
| VLT-641 | K | RC "4.2" and "4.3". The pause: PLT-040, stated nowhere for this step. RC "8" for the claim's warning: the conflict read. Mistake VLT-M72. | d6f3f6279b1ef29b |
| VLT-642 | C | RC "4.4", and "11", item 1, as narrowed by the docs review: only the owner's direct call ends a claim as a side effect. The pause: RC "4.4" and "11", item 4. Changed: in a pause only the cancel, switching the claim off, lengthening its wait and a lock end a claim, which narrows RC "11", item 4; the cancel answers every claim, and the run is refused in a pause. Changed with the owner's approval of 2026-11-23, 06:03 UTC. | df5367e047ac92d3 |
| VLT-643 | K | RC "4.4", for what ends no claim and the time before a new request. RC "4.5": a claim belongs to the address that asked, and a lapsed claim is void. Mistake VLT-M68. | bb1812808e923005 |
| VLT-644 | K | RC "4.5", "11", items 3 to 5, and "12". The time after an outage counts from the end of its recovery window (PLT-090). Refused while the screen cannot be read: the security review. Mistake VLT-M69. | bd00c9913de19aac |
| VLT-645 | N | New. RC "3", "4.3" and "4.5" gathered as a never. Raised by threat VLT-T44. Approved by the owner on 2026-11-23, 06:03 UTC. | a65d6d7cff05127f |
| VLT-700 | N | New. OL "8" (one queue, in the vault; the row's time is the later of the two waits). Approved by the owner on 2026-12-06, 05:16 UTC. | 4256590ff70f866d |
| VLT-701 | N | New. OL "8" (the 16-row bound stays; a full queue refuses only the owner's own new withdrawal). The owner's decision of 2026-12-02, 16:21 UTC. Approved by the owner on 2026-12-06, 05:16 UTC. | e74e1d32c530bcc8 |
| VLT-702 | N | New. OL "8" (release by anyone after its time, both lines re-check, release in parts) and "7". The design thread's ruling of 2026-12-06 on the build's fit: a recipient no longer allowed ends the row as VLT-513 states; in a pause the release is the escape's (VLT-093). Approved by the owner on 2026-12-06, 05:16 UTC. | 4f6a1adcefc759c1 |
| VLT-703 | N | New. OL "5" and "6"; the owner's decision of 2026-12-02, 16:21 UTC (counted at release, at the larger of the two values). Approved by the owner on 2026-12-06, 05:16 UTC. Changed: a cancel ends only what still waits; a part already released stays counted. Changed with the owner's approval of 2026-12-06, 23:58 UTC. Changed: a release with no price vouched for counts as VLT-093 states. Changed with the owner's approval of 2026-12-07, 00:04 UTC. | 2fcc52d2dacc6ada |
| VLT-704 | N | New. OL "7" and "8"; the owner's decision of 2026-12-02, 16:21 UTC (no wallet may release a held withdrawal early). Raised by threat VLT-T49. Approved by the owner on 2026-12-06, 05:16 UTC. Changed: a row's time is set when it is held and a raise of a protected account's delay makes it later, as VLT-510 states, where it said the time was fixed. Changed with the owner's approval of 2026-12-06, 14:21 UTC. | ab15aa7243adf602 |
| VLT-705 | N | New. OL "8" (cancel). Approved by the owner on 2026-12-06, 05:16 UTC. Changed: a cancel frees only what the row still held; a part already released stays counted (VLT-703). Changed with the owner's approval of 2026-12-06, 23:58 UTC. | 2b73127177c4ef28 |
| VLT-710 | N | New. OL "8" (a lock for every account; an unprotected unlock waits the withdrawal delay). The owner's answer of 2026-12-06, 05:16 UTC, to the one point put to the owner. Approved by the owner on 2026-12-06, 05:16 UTC. | 71d0320a00fecba8 |
| VLT-720 | N | New. OL "3", "5" and "7"; the owner's decision of 2026-12-02, 16:21 UTC (treasury and incentive movements counted, never held, never waiting for a price). Approved by the owner on 2026-12-06, 05:16 UTC. | 9430fef1e6a558ca |
| VLT-721 | N | New. OL "7"; the owner's decision of 2026-12-02, 16:05 UTC (the line never pauses; holding is a signal the pause watcher reads). Approved by the owner on 2026-12-06, 05:16 UTC. | a26e44fb901234be |
| VLT-730 | N | New. OL "7" (two lines, each on its own state). Approved by the owner on 2026-12-06, 05:16 UTC. | 5f6d276bba930b52 |
| VLT-740 | N | New. OL "4" and "5" (the settings in their own record, owned by governance; a room in an asset's own units). Approved by the owner on 2026-12-06, 05:16 UTC. | 1041cdca3486470a |
| VLT-750 | N | New. OL "6" (a change of the unit: rooms start again empty, valued withdrawals held). PRC-402 and PRC-404 for the settings, which convert. Approved by the owner on 2026-12-06, 05:16 UTC. | a447c54a8c831878 |

262 statements. Kept: 172. Changed: 33. New: 57.

## Approvals

- Section 1 was approved by the owner on 2026-11-22 at 09:17 UTC.
- Sections 2 and 3 were approved by the owner on 2026-11-22 at 09:56 UTC.
- The statements of section 3 that follow from the change of the unit of account were written
  from the owner's answer of 2026-11-22 at 11:03 UTC, which approved that design.
- VLT-246 was approved by the owner on 2026-11-22 at 14:31 UTC, and reworded with his approval
  of 15:05 UTC.
- Sections 4 and 5 were approved by the owner on 2026-11-23 at 01:42 UTC, with his answers to
  the points put to him on each.
- Section 6 was approved by the owner on 2026-11-23 at 05:16 UTC, with his answers to the four
  points put to him, among them the clauses it adds to statements of sections 1, 2 and 5.
- Section 7 was approved by the owner on 2026-11-23 at 06:03 UTC, with his answers to the five
  points put to him, among them the clauses it adds to statements of sections 2, 5 and 6.
- The glossary's parties, qualifiers and conditions were approved by the owner on 2026-11-29 at
  09:31 UTC, with the changes they brought to statements. In this domain VLT-511 and VLT-542 say
  "caller" and VLT-601 says "a waiting owner". The outcome tables of sections 5 and 7 name the
  caller for the run of a move of position tokens and for the clawback (PLT-066), and the model
  and the table of section 6 say "caller" as their statements do. Every refusal gained its
  "Refused for:" line, and VLT-050 and VLT-064 their "Holds through:" line. Those two lines are
  form only: each names what the statement's own words, and the statements it cites, already
  cover.
- Section 8 was approved by the owner on 2026-12-06 at 05:16 UTC, with the answer to the one
  point put to the owner: every account may be locked, and with protection off an unlock waits
  the withdrawal delay. It was read by the security reviewers and by the vault's builders first.
  PRM-090 now names the rows of a vault's queue, for any account, as section 8 states.

## Changed after an approval

These changes were made after the approval above, and are entered with this folder for the
owner's confirmation. Each was read for conflict before it was entered.

- The six lifecycle tables of sections 1 to 3 are written as models in the form the folder
  check reads. No statement changed by that.
- VLT-012 also names mistake VLT-M42 among those it answers. The rule is unchanged.
- VLT-222 says that a proposal to revoke the current version names its successor.
- VLT-224 says that a waiting change which names the revoked version ends with the revoke, and
  so does one waiting to make current the version the pauser names as successor. The model of
  a version has the row.
- VLT-229 says that the change which retires a price guard, ended by the pauser's revoke, ends
  as a cancelled one does.
- VLT-233 says what a waiting change of a pin, and a waiting removal, do when the pinned
  version is revoked.
- The tests owed of VLT-222, VLT-224 and VLT-229 name the new sentences.
- VLT-227 says "no later than the rule changes", where it said "before the rule changes".
- VLT-226 bounds the versions registered and not revoked at once, by a proposed figure
  (PRM-008).
- VLT-220, VLT-222, VLT-224 and VLT-241 were changed, and VLT-228, VLT-229, VLT-234 and VLT-245
  written, from the owner's answer on the unit of account.
- VLT-002 and VLT-220 cite by id rules they cited in the owed form.
- VLT-147 bounds a scaled slice. After a part is taken from a split lien, the slice is never
  above a ceiling the vault works out itself: the amount owed it was valued against, less what
  the lender's side has since received from the lien, at the split's own price. The slice and
  the treasury's share together stay within the most the loan can still owe, and the treasury's
  share gives way first. The security review asked for it.
- VLT-143 says that the record of a split keeps the price read and the amount owed that the
  slice was valued against. The bound of VLT-147 reads them.
- VLT-155 is new. While a lien is split, a repayment is of all the loan owes, and a payment
  that leaves principal owed is refused. VLT-147 said "still takes a repayment". The source
  says the borrower may fully repay or add collateral. It answers mistake VLT-M51.
- VLT-149 is a new id. It holds the cure of a split lien and collateral added short of a cure,
  moved from VLT-147 with no change of rule, to keep VLT-147 within a statement's length.
- The record's owed table lists three owed lines of the model of a vault.
- VLT-140 lists the commitments it covers. VLT-115 and the model of a lien cite the statements
  that state a release of a lien (VLT-035, VLT-131).
- VLT-302 says that its refusal is of a deposit the vault takes. A token a contract owner sends
  inside its own step is booked as a deposit under VLT-116 and needs no permit, and a token
  sent outside such a step is untracked (VLT-162). Its test names that case. Raised by the
  review of this folder, after the owner's approval of section 4.
- VLT-454 names the account's position tokens: those held by the wallet whose own vault the
  account is. A later replacement never holds fast the tokens of a wallet that once managed
  the account. VLT-140 reads the same holding, and its test names a token moved to a replaced
  wallet before a second replacement. VLT-033 releases a payment to the holder's own vault,
  whose owner record names that holder or, once that holder has been replaced there as owner,
  the owner wallet on record, and never to a wallet. VLT-037 makes a held amount free balance
  in the same vault only if that vault is the holder's own. VLT-200 says that a wallet's, a
  holder's or a caller's vault, wherever a statement speaks of one, is its own vault. Raised by
  the review of this folder, after the owner's approval of section 5.
- The contract a vault creates for one listing of a multi-unit NFT is called a listing-locker,
  in sections 2 and 4, the mistake list and the outline: one hyphenated word, never two words
  and never the second alone. No rule changes. The owner chose the word after approving
  section 4.
- Two statements of the approved sections, and part of a third, are held outside this folder,
  under ids in the held range, at the security review's request. Citations of them are removed
  from this folder.
- Entered with sections 4 and 5, and confirmed by the owner with them: VLT-161 accepts as
  tracked, from the vault's own listing-locker, only the return of a listed lot up to the
  lot left, and VLT-162 treats anything else from that listing-locker as arriving untracked. The
  watches of VLT-014 and VLT-113 read a multi-unit NFT's holding as VLT-354 states. VLT-145
  cites VLT-333.
- Entered with section 5 in the same way: a wallet's own vault is the one its address gives,
  and a vault it owns by a replacement is a second one, which it manages (VLT-100, VLT-200).
  After a replacement the authority over a position and its lien is the owner the holder's own
  vault records (VLT-101, VLT-185), and a reserve keeps paying the account's own loan (VLT-140).
- The model of a vault cites VLT-420, VLT-411 and VLT-424 for the lock and the unlock, and
  names a keeper the owner approved for locking only. The parameters table names the statements
  that use the account's delay.
- With section 8 entered, VLT-500 and VLT-621 cite it in place of the owed form "the outflow
  limits": VLT-500 cites VLT-054 and VLT-703, and VLT-621 cites VLT-056. The rules are unchanged.
- VLT-704 says a held row's time is set when it is held, never brought earlier, and made later
  by a raise of a protected account's delay (VLT-510), where it said the time was fixed. The
  owner approved the change on 2026-12-06, 14:21 UTC.
- VLT-703 and VLT-705 say a cancel ends only what still waits, and a part already released
  stays counted. VLT-184 lets a lock apply at the vault when the platform's side fails, that
  side following whole when brought in line, and VLT-328 and VLT-421 follow it. Raised by the
  second review of section 8; the owner approved on 2026-12-06, 23:58 UTC.
- VLT-093 says how an escape counts with no price vouched for: as the whole threshold, and it
  empties the vault's and the platform's room for its asset; VLT-703 cites it for a release.
  Raised by the third review of section 8; the owner approved on 2026-12-07, 00:04 UTC.
- VLT-420 says a keeper the owner approved for locking only cannot lock once governance has
  stopped that keeper's address for every account, and cites the stop list as owed to the
  authority rules. Raised by the review of a lost keeper key (#4325); the owner approved on
  2026-12-07, 15:02 UTC.
- VLT-156 to VLT-158 are new: a repayment and collateral added from the holder's own vault, and
  the wait (the withdrawal delay in force, from when the borrower's side was opened or received)
  and the lock that hold every step at the holder's own choice paying the lender's side from that
  vault. VLT-145, VLT-321, VLT-322, VLT-333, VLT-422 and VLT-423 follow them. Raised by the review
  of #4211; the owner approved on 2026-12-08, 01:51 UTC.
- VLT-157 says every step at the holder's own choice that pays the lender's side from the vault
  waits, by whatever route it is taken, a listing of NFT collateral among them, and that only the
  steps the platform takes to settle the loan never wait. VLT-092's watch excepts the repayment
  VLT-422 refuses from a locked account's own vault. Raised by the review of #4211; the owner
  approved on 2026-12-08, 02:56 UTC.
- VLT-423 names collateral added from a locked account's own vault among the steps of VLT-422 a
  lock refuses, as VLT-422 already says. Raised by the review of #4211; the owner approved on
  2026-12-08, 03:00 UTC.
- VLT-157 names rent paid from a rental's prepayment before its day among the steps that wait,
  and a rental's return, which pays only the rent then owed, and a day's rent among those that
  never wait. Raised by the build of #4211; the owner approved on 2026-12-08, 05:12 UTC.
- VLT-403 refuses switching protection off for good on an account whose owner wallet was
  replaced, as it does on a recovered account, and the refusal row of the Ready balance model
  names it. The code already refused it. Raised by the vault's refusal tests; the owner approved
  on 2026-12-09, 03:29 UTC.
- VLT-403 says that once a switch-off is applied the account has no destinations, and that a
  replacement of the owner wallet that waits ends with it, so a destination cannot come back when
  protection is switched on again. The code already did both. Raised by the vault's refusal tests;
  the owner approved on 2026-12-09, 04:19 UTC.
- The model "a vault" has a clawback from Recovered to Recovered, as VLT-622 already allows a
  second clawback for further assets. Raised by the vault's tag pass; the owner approved on
  2026-12-09, 04:19 UTC.
- A clear of the recovery address (VLT-604) also ends a first setting or a change that waits
  (VLT-602), and the model "a recovery address" has a clear from Waiting and from Changing. The
  code already did this. Raised by the vault's tag pass; the owner approved on 2026-12-09,
  08:07 UTC.
- A new setting or change of the recovery address asked while one waits replaces it, and waits in
  full from its own ask (VLT-600). The replaced address never comes into force by time, and the
  record of the new ask names it (VLT-603). The model has a setting from Waiting and a change from
  Changing. The code already did this. Raised by the vault's tag pass; the owner approved on
  2026-12-09, 08:07 UTC.
- A ban from an adoption (VLT-173) stops none of the steps that pay the account's recovery address
  (VLT-624): the clawback (VLT-621), the sweep (VLT-632) and the escape while it pays a recovery
  address (VLT-091) do not treat the owner as flagged for it. Each pays only an address fixed in
  advance and screened itself, and the asset the adoption named stays untracked. The code follows
  in #4379. Raised by the vault's tag pass; the owner approved on 2026-12-09, 08:26 UTC.
- VLT-157 names a sale of the loan's collateral for another asset, the swap of a loan's
  collateral (#4191), among the steps that wait, and a lock refuses it as VLT-422 says. The swap
  itself is owed to the loan rules. Raised by the build of #4211; the owner approved on
  2026-12-09, 12:32 UTC.
- VLT-128 lets anyone running a shared top-up the holder turned on release part of a loan's
  collateral lien into the own lien of another loan that holder holds, in the same vault, and the
  new VLT-159 states when: on need only, while the owner holds both borrower tokens, and down to
  the owner's keep level, never past VLT-128's limit; the source loan's lender is shown it. The
  owner approved on 2026-12-14, 15:01 UTC (#4534).
- VLT-121 names a move under a shared top-up among the ways a lien grows, and the model of a lien
  names it in its steps "Add to it" and "Release in part" and their refusals, as VLT-128 and
  VLT-159 state. Entered for the owner's confirmation with VLT-159.
- VLT-120 and VLT-124 name a basket, a loan's collateral of two or three assets under one lien,
  and the new VLT-164 states its rule. The model of a lien refuses adding an asset a basket's lien
  does not already name, and a part release of a basket while any of its assets has no price or a
  price the guard does not vouch for, as VLT-164 states. The glossary names the term. The owner
  approved on 2026-12-14, 16:15 UTC (#4537). VLT-128, VLT-129, VLT-130 and VLT-142 are unchanged:
  a basket has one lien, so "its own lien" reads the same in each.
- VLT-050's exception for the withdrawal limit says it never applies to the escape withdrawal,
  as VLT-093 already states. No behaviour change: VLT-050 read alone could seem to let the limit
  hold the escape. The owner approved on 2026-12-14, 17:25 UTC.
- VLT-164 lets an asset be added to a loan's collateral while the loan is open, up to three, and
  a loan with one collateral asset becomes a basket that way; the new VLT-165 states who adds it
  and when. VLT-120 records each asset's limit as it opened or was added, and the model of a lien
  names the add in "Add to it" and the wait after it in "Release in part". The owner approved on
  2026-12-15, 02:00 UTC (#4537). VLT-121, VLT-129, VLT-130 and VLT-142 are unchanged: the add is
  the holder's own authorization in that transaction, and what is added is under one loan's lien.
- VLT-165's wait after an add ends once the pair is calm on two hourly checkpoints both written
  after the add; as first approved it waited for the next two checkpoints, so one not calm held
  part releases for good. The model's "Release in part" row reads the same. The owner approved on
  2026-12-15, 02:08 UTC.
- VLT-141 lets an amount set aside to lend grow without its owner by a renewal: when a loan it
  funded returns money, an Auto-lend step run while the owner is away may set that money aside
  again, up to the most the owner named in the commitment and only before its end date. Without
  it the statement read as if only the owner could ever widen the amount, and a slot could not
  roll its loans. Raised by the vault's build (#3379); the owner approved on 2026-12-15,
  11:36 UTC.
- The new VLT-036 lets the holder of a position's token allow anyone to run one side's
  collection of a repaid loan. It pays exactly what the holder's own collection would, into the
  holder's vault, and the caller names nothing and is paid nothing. The allowance names the
  holder, so it lapses when the token moves. The new VLT-046 refuses it to anyone else without an
  allowance, with the switch off, or on a loan that was not repaid, and the outcome table of
  section 1 has its row. VLT-033 and VLT-037 are unchanged: the payment goes where the holder's
  own collection sends it. Raised by the claim's build (#4736); the owner approved on 2026-12-20,
  00:50 UTC.
- VLT-422 refuses a reserve funded from a locked account's own vault, by its owner or under a
  refill rule, and VLT-423 names it among the steps a lock refuses; funding a loan's reserve from a
  wallet stays open. The new VLT-166 lets the owner fund a group's collateral reserve from the
  vault's free balance, and keeps a loan's payment reserve funded from a wallet only. The new
  VLT-167 and VLT-168 state a refill run by anyone under the owner's signed rule and when that rule
  ends, and the new VLT-047 refuses a refill that is not due. PRM-131 and PRM-132 are new, and the
  outcome table of section 2 has its row. Raised by the build of #4534 and the refill folded into
  it from #4722; the owner approved on 2026-12-20, 04:00 UTC.
- VLT-167 holds back a shared top-up only while a refill that would move an amount is due, and
  VLT-047 refuses a refill when the limits leave nothing to move. VLT-321 and VLT-333 count a
  group's collateral reserve funded from the vault as a sixth step that may draw the Ready balance.
  Raised by the review of the text's pull request; the owner approved on 2026-12-20, 04:40 UTC.
- The new VLT-169 lets the loans opened for one holder in one transaction join one group in that
  same transaction, the group the transaction opened or a fresh one, never one opened earlier, and
  all or none. The new VLT-177 refuses a refill rule whose figures cannot work or whose group is
  not the signer's. VLT-129 and VLT-168 are unchanged. Raised by the two briefs adopted on
  2026-12-20 (#4786, #4534); the owner approved on 2026-12-20, 11:18 UTC.
- The new VLT-178 makes a basket's close-out in kind final when its split is recorded: the
  treasury's share of each asset leaves and the rest is released in that call, and only the
  lender's side's slice waits under the lien for its holder's claim. VLT-143 names it, and the
  model of a lien has its step and refusals. Raised by the build of the basket close-out (#4537,
  part C4); the owner approved on 2026-12-21, 00:39 UTC.
- The new VLT-179 sets the lowest liquidity tier an asset may have to enter a basket, asked at
  posting, at each fill and at an add, and never on an open loan. PRM-133 is new: the deepest tier
  on a production network and the thinnest on a test network, widened by governance after the
  setting's delay and narrowed by governance or the pauser at once. The glossary names the
  pauser's part. Raised by the owner's choice of a governed setting (#4829); the owner approved
  on 2026-12-21, 00:52 UTC.
- VLT-178 now says that a rest owed to a flagged holder stays under a basket's split lien too, as
  PLT-062 already requires, and that each item under it leaves only at a claim by the holder of
  the side it is owed to, never past the record. The model of a lien gains the release of a held
  rest, its refusals, and the line that the lien ends when the last item has left. Raised by the
  build of the basket close-out (#4537, part C4); the owner approved on 2026-12-21, 01:22 UTC.
- VLT-169 now counts only what the holder's own steps opened: a loan or a group that anyone else's
  step opens for the holder in the same transaction stays out, so another party can neither choose
  what joins the holder's group nor make the holder's step fail. VLT-129 is unchanged. Raised by the
  review of the build (#4786); the owner approved on 2026-12-22, 08:54 UTC.
- The new VLT-048 lets anyone run the collection of an ended loan's side for a recovered account,
  into that account's own vault, and VLT-046 names the exception. The outcome table of section 2
  names VLT-048 beside VLT-036. Raised by the design of the recovery page (#5097); the owner
  approved on 2026-12-23, 05:23 UTC.

## Mistakes answered

| Mistake | Answer | Statement |
| --- | --- | --- |
| VLT-M01 | Warn only | VLT-102 |
| VLT-M02 | Undo | VLT-162 |
| VLT-M03 | Bound | VLT-200 |
| VLT-M04 | Undo | VLT-301 |
| VLT-M05 | Refuse | VLT-302 |
| VLT-M06 | Refuse | VLT-303 |
| VLT-M07 | Refuse | VLT-304 |
| VLT-M08 | Refuse | VLT-071 |
| VLT-M09 | Warn only | VLT-305 |
| VLT-M10 | Undo | VLT-162 |
| VLT-M11 | Warn only | VLT-163 |
| VLT-M12 | Refuse | VLT-161 |
| VLT-M13 | Refuse | VLT-160 |
| VLT-M15 | Refuse | VLT-012 |
| VLT-M16 | Refuse | VLT-031 |
| VLT-M17 | Refuse | VLT-032 |
| VLT-M18 | Refuse | VLT-012 |
| VLT-M19 | Refuse | VLT-090 |
| VLT-M20 | Warn only | VLT-091 |
| VLT-M21 | Refuse | VLT-012 |
| VLT-M22 | Warn only | VLT-325 |
| VLT-M23 | Refuse | VLT-331 |
| VLT-M24 | Refuse | VLT-320 |
| VLT-M25 | Refuse | VLT-401 |
| VLT-M26 | Bound | VLT-402 |
| VLT-M27 | Undo | VLT-440 |
| VLT-M28 | Undo | VLT-512 |
| VLT-M29 | Refuse | VLT-430 |
| VLT-M30 | Undo | VLT-421 |
| VLT-M31 | Undo | VLT-450 |
| VLT-M32 | Undo | VLT-183 |
| VLT-M33 | Bound | VLT-400 |
| VLT-M34 | Refuse | VLT-605 |
| VLT-M35 | Bound | VLT-620 |
| VLT-M36 | Refuse | VLT-640 |
| VLT-M37 | Undo | VLT-230 |
| VLT-M38 | Refuse | VLT-171 |
| VLT-M39 | Warn only | VLT-173 |
| VLT-M40 | Refuse | VLT-172 |
| VLT-M41 | Undo | VLT-174 |
| VLT-M42 | Refuse | VLT-012 |
| VLT-M43 | Warn only | VLT-454 |
| VLT-M44 | Undo | VLT-457 |
| VLT-M45 | Refuse | VLT-458 |
| VLT-M46 | Refuse | VLT-458 |
| VLT-M47 | Refuse | VLT-354 |
| VLT-M48 | Refuse | VLT-353 |
| VLT-M49 | Undo | VLT-355 |
| VLT-M50 | Refuse | VLT-353 |
| VLT-M51 | Refuse | VLT-155 |
| VLT-M52 | Undo | VLT-541 |
| VLT-M53 | Warn only | VLT-542 |
| VLT-M54 | Warn only | VLT-542 |
| VLT-M55 | Undo | VLT-541 |
| VLT-M56 | Undo | VLT-541 |
| VLT-M57 | Warn only | VLT-542 |
| VLT-M58 | Warn only | VLT-543 |
| VLT-M59 | Refuse | VLT-545 |
| VLT-M60 | Refuse | VLT-545 |
| VLT-M61 | Refuse | VLT-605 |
| VLT-M62 | Warn only | VLT-600 |
| VLT-M63 | Warn only | VLT-622 |
| VLT-M64 | Refuse | VLT-630 |
| VLT-M65 | Refuse | VLT-605 |
| VLT-M66 | Refuse | VLT-623 |
| VLT-M67 | Warn only | VLT-642 |
| VLT-M68 | Warn only | VLT-643 |
| VLT-M69 | Refuse | VLT-644 |
| VLT-M70 | Warn only | VLT-632 |
| VLT-M71 | Refuse | VLT-631 |
| VLT-M72 | Warn only | VLT-641 |

## Retired ids

None.

## Owed

References to rules of a domain that is not entered yet. Each is replaced by a statement id
when that domain is entered.

| Owed | Cited by |
| --- | --- |
| APP owed: the claim's warning | VLT-640 |
| APP owed: the move's warning | VLT-459 |
| APP owed: the protection prompt | VLT-460 |
| AUT owed: a change to the platform is tested against every registered version first. | VLT-227 |
| AUT owed: the stop list | VLT-420 |
| AUT owed: who governs the version registry | VLT-222 |
| DPL owed: a launch is refused until the endpoints fixed in the vault code and those the platform is configured with agree. | VLT-244 |
| DPL owed: the first version and its launch check | VLT-225 |
| DPL owed: the switch that offers this, and its state at launch | VLT-036 |
| DPL owed: the switch that offers refills, and its state at launch | VLT-167 |
| DPL owed: the treasury's address is never the platform's own | VLT-042 |
| DPL owed: which of the two holds between each pair of networks. | VLT-102 |
| EXT owed: a protected account's listing | VLT-501 |
| EXT owed: a recovered account's sale or handover | VLT-631 |
| EXT owed: the ends an exit adds | VLT-142 |
| EXT owed: what a lock ends of a listing | VLT-425 |
| EXT owed: when a listing ends | VLT-352 |
| EXT owed: whether a sale clears it. | VLT-146 |
| FCL owed: rounding, lender first | VLT-147 |
| FCL owed: the share of each | VLT-164 |
| FEE owed: the fee paid from a vault in the platform's token | VLT-323 |
| FEE owed: the share's size. | VLT-143 |
| FEE owed: the treasury vault's own rules. | VLT-212 |
| KPR owed: the alerts of a recovery address | VLT-600 |
| KPR owed: the alerts of a recovery claim | VLT-641 |
| KPR owed: the grant for a clawback from the linked chat | VLT-620 |
| KPR owed: the lock-only approval | VLT-420 |
| KPR owed: the pass that releases and sweeps a recovered account | VLT-632 |
| KPR owed: the pass that releases payouts and makes scheduled payments | VLT-511, VLT-542, VLT-702 |
| KPR owed: the pause watcher | VLT-721 |
| LON owed: a standing instruction's skip | VLT-155, VLT-157 |
| LON owed: the borrower's sale of collateral to repay | VLT-157 |
| LON owed: the swap of a loan's collateral | VLT-157 |
| LON owed: what a lock ends of a plan | VLT-425 |
| LON owed: what such a fall does to a lien | VLT-113 |
| MKT owed: a recovered account's lending slot | VLT-631 |
| MKT owed: what a lock ends of a lending slot | VLT-425 |
| OFR owed: a recovered account's offer | VLT-631 |
| OFR owed: what a lock ends of an offer | VLT-425 |
| POS owed: a recovered account's tokens | VLT-631 |
| POS owed: the holder lock | VLT-421, VLT-470 |
| RNT owed: its size and payee | VLT-148 |
