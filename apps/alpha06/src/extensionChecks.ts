import { toFunctionSelector, type Address } from 'viem'
import type { Caps } from './rules.ts'

// Tests check these signatures against the shared error catalogue. Only publish
// reviewed loan-specific copy, never raw revert data or an internal error name.
export const renewalMessages = [
  ['AutoExtendWindowNotOpen(uint256)', 'The renewal window has not opened.'],
  ['ExtensionGraceExpired()', 'The renewal window has ended.'],
  ['AutoExtendDisabled()', 'Automated extension is off on this network.'],
  ['PeriodicCadenceMustSettleFirst()', "Loans with scheduled interest payments can't be extended."],
  ['RefinanceRequestOpen(uint256,uint256)', 'An open refinance request prevents renewal.'],
  ['AssetPaused(address)', 'One of the loan assets is paused.'],
  ['TermsNotAccepted(address,uint32)', 'The current Terms have not been accepted by both sides.'],
  ['NetworkClosing(uint64)', 'This network is closing. New loan terms are unavailable.'],
  ['AdvanceLocksPosition(uint256)', 'An outstanding advance prevents renewal.'],
  ['LoanNotActive()', 'Only active loans can be extended.'],
  ['UnsupportedAssetTypeForExtend()', 'This asset type does not support renewal.'],
  ['BothSideAutoExtendRequired()', 'Both current permissions are required.'],
  ['AutoExtendRateOutOfBand()', 'The permitted rate ranges do not overlap.'],
  ['AutoExtendExpiryExceedsCap()', 'No whole term fits the expiry limits.'],
  ['AutoExtendDurationOutOfRange()', 'The term exceeds the permitted duration.'],
  ['ExtensionMustExtend()', 'The proposed term would not extend the due date.'],
  ['ExtensionShortensGrace(uint256,uint256)', 'The term would shorten the grace period.'],
  ['IntentPending(uint256)', 'A pending instruction blocks renewal.'],
] as const
const reasons = new Map<string, string>(
  renewalMessages.map(([signature, text]) => [toFunctionSelector(signature), text] as const),
)

export function extensionReason(code?: string) {
  if (!code) return 'Renewal check unavailable.'
  if (code === '0x') return
  return reasons.get(code.slice(0, 10).toLowerCase()) ?? 'Renewal refused. The reason is unavailable.'
}

type Read = <T>(name: string, ...args: unknown[]) => Promise<T | undefined>
type Funding = [Address, bigint, bigint, bigint, bigint, bigint]

export async function extensionChecks(
  read: Read,
  id: bigint,
  account: Address,
  at: bigint,
  asset: Address,
  owner: () => Promise<Address>,
) {
  // Both getters already disable caps whose setter no longer manages the position.
  const [preview, borrower, lender, until, holder] = await Promise.all([
    read<[number, bigint, string]>('previewExtension', id, account),
    read<Caps>('getAutoExtendBorrowerCaps', id),
    read<Caps>('getAutoExtendLenderCaps', id),
    read<bigint>('getAutoExtendLendUntil', id),
    owner().catch(() => undefined),
  ])
  const reason = extensionReason(preview?.[2])
  const terms =
    preview && !reason && preview[1] > 0n
      ? { rateBps: preview[0], durationDays: preview[1], newEnd: at + preview[1] * 86400n }
      : undefined
  const [quote, funds] = await Promise.all([
    terms ? read<[bigint, bigint, bigint, bigint]>('quoteExtensionFee', id, terms.newEnd) : undefined,
    terms && holder ? read<Funding>('getExtendFunding', id, holder) : undefined,
  ])
  const funding = funds && funds[0].toLowerCase() === asset.toLowerCase() ? funds : undefined
  const fee = quote?.[1]
  const aboveLimit = borrower && fee !== undefined && fee > borrower.maxExtensionFee
  const plan =
    terms && holder && borrower?.enabled && lender?.enabled && funding && fee !== undefined && !aboveLimit
      ? { ...terms, borrowerHolder: holder, maxExtensionFee: borrower.maxExtensionFee }
      : undefined
  return { reason, borrower, lender, until, fee, funding, aboveLimit, plan }
}
