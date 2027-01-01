import { submitted } from './receiptRecovery.ts'
import { networkId as submissionNetwork } from './chains.ts'
import { lendingBalanceArgs, lendingBalanceCommitment, NO_RENEWAL } from '@vaipakam/lib/vaultFundingCommitment'
import { signCommitment } from './vaultCommitment.ts'
import { requireTokens } from './tokenChecks.ts'
import { confirmed } from './confirmations.ts'
import { parseAbi, isAddressEqual, type Hex } from 'viem'
import { takeOutcome } from './receipt.ts'
import { fundingApproval, payoutReview } from './planning.ts'
import priceGuard from '@vaipakam/contracts/abis/OfferPriceGuardFacet.json'
import oracle from '@vaipakam/contracts/abis/OracleFacet.json'
import exposure from '@vaipakam/contracts/abis/CollateralConcentrationFacet.json'
import healthView from '@vaipakam/contracts/abis/RiskFacet.json'
import config from '@vaipakam/contracts/abis/ConfigFacet.json'
import { erc20Abi, type Address, type Abi, type EIP1193Provider, zeroAddress } from 'viem'
import intents from '@vaipakam/contracts/abis/LenderIntentFacet.json'
import views from '@vaipakam/contracts/abis/LenderIntentViewFacet.json'
import balances from '@vaipakam/contracts/abis/LendingBalanceFacet.json'
import ready from '@vaipakam/contracts/abis/ReadyBalanceFacet.json'
import warnings from '@vaipakam/contracts/abis/RateLinkFacet.json'
import legal from '@vaipakam/contracts/abis/LegalFacet.json'
import risk from '@vaipakam/contracts/abis/RiskAccessFacet.json'
import { localTime } from './waitTime.ts'
import { delivery } from './delivery.ts'
import { nameVersion } from './vaultVersion.ts'
import { pairId, accessAt, vaultVersion, clients, diamond, type Progress } from './protocol.ts'
import { assets, symbol, type Pair, type SymbolName } from './model.ts'
import { fundingAllowed, slotReady, type FundedRule } from './homeFunding.ts'
import { openingRange, priced, type Price } from './ltv.ts'
import { stopNotice, openSlot, ruleCapacity, priceWait } from './planning.ts'

