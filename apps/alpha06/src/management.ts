import worthAbi from '@vaipakam/contracts/abis/PositionWorthFacet.json'
import { extensionChecks } from './extensionChecks.ts'
import withdrawals from '@vaipakam/contracts/abis/PartialWithdrawalFacet.json'
import { releaseBalance, releaseHealth } from './positionRules.ts'
import { healthTextAtOpen, openingHealth } from './ltv.ts'
import { localTime } from './waitTime.ts'
import views from '@vaipakam/contracts/abis/LenderIntentViewFacet.json'
import { requireTokens, legs } from './tokenChecks.ts'
import { nameVersion, versionedSteps } from './vaultVersion.ts'
import { decodeErrorResult, BaseError, ContractFunctionRevertedError, type Abi, type Address, parseAbi } from 'viem'
import deployments from '@vaipakam/contracts/deployments.json'
import cash from '@vaipakam/contracts/abis/LenderCashOutFacet.json'
import advanceRule from '@vaipakam/contracts/abis/LenderAdvanceRuleFacet.json'
import advance from '@vaipakam/contracts/abis/LenderAdvanceFacet.json'
import side from '@vaipakam/contracts/abis/LenderSideFacet.json'
import sale from '@vaipakam/contracts/abis/EarlyWithdrawalFacet.json'
import admission from '@vaipakam/contracts/abis/SaleAdmissionFacet.json'
import exit from '@vaipakam/contracts/abis/SaleExitVerdictFacet.json'
import settings from '@vaipakam/contracts/abis/AutoLifecycleSettingsFacet.json'
import renew from '@vaipakam/contracts/abis/AutoLifecycleFacet.json'
import admin from '@vaipakam/contracts/abis/AdminFacet.json'
import { askAsCloseOut } from '@vaipakam/lib/closeOutPreview'
import forced from '@vaipakam/contracts/abis/ForcedSalePreviewFacet.json'
import defaults from '@vaipakam/contracts/abis/DefaultedFacet.json'
import {
  clients,
  vaultVersion,
  diamond,
  portfolioAbi,
  positionCredits,
  sender,
  type LiveLoan,
  type Holding,
  type Progress,
} from './protocol.ts'
import { networkId } from './chains.ts'

function decodePriceWait(data: `0x${string}`) {
  try {
    return decodeErrorResult({
      abi: parseAbi(['error CloseOutPriceMissing(address asset)', 'error TokenDecimalsUnreadable(address token)']),
      data,
    }).args[0]
  } catch {
    return undefined
  }
}
import { assets, exact, parse, pct } from './model.ts'
import { orderedSources, buyerLabel, buyer, phase, settlementAmount, listingWindow } from './positionRules.ts'
const abi = [
  ...worthAbi,
  ...withdrawals,
  ...portfolioAbi,
  ...views,
  ...parseAbi(['error CancelCooldownActive()']),
  ...cash,
  ...advance,
  ...advanceRule,
  ...side,
  ...sale,
  ...admission,
  ...exit,
  ...renew,
  ...settings,
  ...defaults,
  ...admin,
  ...forced,
] as Abi
type Choice = { open: boolean; refusals: { reason: string; reopensAt: bigint }[] }
type Options = {
  loanId: bigint
  holder: Address
  sellNow: Choice
  sellAtMyPrice: Choice
  borrowAgainstIt: Choice
  openRoute: number
  advanceCeiling: bigint
}
type Instruction = [
  { holder: Address; kind: number; priceBps: number; earliest: bigint; validUntil: bigint; tokenId: bigint },
  boolean,
  string,
]
type Worth = {
  loanId: bigint
  holder: Address
  isLender: boolean
  sellerClaimsAhead: bigint
  advanceOwed: bigint
  claimKnown: boolean
  claimableNow: { asset: Address; amount: bigint }
}
type Split = [bigint, bigint, bigint, bigint, bigint, boolean]
type Debt = [{ open: boolean; principalOwed: bigint; rateBps: number; slotOwner: Address }, bigint]
export type Source = { kind: number; ref: string; slot: string }
export type Intent =
  | { kind: 'release'; amount: string }
  | { kind: 'setRule'; mode: number; price: string; earliest: bigint; end: bigint; consent: boolean }
  | { kind: 'clearRule' }
  | { kind: 'list'; rate: string; hours: string; consent: boolean }
  | { kind: 'sell'; sources: Source[] }
  | { kind: 'advance'; source: Source; amount: string }
  | { kind: 'repayAdvance'; amount: string }
  | { kind: 'default' | 'retry' | 'cancel' | 'extend' | 'claim' | 'finish' }
