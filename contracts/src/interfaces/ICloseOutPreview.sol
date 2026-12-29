// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  ICloseOutPreview
 * @author Vaipakam Developer Team
 * @notice The read that answers as a close-out would (PRC-014, PRC-113), on
 *         `ForcedSalePreviewFacet`: for the Diamond's own steps, the flash-loan
 *         liquidator and off-chain readers.
 */
interface ICloseOutPreview {
    /// @notice The question asked, each answered by the view named here: the
    ///         loan's own type picks it, and the answer names it. Where no
    ///         basket view is named, the single-asset view refuses a basket.
    ///         A basket's sale plan is sized whether or not the step is due
    ///         yet; a single asset's is empty until it is.
    ///         Append only.
    enum CloseOutAskKind {
        HealthFactor, //         RiskFacet.calculateHealthFactor(id); a basket: basketHealthFactor(id)
        Ltv, //                  RiskFacet.calculateLTV(id)
        LiquidationSale, //      previewForcedSale(id, HealthFactorLiquidation); a basket: previewBasketSale(id, the same kind)
        SplitLiquidationSale, // previewForcedSale(id, HealthFactorSplitLiquidation)
        DefaultSale, //          previewForcedSale(id, TimeBasedDefault); a basket: previewBasketSale(id, the same kind)
        Discounted, //           previewDiscountedLiquidation(id)
        PriceBasis, //           closeOutPriceBasis(id)
        ExitPlan, //             ExitInstructionFacet.previewExit(id); a basket: BasketExitPlanFacet.previewBasketExit(id)
        TopUpPlan, //            StandingInstructionPlanFacet.previewCollateralTopUp(id)
        ReducePlan, //           BasketReduceFacet.previewBasketReduce(id): baskets only
        ReserveTopUpPlan, //     StandingInstructionPlanFacet.previewReserveTopUp(id): what the walk carries out
        LiquidationForm //       LiquidationFormFacet.liquidationForm(id): brought back or closed, for either kind of collateral
    }

    /// @param id   A loan id, except for `TopUpPlan` and `ReserveTopUpPlan`: a borrowing id.
    /// @param kind The question.
    struct CloseOutAsk {
        uint256 id;
        CloseOutAskKind kind;
    }

    /// @param ok    Whether the view answered.
    /// @param view_ The selector of the view asked: `data` has its shape.
    /// @param data  What it returned, or its refusal.
    struct CloseOutAnswer {
        bool ok;
        bytes4 view_;
        bytes data;
    }

    /// @notice See `ForcedSalePreviewFacet.previewAsCloseOut`.
    function previewAsCloseOut(CloseOutAsk[] calldata asks) external returns (CloseOutAnswer[] memory answers);

    /// @notice See `ForcedSalePreviewFacet.closeOutPriceBasis`.
    function closeOutPriceBasis(uint256 loanId) external view returns (bool primaryAlone, uint64 closesAt);
}
