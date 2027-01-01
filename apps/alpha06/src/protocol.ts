import { submission } from './instantPending.ts'
import { networkCounts, queueState, type Counts } from './termsQueue.ts'
import { cancelWait } from './positionFeedback.ts'
import type { NftHolding } from './nftUnits.ts'
import {checkWindow, maxOfferDurationDays} from './datedOrder.ts'
import { submitted } from './receiptRecovery.ts'
import { nameVersion, reviewedVersion, serviceSteps, versionAbi, versionedSteps } from './vaultVersion.ts'
import { networkId as submissionNetwork } from './chains.ts'
import {openingHealth} from "./ltv.ts"
import { expiredTerm } from './accountFilters.ts'
import { requireTokens, legs } from './tokenChecks.ts'
import {networkId,network} from './chains.ts'
import { sameMembers } from './borrowings.ts'
import { cushion, type Rules } from './rules.ts'
import { usable, type Schedule } from './calendar.ts'
import { encodeFunctionData, TransactionNotFoundError, TransactionReceiptNotFoundError } from 'viem'
import valuation from '@vaipakam/contracts/abis/NumeraireValueFacet.json'
import riskPreview from '@vaipakam/contracts/abis/RiskPreviewFacet.json'
import { projectedCap, type Concentration, permittedOpening, routeBlocker, termsTooFresh, type Acceptance } from './routing.ts'
import { orderBounds } from './orderBook.ts'
import { creditsFor, type Credit } from './claimPlan.ts'
import { localTime } from './waitTime.ts'
import { checkedQuote, type Change, type Snapshot } from './marketChanges.ts'
import { confirmed, confirmations } from './confirmations.ts'
import borrowing from '@vaipakam/contracts/abis/BorrowingFacet.json'
import instructionsPlan from '@vaipakam/contracts/abis/StandingInstructionPlanFacet.json'
import { paymentState, type Plan } from './actions.ts'
import payoffAbi from '@vaipakam/contracts/abis/RefinancePayoffFacet.json'
import refinanceAbi from '@vaipakam/contracts/abis/RefinanceFacet.json'
import { permit2, type Payoff, readyPermit } from './conversion.ts'
import depository from '@vaipakam/contracts/abis/VaultDepositoryFacet.json'
import outflow from '@vaipakam/contracts/abis/VaultOutflowFacet.json'
import vaultPay from '@vaipakam/contracts/abis/VaultRepayFacet.json'
import collateralAdd from '@vaipakam/contracts/abis/AddCollateralFacet.json'
import ready from '@vaipakam/contracts/abis/ReadyBalanceFacet.json'
import { paymentStep, loanCall, type Purpose, type Source } from './loanTools.ts'
import { termsHash, supportedTerms, delegateOf, knownDelegate, metaMaskDelegate } from './terms.ts'
import { offerPostCommitment, offerStake, type CreateOfferParamsLike } from '@vaipakam/lib/offerPostCommitment'
import { acceptTypedData, type AcceptTermsLike } from '@vaipakam/lib/acceptCommitment'
import { signCommitment, vaultAddress } from './vaultCommitment.ts'
import { bindsStamp, readStamp, signedBound, type Stamp } from './openingStamp.ts'
import { outstanding } from './planning.ts'
import fallback from '@vaipakam/contracts/abis/FallbackCustodyFacet.json'
import {
  parseEventLogs,
  parseAbi,
  createPublicClient,
  createWalletClient,
  custom,
  erc20Abi,
  keccak256,
  toHex,
  zeroAddress,
  zeroHash,
  type TransactionReceipt,
  type Abi,
  type Address,
  type EIP1193Provider,
  type Hex,
} from 'viem'
import {network as chain} from './chains.ts'
import deployments from '@vaipakam/contracts/deployments.json'
import healthView from '@vaipakam/contracts/abis/RiskFacet.json'
import ledger from '@vaipakam/contracts/abis/SellerClaimFacet.json'
import repay from '@vaipakam/contracts/abis/RepayFacet.json'
import periodic from '@vaipakam/contracts/abis/RepayPeriodicFacet.json'
import loan from '@vaipakam/contracts/abis/LoanFacet.json'
import claim from '@vaipakam/contracts/abis/ClaimFacet.json'
import clock from '@vaipakam/contracts/abis/LoanClockFacet.json'
import rateLink from '@vaipakam/contracts/abis/RateLinkFacet.json'
import claimView from '@vaipakam/contracts/abis/ClaimViewFacet.json'
import positions from '@vaipakam/contracts/abis/PositionNFT.json'
import metrics from '@vaipakam/contracts/abis/MetricsFacet.json'
import dashboard from '@vaipakam/contracts/abis/MetricsDashboardFacet.json'
import offerBook from '@vaipakam/contracts/abis/OfferBookFacet.json'
import preview from '@vaipakam/contracts/abis/OfferPreviewFacet.json'
import create from '@vaipakam/contracts/abis/OfferCreateFacet.json'
import accept from '@vaipakam/contracts/abis/OfferAcceptFacet.json'
import cancel from '@vaipakam/contracts/abis/OfferCancelFacet.json'
import legal from '@vaipakam/contracts/abis/LegalFacet.json'
import risk from '@vaipakam/contracts/abis/RiskAccessFacet.json'
import config from '@vaipakam/contracts/abis/ConfigFacet.json'
import levels from '@vaipakam/contracts/abis/FeeLevelsFacet.json'
import exposure from '@vaipakam/contracts/abis/CollateralConcentrationFacet.json'
import oracle from '@vaipakam/contracts/abis/OracleFacet.json'
import { assets, exact, names, pairs, symbol, type Pair, type Quote } from './model.ts'

export const diamond = deployments[networkId].diamond as Address
export const explorer = network.blockExplorers.default.url+''
export type Trade = {
  onFunded?: (owner: Address) => void
  deadline?: {dueBy:number; expiry:number}
  schedule?: Schedule
  route?: { orders: Quote[]; index: number; atomic?: boolean }
  minimum?: bigint
  limit?: boolean
  refinance?: bigint
  pair: Pair
  lend: boolean
  amount: bigint
  collateral: bigint
  rate: number
  days: number
  take?: Quote
}
export type Review = {
  gate: boolean
  trade: Trade
  account: Address
  fee: bigint[]
  share: bigint
  balance: bigint
  allowance: bigint
  token: Address
  stake: bigint
  time: bigint
  version?: bigint
  setup?: 'Terms' | 'Pair consent' | 'Risk level' | 'Strict pair acknowledgement'
  band: { available: boolean; outside: boolean; above: boolean; termAverage1e18: bigint; distanceBps: bigint }
  risk?: { level: number; nonce: bigint; version: bigint }
  tokenWarning?: string
  warning?: string
  health?: bigint
  ltv?: bigint
  // Set when this wallet would be the borrower. It signs these as limits.
  stamp?: Stamp
  floor?: bigint
  amountCap?: bigint
  cap?: bigint
  stop?: string
  unlock?: bigint
  room?: bigint
  digest: string
  provider: EIP1193Provider
}
const abi = [
  ...parseAbi(['function openingSanctionsStatus(address who) view returns (uint8)']),
  ...riskPreview,
  ...valuation,
  ...payoffAbi,
  ...refinanceAbi,
  ...depository,
  ...outflow,
  ...vaultPay,
  ...collateralAdd,
  ...ready,
  ...fallback,
  ...healthView,
  ...ledger,
  ...repay,
  ...periodic,
  ...loan,
  ...claim,
  ...clock,
  ...create,
  ...preview,
  ...offerBook,
  ...rateLink,
  ...claimView,
  ...metrics,
  ...dashboard,
  ...accept,
  ...cancel,
  ...legal,
  ...risk,
  ...config,
  ...levels,
  ...exposure,
  ...oracle,
] as Abi
const termsType = accept
  .find((x) => x.name === 'acceptOffer')!
  .inputs[1].components!.map(({ name, type }) => ({ name, type }))
