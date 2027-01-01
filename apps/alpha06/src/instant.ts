import { submitted } from './receiptRecovery.ts'
import { networkId as submissionNetwork } from './chains.ts'
import {openingHealth} from "./ltv.ts"
import { readStamp } from './openingStamp.ts'
import { requireTokens, legs } from './tokenChecks.ts'
import guards from '@vaipakam/contracts/abis/OfferPriceGuardFacet.json'
import instant from '@vaipakam/contracts/abis/InstantMarketFacet.json'
import views from '@vaipakam/contracts/abis/LenderIntentViewFacet.json'
import intents from '@vaipakam/contracts/abis/LenderIntentFacet.json'
import {
  TransactionReceiptNotFoundError,
  encodeFunctionData,
  decodeFunctionResult,
  type Hex,
  isAddress,
  erc20Abi,
  isAddressEqual,
  parseAbi,
  parseEventLogs,
  type Abi,
  type Address,
  type EIP1193Provider,
} from 'viem'
import { assets, type Pair } from './model.ts'
import { matchesInstantReceipt, submission } from './instantPending.ts'
import { batchAbi } from './claimPlan.ts'
import {
  clients,
  vaultVersion,
  type Offer,
  prepare,
  acceptanceData,
  signAcceptance,
  pairId,
  diamond,
  marketAccess,
  portfolioAbi,
  sender,
  type Progress,
} from './protocol.ts'
import { confirmed } from './confirmations.ts'
import { versionPrefix } from './vaultVersion.ts'
import { strictCalls, routeGas, executionFee } from './atomicPlan.ts'
import {
  instantPlan, sourceLists, sameFills, jointRate,
  coversPostedCollateral,
  withinPostedRange,
  postedReady,
  comparePlans,
  missingCheckpoint,
  firstVerified, verifiedChoices, settledSplit,
  requiredValue,
  fullQuote,
  instantArgs,
  instantBlock,
  type Fill,
  type Preview,
  type Source,
  type Terms,
} from './instantPlan.ts'

const abi = [
  ...instant,
  ...guards,
  ...views,
  ...intents,
  ...portfolioAbi,
  ...parseAbi(['function paused() view returns(bool)']),
] as Abi
type Key = { account: Address; provider: EIP1193Provider; pair: Pair }
type Slot = Source & {
  maxInitLtvBps: number
  collateralAsset: Address
  couldFill: bigint
  minFillAmount: bigint
  minRateBps: bigint
  acceptsProRata: boolean
  requiresKeeperAuth: boolean
}
type Consent = { fills: boolean; takeover: boolean; renewal: boolean; setAt: bigint }
type Balance = { owner: Address; lendingAsset: Address; balance: bigint }
const json = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? String(v) : v))
async function snapshot({ account, provider, pair }: Key) {
  const session = clients(provider, account)
  await session.guard()
  const block = await session.latest()
  const read = <T>(functionName: string, ...args: unknown[]) =>
    session.client.readContract({
      address: diamond,
      abi,
      functionName,
      args,
      blockNumber: block.number,
    }) as Promise<T>
  const loan = assets[pair.coin],
    pledge = assets[pair.pledge]
  const [[enabled, eligible], paused, matching, partial] = await Promise.all([
    read<[boolean, boolean]>('instantPairEligible', loan, pledge),
    read<boolean>('paused'),
    read<boolean>('isLenderIntentEnabled'),
    read<boolean>('getPartialFillEnabled'),
  ])
  const stop = instantBlock(enabled, eligible, !paused && matching && partial)
  return { ...session, read, block, loan, pledge, stop }
}
export async function availability(key: Key) {
  return (await snapshot(key)).stop
}

async function checkAccess(k: Key) {
  const a = await marketAccess(k.pair, k.account, k.provider)
  if (a.access.stop || a.access.setup || !a.fee)
    throw Error('Check fees and complete market access before continuing.')
  return a
}

