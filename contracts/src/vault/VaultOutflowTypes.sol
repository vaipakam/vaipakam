// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  VaultOutflowTypes
 * @author Vaipakam Developer Team
 * @notice The one vocabulary every vault outflow is described in (#3205 part 2,
 *         `docs/DesignsAndPlans/VaultOutflowPolicyDesign.md` §3.1 and §3.3).
 *         The Diamond's policy host ({VaultOutflowFacet}) builds these, and the
 *         vault checks them on its own before anything moves.
 *
 * @dev    Stage A of part 2 (decided default, 2026-11-08) carries every field
 *         the vault-side lien checks of Stage B (#3379) will read: `ref`, the
 *         class and the position token. Stage B adds checks against them; it
 *         does not add an entry point or a field.
 */
library VaultOutflowTypes {
    /// @notice #3437 step 5 — how many earlier price guards, and earlier
    ///         listing conduits, one vault code may accept beside the
    ///         current one. A loan still on an older guard or conduit has to
    ///         be moved off it (the announced retirement of #3437 step 4)
    ///         before a vault version that no longer lists it ships.
    /// @dev    Declared in the library, not at file level: the static
    ///         analyser CI runs cannot resolve a file-level constant used as
    ///         an array length inside a library struct, and stops.
    uint256 internal constant MAX_PRIOR_ENDPOINTS = 2;

    /// @notice What kind of asset moves.
    enum AssetKind {
        ERC20,
        ERC721,
        ERC1155
    }

    /**
     * @notice Who an outflow may reach. Each class names how its recipient is
     *         established; the vault checks that independently (layer 2).
     * @dev    APPEND-ONLY: the ordinals are emitted in {VaultOutflowFacet}'s
     *         movement event and read by the indexer.
     *         - Owner: the vault owner's own wallet.
     *         - OwnerAllowlisted: a protected account's allowlisted address,
     *           after its delay. Checked by the Diamond only until Stage B
     *           moves the allowlist into the vault.
     *         - PositionHolder: the vault of whoever holds THIS vault's side of
     *           the position now (a release, a claim, a consolidation).
     *         - Counterparty: the vault of whoever holds the OTHER side of the
     *           same loan now.
     *         - MatchedCounterparty: an internal-match leg: the paying loan
     *           (`ref`) pays the vault of the STORED lender of the loan it was
     *           matched against (`counterRef`), where that loan's lender claim
     *           finds it; `positionToken` is that loan's lender token.
     *         - Treasury: the treasury fixed in the vault code (#3431).
     *         - SwapAdapter: RETIRED by #3431 — the vault refuses it. A swap
     *           leaves a vault only through its `swapOut`, judged by the
     *           balances it measures.
     *         - ListingEscrow: an ERC-1155 listing escrow this vault created.
     *         - Incentive: the actor of this action (liquidator bonus, match
     *           fee, keeper reward).
     *         - LiquidationBuyer: the liquidator that paid the loan's debt in
     *           this same transaction.
     *         - SellerClaim: a recorded prior seller of this loan.
     *         - Retired11: position 11, retired with the platform's own
     *           lending vault (#4137). No vault pays to it; kept so every
     *           later member keeps its number.
     *         - DiamondTransient: the Diamond itself, within one transaction,
     *           with its onward leg declared in `reason`.
     *         - ClaimCustody: the vault of the loan side's STORED party, where a
     *           settlement parks that side's share until its claim pays the
     *           current holder (decided default, 2026-11-08): a side that
     *           cannot be consolidated to its holder (an NFT rental, a
     *           FallbackPending loan, a Tier-2 sanctioned holder, a live
     *           listing) keeps its custody with the stored party. The vault
     *           checks only that the destination is a genuine Vaipakam vault;
     *           the claim that leaves it is holder-bound (PositionHolder).
     *         - PrincipalToBorrower: a new loan's net principal, from the
     *           lender's vault into the vault of the borrower of THIS accept.
     *           At delivery the loan and its position NFTs do not exist yet, so
     *           there is no holder to read; the vault checks a genuine vault
     *           until Stage B binds it to the signed accept terms.
     *         - Consolidation: a transferred side's custody moving from its
     *           stored party's vault to the CURRENT holder's vault, still under
     *           the side's lien (#594): holder-bound like PositionHolder, but
     *           not free money, so the move books it as custody.
     *         - Recovery (#3246 part 2): a protected account's recovery
     *           address in force, read by the vault from its own record, or
     *           that address's own vault when it is itself a protected
     *           account. Only a clawback and a recovered account's sweep use
     *           it; it passes no payout queue.
     *         - IntegratorShare: a registered integrator's share of a new
     *           loan's initiation fee (#3682), from the lender's vault into the
     *           vault of the integrator's payout account, which the Diamond
     *           derives from the integrator registry. The vault checks a
     *           genuine vault.
     *         - ReferralShare: an inviter's share of a new loan's initiation
     *           fee (#3722), from the lender's vault to the inviter's WALLET
     *           (an inviter needs no vault). `to` names the new user; the
     *           Diamond derives the inviter from that user's own binding and
     *           refuses one whose period has ended. A protected inviter is
     *           paid into its vault, as for every wallet payout.
     *         - OwnRelease (payout rule, owner decision 2026-11-19): an
     *           amount already in the entitled account's OWN vault under a
     *           lien or a reservation (Auto-lend capital, a loan reserve, a
     *           prior seller's interest, a sale vehicle's collateral), which
     *           the caller has just released from that lien or reservation by
     *           exactly the amount. Nothing moves and the vault is never
     *           called: the Diamond checks the amount is now unencumbered and
     *           credits it to the account's free balance (the depository
     *           ledger), never past what the vault holds unencumbered. It
     *           passes no payout queue, since nothing leaves the vault.
     *         - OfferHolder (#3744): an open offer's escrow, from its
     *           creator's vault into the vault of whoever holds the offer's
     *           position token now, as free balance. The Diamond reads the
     *           holder from the token; when the creator still holds it,
     *           nothing moves. The vault checks the holder's vault, as for
     *           PositionHolder.
     *         - AdvanceToHolder (#3760): an advance on a loan, from the Auto-lend
     *           slot owner's vault into the vault of the holder of THAT loan's
     *           lender token now (`positionToken`), as free balance. Only the
     *           amount the advance host authorized in this transaction moves.
     *         - AdvanceRepayment (#3760): money booked to an advance, from the
     *           vault that holds it into the vault of the advance's slot owner,
     *           read from the advance record (never named by the caller), as
     *           free balance. Not a payout to the holder, so the holder's
     *           protection delay does not hold it. Only the amount the advance
     *           host authorized in this transaction moves.
     *         What a loan or an open offer owes a party always lands in the
     *         position holder's VAULT as free balance (PositionHolder); only
     *         the owner's own withdrawal reaches a wallet (owner decision
     *         2026-11-19, #3710).
     */
    enum OutflowClass {
        Owner,
        OwnerAllowlisted,
        PositionHolder,
        Counterparty,
        MatchedCounterparty,
        Treasury,
        SwapAdapter,
        ListingEscrow,
        Incentive,
        LiquidationBuyer,
        SellerClaim,
        Retired11,
        DiamondTransient,
        ClaimCustody,
        PrincipalToBorrower,
        Consolidation,
        Recovery,
        IntegratorShare,
        ReferralShare,
        OwnRelease,
        OfferHolder,
        AdvanceToHolder,
        AdvanceRepayment
    }

    /// @notice #3246 part 2 — one asset a clawback or a recovered account's
    ///         sweep moves: its free balance, whatever it is when the move
    ///         runs (one for an ERC-721 the account holds free).
    struct ClawbackAsset {
        AssetKind kind;
        address asset;
        uint256 tokenId;
    }

    /// @notice Who a just-in-time allowance may name as spender.
    /// @dev    APPEND-ONLY. Conduit: the listing conduit fixed in the vault
    ///         code (a listing fill). OrderTaker: the 1inch order protocol
    ///         fixed in the vault code (the swap-to-repay limit-order fill).
    enum GrantClass {
        Conduit,
        OrderTaker
    }

    /**
     * @notice One movement out of a vault.
     * @param kind          The asset kind.
     * @param asset         The token contract.
     * @param tokenId       The NFT id (0 for ERC-20).
     * @param amount        The amount (1 for ERC-721).
     * @param to            The recipient. For the holder classes it is the
     *                      payee's VAULT, which the vault checks against
     *                      `positionToken`'s holder.
     * @param class_        How `to` is established.
     * @param ref           The loan or offer the movement belongs to (0 for
     *                      the owner classes).
     * @param positionToken For PositionHolder, Counterparty and
     *                      MatchedCounterparty: the position NFT whose current
     *                      holder's vault is the payee. 0 otherwise.
     * @param reason        The business reason (an {OutflowReason} ordinal),
     *                      named in the movement event.
     * @param counterRef    For MatchedCounterparty: the receiving loan. 0
     *                      otherwise.
     */
    struct Outflow {
        AssetKind kind;
        address asset;
        uint256 tokenId;
        uint256 amount;
        address to;
        OutflowClass class_;
        uint256 ref;
        uint256 positionToken;
        uint8 reason;
        uint256 counterRef;
    }

    /**
     * @notice One just-in-time allowance, for the transaction that uses it.
     * @param kind    ERC20 or ERC721 (an ERC-1155 listing goes through an
     *                escrow; the vault never grants an operator approval).
     * @param asset   The token contract.
     * @param tokenId The NFT id (0 for ERC-20).
     * @param amount  The ERC-20 amount (1 for ERC-721).
     * @param spender The registry conduit or order protocol.
     * @param class_  Which registry set `spender` must belong to.
     * @param lienClass The class (`LibVaultLienTypes`) of the lien the grant
     *                draws on: the loan's collateral lien, or a pledged NFT's
     *                own lien under an offer no loan opened from yet.
     * @param ref     That lien's number: the loan's or the offer's.
     */
    struct Grant {
        AssetKind kind;
        address asset;
        uint256 tokenId;
        uint256 amount;
        address spender;
        GrantClass class_;
        uint8 lienClass;
        uint256 ref;
    }
    /**
     * @notice #3431 — the endpoints a vault implementation fixes in its code
     *         at construction. A zero entry leaves its class closed.
     * @param treasury      The only treasury-class payee.
     * @param seaport       The Seaport the vault answers ERC-1271 for.
     * @param orderProtocol The 1inch order protocol the vault answers ERC-1271
     *                      for and may approve as order taker.
     * @param conduit       The listing conduit new listings use; the vault or
     *                      its escrow may approve it.
     * @param conduitKey    Its Seaport conduit key.
     * @param priceGuard    The price guard new loans use (#3447), read from
     *                      #3268.
     * @param protection    #3379 B2 — the `VaultProtection` code every vault
     *                      delegatecalls for its protected-mode writes.
     * @param limit        The vault's own line of the withdrawal limit
     *                     (`VaultLimit`), which every vault delegatecalls.
     * @param priorPriceGuards  #3437 step 5 — earlier price guards still used
     *                      by open loans, accepted beside `priceGuard`. Filled
     *                      from the first slot; a zero slot is unused.
     * @param priorConduits #3437 step 5 — earlier listing conduits still used
     *                      by open loans' listings, accepted beside `conduit`,
     *                      each with its key at the same index in
     *                      `priorConduitKeys`. Filled from the first slot.
     * @param priorConduitKeys The keys of `priorConduits`.
     */
    struct VaultEndpoints {
        address treasury;
        address seaport;
        address orderProtocol;
        address conduit;
        bytes32 conduitKey;
        address priceGuard;
        address protection;
        address limit;
        address[MAX_PRIOR_ENDPOINTS] priorPriceGuards;
        address[MAX_PRIOR_ENDPOINTS] priorConduits;
        bytes32[MAX_PRIOR_ENDPOINTS] priorConduitKeys;
    }

    /**
     * @notice #3431 — one atomic swap out of a vault, judged by its result.
     * @param assetIn      ERC-20 the vault sells.
     * @param maxIn        The most of `assetIn` the adapter may take.
     * @param adapter      A contract on the fixed `ISwapAdapter` interface.
     * @param assetOut     ERC-20 the recipient must receive.
     * @param minOut       The least the recipient's `assetOut` balance must rise.
     * @param to           The recipient: this vault, its owner, or the vault of
     *                     `positionToken`'s current holder.
     * @param positionToken The position whose holder's vault `to` may be.
     * @param ref          The loan (or other record) this swap serves.
     * @param adapterData  The adapter's routing payload.
     */
    struct SwapOut {
        address assetIn;
        uint256 maxIn;
        address adapter;
        address assetOut;
        uint256 minOut;
        address to;
        uint256 positionToken;
        uint256 ref;
        bytes adapterData;
    }

}

/**
 * @notice The business reason an outflow carries, named in the movement event
 *         so a reader sees why money moved, not only where.
 * @dev    APPEND-ONLY, like the classes.
 */
library OutflowReason {
    uint8 internal constant WITHDRAW = 0; // the owner's own withdrawal
    uint8 internal constant PAYOUT_RELEASE = 1; // a protected-mode queued payout released
    uint8 internal constant ESCAPE = 2; // a protected-mode escape withdrawal
    uint8 internal constant OFFER_REFUND = 3; // an offer cancelled or mutated: its deposit back
    uint8 internal constant PRINCIPAL = 4; // a loan's principal to its borrower
    uint8 internal constant REPAYMENT = 5; // a repayment to the lender side
    uint8 internal constant INTEREST = 6; // a periodic interest settlement
    uint8 internal constant COLLATERAL_RELEASE = 7; // collateral back to the borrower side
    uint8 internal constant CLAIM = 8; // a terminal claim to the position holder
    uint8 internal constant DEFAULT_TRANSFER = 9; // collateral to the lender on default
    uint8 internal constant LIQUIDATION = 10; // a liquidation leg
    uint8 internal constant FEE = 11; // a treasury fee or cut
    uint8 internal constant INCENTIVE = 12; // a liquidator, matcher or keeper reward
    uint8 internal constant SWAP = 13; // a swap through a registry adapter
    uint8 internal constant SALE = 14; // a loan or collateral sale leg
    uint8 internal constant CONSOLIDATION = 15; // two positions of one holder merged
    uint8 internal constant SELLER_CLAIM = 16; // a prior seller's interest claim
    // 17 was BACKSTOP, a backstop leg; retired with the backstop (#4137). Not reused.
    uint8 internal constant RECYCLE = 18; // VPFI into the recycle bucket (Diamond transient)
    uint8 internal constant PARTIAL_WITHDRAWAL = 19; // surplus collateral to the borrower side
    uint8 internal constant LISTING_ESCROW = 20; // an ERC-1155 listing's lot into its escrow
    uint8 internal constant SANCTIONED_LOCK = 21; // a sanctioned party's share into its lock
    uint8 internal constant RENTAL = 22; // a rental settlement leg
    uint8 internal constant CLAWBACK = 23; // #3246 part 2: a clawback to the recovery address
    uint8 internal constant RECOVERY_SWEEP = 24; // #3246 part 2: a recovered account's later free balance swept there
    uint8 internal constant STANDING_INSTRUCTION = 25; // #3681: a standing instruction's draw on a loan reserve
    uint8 internal constant INTEGRATOR_SHARE = 26; // an integrator's share of the initiation fee
    uint8 internal constant REFERRAL_SHARE = 27; // an inviter's share of the initiation fee
    uint8 internal constant CAPITAL_RELEASE = 28; // Auto-lend capital released into its account's free balance
    uint8 internal constant RESERVE_RELEASE = 29; // a loan reserve released into its depositor's free balance
    uint8 internal constant ADVANCE = 30; // #3760: an advance to a lender position's holder
    uint8 internal constant ADVANCE_REPAYMENT = 31; // #3760: an advance repaid to its slot owner
    /// @dev #4211 — labels for two steps at the borrower side holder's own
    ///      choice. They carry no rule: the holder-step guard
    ///      ({LibHolderStepGuard}) judges every movement by its shape, and a
    ///      step that names a loan from its borrower side's vault waits
    ///      whatever reason it carries, unless that reason is on the guard's
    ///      one closed list of steps the platform forces.
    uint8 internal constant HOLDER_PAYMENT = 32; // #4211: a holder's payment to the lender side from the vault's free balance
    uint8 internal constant HOLDER_SALE = 33; // #4211: a sale of a loan's collateral at the holder's choice

}