const protection = parseAbi([
  'function protectionCore() view returns (bool,bool,uint32,address,bool)',
  'function protectionRecovery() view returns (address,address,uint64,bool,uint64)',
])
const abi = [
  ...parseAbi([
    'function getProtection(address) view returns(address,bool,uint64)',
    'function getPendingPayoutIds(address) view returns(uint256[])',
    'function getAmountForNumeraireValue(address,uint256,bool) view returns(uint256)',
    'function paused() view returns(bool)',
    'function requireCanOpenFor(address) view',
    'function getSlotReadyAt(address,address,address,uint8) view returns(uint256,bool)',
  ]),
  ...priceGuard,
  ...oracle,
  ...exposure,
  ...healthView,
  ...config,
  ...intents,
  ...views,
  ...balances,
  ...ready,
  ...warnings,
  ...legal,
  ...risk,
] as Abi
type RuleDetail = { termsSetAt: bigint; linkKind: number; linkMarginBps: number }
type Summary = {
  collateralAsset: Address
  slot: number
  maxExposure: bigint
  livePrincipal: bigint
  couldFill: bigint
  minRateBps: bigint
  minFillAmount: bigint
  maxInitLtvBps: number
  maxDurationDays: number
  lendUntil: bigint
  acceptsProRata: boolean
  requiresKeeperAuth: boolean
}
type Key = { account: Address; provider: EIP1193Provider; coin: SymbolName }
export type Plan = {
  continuous: boolean
  pair: Pair
  cap: bigint
  min: bigint
  days: number
  until: bigint
  ltv: number
  rate: number
}
const json = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? String(v) : v))
async function snapshot(key: Key) {
  const { account, provider, coin } = key
  const { client, latest, guard, wallet } = clients(provider, account)
  await guard()
  const { number: blockNumber, timestamp } = await latest()
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber }) as Promise<T>
  const asset = assets[coin]
  const [available, master, list, matching, slotLimits] = await Promise.all([
    read<bigint>('getLendingBalance', account, asset),
    read<boolean>('isLenderIntentEnabled'),
    read<Summary[]>('getOwnerAssetSlots', account, asset),
    read<boolean>('getPartialFillEnabled'),
    read<[bigint, bigint]>('getLendingSlotLimits').catch(() => undefined),
  ])
  const enabled = master && matching
  // One pinned multicall per small group, including the actual fill guard.
  const rules = [] as (Summary & { again: boolean; chosen: boolean; calm?: number; detail: RuleDetail })[]
  for (let i = 0; i < list.length; i += 6) {
    const group = list.slice(i, i + 6)
    const results = await client.multicall({
      blockNumber,
      contracts: group.flatMap((s) =>
        ['getLenderIntent', 'getRelendReturns', 'intentCalmStatus'].map((functionName) => ({
          address: diamond,
          abi,
          functionName,
          args: [account, asset, s.collateralAsset, s.slot],
        })),
      ),
    })
    for (const [j, s] of group.entries()) {
      const detail = results[j * 3].result as RuleDetail
      const setting = results[j * 3 + 1].result as [boolean, boolean]
      if (!detail || !setting) throw Error('Rule details unavailable')
      rules.push({
        ...s,
        detail,
        again: setting[0],
        chosen: setting[1],
        calm: results[j * 3 + 2].result as number | undefined,
      })
    }
  }
  const minimum = await read<bigint>('getMinIntentFillNumeraire')
    .then((value) => read<bigint>('getAmountForNumeraireValue', asset, value, true))
    .catch(() => undefined)
  const limits: Record<string, number> = {}
  const lines: Record<string, number> = {}
  const stops: Record<string, string> = {}
  const otherAssets = [
    ...new Set([...Object.values(assets).filter((a) => a !== asset), ...list.map((s) => s.collateralAsset)]),
  ]
  await Promise.all(
    otherAssets.map(async (other) => {
      const exposure = await read<{ short: boolean }>('getExposure', other).catch(() => undefined)
      const stop = stopNotice(symbol(other) ?? other, exposure?.short)
      if (stop) {
        stops[other.toLowerCase()] = stop
        return
      }
      try {
        const [figures, stamp] = await Promise.all([
          read<{capBps:number; healthFloor:bigint}>('newLoanFigures', other, asset),
          read<[number,number]>('getOpeningStamp', other, asset),
        ])
        const range = openingRange(BigInt(figures.capBps), stamp[0], false, figures.healthFloor)
        if (range) limits[other.toLowerCase()] = Number(range.upper)
        if (stamp?.[0]) lines[other.toLowerCase()] = stamp[0]
      } catch {
        /* Keep wind-down available when an oracle cannot quote the pair. */
      }
    }),
  )
  await guard()
  return {
    data: { ...key, minimum, available, master, matching, enabled, rules, timestamp, limits, lines, stops, slotLimits },
    read,
    client,
    wallet,
    guard,
    blockNumber,
    asset,
  }
}
export async function homeBalance(key: Key) {
  const observed = Date.now()
  const { data, read, guard } = await snapshot(key)
  const wait = await read<bigint>('getMinTermsAgeSec')
  await guard()
  return { ...data, wait, observed }
}

