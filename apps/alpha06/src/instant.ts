import instant from '@vaipakam/contracts/abis/InstantMarketFacet.json'
import views from '@vaipakam/contracts/abis/LenderIntentViewFacet.json'
import intents from '@vaipakam/contracts/abis/LenderIntentFacet.json'
import { erc20Abi, isAddressEqual, parseAbi, parseEventLogs, type Abi, type Address, type EIP1193Provider } from 'viem'
import { assets, fees, type Pair } from './model.ts'
import { submission } from './instantPending.ts'
import { clients, pairId, diamond, marketAccess, portfolioAbi, sender, type Progress } from './protocol.ts'
import { confirmed } from './confirmations.ts'
import { routeGas } from './atomicPlan.ts'
import {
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
    session.client.readContract({ address: diamond, abi, functionName, args, blockNumber: block.number }) as Promise<T>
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
  if (a.access.stop || a.access.setup || !a.fee) throw Error('Check fees and complete market access before continuing.')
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
  const ready = (rule.termsSetAt > consent.setAt ? rule.termsSetAt : consent.setAt) + age
  return { consent, rule, slot, age, reason, ready, now: block.timestamp, digest: json([args, rule, consent, age]) }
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
  )('setInstantSlot', [assets[k.pair.coin], assets[k.pair.pledge], p.slot, on, false, false, on, current.now + 300n])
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
    (r) => isAddressEqual(r.lendingAsset, s.loan) && !isAddressEqual(r.owner, k.account) && r.balance >= t.amount,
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
          slot.couldFill >= t.amount &&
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
async function best(s: Context, k: Key, t: Terms, until: bigint) {
  const { slots, limited } = await candidates(s, k, t)
  const fits = await collateralCheck(s, t)
  let selected: { source: Source; rate: number } | undefined
  for (let i = 0; i < slots.length; i += 4) {
    const quotes = await Promise.all(
      slots.slice(i, i + 4).map(async (source) => {
        const value = await s.read<Preview>('previewBorrowInstant', ...instantArgs(t, source, until), k.account)
        const q = fullQuote(t, value)
        return q && (await fits(source.maxInitLtvBps)) ? { source, rate: q.rate } : undefined
      }),
    )
    for (const q of quotes) if (q && (!selected || q.rate < selected.rate)) selected = q
    if (selected && (!slots[i + 4] || BigInt(selected.rate) <= slots[i + 4].minRateBps)) break
  }
  if (!selected)
    throw Error(
      'No full instant quote in the first 256 balances and up to 48 matching rules. Try a direct offer or Set rate.',
    )
  return { ...selected, limited }
}

export async function quoteInstant(k: Key, t: Terms, prior?: { source: Source; until: bigint; limited: boolean }) {
  const s = await snapshot(k)
  if (s.stop) throw Error(s.stop)
  if (t.pair.id !== k.pair.id) throw Error('Market changed.')
  const access = await checkAccess(k)
  const until = prior?.until ?? s.block.timestamp + 300n
  if (until <= s.block.timestamp) throw Error('Quote expired. Check again.')
  const { source, limited } = prior ?? (await best(s, k, t, until))
  if (prior) {
    if (!(await admitted(s, k, source.owner))) throw Error('Lender eligibility changed. Check again.')
    const [rule, fits] = await Promise.all([
      s.read<{ maxInitLtvBps: number }>('getLenderIntent', source.owner, s.loan, s.pledge, source.slot),
      collateralCheck(s, t),
    ])
    if (!(await fits(rule.maxInitLtvBps))) throw Error('Collateral limits changed. Review again.')
  }
  const args = instantArgs(t, source, until)
  const [preview, allowance, ltv, [limit, gasLimit], [maxSources, maxFills]] = await Promise.all([
    s.read<Preview>('previewBorrowInstant', ...args, k.account),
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
  ])
  const q = fullQuote(t, preview)
  if (!q || !limit || !maxSources || !maxFills) throw Error('The full amount is unavailable. Check again.')
  if (access.pledge < q.wallet) throw Error('Insufficient wallet collateral after available vault funds.')
  const [mask, band] = await s.read<[number, { outside: boolean }]>(
    'rateWarnings',
    s.loan,
    BigInt(t.days),
    BigInt(q.rate),
  )
  if (Boolean(mask) !== band.outside) throw Error('Rate warning unavailable.')
  const fee = fees(t.amount, t.days, access.fee!)
  const interest = (t.amount * BigInt(q.rate * t.days)) / 3650000n
  const digest = json([q, source.owner, source.slot, fee, ltv, mask, band, access.gate, gasLimit])
  await s.guard()
  return {
    k,
    t,
    source,
    limited,
    until,
    fee,
    interest,
    allowance,
    ltv,
    digest,
    gasLimit,
    unusual: !!mask,
    gate: access.gate,
    ...q,
  }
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
  const receipt = await client.getTransactionReceipt({ hash }).catch(() => undefined)
  if (
    receipt &&
    receipt.transactionHash === hash &&
    isAddressEqual(receipt.from, k.account) &&
    receipt.to &&
    isAddressEqual(receipt.to, diamond)
  ) {
    if (receipt.status === 'success') confirmed(k.account, diamond, hash, receipt, 'borrowInstant')
    progress(
      receipt.status === 'success'
        ? 'Earlier transaction confirmed. Check your loan in Portfolio.'
        : 'Earlier transaction reverted. Close and review a new quote.',
      hash,
    )
  } else {
    const block = await latest()
    if ((await client.getTransactionCount({ address: k.account, blockNumber: block.number })) <= nonce)
      throw Error('Your previous loan is still pending or its receipt is unavailable. Check again later.')
    progress('The transaction nonce was used. Inspect your wallet and Portfolio before opening another loan.', hash)
  }
  await guard()
  record.clear(hash)
  return true
}

