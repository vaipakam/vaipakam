import {
  createPublicClient,
  createWalletClient,
  custom,
  erc20Abi,
  keccak256,
  toHex,
  zeroAddress,
  zeroHash,
  type Abi,
  type Address,
  type EIP1193Provider,
  type Hex,
} from 'viem'
import { baseSepolia as chain } from 'viem/chains'
import deployments from '@vaipakam/contracts/deployments.json'
import repay from '@vaipakam/contracts/abis/RepayFacet.json'
import periodic from '@vaipakam/contracts/abis/RepayPeriodicFacet.json'
import loan from '@vaipakam/contracts/abis/LoanFacet.json'
import claim from '@vaipakam/contracts/abis/ClaimFacet.json'
import clock from '@vaipakam/contracts/abis/LoanClockFacet.json'
import create from '@vaipakam/contracts/abis/OfferCreateFacet.json'
import accept from '@vaipakam/contracts/abis/OfferAcceptFacet.json'
import cancel from '@vaipakam/contracts/abis/OfferCancelFacet.json'
import legal from '@vaipakam/contracts/abis/LegalFacet.json'
import risk from '@vaipakam/contracts/abis/RiskAccessFacet.json'
import config from '@vaipakam/contracts/abis/ConfigFacet.json'
import levels from '@vaipakam/contracts/abis/FeeLevelsFacet.json'
import exposure from '@vaipakam/contracts/abis/CollateralConcentrationFacet.json'
import oracle from '@vaipakam/contracts/abis/OracleFacet.json'
import { assets, type Pair, type Quote } from './model.ts'

declare global {
  interface Window {
    ethereum?: EIP1193Provider
  }
}
export const diamond = deployments['84532'].diamond as Address
export const explorer = 'https://sepolia.basescan.org'
export type Trade = {
  pair: Pair
  lend: boolean
  amount: bigint
  collateral: bigint
  rate: number
  days: number
  take?: Quote
}
export type Review = {
  trade: Trade
  account: Address
  fee: bigint[]
  share: bigint
  balance: bigint
  allowance: bigint
  token: Address
  stake: bigint
  time: bigint
  setup?: 'Terms' | 'Pair consent' | 'Risk level'
  risk?: { level: number; nonce: bigint; version: bigint }
  warning?: string
  ltv?: bigint
  cap?: bigint
  stop?: string
  room?: bigint
  digest: string
  provider: EIP1193Provider
}
const abi = [
  ...repay,
  ...periodic,
  ...loan,
  ...claim,
  ...clock,
  ...create,
  ...accept,
  ...cancel,
  ...legal,
  ...risk,
  ...config,
  ...levels,
  ...exposure,
  ...oracle,
] as Abi
const termsHash = '0xc532127269b264af1f4c6549739a7c5687e7f8a8a56f2c8aff30a8f3242e405a'
const termsType = accept
  .find((x) => x.name === 'acceptOffer')!
  .inputs[1].components!.map(({ name, type }) => ({ name, type }))