export async function automatic(key: Key) {
  return (await snapshot(key)).data
}
// Display diagnostics only. One batch per snapshot, shared across slots.
// Keep optional reads out of transaction previews and submission checks.
export async function displayedRules(key: Key) {
  const { data, client, blockNumber, asset, guard } = await snapshot(key)
  const waits: Record<string, string> = {}
  const pending = [...new Set(data.rules.filter((r) => r.calm === 4).map((r) => r.collateralAsset))]
  if (pending.length) {
    const hour = data.timestamp / 3600n
    const contracts = [asset, ...pending].flatMap((token) =>
      [0n, 1n, 2n].map((back) => ({
        address: diamond,
        abi: checkpointAbi,
        functionName: 'getHourlyPriceCheckpoint' as const,
        args: [token, hour - back] as const,
      })),
    )
    const records = await client
      .multicall({ contracts, blockNumber })
      .then((rows) => rows.map((r) => r.result))
      .catch(() => [])
    await guard()
    pending.forEach((other, i) => {
      waits[other] = priceWait(hour, data.coin, symbol(other) ?? other, [
        ...records.slice(0, 3),
        ...records.slice(3 + i * 3, 6 + i * 3),
      ])
    })
  }
  return { ...data, waits }
}
const checkpointAbi = parseAbi(['function getHourlyPriceCheckpoint(address,uint256) view returns(uint256)'])

export type Data = Awaited<ReturnType<typeof automatic>>
export type Rule = Data['rules'][number]
export type Action =
  | { kind: 'Create rule'; plan: Plan }
  | { kind: 'Add funds'; amount: bigint }
  | { kind: 'Take back'; amount: bigint }
  | { kind: 'Stop rule' | 'Reinvest' | 'Stop reinvesting'; rule: Rule }