const idOf = (a: string) => a.toLowerCase()
function requireState(ok: unknown): asserts ok {
  if (!ok) throw Error('Position or permission changed. Refresh the loan.')
}
export async function manage(p: Holding) {
  const { account, provider, pair, borrower } = p
  const id = BigInt(p.id)
  const { client, latest, guard } = clients(provider, account)
  await guard()
  const { number: block, timestamp: at } = await latest()
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber: block }) as Promise<T>
  const loan = await read<LiveLoan>('getLoanDetails', id)
  requireState(
    loan.id === id &&
      loan.status === p.status &&
      !loan.assetType &&
      !loan.collateralAssetType &&
      idOf(loan.principalAsset) === idOf(assets[pair.coin]) &&
      idOf(loan.collateralAsset) === idOf(assets[pair.pledge]),
  )
  const token = borrower ? loan.borrowerTokenId : loan.lenderTokenId
  const holder = await client.readContract({
    address: deployments[networkId].positionNFT as Address,
    abi: parseAbi(['function ownerOf(uint256) view returns (address)']),
    functionName: 'ownerOf',
    args: [token],
    blockNumber: block,
  })
  requireState(idOf(holder) === idOf(account))
  const active = loan.status === 0,
    fallback = loan.status === 4
  const optional = <T>(name: string, ...args: unknown[]) => read<T>(name, ...args).catch(() => undefined)
  const [ltv, payoff, earned, held, releasable] = await Promise.all([
    active ? optional<bigint>('calculateLTV', id) : undefined,
    active && borrower ? optional<bigint>('calculateRepaymentAmount', id) : undefined,
    active && !borrower ? optional<[bigint, bigint]>('getInterestLedger', id) : undefined,
    active && !borrower ? optional<[Address, bigint]>('getHeldForLender', id) : undefined,
    active && borrower ? optional<bigint>('calculateMaxWithdrawable', id) : undefined,
  ])
  const [dates, window, options, listing, debt, finish, split, credits, instruction, hf, principalHealth] =
    await Promise.all([
      active ? read<bigint[]>('getLoanDeadlines', id) : undefined,
      active ? optional<[bigint, bigint, Address]>('getAutoExtendWindow', id) : undefined,
      active && !borrower ? optional<Options>('cashOptions', token, account, 0n) : undefined,
      active && !borrower ? optional<bigint>('getLoanSaleOffer', id) : undefined,
      !borrower ? optional<Debt>('getAdvance', id) : undefined,
      fallback ? optional<[bigint, bigint, bigint, boolean]>('getFallbackEnd', id) : undefined,
      fallback ? optional<Split>('getFallbackSnapshot', id) : undefined,
      [2, 5].includes(loan.status) ? positionCredits(read, p).catch(() => undefined) : undefined,
      active && !borrower ? optional<Instruction>('getSaleInstruction', id) : undefined,
      active ? optional<bigint>('calculateHealthFactor', id) : undefined,
      active && borrower && loan.allowsPartialRepay
        ? openingHealth(
            read,
            loan.principalAsset,
            loan.principal,
            loan.collateralAsset,
            loan.collateralAmount,
            loan.liquidationLtvBpsAtInit,
          )
        : undefined,
    ])
  if (options) requireState(options.loanId === id && idOf(options.holder) === idOf(account))
  const stage = dates
    ? phase(at, dates[2], dates[3], window?.[0])
    : ['', 'Repaid', 'Defaulted', 'Settled', 'Fallback pending', 'Closed by matching'][loan.status]
  const [checks, defaultable, bounds, holderBlocker, record] = await Promise.all([
    active && window && at <= window[1]
      ? extensionChecks(optional, id, account, at, loan.principalAsset, async () =>
          borrower
            ? account
            : client.readContract({
                address: deployments[networkId].positionNFT as Address,
                abi: parseAbi(['function ownerOf(uint256) view returns (address)']),
                functionName: 'ownerOf',
                args: [loan.borrowerTokenId],
                blockNumber: block,
              }),
        )
      : undefined,
    stage === 'Grace ended' ? optional<boolean>('isLoanDefaultable', id) : undefined,
    listing ? optional<[boolean, bigint, bigint, bigint, bigint]>('getSaleListingBounds', id) : undefined,
    borrower && (active || fallback) ? optional<readonly [number, bigint]>('holderStepBlocker', id, account) : undefined,
    active && !borrower ? optional<Worth>('positionWorth', token) : undefined,
  ])
  await guard()
  return {
    p,
    id,
    token,
    loan,
    at,
    holderBlocker,
    block,
    dates,
    hf,
    principalHealth,
    releasable,
    ltv,
    payoff,
    earned: earned?.[0],
    held: held && (!held[1] || idOf(held[0]) === idOf(loan.principalAsset)) ? held[1] : undefined,
    window,
    options,
    listing,
    bounds,
    debt,
    finish,
    split,
    credits,
    stage,
    checks,
    extension: checks?.plan,
    worth: record?.isLender && record.loanId === id && idOf(record.holder) === idOf(account) ? record : undefined,
    defaultable,
    instruction,
    read,
  }
}
export type State = Awaited<ReturnType<typeof manage>>
const key = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? String(x) : x))
export async function reviewManagement(p: Holding, intent: Intent, until?: bigint, reviewed?: unknown[]) {
  const s = await manage(p)
  const { account, provider, pair, borrower } = p
  const { loan, id, token, read, options, at, block } = s
  const coin = (n: bigint) => exact(n) + ' ' + pair.coin
  const pledge = (n: bigint) => exact(n) + ' ' + pair.pledge
  const opening = ['list', 'sell', 'advance', 'extend', 'setRule'].includes(intent.kind)
  if (opening && !(await read<boolean>('isTermsCurrent', account)))
    throw Error('Current terms are required for this action.')
  const warnings = opening ? await requireTokens(legs(pair), provider) : ''
  const deadline = until ?? at + 300n
  requireState(at <= deadline)
  let method: string,
    args: unknown[] = [id],
    details: string[],
    title: string
  const { client, guard } = clients(provider, account)
  const simulate = async (functionName: string, args: unknown[]) => {
    const step = versionedSteps.has(functionName)
      ? nameVersion(abi, functionName, args, account, await vaultVersion(client, account, block, functionName))
      : { abi, functionName, args }
    return (await client.simulateContract({ account, address: diamond, ...step, blockNumber: block })).result
  }
  async function route() {
    const adapter = deployments[networkId].testnetMocks.mockSwapAdapter
    const adapters = await read<Address[]>('getSwapAdapters')
    const adapterIdx = adapters.findIndex((x) => idOf(x) === idOf(adapter))
    if (adapterIdx < 0 || (await read<boolean>('isSwapAdapterDisabled', adapter)))
      throw Error('No enabled test swap route verified.')
    return [{ adapterIdx, data: '0x' }]
  }
  switch (intent.kind) {
    case 'release': {
      const n = parse(intent.amount)
      const left = releaseBalance(loan.collateralAmount, s.releasable, n)
      if (!borrower || !s.dates || at > s.dates[3] || !left)
        throw Error('Collateral release limit changed or unavailable.')
      const health = releaseHealth(s.hf, loan.collateralAmount, left)
      method = 'partialWithdrawCollateral'
      args = [id, n]
      title = 'Release collateral'
      details = [
        pledge(n) + ' from pledged collateral to your vault. A wallet withdrawal is separate.',
        pledge(left) +
          ' stays pledged. Debt and deadlines stay unchanged. Health falls and liquidation remains possible.',
        'Estimated health · before → after: ' + healthTextAtOpen(health?.before) + ' → ' + healthTextAtOpen(health?.after),
      ]
      break
    }
    case 'default': {
      requireState(s.defaultable)
      const [answer] = await askAsCloseOut({client,diamond,blockNumber:block}, [{id,kind:'DefaultSale'}])
      if (answer && !answer.ok) {
        const refusal = decodePriceWait(answer.reason)
        if (refusal) throw Error('Waiting for a price · ' + refusal)
      }
      if (!answer?.ok || answer.view !== 'previewForcedSale')
        throw Error('Settlement quote unavailable. Check prices and try again.')
      const plan = answer.value as { sell: bigint; maxSell: bigint; debt: bigint; floor: bigint }
      method = 'triggerDefault'
      title = 'Start default settlement'
      const amount = settlementAmount(plan.sell, plan.maxSell, reviewed?.[1] as bigint | undefined)
      args = [id, amount, plan.sell ? await route() : []]
      details = [
        'The borrower can no longer repay normally. Any linked orders may close. This can end the loan or start fallback.',
        plan.sell
          ? 'Test swap route · ' +
            pledge(amount) +
            ' including up to 0.01% for accrual. Minimum output for the unbuffered amount at review · ' +
            coin(plan.floor) +
            ' at review. Debt ' +
            coin(plan.debt) +
            '.'
          : 'No sale quoted. The protocol may transfer collateral in kind or enter fallback.',
        'The live route can change. Internal matching can run first. A failed sale may defer settlement. Up to ' +
          pledge(loan.collateralAmount) +
          ' can leave the borrower’s vault. Proceeds can go to the lender, protocol and prior holders.',
      ]
      break
    }
    case 'retry': {
      requireState(!borrower && loan.status === 4 && s.split?.[5])
      title = 'Claim with swap retry'
      method = 'claimAsLenderWithRetry'
      const plan = await read<{sell:bigint; maxSell:bigint}>('previewForcedSale', id, 4)
      requireState(plan.sell > 0n)
      const amount = settlementAmount(plan.sell, plan.maxSell, reviewed?.[1] as bigint | undefined)
      args = [id, amount, await route()]
      details = [
        'This ends the borrower’s cure opportunity. The test adapter can exchange fallback collateral for ' +
          pair.coin +
          '. Matching may run first. If no route fills, the retry reverts. Claim without a swap to receive the recorded split.',
        'Collateral quoted · ' + pledge(amount),
        'Recorded collateral · lender ' +
          pledge(s.split[0]) +
          ' · borrower ' +
          pledge(s.split[2]) +
          ' · protocol ' +
          pledge(s.split[1]),
        'Final vault proceeds depend on execution and earlier entitlements. No wallet withdrawal.',
      ]
      break
    }

    case 'clearRule':
      requireState(!borrower && s.instruction?.[0].kind)
      method = 'clearSaleInstruction'
      title = 'Clear sale instruction'
      details = [
        'No funds move. A sale confirmed first can still transfer your position. This does not cancel a listing.',
      ]
      break
    case 'setRule': {
      requireState(!borrower && s.instruction && s.dates && intent.consent)
      const { mode, earliest, end } = intent
      const price = mode === 1 ? 0n : parse(intent.price, 2)
      if (
        (mode !== 1 && mode !== 2) ||
        (mode === 2 && !price) ||
        price > 10000n ||
        end > at + 90n * 86400n ||
        end > s.dates[2] ||
        end <= at ||
        end <= earliest ||
        (earliest !== 0n && earliest <= at)
      )
        throw Error('Check percentage and sale window. Refresh the position if the start has passed.')
      title = 'Set sale instruction'
      method = 'setSaleInstruction'
      args = [id, mode, price, earliest, end]
      details = [
        'Anyone can transfer your whole lender position to an eligible ' +
          (mode === 1 ? 'takeover' : 'buying') +
          ' slot without another signature. This replaces the previous instruction. No funds move now.',
        (mode === 1
          ? 'Outstanding principal'
          : pct(Number(price)) + ' of outstanding principal, even if the slot would pay more') +
          ' to your vault at execution. At current principal · ' +
          coin(mode === 1 ? loan.principal : (loan.principal * price + 9999n) / 10000n) +
          '. Payments can reduce this amount.',
        (earliest ? localTime(earliest) : 'From confirmation') + ' through ' + localTime(end) + '.',
        'A position transfer or lock ends permission. You can clear it before execution. No automatic execution is assured.',
      ]
      break
    }
    case 'list': {
      requireState(!borrower && options?.sellAtMyPrice.open && s.dates)
      const rate = parse(intent.rate, 2)
      if (!intent.consent || !rate || rate > 10000n)
        throw Error('Check the sale APR and acknowledge the listing terms.')
      const { seconds, expiry } = listingWindow(intent.hours, at, s.dates[2])
      const [net, held] = await read<[bigint, bigint]>('quoteSellerBounds', id, rate, expiry)
      requireState(net > 0n)
      method = 'createLoanSaleOffer'
      args = [id, rate, true, seconds, reviewed?.[4] ?? net, reviewed?.[5] ?? held, deadline]
      title = 'List position'
      details = [
        'Whole position · ' + coin(loan.principal) + ' · ' + pct(Number(rate)) + ' sale APR',
        intent.hours +
          ' hours from confirmation, capped at maturity. No funds move now. The position NFT cannot be transferred or approved until the listing fills, is cancelled or is cleared. Cancellation normally opens after five minutes. The listing can fill during that time.',
        'If filled, at least ' +
          coin(net) +
          ' reaches your vault. Up to ' +
          coin(held) +
          ' held transfers with the position.',
      ]
      break
    }
    case 'cancel': {
      requireState(!borrower && s.listing)
      method = 'cancelOffer'
      args = [s.listing]
      title = 'Cancel listing'
      details = [
        'Offer #' + s.listing + ' · The position remains yours if cancellation confirms before a sale. No payout.',
      ]
      break
    }
    case 'sell': {
      requireState(!borrower && options?.sellNow.open)
      const sources = orderedSources(intent.sources)
      const [, held] = await read<[Address, bigint]>('getHeldForLender', id)
      const quotes = (await simulate('previewSellNow', [token, account, sources, held])) as {
        filled: boolean
        received: bigint
      }[]
      if (quotes.length !== sources.length || (!reviewed && quotes.some((q) => !q.filled || q.received <= 0n)))
        throw Error('One or more buyers cannot take this position. Check buyers again.')
      // At confirmation the exact original route is simulated below. A buyer
      // dropping out must not block later sources at the same reviewed limits.
      const ranked = quotes
        .map((q, i) => ({ ...q, source: sources[i], label: buyerLabel(intent.sources[i]) }))
        .sort((a, b) => (a.received < b.received ? 1 : a.received > b.received ? -1 : 0))
      const least = (reviewed?.[2] as bigint | undefined) ?? ranked[ranked.length - 1].received
      method = 'sellNow'
      args = [token, reviewed?.[1] ?? ranked.map((x) => x.source), least, reviewed?.[3] ?? held, deadline]
      title = 'Sell position'
      details = [
        'First successful buyer takes the whole position. Estimates in execution order, with one shared minimum.',
        ...ranked.map((q, i) => i + 1 + '. ' + q.label + ' · ' + coin(q.received)),
        'All ' + coin(loan.principal) + ' principal rights transfer. Up to ' + coin(held) + ' held transfers too.',
        'Minimum to your vault · ' +
          coin(least) +
          '. Earned unpaid interest may remain a separate claim. The borrower’s term stays unchanged.',
      ]
      break
    }
    case 'advance': {
      requireState(!borrower && options?.borrowAgainstIt.open)
      const amount = parse(intent.amount)
      requireState(amount > 0n)
      const q = await advanceQuote(s, intent.source, amount)
      if (!q) throw Error('The slot cannot fund this advance.')
      const { slotOwner, slot } = q
      method = 'takeAdvance'
      args = [token, slotOwner, slot, amount, q.rateBps, q.received, deadline]
      title = 'Take advance'
      details = [
        'Slot ' + slot + ' · ' + slotOwner,
        'Debt ' + coin(amount) + ' · maximum ' + pct(Number(q.rateBps)) + ' APR',
        'Fee ' + coin(q.fee) + ' · minimum to your vault ' + coin(q.received),
        'Interest through grace at review · ' + coin(q.interestToGraceEnd),
        'Receipts pay advance interest and principal first. The position cannot be sold while locked.',
      ]
      break
    }
    case 'repayAdvance': {
      const amount = parse(intent.amount)
      requireState(!borrower && s.debt?.[0].open && amount > 0n)
      method = 'repayAdvance'
      args = [id, amount]
      title = 'Repay advance'
      details = [
        'Up to ' +
          coin(amount) +
          ' from free vault funds to the advance provider. Interest is paid first. The contract takes only the amount owed at execution if it is less than this maximum. Any unpaid balance keeps the position locked.',
        s.debt[0].slotOwner,
      ]
      break
    }
    case 'extend': {
      const plan = s.extension
      requireState(plan)
      const [, reserved, free, now, throughGrace] = s.checks!.funding!
      method = 'extendLoanInPlace'
      title = 'Extend loan'
      details = [
        String(plan.durationDays) + ' days from execution · ' + pct(Number(plan.rateBps)) + ' APR',
        'Added fee cap only · ' + coin(plan.maxExtensionFee),
        'Total borrower charge including interest, late charges and fee · up to ' +
          coin(now) +
          ' now, up to ' +
          coin(throughGrace) +
          ' through grace.',
        'Usable at review · reserve ' + coin(reserved) + ' first, then free vault funds ' + coin(free) + '.',
        'Both positions continue. Interest, late charges and the added term fee draw from borrower reserves and available vault funds for the lender side and protocol. Terms and charges follow live instructions when confirmed.',
      ]
      break
    }
    case 'finish':
    case 'claim': {
      const finish = intent.kind === 'finish'
      method = finish ? 'finishFallbackInKind' : borrower ? 'claimAsBorrower' : 'claimAsLender'
      title = finish ? 'Finish in kind' : 'Claim to vault'
      if (loan.status === 4) {
        requireState(s.split?.[5] && (finish ? s.finish?.[3] : !borrower))
        details = [
          'Recorded collateral split · lender ' +
            pledge(s.split[0]) +
            ' · borrower ' +
            pledge(s.split[2]) +
            ' · protocol ' +
            pledge(s.split[1]),
          finish
            ? 'Ends repayment and retry opportunities. Holders claim separately.'
            : 'Ends the borrower’s cure opportunity. Matching can change the asset paid to your vault. No swap retry submitted.',
          'Actual settlement follows the live record. Earlier entitlements may reduce the amount received.',
        ]
      } else {
        requireState(!finish && [2, 5].includes(loan.status))
        details = [
          'Recorded claim · ' +
            (s.credits?.length
              ? s.credits.map((c) => exact(c.amount) + ' ' + c.coin).join(' + ')
              : 'amount unavailable'),
          'Claim to your vault. Earlier entitlements may reduce proceeds. No wallet withdrawal.',
        ]
      }
      break
    }
    default:
      throw Error('Unsupported action.')
  }
  if (warnings) details.push(warnings)
  try {
    await simulate(method, args)
  } catch (error) {
    if (
      intent.kind === 'cancel' &&
      error instanceof BaseError &&
      error.walk((e) => e instanceof ContractFunctionRevertedError && e.data?.errorName === 'CancelCooldownActive')
    ) {
      const offer = await read<{ createdAt: bigint }>('getOfferDetails', s.listing)
      // LibVaipakam.MIN_OFFER_CANCEL_DELAY. Only display on an actual refusal,
      // since expired or inactive listings can bypass the normal cooldown.
      throw Error(
        'Cancellation cooldown until ' +
          new Date(Number(offer.createdAt + 300n) * 1000).toLocaleString() +
          '. The listing can fill before cancellation.',
      )
    }
    throw error
  }
  await guard()
  return {
    p,
    intent,
    method,
    args,
    title,
    details,
    deadline,
    at,
    block,
    stamp: key([
      method,
      args,
      // Live estimates can drift. These calls simulate the original, contract-enforced
      // limits again. Any change in position, warnings or calldata still invalidates review.
      ['list', 'sell', 'advance', 'default', 'extend'].includes(intent.kind) ? warnings : details,
      intent.kind === 'extend'
        ? [
            s.extension?.borrowerHolder,
            s.extension?.rateBps,
            s.extension?.durationDays,
            s.extension?.maxExtensionFee,
            details.slice(3),
          ]
        : null,
      token,
      s.split,
      intent.kind === 'setRule' || intent.kind === 'clearRule' ? s.instruction?.[0] : null,
      loan.status,
      loan.principal,
      loan.collateralAmount,
      loan.interestRateBps,
      s.dates,
    ]),
  }
}
export type Review = Awaited<ReturnType<typeof reviewManagement>>
export async function submitManagement(r: Review, progress: Progress) {
  const next = await reviewManagement(r.p, r.intent, r.deadline, r.args)
  if (next.stamp !== r.stamp) throw Error('The terms changed. Review the position again.')
  return sender(
    r.p.account,
    r.p.provider,
    (message, hash) =>
      progress(message.startsWith('Confirm ') ? 'Confirm ' + r.title.toLowerCase() + ' in your wallet' : message, hash),
    false,
    undefined,
    abi,
  )(next.method, next.args)
}
export async function advanceQuote(s: State, source: Source, amount: bigint) {
  const { slotOwner, slot } = buyer(2, source.ref, source.slot)
  const q = await s.read<{
    amount: bigint
    rateBps: bigint
    received: bigint
    fee: bigint
    interestToGraceEnd: bigint
    refusals: unknown[]
  }>('previewAdvance', s.token, s.p.account, slotOwner, slot, amount)
  return !q.refusals.length && amount > 0n && q.amount === amount && q.received > 0n
    ? { ...q, slotOwner, slot }
    : undefined
}