const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x))
function clients(provider: EIP1193Provider, account: Address) {
  const transport = custom(provider, { retryCount: 0 })
  const client = createPublicClient({ chain, transport })
  const wallet = createWalletClient({ chain, transport, account })
  async function guard() {
    const [id, [current]] = await Promise.all([client.getChainId(), provider.request({ method: 'eth_accounts' })])
    if (id !== chain.id || current?.toLowerCase() !== account.toLowerCase() || window.ethereum !== provider)
      throw Error('Wallet or network changed. Reconnect on Base Sepolia.')
  }
  return { client, wallet, guard }
}
function pairId({ pair }: Trade) {
  return [assets[pair.coin], 0, 0n, assets[pair.pledge], 0, 0n, zeroAddress]
}
type Offer = {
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
}
export async function prepare(trade: Trade, account: Address, provider: EIP1193Provider) {
  const { client, guard } = clients(provider, account)
  await guard()
  const block = await client.getBlock({ blockTag: 'latest' })
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber: block.number }) as Promise<T>
  const { pair, lend, amount, collateral, take, rate, days } = trade
  const token = assets[lend ? pair.coin : pair.pledge],
    stake = lend ? amount : collateral
  const pid = pairId(trade)
  const [fee, share, balance, allowance, current, gate, exp, liquidA, liquidB, offer] = await Promise.all([
    read<bigint[]>('getLoanInitiationFee'),
    read<bigint>('getTreasuryFeeBps'),
    client.readContract({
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
    read<number>('checkLiquidityOnActiveNetwork', assets[pair.coin]),
    read<number>('checkLiquidityOnActiveNetwork', assets[pair.pledge]),
    take ? read<Offer>('getOfferDetails', BigInt(take.id)) : undefined,
  ])
  if (offer && take) {
    const o = offer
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
      o.refinanceTargetLoanId ||
      o.linkKind ||
      o.lendingAsset.toLowerCase() !== assets[pair.coin].toLowerCase() ||
      o.collateralAsset.toLowerCase() !== assets[pair.pledge].toLowerCase() ||
      (lend ? o.amount : o.amountMax) !== amount ||
      o.collateralAmount !== collateral ||
      (lend ? o.interestRateBpsMax : o.interestRateBps) !== BigInt(rate) ||
      o.durationDays !== BigInt(days) ||
      o.allowsPartialRepay !== take.partial ||
      o.useFullTermInterest === take.pro ||
      (o.expiresAt !== 0n && o.expiresAt <= block.timestamp) ||
      (await read<bigint>('getOfferLinkedLoanId', o.id)) !== 0n
    )
      throw Error('This order changed or uses special terms. Refresh and choose another order.')
  }
  const digest = json([offer, fee, share, liquidA, liquidB])
  const review: Review = {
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
    room: exp.priced ? exp.roomAmount : undefined,
  }
  if (exp.short) review.stop = 'New loans adding this collateral are stopped until the pledged amount is corrected.'
  else if (Number(liquidA) || Number(liquidB) || !exp.priced)
    review.stop = 'This version supports priced token pairs only. Pricing is unavailable.'
  else if (collateral > exp.roomAmount) review.stop = 'The collateral exceeds the remaining shared capacity.'
  else if (!current) {
    const [version, hash] = await read<[number, Hex]>('getCurrentTos')
    if (version !== 1 || hash !== termsHash) review.stop = 'New terms are available. This release cannot verify them.'
    else review.setup = 'Terms'
  } else if (gate) {
    const [need, held] = await Promise.all([
      read<number>('pairRequiredRiskLevel', pid),
      read<number>('getEffectiveRiskTier', account),
    ])
    if (held < need) {
      const [level, unlock, nonce, version, accepted] = await Promise.all([
        read<number>('getVaultRiskTier', account),
        read<bigint>('getRiskTierUnlockAt', account),
        read<bigint>('getRiskTierMutationNonce', account),
        read<bigint>('getCurrentRiskTermsVersion'),
        read<bigint>('getVaultRiskTierVersion', account),
      ])
      if (level >= need && unlock > block.timestamp && accepted === version)
        review.stop = 'Your risk level is waiting for the protocol delay. Try again later.'
      else {
        review.setup = 'Risk level'
        review.risk = { level: need, nonce, version }
      }
    } else if (need === 2 && !(await read<boolean>('hasIlliquidPairConsent', account, pid))) {
      if (await read<boolean>('isPairConsentPending', account, pid))
        review.stop = 'Pair consent is waiting for the protocol delay. Try again later.'
      else review.setup = 'Pair consent'
    }
  }
  if (!review.stop) {
    const [ltv, [cap], concentration] = await Promise.all([
      read<bigint>('calculateLTV', assets[pair.coin], amount, assets[pair.pledge], collateral),
      read<[bigint, number, number, boolean]>('newLoanInitLtvCapBps', assets[pair.pledge]),
      read<{ level: number; ratioX100: bigint }>('getConcentration', assets[pair.pledge]),
    ])
    review.ltv = ltv
    review.cap = cap
    if (concentration.level)
      review.warning =
        'Elevated collateral concentration. Pledged value is ' +
        Number(concentration.ratioX100) / 100 +
        '× the depth reference. Opening limits may tighten.'
    if (ltv > cap) review.stop = 'The loan exceeds the opening limit. Increase collateral or reduce the amount.'
  }
  if (!review.setup && !review.stop && balance < stake)
    review.stop = 'Your wallet balance is below the required amount.'
  return { review, offer }
}
export function post(trade: Trade, time: bigint) {
  const { pair, lend, amount, collateral, days, rate } = trade
  return {
    offerType: lend ? 0 : 1,
    lendingAsset: assets[pair.coin],
    amount,
    interestRateBps: BigInt(rate),
    collateralAsset: assets[pair.pledge],
    collateralAmount: collateral,
    durationDays: BigInt(days),
    assetType: 0,
    tokenId: 0n,
    quantity: 1n,
    creatorRiskAndTermsConsent: true,
    prepayAsset: zeroAddress,
    collateralAssetType: 0,
    collateralTokenId: 0n,
    collateralQuantity: 0n,
    allowsPartialRepay: true,
    amountMax: amount,
    interestRateBpsMax: BigInt(rate),
    collateralAmountMax: collateral,
    periodicInterestCadence: 0,
    expiresAt: time + 604800n,
    fillMode: 1,
    allowsPrepayListing: false,
    allowsParallelSale: false,
    refinanceTargetLoanId: 0n,
    useFullTermInterest: false,
    lifecycleFlex: 0,
    integrator: zeroAddress,
    linkKind: 0,
    linkMarginBps: 0,
    rateFarFromAverageAcknowledged: false,
  }
}
export async function execute(r: Review, progress: (s: string, hash?: Hex) => void, revoke = false) {
  const { trade, account, provider, stake, token } = r
  const { client, wallet, guard } = clients(provider, account)
  const send = sender(account, provider, progress)
  if (revoke) return send('approve', [diamond, 0n], token)
  const check = async () => {
    const result = await prepare(trade, account, provider)
    if (
      r.stop ||
      result.review.stop ||
      result.review.setup !== r.setup ||
      json(result.review.risk) !== json(r.risk) ||
      result.review.digest !== r.digest ||
      result.review.time > r.time + 600n
    )
      throw Error('Terms or eligibility changed. Review again.')
    return result
  }
  const { review, offer } = await check()
  if (r.setup === 'Risk level' && r.risk)
    return send('setVaultRiskTierChecked', [r.risk.level, r.risk.nonce, r.risk.version])
  if (r.setup === 'Terms') return send('acceptTerms', [1, termsHash])
  if (r.setup === 'Pair consent') return send('setIlliquidPairConsent', [pairId(trade), true])
  if (review.allowance !== r.allowance) throw Error('Allowance changed. Review again.')
  if (review.allowance !== stake) {
    if (review.allowance !== 0n) throw Error('Reset the existing allowance before trading.')
    await send('approve', [diamond, stake], token)
    await check()
  }
  const deadline = r.time + 600n
  if (!offer) return send('createOffer', [post(trade, r.time), deadline])
  const values: Record<string, unknown> = {
    ...offer,
    acceptor: account,
    offerCreator: offer.creator,
    offerKey: keccak256(toHex(offer.id, { size: 32 })),
    amount: trade.amount,
    interestRateBps: BigInt(trade.rate),
    linkedLoanId: 0n,
    parallelSaleOrderHash: zeroHash,
    riskAndTermsConsent: true,
    acknowledgedIlliquidLendingAsset: zeroAddress,
    acknowledgedIlliquidCollateralAsset: zeroAddress,
    nonce: BigInt(toHex(crypto.getRandomValues(new Uint8Array(32)))),
    deadline,
    riskTermsHash: await client.readContract({ address: diamond, abi, functionName: 'getCurrentRiskTermsHash' }),
    acceptorFull: false,
    acceptorMaxCStar: 0n,
    acceptorAllowFullDowngrade: false,
    integrator: zeroAddress,
    rateFarFromAverageAcknowledged: false,
  }
  await guard()
  progress('Sign the exact loan terms in your wallet')
  const message = Object.fromEntries(termsType.map(({ name }) => [name, values[name]]))
  const signature = await wallet.signTypedData({
    domain: { name: 'Vaipakam AcceptOffer', version: '1', chainId: chain.id, verifyingContract: diamond },
    primaryType: 'AcceptTerms',
    types: { AcceptTerms: termsType },
    message,
  })
  await check()
  return send('acceptOffer', [offer.id, message, signature])
}