async function check(data: Data, action: Action) {
  const { account, coin } = data
  const { data: now, read, client, wallet, guard, blockNumber, asset } = await snapshot(data)
  if (json([now.rules, now.available, now.enabled]) !== json([data.rules, data.available, data.enabled]))
    throw Error('Refresh your rules and balance before continuing.')
  const affected =
    'plan' in action
      ? [assets[action.plan.pair.pledge]]
      : action.kind === 'Reinvest'
        ? [action.rule.collateralAsset]
        : action.kind === 'Add funds'
          ? now.rules.map((r) => r.collateralAsset)
          : []
  let tokenWarning = ''
  if (affected.length || action.kind === 'Add funds') {
    const names = affected.map((a) => {
      const name = symbol(a)
      if (!name) throw Error('Unsupported collateral.')
      return name
    })
    tokenWarning = await requireTokens([coin, ...names], data.provider)
  }
  const stop = affected.map((a) => now.stops[a.toLowerCase()]).find(Boolean)
  if (stop) throw Error(stop)
  let functionName: string,
    args: unknown[],
    token = false,
    existing = 0n,
    approval: bigint | undefined,
    warning = '',
    createdSlot: number | undefined,
    extra = '',
    debit = 0n,
    fee: bigint | undefined,
    route: string | undefined,
    gate: boolean | undefined,
    vault: Address | undefined
  if ('plan' in action) {
    fee = await read<bigint>('getTreasuryFeeBps')
    const { pair, days, cap, min, until, ltv, rate } = action.plan
    if (now.minimum === undefined || now.minimum !== data.minimum || min < now.minimum)
      throw Error('Minimum loan size unavailable or changed. Refresh your rules.')
    const other = assets[pair.pledge]
    const room = ruleCapacity(now.rules, now.timestamp, now.slotLimits, until)
    if (room.full) throw Error('The rule limit for this asset is reached. Manage your existing rules first.')
    if (room.blocked) throw Error('Choose an existing end date for this asset. Refresh to check available dates.')
    const used = now.rules.filter((x) => x.collateralAsset.toLowerCase() === other.toLowerCase()).map((x) => x.slot)
    let slot = openSlot(used)
    while (slot !== undefined && (await read<bigint>('getLenderIntentLivePrincipal', account, asset, other, slot))) {
      used.push(slot)
      slot = openSlot(used)
    }
    if (slot === undefined) throw Error('All eight rules for this pair are in use.')
    if (
      !now.enabled ||
      pair.coin !== coin ||
      min <= 0n ||
      cap < min ||
      (action.plan.continuous ? until !== 0n : until < now.timestamp + 86400n) ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > 365 ||
      ltv < 1 ||
      ltv > 10000 ||
      rate < 1 ||
      rate > 10000
    )
      throw Error('Check your limits, switch and end date. Allow more than one day.')
    const limit = now.limits[other.toLowerCase()]
    if (!limit || ltv > limit)
      throw Error(
        limit
          ? 'Lower the loan to value limit to ' + limit / 100 + '% or less.'
          : 'No opening limit available for this collateral.',
      )
    const key = [account, asset, other, slot]
    if (
      (await read<{ active: boolean }>('getLenderIntent', ...key)).active ||
      (await read<bigint>('getLenderIntentLivePrincipal', ...key))
    )
      throw Error('This slot is still in use. Wait until its loans close.')
    if (!(await read<boolean>('isTermsCurrent', account)))
      throw Error('Review the current terms from a market ticket first.')
    gate = await read<boolean>('getRiskAccessGateEnabled')
    if (gate) {
      const access = await accessAt(pair, account, read, now.timestamp, true, true).catch(() => undefined)
      if (access?.unlock) throw Error(access.stop + ' Earliest access · ' + localTime(access.unlock))
      if (!access || access.stop || access.setup)
        throw Error('Complete the risk and pair checks from a market ticket first.')
    }
    const [mask, band] = await read<[number, { termAverage1e18: bigint; above: boolean; distanceBps: bigint }]>(
      'rateWarnings',
      asset,
      BigInt(days),
      BigInt(rate),
    )
    if (mask)
      warning =
        'Your minimum APR is unusually ' +
        (band.above ? 'high' : 'low') +
        ' for this term (' +
        band.distanceBps +
        ' basis points from the reference).'
    createdSlot = slot
    extra = json([slot, mask, band])
    functionName = 'setLenderIntent'
    args = [
      asset,
      other,
      slot,
      cap,
      BigInt(rate),
      ltv,
      days,
      min,
      false,
      until,
      true,
      true,
      [0, 0, !!mask],
      now.timestamp + 600n,
    ]
  } else if ('rule' in action) {
    const r = action.rule
    if (!now.rules.some((x) => json(x) === json(r))) throw Error('Rule changed.')
    functionName = action.kind === 'Stop rule' ? 'cancelLenderIntent' : 'setRelendReturns'
    args = [asset, r.collateralAsset, r.slot]
    if (action.kind !== 'Stop rule') args.push(action.kind === 'Reinvest')
  } else {
    const amount = action.amount
    if (amount <= 0n) throw Error('Enter an amount.')
    if (action.kind === 'Take back') {
      const [[proxy, cosign], paused] = await Promise.all([
        read<[Address, boolean, bigint]>('getProtection', account),
        read<boolean>('paused'),
      ])
      if (paused)
        throw Error(
          'During a pause this action may use the emergency recovery address. Normal take-back is unavailable.',
        )
      vault = proxy
      const [[enabled, locked, delay, owner, retired], recovery] = await Promise.all([
        client.readContract({ address: proxy, abi: protection, blockNumber, functionName: 'protectionCore' }),
        client.readContract({ address: proxy, abi: protection, blockNumber, functionName: 'protectionRecovery' }),
      ])
      if (!isAddressEqual(account, owner) || retired || recovery[3])
        throw Error('Replaced or recovered accounts require the recovery flow.')
      extra = json([proxy, cosign, enabled, locked, delay, owner, recovery])
      route = 'Recipient · ' + owner
      if (enabled) {
        route += ' · Minimum delay ' + delay + ' seconds' + (cosign ? ' · Co-signature required' : '')
        if (locked) route += ' · Locked vault ' + proxy
      }
      if (recovery[0] !== zeroAddress) route += ' · Emergency recovery destination ' + recovery[0]
      functionName = 'withdrawLendingBalance'
      args = [account, asset, amount, account, amount]
    } else {
      if (!now.enabled || !(await read<boolean>('isTermsCurrent', account)))
        throw Error('Check matching availability and accept the current terms first.')
      const usable = await read<bigint>('readySpendable', account, asset)
      const allowance = await client.readContract({
        address: asset,
        abi: erc20Abi,
        blockNumber,
        functionName: 'allowance',
        args: [account, diamond],
      })
      debit = amount > usable ? amount - usable : 0n
      existing = allowance
      approval = fundingApproval(allowance, debit)
      if (
        debit > 0n &&
        (await client.readContract({
          address: asset,
          abi: erc20Abi,
          blockNumber,
          functionName: 'balanceOf',
          args: [account],
        })) < debit
      )
        throw Error('Insufficient wallet balance to add these funds.')
      // Wave 9 records the renewal tuple but only the rule controls reinvestment.
      extra = json([asset, amount, NO_RENEWAL, usable, allowance])
      token = approval !== undefined
      functionName = token ? 'approve' : 'addLendingBalance'
      args = token ? [diamond, approval] : []
    }
  }
  const review = { createdSlot, existing, approval, queued: false, gate, warning, tokenWarning, extra, debit, token, fee, route, vault,
    version: functionName === 'addLendingBalance' ? await vaultVersion(client, account, blockNumber) : 0n,
    minimum: undefined as bigint|undefined, payable: undefined as bigint|undefined }
  if (action.kind === 'Take back') {
    review.payable = await read<bigint>('lendingBalancePayableNow',account,asset)
    const {simulation,least} = await delivery(asset,action.amount,minimum => client.simulateContract({
      account, blockNumber,address:diamond,abi,functionName:'withdrawLendingBalance',
      args:[account,asset,action.amount,account,minimum],
    }))
    const [outcome,payoutId] = simulation.result as [number,bigint]
    if (![0,1,2].includes(outcome) || (outcome===1) !== (payoutId>0n) || (outcome!==0 && least!==action.amount))
      throw Error('Check the payout route again.')
    review.queued = outcome === 1
    review.route = payoutReview(outcome, route ?? '')
    if (least<action.amount) review.minimum = least
    await guard()
    return {wallet,client,guard,request:simulation.request,review}
  }
  if (functionName === 'addLendingBalance') {
    await guard()
    return { wallet, client, guard, request: undefined, review }
  }
  const { request, result } = await client.simulateContract({
    account,
    blockNumber,
    address: token ? asset : diamond,
    abi: token ? (erc20Abi as Abi) : abi,
    functionName,
    args,
  })
  if (token && result !== true) throw Error('Token approval simulation failed.')
  await guard()
  return { wallet, client, guard, request, review }
}
export async function previewAuto(d: Data, a: Action) {
  return (await check(d, a)).review
}
export const resetConfirmed = 'Approval reset confirmed.'
export const approved = 'Approval confirmed. Review Add funds to move funds. Unused approval remains until spent or reset.'
export const autoConfirmed = 'Confirmed. Close to refresh balances and rules.'
export async function sendAuto(
  d: Data,
  a: Action,
  expected: Awaited<ReturnType<typeof previewAuto>>,
  progress: Progress,
) {
  const { wallet, client, guard, request: prepared, review } = await check(d, a)
  let request = prepared
  if (json(review) !== json(expected)) throw Error('The preview changed. Review again.')
  if (!request) {
    if (a.kind !== 'Add funds') throw Error('Review the transaction again.')
    const add = { lendingAsset: assets[d.coin], amount:a.amount, renewal: NO_RENEWAL }
    const deadline = (await client.getBlock()).timestamp + 600n
    const proof = await signCommitment({client,wallet,guard},diamond,deadline,
      window => lendingBalanceCommitment(add,window),()=>progress('Sign the addition to your lending balance'))
    const live = await check(d,a)
    if (live.request || json(live.review) !== json(expected)) throw Error('The preview changed. Review again.')
    const step = nameVersion(abi,'addLendingBalance',[...lendingBalanceArgs(add),proof],d.account,live.review.version)
    request = (await client.simulateContract({account:d.account,address:diamond,...step})).request
  }
  await guard()
  progress('Confirm in your wallet')
  const hash = await wallet.writeContract(request)
  submitted(submissionNetwork, diamond, d.account, request.address, hash)
  progress('Waiting for confirmation', hash)
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120000 })
  if (receipt.transactionHash !== hash) return 'Wallet transaction replaced. Check the replacement before retrying.'
  confirmed(d.account, diamond, hash, receipt, request.functionName)
  if (receipt.status !== 'success') return 'Transaction reverted. Check the receipt.'
  if (a.kind === 'Take back' && review.vault)
    return takeOutcome(receipt.logs, diamond, d.account, review.vault, assets[d.coin], a.amount)
  if (review.token) {
    await guard()
    const remaining = await client.readContract({
      address: assets[d.coin], abi: erc20Abi, functionName: 'allowance',
      args: [d.account, diamond], blockNumber: receipt.blockNumber,
    })
    if (remaining !== review.approval) throw Error('Approval changed. Review again.')
    return remaining === 0n ? resetConfirmed : approved
  }
  return autoConfirmed
}