const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x))
export function clients(provider: EIP1193Provider, account: Address) {
  const transport = custom(provider, { retryCount: 0 })
  const client = createPublicClient({ chain, transport })
  const wallet = createWalletClient({ chain, transport, account })
  async function guard() {
    const [id, [current]] = await Promise.all([client.getChainId(), provider.request({ method: 'eth_accounts' })])
    if (id !== chain.id || current?.toLowerCase() !== account.toLowerCase())
      throw Error('Wallet or network changed. Reconnect on ' + network.name + '.')
  }
  async function latest(required = 0n) {
    const own = confirmations(account)?.[0].block ?? 0n
    const minimum = required > own ? required : own
    let block = await client.getBlock({ blockTag: 'latest' })
    for (const delay of [500, 1500, 3000]) {
      if (block.number >= minimum) break
      await new Promise((resolve) => setTimeout(resolve, delay))
      await guard()
      block = await client.getBlock({ blockTag: 'latest' })
    }
    if (block.number < minimum) throw Error('Wallet is behind the confirmed transaction.')
    return block
  }
  return { client, wallet, guard, latest }
}
export function pairId({ pair }: { pair: Pair }) {
  const nft=pair.collectible
  if(nft)return nft.rent?[nft.contract,nft.standard,nft.token,zeroAddress,0,0n,assets[pair.coin]]:[assets[pair.coin],0,0n,nft.contract,nft.standard,nft.token,zeroAddress]
  return [assets[pair.coin], 0, 0n, assets[pair.pledge], 0, 0n, zeroAddress]
}
export type Offer = {
  createdAt: bigint
  termsSetAt?: bigint
  refinanceCarryOver: boolean
  fillMode: number
  positionTokenId: bigint
  creator: Address
  id: bigint
  accepted: boolean
  offerType: number
  amountFilled: bigint
  amount: bigint
  amountMax: bigint
  interestRateBps: bigint
  interestRateBpsMax: bigint
  durationDays: bigint
  collateralAmount: bigint
  lendingAsset: Address
  collateralAsset: Address
  allowsPartialRepay: boolean
  useFullTermInterest: boolean
  expiresAt: bigint
  periodicInterestCadence: number
  assetType: number
  collateralAssetType: number
  allowsParallelSale: boolean
  allowsPrepayListing: boolean
  refinanceTargetLoanId: bigint
  linkKind: number
  dueBy: bigint
}
export async function prepare(trade: Trade, account: Address, provider: EIP1193Provider, fromVault = false) {
  if (!trade.lend && trade.take) submission(account, diamond).assertClear()
  const tokenWarning = await requireTokens(legs(trade.pair), provider)
  const { client, guard } = clients(provider, account)
  await guard()
  const block = await client.getBlock({ blockTag: 'latest' })
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber: block.number }) as Promise<T>
  const { pair, lend, amount, collateral, take, rate, days } = trade
  if (trade.deadline || trade.schedule || take?.dueBy) {
    const eligibility = await read<number>('openingSanctionsStatus',account).catch(()=>undefined)
    if (eligibility !== 0) throw Error(eligibility === 1
      ? 'This wallet cannot open a position.' : 'Opening eligibility unavailable on this network.')
  }
  if (trade.deadline) {
    const [age,values] = await Promise.all([
      read<bigint>('getMinTermsAgeSec'),read<unknown[]>('getProtocolConfigBundle')
    ])
    const max = maxOfferDurationDays(config as Abi, values)
    if (typeof max !== 'bigint' || BigInt(days) > max)
      throw Error('The requested term exceeds the network limit or the limit is unavailable.')
    checkWindow(trade.deadline.dueBy,trade.deadline.expiry,days,block.timestamp,age)
  }
  if (trade.schedule) {
    if (
      trade.route || pair.collectible || trade.deadline ||
      take ||
      trade.refinance ||
      !trade.limit ||
      !usable(trade.schedule, days, block.timestamp, await read<bigint>('getMinTermsAgeSec'))
    )
      throw Error('Funding window closed or too short. Review the repayment date.')
  }
  const token = assets[lend ? pair.coin : pair.pledge],
    stake = lend ? amount : collateral
  const [fee, share, balance, allowance, current, gate, exp, liquidA, liquidB, offer] = await Promise.all([
    read<bigint[]>('getLoanInitiationFee'),
    read<bigint>('getTreasuryFeeBps'),
    fromVault ? read<bigint>('freeHolding', account, 0, token, 0n) : client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [account],
      blockNumber: block.number,
    }),
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [account, diamond],
      blockNumber: block.number,
    }),
    read<boolean>('isTermsCurrent', account),
    read<boolean>('getRiskAccessGateEnabled'),
    read<{ short: boolean; roomAmount: bigint; priced: boolean }>('getExposure', assets[pair.pledge]),
    read<number>('checkLiquidity', assets[pair.coin]),
    read<number>('checkLiquidity', assets[pair.pledge]),
    take ? read<Offer>('getOfferDetails', BigInt(take.id)) : undefined,
  ])
  if (offer && take) {
    const o = offer
    if (take.dueBy) {
      if (!lend || trade.refinance || trade.route || trade.deadline ||
          BigInt(take.dueBy) !== o.dueBy || BigInt(take.expiry) !== o.expiresAt)
        throw Error('The request deadline changed. Close this review and check the order again.')
      checkWindow(take.dueBy,take.expiry,days,block.timestamp)
    }
    if (
      o.id !== BigInt(take.id) ||
      o.accepted ||
      o.creator.toLowerCase() !== take.owner.toLowerCase() ||
      o.creator.toLowerCase() === account.toLowerCase() ||
      o.offerType !== (lend ? 1 : 0) ||
      o.amountFilled !== 0n ||
      o.assetType ||
      o.collateralAssetType ||
      o.periodicInterestCadence ||
      o.allowsParallelSale ||
      o.allowsPrepayListing ||
      o.refinanceTargetLoanId !== (trade.refinance ?? 0n) ||
      o.linkKind ||
      o.dueBy !== BigInt(take.dueBy ?? 0) ||
      o.lendingAsset.toLowerCase() !== assets[pair.coin].toLowerCase() ||
      o.collateralAsset.toLowerCase() !== assets[pair.pledge].toLowerCase() ||
      (lend ? o.amount : o.amountMax) !== amount ||
      o.collateralAmount !== collateral ||
      (lend ? o.interestRateBpsMax : o.interestRateBps) !== BigInt(rate) ||
      (!take.dueBy && o.durationDays !== BigInt(days)) ||
      o.allowsPartialRepay !== take.partial ||
      o.useFullTermInterest === take.pro ||
      (o.expiresAt !== 0n && o.expiresAt <= block.timestamp) ||
      (await read<bigint>('getTakeoverOfferLoan', o.id)) !== 0n ||
      (await read<bigint>('getOfferLinkedLoanId', o.id)) !== 0n
    )
      throw Error('This order changed or uses special terms. Refresh and choose another order.')
  }
  if (trade.refinance) {
    if (
      !offer ||
      !lend ||
      !offer.refinanceCarryOver ||
      offer.fillMode !== 1 ||
      offer.amountMax !== amount ||
      offer.interestRateBps !== BigInt(rate)
    )
      throw Error('Only fixed, single-fill refinance requests with existing collateral are supported.')
    await read('checkRefinanceRequest', trade.refinance, offer.id)
    const payment = await read<Payoff>('getRefinancePayoff', trade.refinance, offer.id, offer.expiresAt)
    if (!readyPermit(payment, offer.creator, block.timestamp))
      throw Error('The borrower must authorize the payoff first.')
    if (payment[3]) {
      const args = { address: token, abi: erc20Abi, blockNumber: block.number }
      const [allowed, available] = await Promise.all([
        client.readContract({ ...args, functionName: 'allowance', args: [offer.creator, permit2] }),
        client.readContract({ ...args, functionName: 'balanceOf', args: [offer.creator] }),
      ])
      if (allowed < payment[3] || available < payment[3])
        throw Error('The borrower needs more payoff funds or approval.')
    }
  }
  const [mask, band] = await read<[number, Review['band']]>(
    'rateWarnings',
    assets[pair.coin],
    BigInt(days),
    BigInt(rate),
  )
  if (Boolean(mask) !== band.outside) throw Error('Rate warning unavailable.')
  const digest = json([offer, fee, share, liquidA, liquidB, mask, band, tokenWarning])
  const review: Review = {
    tokenWarning,
    gate,
    trade,
    provider,
    account,
    fee,
    share,
    allowance,
    token,
    balance,
    stake,
    time: block.timestamp,
    digest,
    band,
    room: exp.priced ? exp.roomAmount : undefined,
  }
  const [admitted, , short] =
    trade.refinance && offer
      ? await read<[boolean, bigint, boolean]>(
          'previewOpeningExposure',
          offer.id,
          assets[pair.coin],
          assets[pair.pledge],
          collateral,
        )
      : [collateral <= exp.roomAmount, exp.roomAmount, exp.short]
  if (short) review.stop = 'New loans adding this collateral are stopped until the pledged amount is corrected.'
  else if (Number(liquidA) || Number(liquidB) || !exp.priced)
    review.stop = 'This version supports priced token pairs only. Pricing is unavailable.'
  else if (!admitted) review.stop = 'The collateral exceeds the remaining shared capacity.'
  else
    Object.assign(
      review,
      (await checkPending(account, provider, block.number)) ??
        (await accessAt(pair, account, read, block.timestamp, current, gate)),
    )
  let concentrationAtOpen: Concentration | undefined
  if (!review.stop) {
    const [[floor, , amountCap], ltv, figures, concentration, stamp] = await Promise.all([
      read<[bigint, boolean, bigint]>('initRiskBounds', assets[pair.coin], assets[pair.pledge], amount, collateral),
      read<bigint>('calculateLTV', assets[pair.coin], amount, assets[pair.pledge], collateral),
      read<{capBps:number}>('newLoanFigures', assets[pair.pledge], assets[pair.coin]),
      read<Concentration>('getConcentration', assets[pair.pledge]),
      bindsStamp(trade) ? readStamp(read, assets[pair.pledge], assets[pair.coin]) : undefined,
    ])
    concentrationAtOpen = concentration
    // Every later check compares the digest, so a changed limit needs a new review.
    review.stamp = stamp
    const cap = BigInt(figures.capBps)
    const previewStamp = stamp ?? await readStamp(read, assets[pair.pledge], assets[pair.coin]).catch(() => undefined)
    review.health = await openingHealth(read, assets[pair.coin], amount, assets[pair.pledge], collateral, previewStamp?.line)
    review.digest = json([digest, stamp])
    review.ltv = ltv
    review.cap = cap
    if (concentration.level)
      review.warning =
        'Elevated collateral concentration. Pledged value is ' +
        Number(concentration.ratioX100) / 100 +
        '× the depth reference. Opening limits may tighten.'
    if (amountCap !== (1n << 256n) - 1n) {
      review.floor = floor
      review.amountCap = amountCap
    }
    if (ltv > cap || amount > amountCap || collateral < floor)
      review.stop = 'The loan exceeds the opening limit. Increase collateral or reduce the amount.'
  }
  if (!review.stop && !take) {
    const [binds, minimum] = await read<[boolean, bigint]>('getMinOfferAmount', assets[pair.coin])
    const bounds = orderBounds(trade)
    if (bounds.fillMode === 0 && !(await read<boolean>('getPartialFillEnabled')))
      review.stop = 'Partial matching is disabled. Require the full amount or try again later.'
    if (binds && bounds.amount < minimum) review.stop = 'The minimum order is ' + exact(minimum) + ' ' + pair.coin + '.'
  }
  if (!review.setup && !review.stop && take) {
    const remaining = trade.route ? trade.route.orders.slice(trade.route.index) : [take]
    const previews = await Promise.all(remaining.map((o) => read<Acceptance>('previewAccept', BigInt(o.id), account)))
    review.stop = routeBlocker(remaining, previews, trade.route ? { balance, room: exp.roomAmount } : undefined)
    const waiting = remaining.find((_, i) => previews[i]?.errorCode === termsTooFresh)
    if (waiting) {
      // Keep the original refusal when the optional timestamp is unavailable.
      const terms = offer?.id === BigInt(waiting.id) ? offer :
        await read<Offer>('getOfferDetails', BigInt(waiting.id)).catch(() => undefined)
      const delay = await read<bigint>('getMinTermsAgeSec').catch(() => undefined)
      if (terms?.termsSetAt && delay && terms.termsSetAt + delay > block.timestamp)
        review.unlock = terms.termsSetAt + delay
    }
  }
  if (!review.setup && !review.stop && balance < stake)
    review.stop = fromVault ? 'Add funds to your vault before signing.' : 'Your wallet balance is below the required amount.'
  if (trade.route && !review.stop && !review.setup) {
    const remaining = trade.route.orders.slice(trade.route.index)
    if (remaining.some((o) => o.expiry && BigInt(o.expiry) <= block.timestamp))
      review.stop = 'A remaining offer expired. Check the order book again.'
    else {
      // previewAccept does not run the opening LTV/HF or standing access gates.
      const concentration = concentrationAtOpen!
      const cap = review.cap!
      const before = remaining.map((_, i) =>
        remaining.slice(0, i).reduce((sum, o) => sum + o.collateral, concentration.pledged),
      )
      const allowed = await Promise.all(
        remaining.map(async (o, i) => {
          const args = [assets[pair.coin], o.direct, assets[pair.pledge], o.collateral]
          const [ltv, [floor, , amountCap], access, capacity] = await Promise.all([
            read<bigint>('calculateLTV', ...args),
            read<[bigint, boolean, bigint]>(
              'initRiskBounds',
              assets[pair.coin],
              assets[pair.pledge],
              o.direct,
              o.collateral,
            ),
            read<number>('previewOfferAcceptBlock', BigInt(o.id), account),
            i === 0
              ? cap
              : read<bigint>('getNumeraireValue', assets[pair.pledge], before[i], false).then((value) =>
                  projectedCap(cap, concentration, value),
                ),
          ])
          return permittedOpening(o, { ltv, capacity, floor, amountCap, access })
        }),
      )
      if (!allowed.every(Boolean))
        review.stop = 'A selected loan fails current collateral or risk access requirements. Choose another offer.'
    }
    if (!review.stop && remaining.length > 1) {
      // Don't originate the first loan against an already stale later order.
      // No reservations are made. Each later take still gets its own preview.
      const rest = remaining.slice(1)
      const snapshot = await marketSnapshot(
        account,
        provider,
        rest.map((o) => ({ kind: 'order', id: BigInt(o.id) })),
      )
      if (
        rest.some((o) => {
          const live = snapshot.orders.get(o.id)
          return (
            !live ||
            live.filled ||
            !live.lender ||
            live.pair !== o.pair ||
            live.owner.toLowerCase() !== o.owner.toLowerCase() ||
            live.direct !== o.direct ||
            live.collateral !== o.collateral ||
            live.rate !== o.rate ||
            live.days !== o.days ||
            !live.pro ||
            !live.partial ||
            live.expiry !== o.expiry
          )
        })
      )
        review.stop = 'A later offer is unavailable or changed. Check recent orders before starting.'
    }
  }
  return { review, offer }
}
export function post(trade: Trade, time: bigint, acknowledge = false, stamp?: Stamp) {
  const { pair, lend, days } = trade
  if (trade.schedule && (trade.take || trade.refinance || trade.route || pair.collectible ||
    !trade.limit || !usable(trade.schedule, days, time, 0n)))
    throw Error('Funding window closed or too short. Review the repayment date.')
  if (trade.deadline) {
    if (lend || trade.take || trade.refinance || trade.schedule || !trade.limit || pair.collectible || trade.route)
      throw Error('Due by is available only for public token borrow requests.')
    checkWindow(trade.deadline.dueBy,trade.deadline.expiry,days,time)
  }
  return {
    offerType: lend ? 0 : 1,
    lendingAsset: assets[pair.coin],
    ...orderBounds(trade),
    collateralAsset: assets[pair.pledge],
    durationDays: trade.deadline ? 0n : BigInt(days),
    assetType: 0,
    tokenId: 0n,
    quantity: 1n,
    creatorRiskAndTermsConsent: true,
    prepayAsset: zeroAddress,
    collateralAssetType: 0,
    collateralTokenId: 0n,
    collateralQuantity: 0n,
    allowsPartialRepay: true,
    periodicInterestCadence: 0,
    expiresAt: trade.deadline ? BigInt(trade.deadline.expiry) : trade.schedule?.cutoff ?? time + 604800n,
    allowsPrepayListing: false,
    allowsParallelSale: false,
    refinanceTargetLoanId: 0n,
    useFullTermInterest: false,
    lifecycleFlex: 0,
    integrator: zeroAddress,
    linkKind: 0,
    linkMarginBps: 0,
    rateFarFromAverageAcknowledged: acknowledge,
    ...signedBound(trade, stamp),
    dueBy: BigInt(trade.deadline?.dueBy ?? 0),
  }
}
// The creator signs the whole order and what it sets aside. Every post goes
// through here, so what is signed is always what is sent.
export async function postOffer(
  account: Address,
  provider: EIP1193Provider,
  progress: Progress,
  params: CreateOfferParamsLike,
  deadline: bigint,
  stake: Parameters<typeof offerStake>[1],
  recheck: () => Promise<unknown>,
) {
  const { client } = clients(provider, account)
  const version = await vaultVersion(client, account)
  const reserved = offerStake(params, stake)
  const proof = await signCommitment(
    clients(provider, account),
    diamond,
    deadline,
    (window) => offerPostCommitment(params, reserved, window),
    () => progress('Sign the order terms in your wallet'),
  )
  await recheck()
  if (await vaultVersion(client, account) !== version) throw Error('Vault settings changed.')
  return sender(account, provider, progress)('createOffer', [params, deadline, proof])
}
export async function execute(
  r: Review,
  progress: (s: string, hash?: Hex) => void,
  revoke = false,
  acknowledge = false,
  onOpening?: (logs: TransactionReceipt['logs'])=>void,
) {
  const { trade, account, provider, stake, token } = r
  if (trade.route?.atomic) throw Error('Use the all-or-nothing review.')
  const send = sender(account, provider, progress)
  if (revoke) return send('approve', [diamond, 0n], token)
  const check = async () => {
    const result = await prepare(trade, account, provider)
    if (
      r.stop ||
      result.review.stop ||
      result.review.setup !== r.setup ||
      result.review.gate !== r.gate ||
      result.review.version !== r.version ||
      json(result.review.risk) !== json(r.risk) ||
      result.review.digest !== r.digest ||
      result.review.ltv !== r.ltv ||
      result.review.cap !== r.cap ||
      result.review.floor !== r.floor ||
      result.review.amountCap !== r.amountCap ||
      result.review.warning !== r.warning ||
      result.review.time > r.time + 600n
    )
      throw Error('Terms or eligibility changed. Review again.')
    return result
  }
  const { review, offer } = await check()
  if (r.setup) return sendSetup(r, trade.pair, sender(account, provider, progress, true))
  if (acknowledge !== r.band.outside) throw Error('Confirm the unusual annual rate before continuing.')
  if (review.allowance !== r.allowance) throw Error('Allowance changed. Review again.')
  if (review.allowance !== stake) {
    if (review.allowance !== 0n) throw Error('Reset the existing allowance before trading.')
    await send('approve', [diamond, stake], token)
    await check()
  }
  const deadline = r.time + 600n
  if (!offer)
    return postOffer(account, provider, progress, post(trade, r.time, acknowledge, r.stamp), deadline, {}, check)
  const args = await signAcceptance(r, offer, deadline, progress)
  await check()
  return sender(account,provider,progress,false,onOpening,abi,!trade.lend)('acceptOffer', args)
}