export type Progress = (s: string, hash?: Hex) => void
function sender(account: Address, provider: EIP1193Provider, progress: Progress) {
  const { client, wallet, guard } = clients(provider, account)
  async function send(functionName: string, args: unknown[], address: Address = diamond) {
    await guard()
    const { request } = await client.simulateContract({
      address,
      abi: (address === diamond ? abi : erc20Abi) as Abi,
      functionName,
      args,
      account,
    })
    await guard()
    progress('Confirm ' + functionName + ' in your wallet')
    const hash = await wallet.writeContract(request)
    progress('Waiting for confirmation', hash)
    const result = await client.waitForTransactionReceipt({ hash, timeout: 120000 })
    if (result.status !== 'success') throw Error('The transaction reverted. Check the receipt and token allowance.')
    return hash
  }
  return send
}

type LiveLoan = {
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
export async function inspect(p: Position, part = 0n) {
  const { account, provider, pair } = p
  const { client, guard } = clients(provider, account)
  await guard()
  const block = await client.getBlock({ blockTag: 'latest' })
  const id = BigInt(p.id)
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber: block.number }) as Promise<T>
  const l = await read<LiveLoan>('getLoanDetails', id)
  const token = assets[pair.coin]
  if (
    l.id !== id ||
    l.assetType ||
    l.collateralAssetType ||
    l.principalAsset.toLowerCase() !== token.toLowerCase() ||
    l.collateralAsset.toLowerCase() !== assets[pair.pledge].toLowerCase() ||
    l.status > 1
  )
    throw Error('This position is closed or needs a different settlement flow.')
  const holder = await client.readContract({
    address: deployments['84532'].positionNFT as Address,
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
    maturity = 0n
  if (l.status === 0) {
    const deadlines = await read<bigint[]>('getLoanDeadlines', id)
    maturity = deadlines[2]
    if (part > 0n) {
      const preview = await read<{ refusal: Hex; payerTotal: bigint }>('previewPartialRepay', id, part)
      if (!l.allowsPartialRepay || preview.refusal !== '0x' || part >= l.principal)
        throw Error('This partial amount is not permitted. Check the remaining balance or use full repayment.')
      due = preview.payerTotal
    } else due = await read<bigint>('calculateRepaymentAmount', id)
    if (due <= 0n) throw Error('No valid payoff quote was returned.')
  }
  const cap = due ? due + (l.principal * l.interestRateBps * 600n) / 315360000000n + 1n : 0n
  return { p, l, token, id, part, allowance, cap, due, maturity, at: block.timestamp }
}
export type Payment = Awaited<ReturnType<typeof inspect>>
export async function pay(r: Payment, progress: Progress) {
  const { account, provider, borrower } = r.p
  const send = sender(account, provider, progress)
  async function check() {
    const next = await inspect(r.p, r.part)
    if (next.l.status !== r.l.status || next.l.principal !== r.l.principal || next.due > r.cap || next.at > r.at + 600n)
      throw Error('The position or quote changed. Check again.')
    return next
  }
  const current = await check()
  if (current.l.status === 1) return send(borrower ? 'claimAsBorrower' : 'claimAsLender', [r.id])
  if (!borrower || current.allowance !== r.allowance || r.allowance !== 0n)
    throw Error('Check ownership and reset the token allowance first.')
  await send('approve', [diamond, r.cap], r.token)
  await check()
  return r.part ? send('repayPartial', [r.id, r.part]) : send('repayLoan', [r.id])
}
export function resetAllowance(account: Address, provider: EIP1193Provider, token: Address, progress: Progress) {
  return sender(account, provider, progress)('approve', [diamond, 0n], token)
}
export async function cancelOrder(q: Quote, account: Address, provider: EIP1193Provider, progress: Progress) {
  const { client, guard } = clients(provider, account)
  await guard()
  const id = BigInt(q.id)
  const o = (await client.readContract({ address: diamond, abi, functionName: 'getOfferDetails', args: [id] })) as Offer
  if (
    o.creator.toLowerCase() !== account.toLowerCase() ||
    o.id !== id ||
    o.accepted ||
    o.amountMax - o.amountFilled !== q.open ||
    o.offerType !== (q.lender ? 0 : 1)
  )
    throw Error('Order changed. Refresh the listing first.')
  return sender(account, provider, progress)('cancelOffer', [id])
}
