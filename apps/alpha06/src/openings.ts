import { parseAbi, parseEventLogs, type TransactionReceipt } from 'viem'
import { symbol } from './model.ts'

// Keep just the opening pair in the bundle. Tests compare the exported ABI.
export const openingEvents = parseAbi([
  'event LoanInitiated(uint256 indexed loanId,uint256 indexed offerId,address indexed lender,address borrower,uint256 principal,uint256 collateralAmount,address lenderHolder,address borrowerHolder)',
  'event LoanInitiatedDetails(uint256 indexed loanId,address indexed lender,address indexed borrower,(address principalAsset,uint256 interestRateBps,uint256 durationDays,uint64 dueTimestamp,uint8 assetType,uint8 collateralAssetType,uint256 tokenId,uint256 quantity,address collateralAsset,uint256 collateralAmount,uint256 collateralTokenId,uint256 collateralQuantity,address prepayAsset,uint256 prepayAmount,uint256 bufferAmount,bool riskAndTermsConsentFromBoth,bool allowsPartialRepay,bool allowsPrepayListing,uint8 periodicInterestCadence,address matcher,uint256 healthFactorAtInit,uint256 lenderTokenId,uint256 borrowerTokenId,uint8 sourceKind,bytes32 sourceRef,uint16 treasuryFeeBps,uint16 loanInitiationFeeBpsAtInit,address integrator,uint8 warnings,bool rateFromLink,uint32 graceSchedule) details)',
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

// A confirmed transaction remains confirmed even if the provider omits a companion event.
const datedEvents = parseAbi([
  'event LoanTermFromDueBy(uint256 indexed loanId,uint256 indexed offerId,uint64 dueBy,uint256 termDays)',
])
export function datedOpening(logs:TransactionReceipt['logs'],contract:string,lender:string,offerId:bigint,dueBy:bigint,days:bigint) {
  const local = logs.filter(e=>e.address.toLowerCase()===contract.toLowerCase())
  const dates = parseEventLogs({abi:datedEvents,logs:local})
  const events = parseEventLogs({abi:openingEvents,logs:local})
  const opening = events.find(e=>e.eventName==='LoanInitiated' && e.args.offerId===offerId &&
    e.args.lender.toLowerCase()===lender.toLowerCase())
  if (!opening) return
  const {loanId} = opening.args
  if (!dates.some(({args:a})=>a.loanId===loanId && a.offerId===offerId && a.dueBy===dueBy && a.termDays===days)) return
  const detail = events.find(e=>e.eventName==='LoanInitiatedDetails' && e.args.loanId===loanId &&
    e.args.borrower===opening.args.borrower && e.args.lender===opening.args.lender)
  if (detail?.eventName!=='LoanInitiatedDetails') return
  const terms = detail.args.details
  if (terms.durationDays!==days || !terms.dueTimestamp || terms.dueTimestamp>dueBy) return
  return {loanId,due:terms.dueTimestamp,days}
}