// The index records lending capacity independently of the network switches.
export async function matchingEnabled(account: Address, provider: EIP1193Provider) {
  const { client, guard } = clients(provider, account)
  await guard()
  const { number: blockNumber, timestamp } = await client.getBlock({ blockTag: 'latest' })
  const [paused, partial, intent] = await Promise.all(
    ['paused', 'getPartialFillEnabled', 'isLenderIntentEnabled'].map((functionName) =>
      client.readContract({ address: diamond, abi, functionName, blockNumber }),
    ),
  )
  await guard()
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 120) throw Error('Stale network read')
  return paused === false && partial === true && intent === true
}

// One bounded, read-only snapshot. No draft values go to the RPC.
export async function homeFundingBook(pair: Pair, account: Address, provider: EIP1193Provider, signal: AbortSignal) {
  const { client, guard, latest } = clients(provider, account)
  await guard()
  const { number: blockNumber, timestamp } = await latest()
  const loan = assets[pair.coin],
    pledge = assets[pair.pledge]
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber }) as Promise<T>
  const [paused, split, enabled, gated] = await Promise.all([
    read<boolean>('paused'),
    read<boolean>('getPartialFillEnabled'),
    read<boolean>('isLenderIntentEnabled'),
    read<boolean>('getRiskAccessGateEnabled'),
  ])
  if (paused || !split || !enabled) return null
  const price = async (asset: Address) => {
    const p = await read<Price>('getAssetPrice', asset)
    if (
      !priced(p) ||
      (await client.readContract({ address: asset, abi: erc20Abi, functionName: 'decimals', blockNumber })) !== 18
    )
      throw Error('Unavailable price')
    return p
  }
  type Balance = { owner: Address; lendingAsset: Address; balance: bigint }
  type Slot = Omit<FundedRule, 'balance'> & { lendingAsset: Address; collateralAsset: Address }
  const [[rows, total], debt, collateral] = await Promise.all([
    read<[Balance[], bigint]>('getFundedBalances', 0n, 64n),
    price(loan),
    price(pledge),
  ])
  const owners = rows.filter(
    (r) => r.balance > 0n && isAddressEqual(r.lendingAsset, loan) && !isAddressEqual(r.owner, account),
  )
  const rules: FundedRule[] = []
  let limited = total > BigInt(rows.length) || owners.length > 16
  for (let i = 0; i < Math.min(16, owners.length); i += 4) {
    signal.throwIfAborted()
    const group = owners.slice(i, i + 4)
    const checks = await client.multicall({
      blockNumber,
      contracts: group.flatMap(({ owner }) => [
        { address: diamond, abi, functionName: 'getOwnerAssetSlots', args: [owner, loan] },
        { address: diamond, abi, functionName: 'isTermsCurrent', args: [owner] },
        { address: diamond, abi, functionName: 'requireCanOpenFor', args: [owner] },
        ...(gated ? [{ address: diamond, abi, functionName: 'requireActorMayTransact', args: [owner, pairId({ pair })] }] : []),
      ]),
    })
    const candidates = group.flatMap(({ owner, balance }, j) => {
      const base = j * (gated ? 4 : 3)
      const slots = checks[base]
      const terms = checks[base + 1]
      if (slots.status !== 'success' || terms.status !== 'success') throw Error('Missing rules')
      if (!fundingAllowed(terms.result === true, checks[base + 2].status === 'success',
        gated, gated && checks[base + 3].status === 'success')) return []
      return (slots.result as Slot[])
        .filter(
          (s) =>
            isAddressEqual(s.owner, owner) &&
            isAddressEqual(s.lendingAsset, loan) &&
            isAddressEqual(s.collateralAsset, pledge) &&
            s.couldFill > 0n &&
            s.acceptsProRata &&
            !s.requiresKeeperAuth,
        )
        .map((s) => ({ ...s, balance }))
    })
    if (candidates.length > 16) limited = true
    const page = candidates.slice(0, 16)
    if (!page.length) continue
    const details = await client.multicall({
      blockNumber,
      contracts: page.flatMap((s) =>
        ['getLenderIntent', 'intentCalmStatus', 'getSlotReadyAt'].map((functionName) => ({
          address: diamond,
          abi,
          functionName,
          args: [s.owner, loan, pledge, s.slot],
        })),
      ),
    })
    for (const [j, s] of page.entries()) {
      const detail = details[j * 3].result as (RuleDetail & { active: boolean }) | undefined
      const calm = details[j * 3 + 1].result
      const timing = details[j * 3 + 2].result as [bigint, boolean] | undefined
      if (!detail || calm === undefined || !timing) throw Error('Missing rule details')
      if (detail.active && slotReady(timing, timestamp) && !detail.linkKind && (calm === 0 || calm === 2))
        rules.push(s)
    }
  }
  await guard()
  return { timestamp, rules, limited, prices: { debt, pledge: collateral } }
}