export async function vaultVersion(client: ReturnType<typeof clients>['client'], account: Address, blockNumber?: bigint, step?: string) {
  const version = await client.readContract({ address:diamond, abi:versionAbi, functionName:'settingsVersion', args:[account], blockNumber })
  if (step && serviceSteps.has(step)) return version
  return reviewedVersion(networkId, diamond, account, version)
}
export async function acceptanceTerms(r: Pick<Review,'account'|'provider'|'trade'|'stamp'> & {band:{outside:boolean}}, offer: Offer, deadline: bigint, signedKey?: Hex) {
  const { account, provider, trade } = r
  const { client, guard } = clients(provider, account)
  const acknowledge = r.band.outside
  if (offer.dueBy) {
    const take=trade.take
    if (signedKey || !trade.lend || !take?.dueBy || offer.id!==BigInt(take.id) ||
        BigInt(take.dueBy)!==offer.dueBy || BigInt(take.expiry)!==offer.expiresAt)
      throw Error('Dated terms unavailable. Review the request again.')
    checkWindow(take.dueBy,take.expiry,trade.days,(await client.getBlock({blockTag:'latest'})).timestamp)
  }
  const values: Record<string, unknown> = {
    ...offer,
    durationDays: offer.dueBy ? BigInt(trade.days) : offer.durationDays,
    acceptor: account,
    settingsVersion: await vaultVersion(client, account),
    offerCreator: offer.creator,
    offerKey: signedKey ?? keccak256(toHex(offer.id, { size: 32 })),
    amount: trade.amount,
    interestRateBps: BigInt(trade.rate),
    linkedLoanId: 0n,
    parallelSaleOrderHash: zeroHash,
    riskAndTermsConsent: true,
    acknowledgedIlliquidLendingAsset: offer.assetType?offer.lendingAsset:zeroAddress,
    acknowledgedIlliquidCollateralAsset: offer.collateralAssetType?offer.collateralAsset:zeroAddress,
    nonce: BigInt(toHex(crypto.getRandomValues(new Uint8Array(32)))),
    deadline,
    riskTermsHash: await client.readContract({ address: diamond, abi, functionName: 'getCurrentRiskTermsHash' }),
    acceptorFull: false,
    acceptorMaxCStar: 0n,
    acceptorAllowFullDowngrade: false,
    integrator: zeroAddress,
    rateFarFromAverageAcknowledged: acknowledge,
    ...signedBound(trade, r.stamp),
  }
  const message = Object.fromEntries(termsType.map(({ name }) => [name, values[name]]))
  if (termsType.some(({ name }) => message[name] === undefined)) throw Error('Loan terms version unavailable.')
  await guard()
  return message as unknown as AcceptTermsLike
}
export async function signAcceptance(r: Pick<Review,'account'|'provider'|'trade'|'stamp'> & {band:{outside:boolean}}, offer: Offer, deadline: bigint, progress: Progress, signedKey?: Hex) {
  const {account,provider}=r
  const {client,wallet,guard}=clients(provider,account)
  const message=await acceptanceTerms(r,offer,deadline,signedKey)
  const vault = await vaultAddress(client, diamond, account)
  await guard()
  progress('Sign the exact loan terms in your wallet')
  // Signed for the acceptor's own vault. The call still carries every term.
  const signature = await wallet.signTypedData(
    acceptTypedData(message as unknown as AcceptTermsLike, chain.id, vault) as unknown as Parameters<
      typeof wallet.signTypedData
    >[0],
  )
  return [offer.id, message, signature]
}

