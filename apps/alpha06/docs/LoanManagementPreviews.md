# Loan management reads and remaining protocol requirements

## Settlement

Use the confirmed block for the position holder, loan, deadline, payoff, worth, held payments and current holder ledger. The borrower sees the full payoff from calculateRepaymentAmount. Subtract outstanding principal only when the total is known and at least that large. Through the due second this difference is interest. Later it includes late charges. A lender discount changes distribution only. Full repayment releases the remaining pledged collateral for the borrower position holder to claim.

Interest earned before fees can include interest already held. Never sum the two. Show the nonzero stamped interest fee rate, prior sellers’ entitlement and open advance owed. A missing worth read or a claim whose amount is unknown must stay unavailable. The wallet statement in Portfolio under Auto-lend shows indexed payment history for the last 30 days. A position snapshot cannot establish lifetime receipts.

The protocol team plans a full ERC-20 repayment preview after Wave 9 (#4977, provisional name `previewFullRepay`). It excludes early close-out, which has separate refusals. The lender fee discount remains unknown. For earlier payments blocked by a token transfer refusal only the count is known. Never infer the amount from that count. Wait for the exported interface before showing itemised late charges or net lender proceeds. Check its totals against repayment after a transfer, partial payment and advance, including any earlier sellers’ share, fee, advance deduction and collateral released. Keep a sale quote separate from a repayment estimate.

## Provider discovery

Use getFundedBalances and getOwnerAssetSlots at one block. Filter by asset, collateral, balance and minimum. Require getAdvanceSlot consent and a positive previewAdvance for the exact amount. A failed read or a remaining page prevents any market-wide absence claim. Changing the amount or refreshing invalidates the search. Recheck the selected provider at review and confirmation.

## Renewal

Use previewExtension for terms or the first refusal. The two cap getters already disable permissions from a former manager. Show both rate ranges, latest dates, any binding offer end and the opening and closing times. Flag an asset pause. A missing preview or missing funding or fee read cannot enable a review. Compare the quoted fee for the proposed end with the borrower’s cap. The funding estimate includes a fee bound, so a deficit against that upper bound alone does not establish a refusal. Keep simulation before signing for current funding, network pauses and other changes.
