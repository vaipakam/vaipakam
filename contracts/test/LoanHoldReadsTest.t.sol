// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";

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
}