export function acceptanceData(args: unknown[]) {
  return encodeFunctionData({ abi, functionName: 'acceptOffer', args })
}

export type Progress = (s: string, hash?: Hex) => void
export function sender(
  account: Address,
  provider: EIP1193Provider,
  progress: Progress,
  setup: boolean | { walletQueue: Counts } = false,
  onReceipt?: (logs: TransactionReceipt['logs']) => void,
  contractAbi: Abi = abi,
  borrowing = false,
) {
  const { client, wallet, guard } = clients(provider, account)
  async function send(functionName: string, args: unknown[], address: Address = diamond, targetAbi?: Abi) {
    await guard()
    const target = targetAbi ?? ((address === diamond ? contractAbi : erc20Abi) as Abi)
    const step = address === diamond && versionedSteps.has(functionName)
      ? nameVersion(target, functionName, args, account, await vaultVersion(client, account, undefined, functionName))
      : { abi:target, functionName, args }
    const { request } = await client.simulateContract({ address, ...step, account })
    await guard()
    // Bind the setup request to a nonce before submission. The wallet may
    // replace it before the first transaction lookup can see the original.
    let nonce: number | undefined
    if (setup) {
      const [latest, pending] = await Promise.all([
        client.getTransactionCount({ address: account, blockTag: 'latest' }),
        client.getTransactionCount({ address: account, blockTag: 'pending' }),
      ])
      if (typeof setup === 'object') {
        if (functionName !== 'acceptTerms' || address !== diamond || targetAbi || contractAbi !== abi ||
            args[0] !== 1 || args[1] !== termsHash) throw Error('Wallet or terms changed.')
        if (latest !== setup.walletQueue[0] || pending !== setup.walletQueue[1])
          throw Error('Wait for pending wallet transactions before changing access.')
        // Only the wallet can allocate a nonce when its local queue differs.
      } else {
        if (latest !== pending) throw Error('Wait for pending wallet transactions before changing access.')
        nonce = pending
      }
      await guard()
      if (pendingAccess(account)) throw Error('An access transaction is pending.')
    }
    progress(
      'Confirm ' +
        ((
          {
            approve: 'token approval',
            createOffer: 'your order',
            acceptOffer: 'the loan',
            claimAsBorrower: 'your collateral claim',
            claimAsLender: 'your payment claim',
          } as Record<string, string>
        )[functionName] ?? 'the transaction') +
        ' in your wallet',
    )
    if (borrowing) submission(account, diamond).assertClear()
    const hash = await wallet.writeContract(nonce === undefined ? request : { ...request, nonce })
    if (setup) {
      const terms = functionName === 'acceptTerms' && address === diamond && !targetAbi &&
        contractAbi === abi && args[0] === 1 && args[1] === termsHash
      saveAccess(account, terms ? { hash, nonce, terms: true } : { hash, nonce })
    }
    submitted(submissionNetwork, diamond, account, address, hash)
    progress('Waiting for confirmation', hash)
    const result = await client.waitForTransactionReceipt({
      hash,
      timeout: 120000,
      onReplaced: setup
        ? ({ transaction, transactionReceipt }) => {
            if (transaction.from.toLowerCase() === account.toLowerCase() && pendingAccess(account)?.hash === hash) {
              saveAccess(account, { hash: transactionReceipt.transactionHash, nonce: transaction.nonce })
              progress('Wallet transaction replaced. Verifying access.', transactionReceipt.transactionHash)
            }
          }
        : undefined,
    })
    if (result.transactionHash !== hash) {
      progress('Wallet transaction replaced.', result.transactionHash)
      throw Error('Wallet transaction replaced. Check the new receipt and balances before retrying.')
    }
    if (result.status !== 'success') throw Error('The transaction reverted. Check the receipt and token allowance.')
    if (address === diamond) {
      const id =
        functionName === 'createOffer'
          ? parseEventLogs({
              abi: parseAbi(['event OfferCreated(uint256 indexed offerId,address indexed creator,uint8 offerType)']),
              logs: result.logs,
            }).find(
              (e) =>
                e.address.toLowerCase() === diamond.toLowerCase() &&
                e.args.creator.toLowerCase() === account.toLowerCase(),
            )?.args.offerId
          : args[0]
      confirmed(account, diamond, hash, result, functionName, id)
    }
    if (address === diamond) onReceipt?.(result.logs)
    return hash
  }
  return send
}

