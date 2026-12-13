// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";

/// @title  LoanHoldReadsTest
/// @notice The two loan-hold reads the apps state before a dry run: the
///         linked sale listing (#3308) and the party a frozen payout was
///         recorded for (#3340). Each returns the stored value, zero when none,
///         through the Diamond as the production cut routes it.
contract LoanHoldReadsTest is SetupTest {
    uint256 internal constant LOAN_ID = 7;

    function setUp() public {
        setupHelper();
    }

    function test_getLoanSaleOffer_readsTheLinkedListing() public {
        SaleExitVerdictFacet v = SaleExitVerdictFacet(address(diamond));
        assertEq(v.getLoanSaleOffer(LOAN_ID), 0, "none linked");
        TestMutatorFacet(address(diamond)).setLoanToSaleOfferIdRaw(LOAN_ID, 42);
        assertEq(v.getLoanSaleOffer(LOAN_ID), 42, "the linked listing");
        assertEq(v.getLoanSaleOffer(LOAN_ID + 1), 0, "per loan");
        TestMutatorFacet(address(diamond)).setLoanToSaleOfferIdRaw(LOAN_ID, 0);
        assertEq(v.getLoanSaleOffer(LOAN_ID), 0, "cleared");
    }

    function test_getLoanOffsetOffer_readsTheLinkedOffset() public {
        SaleExitVerdictFacet v = SaleExitVerdictFacet(address(diamond));
        assertEq(v.getLoanOffsetOffer(LOAN_ID), 0, "none linked");
        TestMutatorFacet(address(diamond)).setLoanToOffsetOfferIdRaw(LOAN_ID, 43);
        assertEq(v.getLoanOffsetOffer(LOAN_ID), 43, "the linked offset");
        assertEq(v.getLoanSaleOffer(LOAN_ID), 0, "not a sale listing");
    }

    function test_getFrozenClaimant_readsEachSide() public {
        ClaimViewFacet c = ClaimViewFacet(address(diamond));
        address lenderParty = makeAddr("frozen-lender");
        address borrowerParty = makeAddr("frozen-borrower");
        assertEq(c.getFrozenClaimant(LOAN_ID, true), address(0), "lender side none");
        assertEq(c.getFrozenClaimant(LOAN_ID, false), address(0), "borrower side none");

        TestMutatorFacet(address(diamond)).setSanctionsFrozenClaimant(LOAN_ID, true, lenderParty);
        assertEq(c.getFrozenClaimant(LOAN_ID, true), lenderParty, "lender side recorded");
        assertEq(c.getFrozenClaimant(LOAN_ID, false), address(0), "borrower side untouched");

        TestMutatorFacet(address(diamond)).setSanctionsFrozenClaimant(LOAN_ID, false, borrowerParty);
        assertEq(c.getFrozenClaimant(LOAN_ID, false), borrowerParty, "borrower side recorded");
        assertEq(c.getFrozenClaimant(LOAN_ID, true), lenderParty, "lender side kept");
    }

    /// #3183 — what is held for the lender position, its asset, the flagged
    /// party it is reserved for, and whether it can be released now.
    function test_getHeldForLender_statesHeldAndFrozen() public {
        ClaimViewFacet c = ClaimViewFacet(address(diamond));
        (address asset, uint256 amount, address frozenFor, bool releasable) = c.getHeldForLender(LOAN_ID);
        assertEq(amount, 0);
        assertEq(asset, address(0));
        assertFalse(releasable, "nothing held");

        LibVaipakam.Loan memory loan;
        loan.id = LOAN_ID;
        loan.assetType = LibVaipakam.AssetType.ERC721;
        loan.principalAsset = makeAddr("nft");
        loan.prepayAsset = makeAddr("prepay");
        TestMutatorFacet(address(diamond)).setLoan(LOAN_ID, loan);
        TestMutatorFacet(address(diamond)).setHeldForLenderRaw(LOAN_ID, 5 ether);
        (asset, amount, frozenFor, releasable) = c.getHeldForLender(LOAN_ID);
        assertEq(asset, loan.prepayAsset, "a rental's rent is held in the prepay asset");
        assertEq(amount, 5 ether);
        assertEq(frozenFor, address(0));
        assertTrue(releasable, "nothing frozen");

        address flagged = makeAddr("flagged-holder");
        TestMutatorFacet(address(diamond)).setSanctionsFrozenClaimant(LOAN_ID, true, flagged);
        (, , frozenFor, releasable) = c.getHeldForLender(LOAN_ID);
        assertEq(frozenFor, flagged);
        assertFalse(releasable, "no screening list to clear the party");

        MockSanctionsList list = new MockSanctionsList();
        list.setFlagged(flagged, true);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        (, , , releasable) = c.getHeldForLender(LOAN_ID);
        assertFalse(releasable, "still flagged");
        list.setFlagged(flagged, false);
        (, , , releasable) = c.getHeldForLender(LOAN_ID);
        assertTrue(releasable, "released once the party reads clean");
    }
}