export async function executeInstant(q: InstantQuote, ack: boolean, progress: Progress) {
  const { k, t, source, until } = q
  const { account, provider } = k
  const { client, wallet, guard, latest } = clients(provider, account)
  const record = submission(account, diamond)
  record.assertClear()
  if (q.unusual !== ack) throw Error('Check the rate warning.')
  async function check(approval: bigint) {
    const live = await quoteInstant(k, t, q)
    if (q.digest !== live.digest || live.allowance !== approval) throw Error('Quote or approval changed. Review again.')
  }
  await check(q.allowance)
  if (q.allowance !== q.wallet) {
    if (q.allowance) throw Error('Reset the current approval first.')
    await sender(account, provider, progress)('approve', [diamond, q.wallet], assets[k.pair.pledge])
    await check(q.wallet)
  }
  // One exact source, one full principal and no higher rate than the reviewed quote.
  const tx = {
    account,
    address: diamond,
    abi: instant as Abi,
    functionName: 'borrowInstant',
    args: instantArgs({ ...t, apr: q.rate }, source, until, ack),
  }
  progress('Checking the complete loan…')
  const block = await latest()
  const gas = routeGas(await client.estimateContractGas(tx), block.gasLimit)
  if (gas > q.gasLimit) throw Error('The loan exceeds the instant gas limit.')
  const { request, result } = await client.simulateContract({ ...tx, gas })
  const [, fills] = result as [bigint, Fill[]]
  if (
    fills.length !== 1 ||
    fills[0].amount !== t.amount ||
    fills[0].rateBps !== BigInt(q.rate) ||
    fills[0].collateral !== t.collateral
  )
    throw Error('Loan changed. Check again.')
  const nonce = await client.getTransactionCount({ address: account, blockTag: 'latest' })
  if (nonce !== (await client.getTransactionCount({ address: account, blockTag: 'pending' })))
    throw Error('Wait for pending wallet transactions before borrowing.')
  await guard()
  record.assertClear()
  progress('Confirm instant borrowing in your wallet')
  const hash = await wallet.writeContract({ ...request, nonce })
  record.save({ hash, nonce })
  progress('Waiting for confirmation', hash)
  const r = await client.waitForTransactionReceipt({ hash, timeout: 120000 })
  if (
    r.transactionHash !== hash ||
    r.status !== 'success' ||
    !r.to ||
    !isAddressEqual(r.to, diamond) ||
    !isAddressEqual(r.from, account)
  )
    throw Error('Transaction replaced or reverted. Check the receipt.')
  const events = parseEventLogs({
    abi: parseAbi([
      'event InstantLoanOpened(uint256 indexed borrowingId,uint256 indexed loanId,uint256 sourceIndex,uint256 amount,uint256 rateBps,uint256 collateral)',
      'event InstantBorrowed(uint256 indexed borrowingId,address indexed borrower,address lendingAsset,address collateralAsset,uint256 totalBorrowed,uint256 collateralLocked,uint256 fromWallet,uint256 loansOpened,(uint256 sourceIndex,bytes reason)[] skipped)',
    ]),
    logs: r.logs,
  }).filter((e) => isAddressEqual(e.address, diamond))
  const loan = events.find((e) => e.eventName === 'InstantLoanOpened')?.args
  const summary = events.find((e) => e.eventName === 'InstantBorrowed')?.args
  if (
    !loan?.loanId ||
    !summary ||
    !isAddressEqual(summary.borrower, account) ||
    summary.borrowingId !== loan.borrowingId ||
    summary.totalBorrowed !== t.amount ||
    loan.amount !== t.amount ||
    summary.loansOpened !== 1n ||
    loan.rateBps > BigInt(q.rate) ||
    loan.collateral !== t.collateral
  )
    throw Error('Transaction mined. Verify the loan in Portfolio before retrying.')
  record.clear(hash)
  confirmed(account, diamond, hash, r, 'borrowInstant', loan.loanId)
  return { ...loan, fromWallet: summary.fromWallet }
}