// A dated rule is created with reinvestment off. Pin the optional second
// review to the confirmed creation block and the exact slot we simulated.
export async function createdRule(key: Data, plan: Plan, slot: number, hash: Hex) {
  const { client, guard } = clients(key.provider, key.account)
  await guard()
  const receipt = await client.getTransactionReceipt({ hash })
  if (receipt.status !== 'success' || receipt.transactionHash !== hash ||
      !receipt.to || !isAddressEqual(receipt.to, diamond) || !isAddressEqual(receipt.from, key.account))
    throw Error('Check the receipt before trying again.')
  const block = await client.getBlock({ blockHash: receipt.blockHash })
  const data = await automatic({ account: key.account, provider: key.provider, coin: key.coin })
  const rule = data.rules.find(r => r.slot === slot && isAddressEqual(r.collateralAsset, assets[plan.pair.pledge]))
  if (!rule || rule.again || rule.chosen || rule.detail.termsSetAt !== block.timestamp ||
      rule.detail.linkKind || rule.requiresKeeperAuth || !rule.acceptsProRata ||
      rule.lendUntil !== plan.until || rule.lendUntil <= data.timestamp ||
      rule.maxDurationDays !== plan.days || rule.maxExposure !== plan.cap ||
      rule.minFillAmount !== plan.min || rule.minRateBps !== BigInt(plan.rate) || rule.maxInitLtvBps !== plan.ltv)
    throw Error('Rule changed.')
  await guard()
  return { data, rule }
}