export type LiveLoan = {
  treasuryFeeBps?: number
  offerId: bigint
  liquidationLtvBpsAtInit: number
  id: bigint
  status: number
  assetType: number
  collateralAssetType: number
  principalAsset: Address
  collateralAsset: Address
  principal: bigint
  collateralAmount: bigint
  interestRateBps: bigint
  allowsPartialRepay: boolean
  borrowerTokenId: bigint
  lenderTokenId: bigint
}
export type Position = { account: Address; pair: Pair; id: number; borrower: boolean; provider: EIP1193Provider }
export async function inspect(
  p: Position,
  part = 0n,
  purpose: Purpose = 'Full repayment',
  source: Source = 'Wallet',
  snapshot?: { number: bigint; timestamp: bigint },
) {
  const { account, provider, pair } = p
  const { client, guard } = clients(provider, account)
  await guard()
  const block = snapshot ?? (await client.getBlock({ blockTag: 'latest' }))
  const id = BigInt(p.id)
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber: block.number }) as Promise<T>
  const l = await read<LiveLoan>('getLoanDetails', id)
  const adding = purpose === 'Add collateral',
    interest = purpose === 'Interest only'
  const token = assets[adding ? pair.pledge : pair.coin]
  if (
    (purpose === 'Full repayment' ? part !== 0n : part <= 0n) ||
    ((!p.borrower || (l.status !== 0 && !(l.status === 4 && adding))) && purpose !== 'Full repayment')
  )
    throw Error('Check the current loan and action.')
  if (
    l.id !== id ||
    l.assetType ||
    l.collateralAssetType ||
    l.principalAsset.toLowerCase() !== assets[pair.coin].toLowerCase() ||
    l.collateralAsset.toLowerCase() !== assets[pair.pledge].toLowerCase() ||
    (l.status > 1 && l.status !== 4)
  )
    throw Error('This position is closed or needs a different settlement flow.')
  const holder = await client.readContract({
    address: deployments[networkId].positionNFT as Address,
    abi: [
      {
        type: 'function',
        name: 'ownerOf',
        stateMutability: 'view',
        inputs: [{ type: 'uint256' }],
        outputs: [{ type: 'address' }],
      },
    ],
    functionName: 'ownerOf',
    args: [p.borrower ? l.borrowerTokenId : l.lenderTokenId],
    blockNumber: block.number,
  })
  if (holder.toLowerCase() !== account.toLowerCase()) throw Error('This wallet no longer holds the position.')
  const allowance = await client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [account, diamond],
    blockNumber: block.number,
  })
  let due = 0n,
    graceEnd = 0n,
    maturity = 0n
  if (l.status === 4 && adding) due=part
  else if (l.status === 4) {
    if (part) throw Error('Only full repayment is available during fallback.')
    due = await read<bigint>('calculateRepaymentAmount', id)
    if (!due) throw Error('No valid cure quote was returned.')
  }
  if (l.status === 0) {
    const deadlines = await read<bigint[]>('getLoanDeadlines', id)
    maturity = deadlines[2]
    graceEnd = deadlines[3]
    if(p.borrower && block.timestamp>graceEnd && !adding) throw Error('The ordinary repayment period has ended. Refresh the position.')
    if (adding || interest) due = part
    else if (part > 0n) {
      const preview = await read<{ refusal: Hex; payerTotal: bigint }>('previewPartialRepay', id, part, account)
      if (!l.allowsPartialRepay || preview.refusal !== '0x' || part >= l.principal)
        throw Error('This partial amount is not permitted. Check the remaining balance or use full repayment.')
      due = preview.payerTotal
    } else due = await read<bigint>('calculateRepaymentAmount', id)
    if (due <= 0n) throw Error('No valid payoff quote was returned.')
  }
  const cap = adding || interest ? part : due ? due + (l.principal * l.interestRateBps * 600n) / 315360000000n + 1n : 0n
  const held =
    !p.borrower && l.status === 0 ? await read<[Address, bigint, Address, boolean]>('getHeldForLender', id) : undefined
  let available: bigint | undefined, hf: bigint | undefined
  if (p.borrower && l.status !== 1) {
    const call = loanCall(purpose, source, id, part)
    if (source === 'Vault') {
      if (!adding) {
        const [code, opens] = await read<[number, bigint]>('holderStepBlocker', id, account)
        if (code === 2)
          throw Error('Vault repayments unlock ' + localTime(opens) + '. You can pay from your wallet now.')
        if (code) throw Error('Vault repayments are locked. Try your wallet instead.')
      }
      available = await ownFunds(client, account, token, block.number)
      if (available < due) throw Error('Spendable vault balance is too low. Try the wallet or a smaller amount.')
      const step = adding
        ? nameVersion(abi, call.functionName, call.args, account, await vaultVersion(client, account, block.number, call.functionName))
        : { abi, ...call }
      await client
        .simulateContract({ address: diamond, account, ...step, blockNumber: block.number })
        .catch(() => {
          throw Error(
            'Vault payment unavailable. Check the holder delay, protection settings and loan limits, or try the wallet.',
          )
        })
    } else {
      available = await client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [account],
        blockNumber: block.number,
      })
    }
    if (adding) hf = await read<bigint>('calculateHealthFactor', id).catch(() => undefined)
  }
  const afterHealth = purpose === 'Partial repayment'
    ? await openingHealth(read, l.principalAsset, l.principal - part, l.collateralAsset, l.collateralAmount, l.liquidationLtvBpsAtInit)
    : undefined
  await guard()
  return {
    p,
    l,
    token,
    id,
    part,
    allowance,
    cap,
    due,
    maturity,
    graceEnd,
    block: block.number,
    held,
    at: block.timestamp,
    purpose,
    source,
    available,
    hf,
    afterHealth,
  }
}
export type Payment = Awaited<ReturnType<typeof inspect>>
export async function pay(r: Payment, progress: Progress, onReceipt: (logs: TransactionReceipt['logs']) => void) {
  const { account, provider, borrower } = r.p
  let approving = r.source === 'Wallet'
  const send = sender(
    account,
    provider,
    (message, hash) => {
      if (!hash && message.startsWith('Confirm ') && borrower && r.l.status !== 1)
        progress(paymentStep(r.purpose, approving, r.source) + ' · Confirm in your wallet')
      else progress(message, hash)
    },
    false,
    onReceipt,
  )
  async function check() {
    const next = await inspect(r.p, r.part, r.purpose, r.source)
    if (
      next.l.collateralAmount !== r.l.collateralAmount ||
      next.l.interestRateBps !== r.l.interestRateBps ||
      next.maturity !== r.maturity ||
      next.l.status !== r.l.status ||
      next.l.principal !== r.l.principal ||
      next.due > r.cap ||
      next.at > r.at + 600n
    )
      throw Error('The position or quote changed. Check again.')
    return next
  }
  const current = await check()
  if (current.l.status === 1) return send(borrower ? 'claimAsBorrower' : 'claimAsLender', [r.id])
  if (!borrower) {
    const held = current.held
    if (!held || held[0].toLowerCase() !== r.token.toLowerCase() || !held[1] || !held[3] || json(held) !== json(r.held))
      throw Error('The held payment changed. Check it again.')
    return send('claimHeldForLender', [r.id])
  }
  const call = loanCall(r.purpose, r.source, r.id, r.part)
  if (r.source === 'Vault') return send(call.functionName, call.args)
  if (!current.available || current.available < current.due) throw Error('Insufficient wallet balance.')
  if (current.allowance !== 0n || r.allowance !== 0n) throw Error('Reset the token allowance first.')
  await send('approve', [diamond, r.cap], r.token)
  approving = false
  const approved = await check()
  if (approved.allowance !== r.cap) throw Error('Approval changed. Review again.')
  return send(call.functionName, call.args)
}
export function resetAllowance(
  account: Address,
  provider: EIP1193Provider,
  token: Address,
  progress: Progress,
  shared = false,
) {
  return sender(account, provider, progress)('approve', [shared ? permit2 : diamond, 0n], token)
}
// The paginated OfferView omits the refinance target. Read the full order
// only when reviewing a cancellation, then verify it again before sending.
export async function reviewCancellation(q: HeldOffer, account: Address, provider: EIP1193Provider) {
  const { client, guard } = clients(provider, account)
  await guard()
  const {number: blockNumber, timestamp: at} = await client.getBlock({blockTag:'latest'})
  const o = await cancellationOrder(q, account, provider, blockNumber)
  let until: bigint | undefined
  try {
    await client.simulateContract({account,address:diamond,abi,functionName:'cancelOffer',args:[BigInt(q.id)],blockNumber})
  } catch (error) {
    until = cancelWait(error, o.createdAt, at)
    if (!until) throw error
  }
  await guard()
  return {refinance: o.refinanceTargetLoanId, at, until}
}

export async function inspectCancellation(q: HeldOffer, account: Address, provider: EIP1193Provider) {
  return (await cancellationOrder(q, account, provider)).refinanceTargetLoanId
}

async function cancellationOrder(q: HeldOffer, account: Address, provider: EIP1193Provider, block?: bigint) {
  const { client, guard } = clients(provider, account)
  await guard()
  const id = BigInt(q.id)
  const blockNumber = block ?? await client.getBlockNumber()
  const o = (await client.readContract({
    address: diamond,
    abi,
    functionName: 'getOfferDetails',
    args: [id],
    blockNumber,
  })) as Offer
  const holder = (await client.readContract({
    address: deployments[networkId].positionNFT as Address,
    abi: positions as Abi,
    functionName: 'holderOf',
    args: [o.positionTokenId],
    blockNumber,
  })) as Address
  if (
    holder.toLowerCase() !== account.toLowerCase() ||
    o.positionTokenId !== q.tokenId ||
    o.lendingAsset.toLowerCase() !== assets[q.pair.coin].toLowerCase() ||
    o.collateralAsset.toLowerCase() !== assets[q.pair.pledge].toLowerCase() ||
    o.id !== id ||
    o.accepted ||
    o.amountMax - o.amountFilled !== q.open ||
    o.offerType !== (q.lender ? 0 : 1)
  )
    throw Error('Order changed. Refresh the listing first.')
  return o
}
export async function cancelOrder(
  q: HeldOffer,
  account: Address,
  provider: EIP1193Provider,
  progress: Progress,
  reviewed: bigint | undefined,
) {
  if (reviewed === undefined || (await inspectCancellation(q, account, provider)) !== reviewed)
    throw Error('Review the updated order.')
  return sender(account, provider, progress)('cancelOffer', [BigInt(q.id)])
}

export async function remainingApproval(payment: Payment, hash: Hex) {
  const {account,provider} = payment.p
  const {client,guard,latest} = clients(provider,account)
  await guard()
  const receipt = await client.getTransactionReceipt({hash})
  const block = await latest(receipt.blockNumber)
  const amount = await client.readContract({
    address:payment.token, abi:erc20Abi, functionName:'allowance', args:[account,diamond], blockNumber:block.number,
  })
  await guard()
  return amount
}