export async function permission(k: Key, slot: number) {
  const { read, loan, pledge, block, stop } = await snapshot(k)
  const args = [k.account, loan, pledge, slot]
  const [consent, rule, age] = await Promise.all([
    read<Consent>('getInstantSlot', ...args),
    read<{
      active: boolean
      acceptsProRata: boolean
      requiresKeeperAuth: boolean
      termsSetAt: bigint
      minRateBps: bigint
    }>('getLenderIntent', ...args),
    read<bigint>('getMinTermsAgeSec'),
  ])
  const reason =
    !rule.active || !rule.acceptsProRata || rule.requiresKeeperAuth
      ? 'This rule needs open matching and pro-rata interest.'
      : stop
  const tokenWarning = consent.fills ? '' : await requireTokens(legs(k.pair), k.provider)
  const ready = (rule.termsSetAt > consent.setAt ? rule.termsSetAt : consent.setAt) + age
  return {
    consent,
    rule,
    slot,
    age,
    reason,
    ready,
    now: block.timestamp,
    tokenWarning,
    digest: json([args, rule, consent, age, tokenWarning]),
  }
}
export async function changePermission(k: Key, p: Awaited<ReturnType<typeof permission>>, progress: Progress) {
  const current = await permission(k, p.slot)
  if (current.digest !== p.digest) throw Error('The rule changed. Refresh before continuing.')
  const on = !current.consent.fills
  if (on) {
    if (current.reason) throw Error(current.reason)
    await checkAccess(k)
  }
  if (current.consent.renewal || current.consent.takeover)
    throw Error('Manage renewal and takeover permissions together in the original client.')
  return sender(
    k.account,
    k.provider,
    progress,
    false,
    undefined,
    abi,
  )('setInstantSlot', [
    assets[k.pair.coin],
    assets[k.pair.pledge],
    p.slot,
    on,
    false,
    false,
    on,
    current.now + 300n,
  ])
}

type Context = Awaited<ReturnType<typeof snapshot>>
async function admitted(s: Context, k: Key, owner: Address) {
  const [terms, access] = await s.client.multicall({
    blockNumber: s.block.number,
    contracts: [
      { address: diamond, abi, functionName: 'isTermsCurrent', args: [owner] },
      { address: diamond, abi, functionName: 'requireActorMayTransact', args: [owner, pairId(k)] },
    ],
  })
  return terms.status === 'success' && terms.result === true && access.status === 'success'
}
async function candidates(s: Context, k: Key, t: Terms) {
  const [rows, total] = await s.read<[Balance[], bigint]>('getFundedBalances', 0n, 256n)
  const owners = rows.filter(
    (r) => isAddressEqual(r.lendingAsset, s.loan) && !isAddressEqual(r.owner, k.account) && r.balance > 0n,
  )
  const slots: Slot[] = []
  for (let i = 0; i < owners.length; i += 8) {
    const batch = owners.slice(i, i + 8)
    const allowed = await Promise.all(batch.map((r) => admitted(s, k, r.owner)))
    const group = batch.filter((_, index) => allowed[index])
    if (!group.length) continue
    const results = await s.client.multicall({
      blockNumber: s.block.number,
      contracts: group.map((r) => ({
        address: diamond,
        abi,
        functionName: 'getOwnerAssetSlots',
        args: [r.owner, s.loan],
      })),
    })
    for (const result of results) {
      if (result.status !== 'success') throw Error('Could not load funded rules.')
      for (const slot of result.result as Slot[]) {
        if (
          isAddressEqual(slot.collateralAsset, s.pledge) &&
          slot.acceptsProRata &&
          !slot.requiresKeeperAuth &&
          slot.couldFill > 0n &&
          slot.minFillAmount <= t.amount &&
          slot.minRateBps <= BigInt(t.apr)
        )
          slots.push(slot)
      }
    }
  }
  slots.sort((a, b) => Number(a.minRateBps - b.minRateBps))
  return { slots: slots.slice(0, 48), limited: total > 256n || slots.length > 48 }
}

