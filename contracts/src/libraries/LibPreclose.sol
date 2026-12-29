// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibAuth} from "./LibAuth.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaipakamNFTFacet} from "../facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../facets/VaultFactoryFacet.sol";

/**
 * @title LibPreclose
 * @author Vaipakam Developer Team
 * @notice The steps the borrower's early-close routes share: the direct
 *         preclose and the obligation handover ({PrecloseFacet}) and the
 *         offset route ({PrecloseOffsetFacet}). One source for each step, so
 *         the two facets cannot drift apart on who may act, which asset is
 *         paid or how a closed loan's positions are marked.
 * @dev    Split out with {PrecloseOffsetFacet} (#3410), when PrecloseFacet
 *         ran out of EIP-170 room; until then these were private helpers of
 *         PrecloseFacet. Every function is `internal`, so each facet compiles
 *         its own copy — the library is a single SOURCE, not a shared host.
 */
library LibPreclose {
    /// @dev The authority check every preclose entry runs: only the borrower
    ///      position's holder (or, once a protected-account replacement retired
    ///      it, its controller). No keeper may start a direct close, a handover
    ///      or an offset (K1, KeeperApprovalsReviewDesign section 4): the
    ///      handover and the offset choose terms the borrower is bound to, and
    ///      someone else who wants a loan paid off uses the ordinary repayment,
    ///      which takes any payer (#3779).
    function requireHolder(LibVaipakam.Loan storage loan) internal view {
        LibAuth.requireBorrowerNftOwner(loan);
    }

    /// @dev The ERC-20 a loan is paid in: the principal asset for an ERC-20
    ///      loan, the prepay asset for an NFT rental.
    function paymentAsset(LibVaipakam.Loan storage loan) internal view returns (address) {
        return loan.assetType == LibVaipakam.AssetType.ERC20 ? loan.principalAsset : loan.prepayAsset;
    }

    /// @dev Clears the renter of an NFT rental's token as the loan closes.
    function resetNftRenter(LibVaipakam.Loan storage loan) internal {
        setNftRenter(loan, address(0), 0);
    }

    /// @dev Names `renter` as the user of an NFT rental's token until
    ///      `expires`; the zero address clears it.
    function setNftRenter(LibVaipakam.Loan storage loan, address renter, uint64 expires) internal {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(VaultFactoryFacet.vaultSetRentalUser.selector, loan.id, renter, expires),
            IVaipakamErrors.NFTRenterUpdateFailed.selector
        );
    }

    /// @dev Marks both position NFTs of a closed loan `LoanRepaid`.
    function setLoanClaimable(LibVaipakam.Loan storage loan, uint256 loanId) internal {
        markPosition(loanId, loan.lenderTokenId, LibVaipakam.LoanPositionStatus.LoanRepaid);
        markPosition(loanId, loan.borrowerTokenId, LibVaipakam.LoanPositionStatus.LoanRepaid);
    }

    /// @dev Marks one position NFT of the loan with `status`.
    function markPosition(uint256 loanId, uint256 tokenId, LibVaipakam.LoanPositionStatus status) internal {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector, tokenId, loanId, status),
            IVaipakamErrors.NFTStatusUpdateFailed.selector
        );
    }
}