export async function allowances(account: Address, provider: EIP1193Provider) {
  const { client, guard } = clients(provider, account)
  await guard()
  const result = await Promise.all(
    names.flatMap((coin) =>
      [false, true].map(async (shared) => ({
        shared,
        coin,
        amount: await client.readContract({
          address: assets[coin],
          abi: erc20Abi,
          functionName: 'allowance',
          args: [account, shared ? permit2 : diamond],
        }),
      })),
    ),
  )
  await guard()
  return result.filter((x) => x.amount > 0n)
}

export type HeldOffer = {
  dueBy?: number
  term?: 'fixed' | 'dated' | 'unknown'
  id: number
  tokenId: bigint
  pair: Pair
  open: bigint
  lender: boolean
  expired: boolean
}
function supported(a: Address, b: Address) {
  return pairs.find((x) => x.coin === symbol(a) && x.pledge === symbol(b))
}
// Enumerate current holdings at one block. This deliberately ignores the
// public index's expiry, maker Terms and opening-history filters.
export type Holding = Position & {
  lender?: Address
  days?: number
  allowsPartialRepay?: boolean
  status: number
  offerId: number
  principal: bigint
  collateral: bigint
  rate: number
  threshold: number
  credits?: Credit[]
  pending?: boolean
  hf?: bigint
  ltv?: bigint
  due?: bigint
  fallbackEnd?: bigint
  checkpoint?: bigint
  payoff?: bigint
  gross?: bigint
  held?: bigint
  borrowingId?: bigint
  reserveGroup?: bigint
  reserveLow?: boolean
  topUpsEnabled?: boolean
  estimate?: ReturnType<typeof cushion>
  paymentState?: string | null
  collect?: boolean
}
export async function positionCredits(
  read: <T>(name: string, ...args: unknown[]) => Promise<T>,
  p: Position,
  onHeld?: (amount: bigint) => void,
) {
  const id = BigInt(p.id)
  const [row, surplus] = await Promise.all([
    read<Parameters<typeof creditsFor>[0]>('getClaimable', id, !p.borrower),
    p.borrower ? read<[Address, bigint, boolean]>('getBorrowerSurplusClaim', id) : undefined,
  ])
  if (!p.borrower && row[6]) {
    const [asset, held, , ready] = await read<[Address, bigint, Address, boolean]>('getHeldForLender', id)
    if (!ready || held !== row[6] || symbol(asset) !== p.pair.coin) return undefined
    onHeld?.(held)
  }
  return creditsFor(row, surplus, p.borrower ? undefined : p.pair.coin)
}
export const portfolioAbi = abi
export async function inventory(account: Address, provider: EIP1193Provider, minimum = 0n) {
  const { client, guard, latest } = clients(provider, account)
  await guard()
  const block = await latest(minimum)
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber: block.number }) as Promise<T>
  let hiddenOrders = 0, hiddenPositions = 0
  const nftPositions: NftHolding[] = []
  const orders: HeldOffer[] = [],
    loans: Holding[] = []
  const limit = 40n
  for (let start = 0n; ; start += limit) {
    type Page = [bigint[], bigint[], bigint]
    const [[ids, tokens, total], [loanIds, loanTokens]] = await Promise.all([
      read<Page>('getUserPositionOffersPaginated', account, start, limit),
      read<Page>('getUserPositionLoansPaginated', account, start, limit),
    ])
    const [items, views] = await Promise.all([
      ids.length ? read<(Omit<Offer, 'refinanceTargetLoanId' | 'refinanceCarryOver' | 'dueBy'> & {collateralKind:number})[]>('getOffersWithState', ids) : [],
      loanIds.length ? read<{ loan: LiveLoan & {tokenId:bigint; collateralTokenId:bigint; collateralKind:number; lender: Address; durationDays: bigint} }[]>('getLoansBatch', loanIds) : [],
    ])
    for (const [i, o] of items.entries()) {
      if (o.collateralKind !== 0) {
        hiddenOrders++
        continue
      }
      const pair = supported(o.lendingAsset, o.collateralAsset)
      if (
        pair &&
        !o.accepted &&
        !o.assetType &&
        !o.collateralAssetType &&
        o.positionTokenId === tokens[i] &&
        o.amountMax > o.amountFilled
      )
        orders.push({
          pair,
          id: Number(o.id),
          tokenId: tokens[i],
          open: o.amountMax - o.amountFilled,
          lender: o.offerType === 0,
          expired: !!o.expiresAt && o.expiresAt <= block.timestamp,
        })
    }
    for (const [i, { loan: l }] of views.entries()) {
      if (l.collateralKind !== 0) {
        hiddenPositions++
        continue
      }
      if((l.assetType||l.collateralAssetType)&&l.id===loanIds[i]&&(l.borrowerTokenId===loanTokens[i]||l.lenderTokenId===loanTokens[i])&&l.id<=BigInt(Number.MAX_SAFE_INTEGER)){
        nftPositions.push({
          id: Number(l.id), rent: !!l.assetType, borrower: l.borrowerTokenId === loanTokens[i], status: l.status,
          itemId: l.assetType ? l.tokenId : l.collateralTokenId,
          contract: l.assetType ? l.principalAsset : l.collateralAsset,
          standard: l.assetType || l.collateralAssetType, positionToken: loanTokens[i],
        })
        continue
      }
      const pair = supported(l.principalAsset, l.collateralAsset)
      if (
        pair &&
        !l.assetType &&
        !l.collateralAssetType &&
        (l.borrowerTokenId === loanTokens[i] || l.lenderTokenId === loanTokens[i])
      )
        loans.push({
          account,
          pair,
          id: Number(l.id),
          lender: l.lender,
          days: Number(l.durationDays),
          borrower: l.borrowerTokenId === loanTokens[i],
          status: l.status,
          offerId: Number(l.offerId),
          principal: l.principal,
          allowsPartialRepay: l.allowsPartialRepay,
          collateral: l.collateralAmount,
          rate: Number(l.interestRateBps),
          threshold: l.liquidationLtvBpsAtInit,
          provider,
        })
    }
    if (start + limit >= total) break
  }
  // Read open and expired borrower terms at the same block as ownership.
  const requests = orders.filter(o => !o.lender)
  for (let i = 0; i < requests.length; i += 4) {
    await Promise.all(requests.slice(i, i + 4).map(async order => {
      const detail = await read<Offer>('getOfferDetails', BigInt(order.id)).catch(() => undefined)
      order.term = expiredTerm(order, detail)
      if (order.term === 'dated' && detail) {
        if (detail.dueBy > 0n && detail.dueBy <= 253402300799n) order.dueBy = Number(detail.dueBy)
        else order.term = 'unknown'
      }
    }))
  }
  const protectedLoans = new Map<bigint, Holding[]>()
  // Bound each wallet request and keep missing price reads distinct from zero.
  for (let start = 0; start < loans.length; start += 10) {
    const slice = loans.slice(start, start + 10)
    const pending = await read<boolean[]>(
      'getClaimPendingBatch',
      slice.map((l) => BigInt(l.id)),
      slice.map((l) => l.borrower),
    ).catch(() => undefined)
    slice.forEach((l, i) => (l.pending = pending?.[i]))
    await Promise.all(
      slice
        .filter((l) => l.status === 1 && l.pending)
        .map(async (l) => {
          try {
            l.credits = await positionCredits(read, l, (value) => {
              l.held = value
            })
          } catch {
            /* Leave individual claims accessible if the estimate fails. */
          }
        }),
    )
    const active = slice.filter((l) => outstanding(l.status))
    if (!active.length) continue
    const methods = [
      'calculateHealthFactor',
      'calculateLTV',
      'getLoanDeadlines',
      'nextPeriodCheckpoint',
      'calculateRepaymentAmount',
      'getInterestLedger',
      'getHeldForLender',
      'getFallbackEnd',
      'borrowingOf',
    ]
    const result = await client
      .multicall({
        blockNumber: block.number,
        contracts: active.flatMap((l) =>
          methods.map((functionName) => ({
            address: diamond,
            abi: functionName === 'borrowingOf' ? (borrowing as Abi) : abi,
            functionName,
            args: [BigInt(l.id)],
          })),
        ),
      })
      .catch(() => [])
    const groups = new Map<bigint, Holding[]>()
    active.forEach((l, i) => {
      const value = <T>(k: number) => result[i * methods.length + k]?.result as T | undefined
      if (l.borrower && l.status === 0) {
        const group = value<bigint>(8)
        if (group === 0n) l.paymentState = null
        else if (group !== undefined) {
          groups.set(group, [...(groups.get(group) ?? []), l])
          protectedLoans.set(group, [...(protectedLoans.get(group) ?? []), l])
        }
      }
      l.hf = value<bigint>(0)
      l.ltv = value<bigint>(1)
      l.due = value<bigint[]>(2)?.[2]
      l.checkpoint = value<bigint>(3)
      if (l.status === 4) l.fallbackEnd = value<[bigint, bigint, bigint, boolean]>(7)?.[2]
      l.payoff = value<bigint>(4)
      l.gross = value<bigint[]>(5)?.[0]
      const held = value<[Address, bigint, Address, boolean]>(6)
      if (held && (!held[1] || symbol(held[0]) === l.pair.coin)) {
        l.held = held[1]
        l.collect = held[3]
      }
    })
    if (groups.size) {
      const requests = [...groups.keys()].map((group) => ({
        address: diamond,
        abi: instructionsPlan as Abi,
        functionName: 'previewPayments',
        args: [group],
      }))
      const plans = await client.multicall({ blockNumber: block.number, contracts: requests }).catch(() => [])
      ;[...groups.values()].forEach((members, i) => {
        const plan = plans[i]?.result as Plan | undefined
        if (plan) for (const loan of members) loan.paymentState = paymentState(plan, BigInt(loan.id))
      })
    }
  }
  const entries = [...protectedLoans]
  for (let start = 0; start < entries.length; start += 10) {
    const groups = entries.slice(start, start + 10)
    // Never collapse deadlines across an incomplete or stale membership snapshot.
    const memberships = await client
      .multicall({
        blockNumber: block.number,
        contracts: groups.map(([id]) => ({
          address: diamond,
          abi: borrowing as Abi,
          functionName: 'getBorrowing',
          args: [id],
        })),
      })
      .catch(() => [])
    groups.forEach(([id, members], i) => {
      const g = memberships[i]?.result as { owner: Address; countedLoans: bigint[] } | undefined
      if (
        g &&
        g.owner.toLowerCase() === account.toLowerCase() &&
        sameMembers(members, g.countedLoans) &&
        members.every((l) => l.pair.id === members[0].pair.id)
      )
        for (const l of members) l.borrowingId = id
    })
    const result = await client
      .multicall({
        blockNumber: block.number,
        contracts: groups.map(([group]) => ({
          address: diamond,
          abi: instructionsPlan as Abi,
          functionName: 'getBorrowingReserve',
          args: [group, account],
        })),
      })
      .catch(() => [])
    groups.forEach(([group, members], i) => {
      const v = result[i]?.result as
        { owner: Address; collateralAsset: Address; collateralReserve: bigint; instructions: Rules } | undefined
      const first = members[0]
      first.reserveGroup = group
      if (
        !v ||
        v.owner.toLowerCase() !== account.toLowerCase() ||
        members.some((m) => symbol(v.collateralAsset) !== m.pair.pledge)
      )
        return
      if (first.borrowingId !== group) return
      first.topUpsEnabled = v.instructions.topUpTriggerHf !== 0n
      first.estimate = cushion(
        members.map((m) => m.collateral),
        v.instructions,
        v.collateralReserve,
      )
      first.reserveLow = !!first.estimate?.gap
    })
  }
  await guard()
  return { loans, orders, nftPositions, blockNumber: block.number, hiddenOrders, hiddenPositions, time: block.timestamp }
}