// previewBorrowInstant only sizes the source. The match also checks the
// lender slice against the protocol floor before applying borrower collateral.
async function collateralCheck(s: Context, t: Terms) {
  const [debt, [floor, , max], exposure] = await Promise.all([
    s.read<bigint>('getNumeraireValue', s.loan, t.amount, true),
    s.read<[bigint, boolean, bigint]>('initRiskBounds', s.loan, s.pledge, t.amount, t.collateral),
    s.read<{ short: boolean; roomAmount: bigint; priced: boolean }>('getExposure', s.pledge),
  ])
  if (exposure.short || !exposure.priced || exposure.roomAmount < t.collateral)
    throw Error('Insufficient shared collateral capacity or unavailable price.')
  if (t.collateral < floor || t.amount > max) throw Error('Increase collateral or reduce the loan amount.')
  return async (cap: number) => {
    const required = await s.read<bigint>('getAmountForNumeraireValue', s.pledge, requiredValue(debt, cap), true)
    return required >= floor && required <= t.collateral
  }
}
async function eligible(s: Context, k: Key, t: Terms, source: Source, f: Fill) {
  const leg = { ...t, amount: f.amount, collateral: f.collateral }
  const fits = await collateralCheck(s, leg)
  if (source.offerId) {
    // The sizing preview skips the maker guard and opening restrictions.
    // Read the actual origination decision at the same block as the fill.
    const [o, age, refusal, linked] = await Promise.all([
      s.read<Offer & { termsSetAt: bigint }>('getOfferDetails', source.offerId),
      s.read<bigint>('getMinTermsAgeSec'),
      s.read<number>(
        'previewOriginationRefusal',
        source.offerId,
        f.amount,
        0n,
        source.owner,
        k.account,
        f.collateral,
      ),
      s.read<bigint>('getOfferLinkedLoanId', source.offerId),
    ])
    return (
      isAddressEqual(o.creator, source.owner) &&
      withinPostedRange(o, f.amount) &&
      coversPostedCollateral(o, f) &&
      !isAddressEqual(o.creator, k.account) &&
      !o.accepted &&
      !o.offerType &&
      !o.assetType &&
      !o.collateralAssetType &&
      isAddressEqual(o.lendingAsset, s.loan) &&
      isAddressEqual(o.collateralAsset, s.pledge) &&
      !o.useFullTermInterest &&
      o.allowsPartialRepay &&
      !o.dueBy &&
      o.durationDays >= BigInt(t.days) &&
      !o.periodicInterestCadence &&
      !o.allowsParallelSale &&
      !o.allowsPrepayListing &&
      !o.refinanceTargetLoanId &&
      (!o.expiresAt || o.expiresAt > s.block.timestamp) &&
      !linked &&
      postedReady(refusal, o.termsSetAt, age, s.block.timestamp)
    )
  }
  const rule = await s.read<{ maxInitLtvBps: number }>(
    'getLenderIntent',
    source.owner,
    s.loan,
    s.pledge,
    source.slot,
  )
  return fits(rule.maxInitLtvBps)
}

