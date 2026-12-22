import { parseAbi, parseEventLogs, type TransactionReceipt } from 'viem'
import { symbol } from './model.ts'

// Keep just the opening pair in the bundle. Tests compare the exported ABI.
export const openingEvents = parseAbi([
  'event LoanInitiated(uint256 indexed loanId,uint256 indexed offerId,address indexed lender,address borrower,uint256 principal,uint256 collateralAmount,address lenderHolder,address borrowerHolder)',
  'event LoanInitiatedDetails(uint256 indexed loanId,address indexed lender,address indexed borrower,(address principalAsset,uint256 interestRateBps,uint256 durationDays,uint64 dueTimestamp,uint8 assetType,uint8 collateralAssetType,uint256 tokenId,uint256 quantity,address collateralAsset,uint256 collateralAmount,uint256 collateralTokenId,uint256 collateralQuantity,address prepayAsset,uint256 prepayAmount,uint256 bufferAmount,bool riskAndTermsConsentFromBoth,bool allowsPartialRepay,bool allowsPrepayListing,uint8 periodicInterestCadence,address matcher,uint256 healthFactorAtInit,uint256 lenderTokenId,uint256 borrowerTokenId,uint8 sourceKind,bytes32 sourceRef,uint16 treasuryFeeBpsAtInit,uint16 loanInitiationFeeBpsAtInit,address integrator,uint8 warnings,bool rateFromLink) details)',
])

export function openingTerms(logs: TransactionReceipt['logs'], contract: string, account: string) {
  const events = parseEventLogs({abi: openingEvents, logs}).filter(e =>
    e.address.toLowerCase() === contract.toLowerCase() && e.args.borrower.toLowerCase() === account.toLowerCase())
  const details = events.filter(e=>e.eventName==='LoanInitiatedDetails')
  return events.flatMap(e=>{
    if(e.eventName!=='LoanInitiated') return []
    const {loanId, principal, lender} = e.args
    const companion = details.find(d=>d.args.loanId===loanId && d.args.lender===lender)
    const d = companion?.args.details
    return [{loanId, principal, lender, coin:d && symbol(d.principalAsset), days:d?.durationDays, rate:d?.interestRateBps}]
  })
}