type Reader = <T>(name: string, ...args: unknown[]) => Promise<T>
type Access = Pick<Review, 'setup' | 'stop' | 'risk'> & {
  need?: number
  held?: number
  version?: bigint
  missingTerms?: true
  pending?: Hex
  unlock?: bigint
}
// Serialize access writes for this vault across market and direct-order reviews.
// Re-sending a pair acknowledgement resets its waiting period. A timeout is
// therefore not a reason to release the lock.
function accessKey(account: Address) {
  return ['access', chain.id, diamond, account.toLowerCase()].join(':')
}
type PendingAccess = { hash: Hex; nonce?: number; terms?: true }
const accessMemory = new Map<string, PendingAccess>()
function pendingAccess(account: Address): PendingAccess | undefined {
  const key = accessKey(account)
  try {
    const stored = localStorage.getItem(key)
    if (stored) {
      const value = JSON.parse(stored)
      if (/^0x[a-f0-9]{64}$/i.test(value.hash)) return value
    }
  } catch {
    /* Storage disabled in this browser. */
  }
  return accessMemory.get(key)
}
function saveAccess(account: Address, value?: PendingAccess) {
  const key = accessKey(account)
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value))
    else localStorage.removeItem(key)
    accessMemory.delete(key)
  } catch {
    if (value) accessMemory.set(key, value)
    else accessMemory.delete(key)
  }
}
function clearTermsReference(account: Address, hash: Hex) {
  const saved = pendingAccess(account)
  if (saved?.terms === true && saved.hash === hash) saveAccess(account)
}

export async function checkPending(
  account: Address,
  provider: EIP1193Provider,
  blockNumber: bigint,
): Promise<Access | undefined> {
  const pending = pendingAccess(account)
  if (!pending) return
  const { client, guard } = clients(provider, account)
  const { hash } = pending
  const stop = {
    pending: hash,
    stop: 'An access transaction is still unconfirmed. Waiting for its receipt or a confirmed replacement.',
  }
  try {
    await guard()
    if (pending.terms === true) {
      const current = await client.readContract({ address: diamond, abi, functionName: 'isTermsCurrent', args: [account], blockNumber })
      await guard()
      if (current === true) {
        clearTermsReference(account, hash)
        return pendingAccess(account) ? stop : undefined
      }
      if (current !== false) return stop
    }
    let noReceipt = false
    const receipt = await client.getTransactionReceipt({ hash }).catch(error => {
      noReceipt = error instanceof TransactionReceiptNotFoundError
      return undefined
    })
    if (!receipt) {
      // Only a mined transaction using this sender nonce can displace the original.
      // Prefer the actual transaction nonce if a wallet changed it.
      let noTransaction = false
      const tx = await client.getTransaction({ hash }).catch(error => {
        noTransaction = error instanceof TransactionNotFoundError
        return undefined
      })
      if (tx) {
        if (tx.from.toLowerCase() !== account.toLowerCase()) return stop
        await guard()
        if (pending.nonce !== tx.nonce) {
          pending.nonce = tx.nonce
          if (pendingAccess(account)?.hash === hash) saveAccess(account, pending)
        }
      }
      if (pending.nonce === undefined || (await client.getTransactionCount({ address: account, blockNumber })) <= pending.nonce) {
        if (pending.terms !== true || !noReceipt || !noTransaction) return stop
        await guard()
        return { ...stop, missingTerms: true }
      }
    } else if (receipt.blockNumber > blockNumber) return stop
    await guard()
    if (pendingAccess(account)?.hash !== hash) return stop
    saveAccess(account)
  } catch {
    return stop
  }
}

export async function accessAt(
  pair: Pair,
  account: Address,
  read: Reader,
  time: bigint,
  current: boolean,
  gate: boolean,
): Promise<Access> {
  if (!current) {
    const [version, hash] = await read<[number, Hex]>('getCurrentTos')
    return supportedTerms(version, hash) ? { setup: 'Terms' } : { stop: 'This release cannot verify the latest terms.' }
  }
  if (!gate) return {}
  const pid = pairId({ pair })
  const [need, held, version] = await Promise.all([
    read<number>('pairRequiredRiskLevel', pid),
    read<number>('getEffectiveRiskTier', account),
    read<bigint>('getCurrentRiskTermsVersion'),
  ])
  const state = { need, held, version }
  if (held < need) {
    const [level, unlock, nonce, accepted] = await Promise.all([
      read<number>('getVaultRiskTier', account),
      read<bigint>('getRiskTierUnlockAt', account),
      read<bigint>('getRiskTierMutationNonce', account),
      read<bigint>('getVaultRiskTierVersion', account),
    ])
    if (level >= need && unlock > time && accepted >= version)
      return { ...state, unlock, stop: 'Your higher risk tier is pending.' }
    return { ...state, setup: 'Risk level', risk: { level: need, nonce, version } }
  }
  if (need === 1 && (await read<boolean>('midTierStrictBlocked', account, pid))) {
    if (await read<boolean>('isMidTierAckPending', account, pid))
      return {
        ...state,
        stop: 'Strict pair acknowledgement is pending.',
        unlock: await read<bigint>('getMidTierAckUnlockAt', account, pid),
      }
    return { ...state, setup: 'Strict pair acknowledgement' }
  }
  if (need === 2 && !(await read<boolean>('hasIlliquidPairConsent', account, pid))) {
    if (await read<boolean>('isPairConsentPending', account, pid))
      return {
        ...state,
        stop: 'Pair consent is pending.',
        unlock: await read<bigint>('getPairConsentUnlockAt', account, pid),
      }
    return { ...state, setup: 'Pair consent' }
  }
  await read('requireActorMayTransact', account, pid)
  return state
}