async function ranked(s: Context, k: Key, t: Terms, until: bigint, fee: bigint[], capacity: number) {
  const { slots, limited } = await candidates(s, k, t)
  const offers = (t.orders ?? [])
    .filter(
      (o) =>
        o.pair === t.pair.id &&
        o.lender &&
        o.pro &&
        o.partial &&
        o.open > 0n &&
        o.rate <= t.apr &&
        o.days >= t.days &&
        (!o.expiry || o.expiry > Number(s.block.timestamp)) &&
        isAddress(o.owner) &&
        !isAddressEqual(o.owner, k.account),
    )
    .sort((a, b) => a.rate - b.rate)
  const sources: Source[] = [
    ...slots,
    ...offers.slice(0, 48).map((o) => ({
      owner: o.owner as Address,
      slot: 0,
      offerId: BigInt(o.id),
    })),
  ]
  const preview = (list: Source[]) =>
    s.read<Preview>('previewBorrowInstant', ...instantArgs(t, list, until), k.account)
  let waiting = false
  const candidatesByRate: { source: Source; fill: Fill }[] = []
  const plans: NonNullable<ReturnType<typeof instantPlan>>[] = []
  for (let i = 0; i < sources.length; i += 4) {
    await Promise.all(
      sources.slice(i, i + 4).map(async (source) => {
        if (source.offerId && !(await admitted(s, k, source.owner))) return
        const value = await preview([source])
        if (!source.offerId && missingCheckpoint(value[1])) waiting = true
        const fill = value[0][0]
        if (!fill || value[1].length || fill.amount <= 0n) return
        if (!(await eligible(s, k, t, source, fill).catch(() => false))) return
        candidatesByRate.push({ source, fill })
        const plan = instantPlan(t, [source], value, fee)
        if (plan) plans.push(plan)
      }),
    )
  }
  // Requote the exact remainder. The final strict batch simulation checks joint feasibility.
  const sorted = candidatesByRate.sort(
    (a, b) =>
      Number(a.fill.rateBps - b.fill.rateBps) ||
      Number(!!a.source.offerId) - Number(!!b.source.offerId) ||
      Number(b.fill.amount - a.fill.amount) ||
      a.source.owner.localeCompare(b.source.owner) ||
      a.source.slot - b.source.slot ||
      Number((a.source.offerId ?? 0n) - (b.source.offerId ?? 0n)),
  )
  const lists = sourceLists(sorted,t.amount,capacity)
  const native = new Set<Source[]>()
  for (const list of lists.slice(0,16)) {
    const plan = await jointPreview(s,k,t,list,until,fee).catch(() => undefined)
    if (plan) {
      native.add(list)
      plans.push(plan)
    }
  }
  let attempts = 0
  if (sorted.length > 1) {
    outer: for (const [i, first] of sorted.entries()) {
      for (const next of sorted.slice(i + 1)) {
        if (first.fill.amount + next.fill.amount < t.amount) continue
        if (!!first.source.offerId === !!next.source.offerId) continue
        const direct = first.source.offerId ? first : next
        const order = t.orders?.find((o) => BigInt(o.id) === direct.source.offerId)
        if (
          !order ||
          order.filled ||
          order.days !== t.days ||
          order.direct !== direct.fill.amount ||
          order.direct >= t.amount ||
          order.collateral !== direct.fill.collateral ||
          order.rate !== Number(direct.fill.rateBps)
        )
          continue
        if (++attempts > 16) break outer
        const list = [first.source, next.source]
        const plan = await previewPlan(
          s,
          k,
          t,
          list,
          first.source.offerId ? [order.direct, t.amount - order.direct] : [t.amount - order.direct, order.direct],
          until,
          fee,
        ).catch(() => undefined)
        if (plan) plans.push(plan)
      }
    }
  }
  if (!plans.length && waiting)
    throw Error('No full instant quote. Auto-lend needs prices from both prior UTC hours. Try direct offers or Set rate while checkpoints build.')
  return plans.sort((a, b) => comparePlans(a, b, t.preference)).map(({ sources, fills }) => ({
    sources,
    fills,
    native: native.has(sources),
    limited: limited || offers.length > 48 || attempts > 16 || lists.length > 16 || sorted.length > 48,
  }))
}

async function jointPreview(s: Context, k: Key, t: Terms, sources: Source[], until: bigint, fee: bigint[]) {
  const value = await s.read<Preview>('previewBorrowInstant', ...instantArgs(t, sources, until), k.account)
  const plan = instantPlan(t, sources, value, fee)
  if (!plan || jointRate(plan.fills) !== plan.rate) return
  for (const [i, source] of sources.entries()) {
    if (!(await admitted(s,k,source.owner)) || !(await eligible(s,k,t,source,plan.fills[i]))) return
  }
  return plan
}

