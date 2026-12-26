// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {InvariantBase} from "./InvariantBase.sol";
import {Handler} from "./Handler.sol";
import {HelperTest} from "../HelperTest.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {LendingBalanceFacet} from "../../src/facets/LendingBalanceFacet.sol";
import {MarketLedgerFacet} from "../../src/facets/MarketLedgerFacet.sol";
import {ReadyBalanceFacet} from "../../src/facets/ReadyBalanceFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {VaultDepositoryFacet} from "../../src/facets/VaultDepositoryFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibTestOfferPost} from "../helpers/TestOfferPoster.sol";
import {LibTestPayout} from "../helpers/LibTestPayout.sol";
import {LibTestPositionNFT} from "../helpers/LibTestPositionNFT.sol";

/// @dev What an owner tries on a balance that may not be theirs, between the
///      handler's own steps: move a position token on, withdraw, spend.
contract OwnMoneyHandler is Test {
    InvariantBase internal base;
    Handler internal inner;
    address internal diamond;

    constructor(InvariantBase b, Handler h) {
        base = b;
        inner = h;
        diamond = address(b.diamond());
    }

    function actor(uint256 seed) public view returns (address) {
        return seed % 6 < 3 ? base.lenderAt(seed % 3) : base.borrowerAt(seed % 3);
    }

    function movePosition(uint256 loanSeed, bool lenderSide, uint256 toSeed) external {
        uint256 n = inner.loanIdsLength();
        if (n == 0) return;
        LibVaipakam.Loan memory l = LoanFacet(diamond).getLoanDetails(inner.loanIdAt(loanSeed % n));
        uint256 tokenId = lenderSide ? l.lenderTokenId : l.borrowerTokenId;
        try LibTestPositionNFT.core(diamond).ownerOf(tokenId) returns (address from) {
            LibTestPositionNFT.waitOutCooldown(diamond, tokenId);
            vm.prank(from);
            try LibTestPositionNFT.core(diamond).transferFrom(from, actor(toSeed), tokenId) {} catch {}
        } catch {}
    }

    function withdrawAll(uint256 seed) external {
        LibTestPayout.withdrawAllFree(diamond, actor(seed));
    }

    function setAsideToLend(uint256 seed, bool weth, uint256 amount) external {
        address who = actor(seed);
        address asset = weth ? base.mockWeth() : base.mockUsdc();
        amount = bound(amount, 1, 1_000 ether);
        try this.lend(who, asset, amount) {} catch {}
    }

    function lend(address who, address asset, uint256 amount) external {
        vm.prank(who);
        LibTestOfferPost.addLendingBalance(diamond, asset, amount);
    }
}

/**
 * @title  OwnMoneyInvariant
 * @notice In every vault, in every ERC-20, what is free is never more than
 *         what the owner put in or was paid: everything else that rests there
 *         is under a lien or a reservation.
 */
contract OwnMoneyInvariant is Test {
    InvariantBase internal base;
    Handler internal handler;
    OwnMoneyHandler internal owners;

    function setUp() public {
        base = new InvariantBase();
        base.deploy();
        handler = new Handler(base);
        handler.enableRentals();
        owners = new OwnMoneyHandler(base, handler);
        // The lending balance is the plainest way to spend vault money; the
        // market ledger it reports to is not part of this fixture.
        address diamond = address(base.diamond());
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](2);
        HelperTest selectors = new HelperTest();
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LendingBalanceFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors.getLendingBalanceFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ReadyBalanceFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors.getReadyBalanceFacetSelectors()
        });
        vm.prank(address(base));
        IDiamondCut(diamond).diamondCut(cuts, address(0), "");
        vm.mockCall(diamond, abi.encodeWithSelector(MarketLedgerFacet.syncBalance.selector), "");
        targetContract(address(handler));
        targetContract(address(owners));
    }

    function invariant_FreeIsNeverMoreThanTheOwnersOwn() public view {
        VaultDepositoryFacet depo = VaultDepositoryFacet(address(base.diamond()));
        for (uint256 i; i < 6; ++i) {
            address who = owners.actor(i);
            _check(depo, who, base.mockUsdc());
            _check(depo, who, base.mockWeth());
        }
    }

    /// @dev The spend the handler tries is a live one: an owner's own money
    ///      does reach their lending balance.
    function test_ownMoneyCanBeSetAsideToLend() public {
        address who = owners.actor(0);
        owners.lend(who, base.mockUsdc(), 1 ether);
        assertEq(LendingBalanceFacet(address(base.diamond())).getLendingBalance(who, base.mockUsdc()), 1 ether);
    }

    function _check(VaultDepositoryFacet depo, address who, address asset) private view {
        uint256 free = depo.freeHolding(who, uint8(LibVaipakam.AssetType.ERC20), asset, 0);
        assertLe(free, depo.getDepositoryHolding(who, asset, 0), "free money that is not the owner's own");
    }
}
