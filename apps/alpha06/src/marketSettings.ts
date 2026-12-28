import type { Address, EIP1193Provider } from 'viem'
import { checkPending, clients, diamond, pairId, portfolioAbi, sender, type Progress } from './protocol.ts'
import { type Pair } from './model.ts'
import { levels, strictState, tierAction, waitLabel } from './riskPolicy.ts'

export async function settings(account: Address, provider: EIP1193Provider, minimum = 0n) {
  const { client, latest, guard } = clients(provider, account)
  await guard()
  const { number: blockNumber, timestamp: now } = await latest(minimum)
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi: portfolioAbi, blockNumber, functionName, args }) as Promise<T>
  const [chosen, effective, accepted, version, nonce, unlock, strict, until, delay, gate, pending] = await Promise.all([
    read<number>('getVaultRiskTier', account),
    read<number>('getEffectiveRiskTier', account),
    read<bigint>('getVaultRiskTierVersion', account),
    read<bigint>('getCurrentRiskTermsVersion'),
    read<bigint>('getRiskTierMutationNonce', account),
    read<bigint>('getRiskTierUnlockAt', account),
    read<boolean>('getRiskStrictMode', account),
    read<bigint>('getStrictModeStrictUntil', account),
    read<bigint>('getRiskAccessUnlockCooldown'),
    read<boolean>('getRiskAccessGateEnabled'),
    checkPending(account, provider, blockNumber),
  ])
  if (!levels[chosen] || !levels[effective]) throw Error('Unknown tier')
  await guard()
  return {
    account,
    provider,
    blockNumber,
    now,
    chosen,
    effective,
    accepted,
    version,
    nonce,
    unlock,
    strict,
    until,
    delay,
    gate,
    pending,
  }
}
export type Settings = Awaited<ReturnType<typeof settings>>
export async function permission(s: Settings, pair: Pair) {
  const { client, guard } = clients(s.provider, s.account)
  const read = <T>(functionName: string) =>
    client.readContract({
      address: diamond,
      abi: portfolioAbi,
      blockNumber: s.blockNumber,
      functionName,
      args: [s.account, pairId({ pair })],
    }) as Promise<T>
  const [active, pending] = await Promise.all([
    read<boolean>('hasIlliquidPairConsent'),
    read<boolean>('isPairConsentPending'),
  ])
  const unlock = pending ? await read<bigint>('getPairConsentUnlockAt') : 0n
  await guard()
  return { pair, active, pending, unlock }
}
export type Permission = Awaited<ReturnType<typeof permission>>
export type Change = { level: number } | { strict: boolean } | { revoke: Permission }
export function describe(s: Settings, change: Change) {
  if (s.pending) throw Error('Pending change')
  function summary(change: string, risk: string, terms?: string) {
    const account = s.account
    const enforcement = s.gate ? undefined : 'Enforcement is off. Saved settings can apply later.'
    const cost = 'This costs gas and places no order. Existing loans and their risks remain.'
    return {
      label: ['Vault ' + account + '.', enforcement, change, risk, terms, cost].filter(Boolean).join(' '),
      accessReview: { account, enforcement, change, risk, terms, cost },
    }
  }
  if ('level' in change) {
    const level = change.level
    const action = tierAction(s, level)
    if (action === 'Current' || action === 'Pending') throw Error('No change')
    return summary(
      'Change access across all markets on this network from ' + levels[s.effective][0] +
        ' to ' + levels[level][0] + ' ' + waitLabel(level > s.effective ? s.delay : 0n) + '.',
      levels[level][1],
      'This replaces any pending tier. Risk terms version ' + s.version + '.',
    )
  }
  if ('strict' in change) {
    if (change.strict === s.strict) throw Error('No change')
    return change.strict
      ? summary('Turn on Strict mode immediately.', 'Broad liquid pairs will require individual acknowledgement before trading.')
      : summary('Turn off Strict mode.', 'Extra acknowledgement for liquid pairs stops ' +
        waitLabel(s.delay) + '. This expands access.')
  }
  const { pair, pending, active } = change.revoke
  if (!pending && !active) throw Error('No consent')
  const nft = pair.collectible
  return summary(
    'Revoke consent immediately for ' +
      (nft
        ? (nft.rent ? 'Rental with ' : 'Collateral for ') + pair.coin + ' · ' + nft.contract + ' #' + nft.token
        : pair.coin + ' / ' + pair.pledge) + '.',
    'New fills can be blocked. This does not cancel orders.',
  )
}
export async function changeSettings(s: Settings, change: Change, progress: Progress) {
  describe(s, change)
  const { account, provider } = s
  const fresh = await settings(account, provider, s.blockNumber)
  if (
    fresh.pending ||
    fresh.now > s.now + 300n ||
    fresh.now < s.now ||
    fresh.nonce !== s.nonce ||
    fresh.version !== s.version ||
    fresh.effective !== s.effective ||
    fresh.chosen !== s.chosen ||
    fresh.delay !== s.delay ||
    fresh.gate !== s.gate ||
    fresh.strict !== s.strict ||
    strictState(s) !== strictState(fresh) ||
    fresh.until !== s.until
  )
    throw Error('Review changed')
  const send = sender(account, provider, progress, true)
  if ('level' in change) return send('setVaultRiskTierChecked', [change.level, s.nonce, s.version])
  if ('strict' in change) return send('setRiskStrictMode', [change.strict])
  const old = change.revoke
  const next = await permission(fresh, old.pair)
  if (old.pending !== next.pending || old.active !== next.active || old.unlock !== next.unlock)
    throw Error('Consent changed')
  return send('setIlliquidPairConsent', [pairId({ pair: old.pair }), false])
}