// Each acceptance has its own amount floor and APR ceiling. Two independent
// previews cannot safely spend the same free vault balance or lending slot.
async function previewPlan(
  s: Context,
  k: Key,
  t: Terms,
  sources: Source[],
  amounts: bigint[],
  until: bigint,
  fee: bigint[],
) {
  const fills: Fill[] = []
  let vault = 0n,
    wallet = 0n
  for (const [i, source] of sources.entries()) {
    const amount = amounts[i]
    const collateral = i === 0 ? (amount * t.collateral) / t.amount : t.collateral - fills[0].collateral
    if (!collateral || !amount || !(await admitted(s, k, source.owner))) return
    const leg = { ...t, amount, collateral }
    const p = await s.read<Preview>('previewBorrowInstant', ...instantArgs(leg, source, until), k.account)
    const q = fullQuote(leg, p)
    if (source.offerId && sources.length > 1) {
      const o = t.orders?.find((o) => BigInt(o.id) === source.offerId)
      if (!o || o.direct !== amount || o.collateral !== collateral || o.days !== t.days || q?.rate !== o.rate)
        return
    }
    if (!q || (sources.length > 1 && q.vault) || !(await eligible(s, k, t, source, p[0][0]))) return
    vault += q.vault
    wallet += q.wallet
    fills.push({ ...p[0][0], sourceIndex: BigInt(i) })
  }
  return instantPlan(t, sources, [fills, [], t.amount, vault, wallet], fee)
}

type Prior = { native: boolean; sources: Source[]; fills: Fill[]; until: bigint; limited: boolean }

export async function quoteInstant(k: Key, terms: Terms, prior?: Prior) {
  return (await loadQuotes(k, terms, prior, false))[0]
}

export async function compareInstant(k: Key, terms: Terms) {
  return loadQuotes(k, terms, undefined, true)
}

