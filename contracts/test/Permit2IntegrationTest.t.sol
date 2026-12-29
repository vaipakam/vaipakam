// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";

import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VPFIToken} from "../src/token/VPFIToken.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ISignatureTransfer} from "../src/libraries/LibPermit2.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockPermit2} from "./mocks/MockPermit2.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {OfferPostCommit} from "../script/lib/OfferPostCommit.sol";
import {LibVaultCommitmentTypes} from "../src/vault/LibVaultCommitmentTypes.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";

/**
 * @title Permit2IntegrationTest
 * @notice Phase 8b.1 — verifies the new `*WithPermit` entry points on
 *         OfferFacet + VPFIDiscountFacet route their asset pulls
 *         through Uniswap's canonical Permit2 address and deliver the
 *         tokens to the expected destination.
 *
 * @dev Uses `vm.etch` to install a mock at the canonical Permit2
 *      address `0x000000000022D473030F116dDEE9F6B43aC78BA3`; the mock
 *      captures the call args and performs a plain `safeTransferFrom`
 *      so downstream assertions (vault balances, offer state) match
 *      what real Permit2 would produce. Full signature-flow coverage
 *      (EIP-712 digest, nonce burn, deadline revert) belongs in a
 *      separate fork test against real Permit2.
 */
contract Permit2IntegrationTest is SetupTest {
    // #229: VPFIDiscountFacet now cut by `SetupTest.setupHelper()`.
    // Prior local declaration + local cut dropped — references resolve
    // to the inherited SetupTest field.
    VPFIToken internal vpfi;
    MockPermit2 internal permit2Mock;
    address internal constant CANONICAL_PERMIT2 =
        0x000000000022D473030F116dDEE9F6B43aC78BA3;

    function setUp() public {
        setupHelper();

        // Install the MockPermit2 bytecode at the canonical address so
        // `LibPermit2.pull` routes here.
        permit2Mock = new MockPermit2();
        vm.etch(CANONICAL_PERMIT2, address(permit2Mock).code);

        // #229 — VPFIDiscountFacet is now cut by setupHelper(); the
        // prior local cut would double-cut and revert. Dropped.

        // Deploy + register VPFI.
        VPFIToken impl = new VPFIToken();
        ERC1967Proxy proxy = ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(impl), abi.encodeCall(
                VPFIToken.initialize,
                (address(this), address(this), address(this))
            )))));
        vpfi = VPFIToken(address(proxy));
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true);
        VPFITokenFacet(address(diamond)).setVPFIToken(address(vpfi));

        // Fund the test users for the pulls below.
        vpfi.transfer(lender, 10_000 ether);
        vpfi.transfer(borrower, 10_000 ether);
        ERC20Mock(mockERC20).mint(lender, 10_000 ether);
        ERC20Mock(mockERC20).mint(borrower, 10_000 ether);
        ERC20Mock(mockCollateralERC20).mint(lender, 10_000 ether);
        ERC20Mock(mockCollateralERC20).mint(borrower, 10_000 ether);

        // In the real flow users approve Permit2 once; the mock honours
        // the approval when transferring owner→to.
        vm.prank(lender);
        IERC20(mockERC20).approve(CANONICAL_PERMIT2, type(uint256).max);
        vm.prank(lender);
        IERC20(mockCollateralERC20).approve(CANONICAL_PERMIT2, type(uint256).max);
        vm.prank(borrower);
        IERC20(mockERC20).approve(CANONICAL_PERMIT2, type(uint256).max);
        vm.prank(borrower);
        IERC20(mockCollateralERC20).approve(CANONICAL_PERMIT2, type(uint256).max);
        vm.prank(borrower);
        IERC20(address(vpfi)).approve(CANONICAL_PERMIT2, type(uint256).max);
    }

    // ─── depositVPFIToVaultWithPermit ───────────────────────────────────────

    function testDepositVPFIToVaultWithPermitRoutesThroughPermit2() public {
        uint256 amount = 500 ether;
        ISignatureTransfer.PermitTransferFrom memory permit =
            _buildPermit(address(vpfi), amount);

        uint256 borrowerBalBefore = vpfi.balanceOf(borrower);
        address vault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(borrower);
        uint256 vaultBalBefore = vpfi.balanceOf(vault);

        vm.prank(borrower);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVaultWithPermit(
            amount,
            permit,
            "" // mock skips signature verification
        );

        // Token moved wallet → vault via Permit2.
        assertEq(
            vpfi.balanceOf(borrower),
            borrowerBalBefore - amount,
            "borrower VPFI debited"
        );
        assertEq(
            vpfi.balanceOf(vault),
            vaultBalBefore + amount,
            "vault VPFI credited"
        );

        // Mock recorded exactly one Permit2 call with the right args.
        MockPermit2 m = MockPermit2(CANONICAL_PERMIT2);
        assertEq(m.callCount(), 1, "permit2 called once");
        assertEq(m.lastOwner(), borrower, "owner = borrower");
    }

    // ─── createOffer with a Permit2 proof (Lender ERC20 offer) ───────────────

    /// @dev #3379 B3 part 2c: the Permit2 post is a proof kind of
    ///      `createOffer`. The creator's VAULT is the Permit2 spender, the
    ///      witness is the creator's `OfferPost` commitment, the permit's nonce
    ///      and deadline are the commitment's, and the token and amount are the
    ///      commitment's header, so a permit for another token cannot be made.
    function testCreateOfferWithPermitPullsPrincipalViaPermit2() public {
        uint256 principal = 10_000 ether;
        LibVaipakam.CreateOfferParams memory p = _lenderErc20OfferParams(principal);
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        uint256 vaultBalBefore = IERC20(mockERC20).balanceOf(lenderVault);
        LibVaultCommitmentTypes.VaultProof memory proof = LibVaultCommitmentTypes.VaultProof({
            proof: LibVaultCommitmentTypes.PROOF_PERMIT,
            nonce: 77,
            deadline: block.timestamp + 1 hours,
            sig: hex"01"
        });

        vm.prank(lender);
        uint256 offerId = OfferCreateFacet(address(diamond)).createOffer(p, type(uint64).max, proof);

        assertGt(offerId, 0, "offer created");
        assertEq(
            IERC20(mockERC20).balanceOf(lenderVault),
            vaultBalBefore + principal,
            "lender vault credited principal"
        );
        MockPermit2 m = MockPermit2(CANONICAL_PERMIT2);
        assertEq(m.callCount(), 1);
        assertEq(m.lastOwner(), lender, "owner = lender");
        assertEq(m.lastWitness(), OfferPostCommit.commitment(address(diamond), p, false, 77, proof.deadline));
        (ISignatureTransfer.TokenPermissions memory tp, uint256 pNonce, uint256 pDeadline) = m.lastPermit();
        assertEq(tp.token, mockERC20, "the commitment's asset");
        assertEq(tp.amount, principal, "the commitment's amount");
        assertEq(pNonce, 77, "the commitment's nonce");
        assertEq(pDeadline, proof.deadline, "the commitment's deadline");
        (, uint256 liened,) = abi.decode(
            VaipakamVaultImplementation(lenderVault).ledger(
                abi.encodeCall(VaultLedger.figures, (mockERC20, uint256(0)))
            ),
            (uint256, uint256, uint256)
        );
        assertEq(liened, principal, "the vault opened the offer's lien from the commitment");
    }

    /// @dev A Permit2 proof moves only an ERC-20 stake: an NFT lender post is
    ///      refused before anything else.
    function testCreateOfferPermitProofRefusesNftStake() public {
        LibVaipakam.CreateOfferParams memory p = _lenderErc20OfferParams(1);
        p.assetType = LibVaipakam.AssetType.ERC721;
        LibVaultCommitmentTypes.VaultProof memory proof;
        proof.proof = LibVaultCommitmentTypes.PROOF_PERMIT;
        vm.prank(lender);
        vm.expectRevert(OfferCreateFacet.InvalidAssetType.selector);
        OfferCreateFacet(address(diamond)).createOffer(p, type(uint64).max, proof);
    }

    // ─── acceptOfferWithPermit (borrower pulling ERC20 collateral) ──────────

    function testAcceptOfferWithPermitPullsCollateralViaPermit2() public {
        // First create a classic lender offer (no Permit2 here — the
        // lender funded the offer via the normal approve+create flow).
        uint256 principal = 10_000 ether;
        ERC20Mock(mockERC20).mint(lender, principal);
        vm.prank(lender);
        IERC20(mockERC20).approve(address(diamond), principal);
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _lenderErc20OfferParams(principal),
            type(uint64).max
        );

        // Now accept via Permit2 — borrower signs a permit for their
        // collateral amount and submits the signature with the accept. The
        // offer's required collateral is 1.8x principal (#998 S15 floor).
        uint256 requiredCollateral = (principal * 18) / 10;
        ISignatureTransfer.PermitTransferFrom memory permit =
            _buildPermit(mockCollateralERC20, requiredCollateral);

        address borrowerVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(borrower);
        uint256 collateralBalBefore = IERC20(mockCollateralERC20).balanceOf(
            borrowerVault
        );

        // #662 — borrower signs the AcceptTerms (offer exists by id, so build
        // from the stored offer); the Permit2 sig is the separate last arg.
        LibAcceptTerms.AcceptTerms memory _t =
            LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        bytes memory _acceptSig =
            LibAcceptTestSigner.sign(address(diamond), _t, borrowerPk);
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOfferWithPermit(
            offerId,
            _t,
            _acceptSig,
            permit,
            ""
        );

        // Borrower's collateral pulled via Permit2 into their vault.
        assertEq(
            IERC20(mockCollateralERC20).balanceOf(borrowerVault) -
                collateralBalBefore,
            requiredCollateral,
            "collateral routed to borrower vault"
        );
        // Two Permit2 calls total would mean both collateral + prepay
        // fired; ERC20 loans don't prepay, so expect exactly one.
        assertEq(MockPermit2(CANONICAL_PERMIT2).callCount(), 1);
    }

    /// @dev A borrower's offer is funded from the acceptor's vault, so there is
    ///      no wallet payment for Permit2 to make.
    function testAcceptOfferWithPermitNotAvailableOnABorrowerOffer() public {
        LibVaipakam.CreateOfferParams memory p = _lenderErc20OfferParams(1000 ether);
        p.offerType = LibVaipakam.OfferType.Borrower;
        p.maxLiqDiscountBps = 10_000;
        ERC20Mock(mockCollateralERC20).mint(borrower, p.collateralAmount);
        vm.prank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), p.collateralAmount);
        vm.prank(borrower);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildTerms(address(diamond), lender, offerId, true, 0);
        ISignatureTransfer.PermitTransferFrom memory permit = _buildPermit(mockERC20, 1000 ether);
        vm.prank(lender);
        vm.expectRevert(OfferAcceptFacet.Permit2NotAvailable.selector);
        OfferAcceptFacet(address(diamond)).acceptOfferWithPermit(offerId, t, "", permit, "");
    }

    // ─── Permit2TokenMismatch — defends against permits signed for ──────────
    // ─── the wrong ERC-20 (frontend bug or hostile frontend) ────────────────

    function testDepositVPFIWithPermitRevertsOnWrongToken() public {
        // Permit signed for the WRONG asset (mockERC20, not VPFI). Without
        // the LibPermit2 token-binding check, Permit2 would faithfully
        // pull mockERC20 while {_prepareDeposit} re-stamps the VPFI
        // accumulator — a real correctness bug. Now reverts cleanly.
        ISignatureTransfer.PermitTransferFrom memory wrongPermit =
            _buildPermit(mockERC20, 500 ether);

        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.Permit2TokenMismatch.selector,
                address(vpfi),
                mockERC20
            )
        );
        VPFIDiscountFacet(address(diamond)).depositVPFIToVaultWithPermit(
            500 ether,
            wrongPermit,
            ""
        );
    }

    function testAcceptOfferWithPermitRevertsOnWrongCollateralToken() public {
        // Set up a lender ERC-20 offer with the classic flow.
        uint256 principal = 1_000 ether;
        ERC20Mock(mockERC20).mint(lender, principal);
        vm.prank(lender);
        IERC20(mockERC20).approve(address(diamond), principal);
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _lenderErc20OfferParams(principal),
            type(uint64).max
        );

        // Borrower signs a permit for the WRONG asset (the principal
        // token rather than the collateral). The accept path expects
        // the collateral and must reject the mismatched permit.
        ISignatureTransfer.PermitTransferFrom memory wrongPermit =
            _buildPermit(mockERC20, principal);

        // #662 — build+sign BEFORE expectRevert (the view-calls would consume
        // it). Terms are valid, so binding passes and the permit pull is what
        // reverts with Permit2TokenMismatch — original intent preserved.
        LibAcceptTerms.AcceptTerms memory _t =
            LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        bytes memory _acceptSig =
            LibAcceptTestSigner.sign(address(diamond), _t, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.Permit2TokenMismatch.selector,
                mockCollateralERC20,
                mockERC20
            )
        );
        OfferAcceptFacet(address(diamond)).acceptOfferWithPermit(
            offerId,
            _t,
            _acceptSig,
            wrongPermit,
            ""
        );
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    function _buildPermit(address token, uint256 amount)
        internal
        view
        returns (ISignatureTransfer.PermitTransferFrom memory)
    {
        return
            ISignatureTransfer.PermitTransferFrom({
                permitted: ISignatureTransfer.TokenPermissions({
                    token: token,
                    amount: amount
                }),
                nonce: uint256(uint160(address(this))) + block.timestamp,
                deadline: block.timestamp + 1800
            });
    }

    function _lenderErc20OfferParams(uint256 principal)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: principal,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                // #998 S15 floor: collateral >= ~1.765x lending on liquid
                // ERC-20 both-legs offers. 1.8x clears it (was 1x principal).
                collateralAmount: (principal * 18) / 10,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: principal,
                interestRateBpsMax: 500,
                collateralAmountMax: (principal * 18) / 10,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: false,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            });
    }
}
