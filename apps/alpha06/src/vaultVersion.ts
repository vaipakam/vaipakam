import { encodeFunctionData, parseAbi, type Abi, type Address } from 'viem'

export const versionAbi = parseAbi([
  'function settingsVersion(address owner) view returns (uint256)',
  'function nameSettingsVersion(address account,uint64 version)',
  'function multicall((bytes callData,bool allowFailure)[] calls) payable returns ((bool success,bytes returnData)[] results)',
])
const shown = new Map<string,bigint>()
export function reviewedVersion(chain: number, diamond: Address, account: Address, version: bigint) {
  if (typeof version !== 'bigint' || version < 0n || version >= 2n ** 64n) throw Error('Vault settings unavailable.')
  const key = [chain,diamond,account].join(':').toLowerCase()
  const previous = shown.get(key) ?? 0n
  shown.set(key,version)
  if (previous !== version)
    throw Error('Vault settings changed. Check your protection settings before reviewing this action again.')
  return version
}

export const serviceSteps = new Set([
  'addCollateral', 'addCollateralFromVault', 'createLoanSaleOffer', 'matchOffers', 'offsetWithNewOffer',
])

export const versionedSteps = new Set([
  'createOffer','modifyOffer','setOfferAmount','setOfferCollateral','depositToVault',
  'fundBorrowingReserve','setRefillRule','addCollateral','addCollateralFromVault',
  'createLoanSaleOffer','matchOffers','offsetWithNewOffer','addLendingBalance','borrowInstant',
  'takeAdvance','matchOffersAsShown','matchIntent','depositToReady','fundCollateralReserveFromVault',
])
export function versionPrefix(account: Address, version: bigint) {
  return version
    ? [encodeFunctionData({ abi: versionAbi, functionName: 'nameSettingsVersion', args: [account, version] })]
    : []
}

export function nameVersion(abi:Abi, functionName:string, args:readonly unknown[], account:Address, version:bigint) {
  if (!version) return {abi,functionName,args}
  const item = (abi: Abi, functionName: string, args: readonly unknown[]) =>
    ({callData:encodeFunctionData({abi,functionName,args}),allowFailure:false})
  return { abi:versionAbi as Abi, functionName:'multicall', args:[[
    ...versionPrefix(account, version).map(callData => ({ callData, allowFailure: false })),
    item(abi,functionName,args),
  ]] }
}