async function loadQuotes(k: Key, terms: Terms, prior: Prior | undefined, compare: boolean) {
  const tokenWarning = await requireTokens(legs(k.pair), k.provider)
  const s = await snapshot(k)
  if (s.stop) throw Error(s.stop)
  if (terms.pair.id !== k.pair.id) throw Error('Market changed.')
  // Every request below carries the liquidation limits this quote shows.
  const stamp = await readStamp(s.read, s.pledge, s.loan)
  const t = { ...terms, stamp }
  const access = await checkAccess(k)
  const until = prior?.until ?? s.block.timestamp + 300n
  if (until <= s.block.timestamp) throw Error('Quote expired. Check again.')
  const [allowance, ltv, [limit, gasLimit], [maxSources, maxFills], [enabled, configured]] = await Promise.all([
    s.client.readContract({
      address: s.pledge,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [k.account, diamond],
      blockNumber: s.block.number,
    }),
    s.read<bigint>('calculateLTV', s.loan, t.amount, s.pledge, t.collateral),
    s.read<bigint[]>('getInstantFillLimit'),
    s.read<bigint[]>('getInstantSourceLimit'),
    s.read<[boolean,number]>('getInstantMarketConfig'),
  ])
  const capacity = Math.min(3,Number(limit),Number(maxSources),Number(maxFills),configured)
  if (!enabled || !Number.isInteger(capacity) || capacity < 1) throw Error('Instant borrowing is unavailable.')
  await collateralCheck(s, t)
  // During discovery an unusable offer must not hide the next affordable
  // route. After review only revalidate the exact sources the user saw.
  const routes = prior ? [prior] : await ranked(s, k, t, until, access.fee!, capacity)
  if (!routes.length)
    throw Error('No full instant quote found within the search limits. Try direct offers or Set rate.')
  const verify = async ({ sources, fills, limited, native }: (typeof routes)[number]) => {
    if (native && sources.length > capacity) throw Error('The full amount is unavailable. Check again.')
    const q = native ? await jointPreview(s,k,t,sources,until,access.fee!) : await previewPlan(
      s,
      k,
      t,
      sources,
      fills.map((f) => f.amount),
      until,
      access.fee!,
    )
    if (!q) throw Error('The full amount is unavailable. Check again.')
    if (access.pledge < q.wallet) throw Error('Insufficient wallet collateral after available vault funds.')
    const warnings = await Promise.all(
      q.fills.map((f) =>
        s.read<[number, { outside: boolean }]>('rateWarnings', s.loan, BigInt(t.days), f.rateBps),
      ),
    )
    if (warnings.some(([mask, band]) => Boolean(mask) !== band.outside)) throw Error('Rate warning unavailable.')
    const index = !native && sources.length === 2 ? sources.findIndex((x) => x.offerId) : -1
    let direct
    if (index >= 0) {
      const take = t.orders!.find((o) => BigInt(o.id) === sources[index].offerId)!
      const { review, offer } = await prepare(
        {
          pair: t.pair,
          take,
          lend: false,
          amount: take.direct,
          collateral: take.collateral,
          days: take.days,
          rate: take.rate,
        },
        k.account,
        k.provider,
      )
      if (
        !offer ||
        review.stamp?.line !== stamp.line || review.stamp.discount !== stamp.discount ||
        review.stop ||
        review.setup ||
        review.allowance !== allowance ||
        review.band.outside !== warnings[index][1].outside
      )
        throw Error('Direct order changed. Check again.')
      direct = { review, offer, index }
    }
    const health = await Promise.all(q.fills.map(f => openingHealth(s.read, s.loan, f.amount, s.pledge, f.collateral, stamp.line)))
    const version = await vaultVersion(s.client, k.account, s.block.number)
    const digest = json([
      native, capacity, version,
      tokenWarning,
      stamp,
      q,
      ltv,
      warnings,
      access.gate,
      gasLimit,
      direct?.review.digest,
      direct?.review.gate,
      direct?.review.cap,
      direct?.review.warning,
    ])
    await s.guard()
    return {
      k,
      t,
      stamp,
      direct,
      native,
      source: sources[0],
      health,
      limited,
      until,
      allowance,
      ltv,
      digest,
      version,
      gasLimit,
      tokenWarning,
      unusual: warnings.some(([mask]) => !!mask),
      gate: access.gate,
      ...q,
    }
  }
  // Keep one fully checked quote per source class and loan count. All
  // candidates share the same block, validity deadline and wallet checks.
  if (!compare) return [await firstVerified(routes, verify)]
  const quotes = await verifiedChoices(routes, verify)
  await s.guard()
  return quotes
}
export type InstantQuote = Awaited<ReturnType<typeof quoteInstant>>

export async function reconcile(k: Key, progress: Progress) {
  const record = submission(k.account, diamond)
  const previous = record.read()
  if (!previous) return false
  const { hash, nonce } = previous
  progress('Checking the previous instant transaction…', hash)
  const { client, guard, latest } = clients(k.provider, k.account)
  await guard()
  const unavailable = 'Your previous loan is still pending or its receipt is unavailable. Check again later.'
  const receipt = await client.getTransactionReceipt({ hash }).catch(error => {
    if (!(error instanceof TransactionReceiptNotFoundError)) throw Error(unavailable)
    return undefined
  })
  if (receipt && matchesInstantReceipt(receipt, hash, k.account, diamond)) {
    if (receipt.status === 'success') confirmed(k.account, diamond, hash, receipt, 'borrowInstant')
    progress(
      receipt.status === 'success'
        ? 'Earlier transaction confirmed. Check your loan in Portfolio.'
        : 'Earlier transaction reverted. Close and review a new quote.',
      hash,
    )
  } else {
    if (receipt) throw Error(unavailable)
    const block = await latest()
    if ((await client.getTransactionCount({ address: k.account, blockNumber: block.number })) <= nonce)
      throw Error(unavailable)
    progress(
      'The transaction nonce was used. Inspect your wallet and Portfolio before opening another loan.',
      hash,
    )
  }
  await guard()
  record.clear(hash)
  return true
}