export async function marketAccess(pair: Pair, account: Address, provider: EIP1193Provider) {
  const { client, guard, latest } = clients(provider, account)
  await guard()
  const block = await latest()
  const read: Reader = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber: block.number }) as Promise<T>
  const balance = (address: Address) =>
    client.readContract({
      address,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [account],
      blockNumber: block.number,
    })
  const [current, gate, coin, pledge, [binds, minimum], split, fee] = await Promise.all([
    read<boolean>('isTermsCurrent', account),
    read<boolean>('getRiskAccessGateEnabled'),
    balance(assets[pair.coin]),
    balance(assets[pair.pledge]),
    read<[boolean, bigint]>('getMinOfferAmount', assets[pair.coin]),
    read<boolean>('getPartialFillEnabled').catch(() => undefined),
    read<bigint[]>('getLoanInitiationFee').catch(() => undefined),
  ])
  const access =
    (await checkPending(account, provider, block.number)) ??
    (await accessAt(pair, account, read, block.timestamp, current, gate))
  await guard()
  const tokenWarning = access.setup && access.setup !== 'Terms' ? await requireTokens(legs(pair), provider) : ''
  return { account, pair, provider, gate, access, coin, pledge, split, fee, tokenWarning, minimum: binds ? minimum : 0n }
}
export type AccessSnapshot = Awaited<ReturnType<typeof marketAccess>>
export async function enableAccess(snapshot: AccessSnapshot, progress: Progress) {
  const { pair, account, provider, access } = snapshot
  const current = await marketAccess(pair, account, provider)
  if (current.tokenWarning !== snapshot.tokenWarning || current.gate !== snapshot.gate || !access.setup || access.stop || json(access) !== json(current.access))
    throw Error('Access changed. Check again.')
  return sendSetup(access, pair, sender(account, provider, progress, true))
}
function sendSetup(r: Access, pair: Pair, send: ReturnType<typeof sender>) {
  if (r.setup === 'Risk level' && r.risk)
    return send('setVaultRiskTierChecked', [r.risk.level, r.risk.nonce, r.risk.version])

  if (r.setup === 'Pair consent') return send('setIlliquidPairConsent', [pairId({ pair }), true])
  if (r.setup === 'Strict pair acknowledgement') return send('setMidTierPairAck', [pairId({ pair })])
  throw Error('No pending access action.')
}

export async function walletTerms(account: Address, provider: EIP1193Provider, checkQueue = false) {
  const { client, guard } = clients(provider, account)
  await guard()
  const { number: blockNumber } = await client.getBlock({ blockTag: 'latest' })
  const read = (functionName: string, args: unknown[] = []) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber })
  const current = await read('isTermsCurrent', [account])
  await guard()
  if (current === true) {
    const saved = pendingAccess(account)
    if (saved?.terms === true) clearTermsReference(account, saved.hash)
    return { kind: 'current' } as const
  }
  if (current !== false) throw Error('Unable to verify acceptance.')
  const pending = await checkPending(account, provider, blockNumber)
  if (pending?.pending) return { kind: 'pending', hash: pending.pending, missing: pending.missingTerms, provider } as const
  const [version, hash] = (await read('getCurrentTos')) as [number, Hex]
  if (!supportedTerms(version, hash)) return { kind: 'unsupported' } as const
  const code = (await client.getCode({ address: account, blockNumber })) ?? '0x'
  const delegate = delegateOf(code)
  const runtime = networkId === 84532 && delegate?.toLowerCase() === metaMaskDelegate
    ? await client.getCode({address: metaMaskDelegate, blockNumber}).catch(() => undefined)
    : undefined
  const recognized = knownDelegate(networkId, delegate, runtime && keccak256(runtime))
  const counts: Counts | undefined = checkQueue ? await Promise.all([
    client.getTransactionCount({address: account, blockTag:'latest'}),
    client.getTransactionCount({address: account, blockTag:'pending'}),
  ]) : undefined
  const comparison = counts && counts[0] !== counts[1] ? await networkCounts(networkId, account) : undefined
  await guard()
  return { kind: 'required', account, provider, code, recognized, counts, comparison } as const
}
export type WalletTerms = Awaited<ReturnType<typeof walletTerms>>
// Removing a local reference never cancels or resubmits a transaction.
export async function forgetMissingTerms(account: Address, provider: EIP1193Provider, hash: Hex) {
  const next = await walletTerms(account, provider)
  if (next.kind === 'pending' && next.missing && next.hash === hash)
    clearTermsReference(account, hash)
}

const signingTerms = new Set<string>()
export async function signTerms(
  snapshot: Extract<WalletTerms, { kind: 'required' }>,
  progress: Progress,
  walletQueue = false,
) {
  const { account, provider, code, counts, comparison } = snapshot
  const key = accessKey(account)
  const run = async () => {
    if (signingTerms.has(key)) throw Error('An access transaction is pending.')
    signingTerms.add(key)
    try {
      if (walletQueue) {
        if (!counts || queueState(counts, comparison) !== 'walletOnly' ||
            queueState(counts, await networkCounts(networkId, account)) !== 'walletOnly')
          throw Error('Wait for pending wallet transactions before changing access.')
      }
      const next = await walletTerms(account, provider)
      if (next.kind !== 'required' || code !== next.code || snapshot.recognized !== next.recognized)
        throw Error('Wallet or terms changed.')
      const setup = walletQueue && counts ? { walletQueue: counts } : true
      return await sender(account, provider, progress, setup)('acceptTerms', [1, termsHash])
    } finally {
      signingTerms.delete(key)
    }
  }
  if (typeof navigator !== 'undefined' && navigator.locks)
    return navigator.locks.request(key, { ifAvailable: true }, lock => {
      if (!lock) throw Error('An access transaction is pending.')
      return run()
    })
  return run()
}

async function ownFunds(
  client: ReturnType<typeof clients>['client'],
  account: Address,
  token: Address,
  blockNumber: bigint,
) {
  const read = (functionName: string, args: unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber }) as Promise<bigint>
  const [ready, owned] = await Promise.all([
    read('readySpendable', [account, token]),
    read('getDepositoryHolding', [account, token, 0n]),
  ])
  return ready < owned ? ready : owned
}
export async function paymentFunds(p: Position, source: Source, token: Address) {
  const { client, guard } = clients(p.provider, p.account)
  await guard()
  const value =
    source === 'Wallet'
      ? await client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [p.account] })
      : await ownFunds(client, p.account, token, await client.getBlockNumber())
  await guard()
  return value
}

export async function marketSnapshot(
  account: Address,
  provider: EIP1193Provider,
  changes: Change[],
): Promise<Snapshot> {
  const { client, guard, latest } = clients(provider, account)
  await guard()
  const block = await latest()
  const read = <T>(functionName: string, arg: bigint | Address) =>
    client.readContract({ address: diamond, abi, functionName, args: [arg], blockNumber: block.number }) as Promise<T>
  const snapshot: Snapshot = { opened: [], block: block.number, orders: new Map(), statuses: new Map() }
  await Promise.all(
    changes.map(async ({ kind, id, opening }) => {
      if (kind === 'loan') {
        const loan = await read<LiveLoan>('getLoanDetails', id)
        const status = ['active', 'repaid', 'defaulted', 'settled', 'fallback pending', 'internally matched'][
          loan.status
        ]
        if (loan.id !== id || !status) return
        snapshot.statuses.set(Number(id), status)
        if (opening && opening.block <= block.number) {
          // An end-of-block read must agree with the origination receipt.
          // Never substitute today's remaining balance for original volume.
          const first = await client.readContract({
            address: diamond, abi, functionName: 'getLoanDetails', args: [id], blockNumber: opening.block,
          }).catch(() => undefined) as (LiveLoan & {startTime: bigint; durationDays: bigint; lender: Address; borrower: Address}) | undefined
          if (!first || first.id !== id || first.assetType || first.collateralAssetType ||
              first.principal !== opening.principal || !first.durationDays || !first.startTime) return
          const pair = pairs.find(p => assets[p.coin].toLowerCase() === first.principalAsset.toLowerCase() &&
            assets[p.pledge].toLowerCase() === first.collateralAsset.toLowerCase())
          if (pair) snapshot.opened?.push({
            loanId: Number(id), pair: pair.id, lender: first.lender, borrower: first.borrower,
            lenderCurrentOwner: '', borrowerCurrentOwner: '', status, startTime: Number(first.startTime),
            initPrincipal: String(first.principal), initRateBps: Number(first.interestRateBps),
            initDurationDays: Number(first.durationDays),
          })
        }
        return
      }
      const o = await read<Offer>('getOfferDetails', id)
      if (o.id !== id || o.accepted || o.amountFilled >= o.amountMax) return
      const [current, linked, takeover] = await Promise.all([
        read<boolean>('isTermsCurrent', o.creator),
        read<bigint>('getOfferLinkedLoanId', id),
        read<bigint>('getTakeoverOfferLoan', id),
      ])
      snapshot.orders.set(Number(id), checkedQuote(id, o, current, linked || takeover, block.timestamp))
    }),
  )
  await guard()
  return snapshot
}

// Bounded manual catch-up during index lag. The active set can be reordered
// by removals, so this is a sample, never an exhaustive book.
export async function recentOffers(account: Address, provider: EIP1193Provider, pair: Pair, listed: Quote[]) {
  const { client, guard, latest } = clients(provider, account)
  await guard()
  const blockNumber = (await latest()).number
  const page = (offset: bigint) =>
    client.readContract({
      address: diamond,
      abi,
      functionName: 'getActiveOffersByAssetPair',
      args: [assets[pair.coin], assets[pair.pledge], offset, 8n],
      blockNumber,
    }) as Promise<[bigint[], bigint]>
  const [first, count] = await page(0n)
  const ids = count <= 8n ? first : (await page(count - 8n))[0]
  // Filled orders disappear from the active set before the index catches up.
  // Recheck the highest listed IDs too, including when the chain is empty.
  const displayed = listed
    .filter((o) => o.pair === pair.id)
    .map((o) => o.id)
    .sort((a, b) => b - a)
    .slice(0, 4)
    .map((id) => BigInt(id))
  const changes: Change[] = [...new Set([...ids, ...displayed])]
    .filter((id) => id > 0n && id <= BigInt(Number.MAX_SAFE_INTEGER))
    .map((id) => ({ kind: 'order', id }))
  return { changes, snapshot: await marketSnapshot(account, provider, changes) }
}