export async function executeInstant(q: InstantQuote, ack: boolean, progress: Progress) {
  const { k, t, until } = q
  const { account, provider } = k
  const { client, wallet, guard, latest } = clients(provider, account)
  const record = submission(account, diamond)
  if (q.native && jointRate(q.fills) !== q.rate) throw Error('Check the rate for each loan.')
  record.assertClear()
  if (q.unusual !== ack) throw Error('Check the rate warning.')
  async function check(approval: bigint) {
    const live = await quoteInstant(k, t, q)
    if (q.digest !== live.digest || live.allowance !== approval)
      throw Error('Quote or approval changed. Review again.')
  }
  await check(q.allowance)
  if (q.allowance !== q.wallet) {
    if (q.allowance) throw Error('Reset the current approval first.')
    await sender(account, provider, progress)('approve', [diamond, q.wallet], assets[k.pair.pledge])
    await check(q.wallet)
  }
  const calls = q.native ? [instantArgs({...t,apr:q.rate},q.sources,until,ack)] : q.fills.map((f, i) =>
    instantArgs(
      { ...t, amount: f.amount, collateral: f.collateral, apr: Number(f.rateBps) },
      q.sources[i],
      until,
      ack,
    ),
  )
  const prefix = versionPrefix(account, q.version)
  const multi = calls.length > 1 || prefix.length > 0
  const signed = q.direct && acceptanceData(await signAcceptance(q.direct.review, q.direct.offer, until, progress))
  if (signed) await check(q.wallet)
  const tx = multi
    ? {
        account,
        address: diamond,
        abi: batchAbi as Abi,
        functionName: 'multicall',
        args: [
          strictCalls([
            ...prefix,
            ...calls.map((args, i) =>
              signed && i === q.direct?.index
                ? signed
                : encodeFunctionData({ abi: instant as Abi, functionName: 'borrowInstant', args }),
            ),
          ]),
        ],
      }
    : { account, address: diamond, abi: instant as Abi, functionName: 'borrowInstant', args: calls[0] }
  progress('Checking the complete route…')
  const block = await latest()
  const estimate = await client.estimateContractGas(tx).catch(() => {
    throw Error('Could not estimate this route. Try fewer loans or Set rate.')
  })
  const price = await client.getGasPrice().catch(() => undefined)
  const gas = routeGas(estimate, block.gasLimit)
  if (gas > q.gasLimit) throw Error('The route exceeds the instant gas limit.')
  const { request, result } = await client.simulateContract({ ...tx, gas })
  if (prefix.length && !(result as { success: boolean }[])[0]?.success)
    throw Error('Vault settings changed.')
  const simulated = multi
    ? (result as { success: boolean; returnData: Hex }[]).slice(prefix.length).map((r, i) => {
        if (!r.success) throw Error('Could not verify the entire route.')
        if (i === q.direct?.index) return undefined
        return decodeFunctionResult({ abi: instant as Abi, functionName: 'borrowInstant', data: r.returnData })
      })
    : [result]
  if (
    simulated.length !== calls.length ||
    simulated.some((r, i) => {
      if (i === q.direct?.index) return false
      const [, fills] = r as [bigint, Fill[]]
      return !sameFills(fills, q.native ? q.fills : [q.fills[i]])
    })
  )
    throw Error('Loan changed. Check again.')
  const nonce = await client.getTransactionCount({ address: account, blockTag: 'latest' })
  if (nonce !== (await client.getTransactionCount({ address: account, blockTag: 'pending' })))
    throw Error('Wait for pending wallet transactions before borrowing.')
  await guard()
  if (q.native && jointRate(q.fills) !== q.rate) throw Error('Check the rate for each loan.')
  record.assertClear()
  progress('Confirm instant borrowing in your wallet. ' + executionFee(estimate, price))
  const hash = await wallet.writeContract({ ...request, nonce })
  record.save({ hash, nonce })
  submitted(submissionNetwork, diamond, account, diamond, hash)
  progress('Waiting for confirmation', hash)
  const r = await client.waitForTransactionReceipt({ hash, timeout: 120000 })
  if (!matchesInstantReceipt(r, hash, account, diamond) || r.status !== 'success')
    throw Error('Transaction replaced or reverted. Check the receipt.')
  const events = parseEventLogs({
    abi: parseAbi([
      'event InstantLoanOpened(uint256 indexed borrowingId,uint256 indexed loanId,uint256 sourceIndex,uint256 amount,uint256 rateBps,uint256 collateral)',
      'event InstantBorrowed(uint256 indexed borrowingId,address indexed borrower,address lendingAsset,address collateralAsset,uint256 totalBorrowed,uint256 collateralLocked,uint256 fromWallet,uint256 loansOpened,(uint256 sourceIndex,bytes reason)[] skipped)',
    ]),
    logs: r.logs,
  }).filter((e) => isAddressEqual(e.address, diamond))
  const loans = events.filter((e) => e.eventName === 'InstantLoanOpened').map((e) => e.args)
  const summaries = events.filter((e) => e.eventName === 'InstantBorrowed').map((e) => e.args)
  let fromWallet = summaries.reduce((sum, r) => sum + r.fromWallet, 0n)
  if (q.direct) {
    const { index, offer } = q.direct
    const accepted = parseEventLogs({
      abi: parseAbi([
        'event OfferAccepted(uint256 indexed offerId,address indexed acceptor,uint256 loanId,uint256 matchAmount,uint256 newAmountFilled,bool newAccepted)',
      ]),
      logs: r.logs,
    }).filter(
      (e) =>
        isAddressEqual(e.address, diamond) &&
        e.args.offerId === offer.id &&
        isAddressEqual(e.args.acceptor, account),
    )
    const f = q.fills[index]
    if (accepted.length !== 1 || accepted[0].args.matchAmount !== f.amount)
      throw Error('Check the accepted order in Portfolio before retrying.')
    loans.splice(index, 0, { ...f, loanId: accepted[0].args.loanId, borrowingId: 0n })
    fromWallet += f.collateral
  }
  const summary = summaries[0]
  if (
    summaries.length !== 1 || fromWallet > q.wallet ||
    !isAddressEqual(summary.borrower, account) ||
    !isAddressEqual(summary.lendingAsset, assets[t.pair.coin]) ||
    !isAddressEqual(summary.collateralAsset, assets[t.pair.pledge]) ||
    (q.native
      ? !settledSplit(t, q.fills, loans, summary)
      : loans.length !== q.fills.length ||
        new Set(loans.map(l => l.loanId)).size !== q.fills.length ||
        loans.some((l, i) => {
          if (i === q.direct?.index) return !l.loanId
          const f = q.fills[i]
          return !l.loanId || l.borrowingId !== summary.borrowingId ||
            summary.skipped.length !== 0 || l.sourceIndex !== 0n ||
            summary.loansOpened !== 1n || summary.totalBorrowed !== f.amount ||
            l.amount !== f.amount || l.rateBps > f.rateBps ||
            l.collateral !== f.collateral || summary.collateralLocked !== f.collateral
        }))
  )
    throw Error('Transaction mined. Verify the loans in Portfolio before retrying.')
  record.clear(hash)
  confirmed(
    account,
    diamond,
    hash,
    r,
    'borrowInstant',
    loans.map((l) => l.loanId),
    (q.native ? loans.map(l => q.sources[Number(l.sourceIndex)]) : q.sources).flatMap(x => x.offerId ? [x.offerId] : []),
  )
  return { ...loans[0], openingHash: hash, loans, fromWallet, collateral: t.collateral }
}
