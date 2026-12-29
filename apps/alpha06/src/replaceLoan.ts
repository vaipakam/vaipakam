import valuation from '@vaipakam/contracts/abis/NumeraireValueFacet.json'
import {openingHealth,healthTextAtOpen} from "./ltv.ts"
import { requireTokens, legs } from './tokenChecks.ts'
import {networkId} from './chains.ts'
import rateLink from '@vaipakam/contracts/abis/RateLinkFacet.json'
import { erc20Abi, isAddressEqual, toHex, zeroAddress, type Abi, type Address, type EIP1193Provider } from 'viem'
import deployments from '@vaipakam/contracts/deployments.json'
import settings from '@vaipakam/contracts/abis/AutoLifecycleSettingsFacet.json'
import refinance from '@vaipakam/contracts/abis/RefinanceFacet.json'
import payoff from '@vaipakam/contracts/abis/RefinancePayoffFacet.json'
import swap from '@vaipakam/contracts/abis/SwapToRepayFacet.json'
import vault from '@vaipakam/contracts/abis/VaultAssetRepayFacet.json'
import outflow from '@vaipakam/contracts/abis/VaultOutflowFacet.json'
import admin from '@vaipakam/contracts/abis/AdminFacet.json'
import offerBook from '@vaipakam/contracts/abis/OfferCancelFacet.json'
import create from '@vaipakam/contracts/abis/OfferCreateFacet.json'
import clock from '@vaipakam/contracts/abis/LoanClockFacet.json'
import exposure from '@vaipakam/contracts/abis/CollateralConcentrationFacet.json'
import type { Language } from './language.ts'
import { translate } from './language.ts'
import { liquidationText, repaymentText, tokenNoticeText } from './repaymentCopy.ts'
import { readStamp } from './openingStamp.ts'
import { assets, pairs, type SymbolName, exact } from './model.ts'
import {
  clients,
  diamond,
  post,
  postOffer,
  sender,
  type Review,
  type Offer,
  type Trade,
  type Position,
  type Progress,
} from './protocol.ts'
import { snapshot } from './automationData.ts'
import { currentRequest, permit2, permitTypes, type Payoff } from './conversion.ts'
const abi = [
  ...valuation,
  ...rateLink,
  ...settings,
  ...refinance,
  ...payoff,
  ...swap,
  ...vault,
  ...outflow,
  ...admin,
  ...offerBook,
  ...create,
  ...clock,
  ...exposure,
] as Abi
type Options = { enabled: boolean; maxRateBps: number; maxNewExpiry: bigint }
type Call = { name: string; args: unknown[] }
export type Task = {
  warning?: string
  label: string
  accessReview?: ReturnType<typeof import('./marketSettings.ts').describe>['accessReview']
  run: (report: Progress) => Promise<unknown>
}
export async function findRequest(id: bigint, account: Address, provider: EIP1193Provider): Promise<Trade> {
  const { client, guard } = clients(provider, account)
  await guard()
  const o = (await client.readContract({ abi, address: diamond, functionName: 'getOfferDetails', args: [id] })) as Offer
  const pair = pairs.find(
    (p) => isAddressEqual(assets[p.coin], o.lendingAsset) && isAddressEqual(assets[p.pledge], o.collateralAsset),
  )
  if (
    !pair ||
    !o.refinanceTargetLoanId ||
    o.id !== id ||
    o.accepted ||
    o.offerType !== 1 ||
    id > BigInt(Number.MAX_SAFE_INTEGER)
  )
    throw Error()
  const rate = Number(o.interestRateBps),
    days = Number(o.durationDays)
  return {
    pair,
    amount: o.amount,
    collateral: o.collateralAmount,
    lend: true,
    rate,
    days,
    refinance: o.refinanceTargetLoanId,
    take: {
      id: Number(id),
      pair: pair.id,
      lender: false,
      owner: o.creator,
      filled: false,
      open: o.amount,
      direct: o.amount,
      collateral: o.collateralAmount,
      rate,
      days,
      expiry: Number(o.expiresAt),
      pro: !o.useFullTermInterest,
      partial: o.allowsPartialRepay,
    },
  }
}
export async function details(p: Position) {
  if (!p.borrower) throw Error()
  const s = await snapshot(p),
    { client, guard } = clients(p.provider, p.account)
  const id = s.id,
    now = s.time,
    token = s.tokens[0]
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber: s.blockNumber }) as Promise<T>
  const [caps, [pointer, live], auto, deadlines, adapters, hold, approval] = await Promise.all([
    read<Options>('getAutoRefinanceCaps', id),
    read<[bigint, boolean]>('getRefinanceRequest', id),
    read<boolean>('getAutoRefinanceEnabled'),
    read<bigint[]>('getLoanDeadlines', id),
    read<Address[]>('getSwapAdapters'),
    read<[number, bigint]>('holderStepBlocker', id, p.account),
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [p.account, permit2],
      blockNumber: s.blockNumber,
    }),
  ])
  const mock = deployments[networkId].testnetMocks.mockSwapAdapter as Address
  const index = adapters.findIndex((a) => isAddressEqual(a, mock))
  const routes =
    index < 0 || (await read<boolean>('isSwapAdapterDisabled', mock)) ? [] : [{ adapterIdx: index, data: '0x' }]
  const old = s.loan!.l,
    stored = pointer ? await read<Offer>('getOfferDetails', pointer) : undefined
  // Match blockingRecord even if a position transferred away and back.
  // An expired, unmoved request still blocks a new one until canceled.
  const nonblocking =
    !live &&
    !!stored?.id &&
    (stored.accepted ||
      !isAddressEqual(stored.creator, p.account) ||
      (await read<boolean>('isOfferRouteDead', pointer)))
  const { offerId, offer } = currentRequest(pointer, live, stored, nonblocking)
  const expiry = offer?.expiresAt ?? (now + 172800n < deadlines[3] ? now + 172800n : deadlines[3])
  const [payment, sale] = await Promise.all([
    read<Payoff>('getRefinancePayoff', id, offerId, expiry),
    read<[bigint, bigint, bigint]>('previewSwapToRepayFull', id, old.collateralAmount).catch(() => undefined),
  ])
  if (
    !isAddressEqual(payment[0], token) ||
    !payment[1] ||
    (offer && (offer.refinanceTargetLoanId !== id || !isAddressEqual(offer.creator, p.account)))
  )
    throw Error()
  const key = JSON.stringify(
    [old, caps, offerId, live, offer, auto, deadlines, routes, hold, s.group, s.paused, payment.slice(5)],
    (_, v) => (typeof v === 'bigint' ? String(v) : v),
  )
  return {
    p,
    s,
    old,
    now,
    caps,
    offerId,
    live,
    auto,
    grace: deadlines[3],
    routes,
    hold,
    approval,
    offer,
    payment,
    sale,
    key,
    read,
    guard,
  }
}
export type Details = Awaited<ReturnType<typeof details>>
export function action(d: Details, label: string, call: Call, token?: Address): Task {
  return {
    label,
    run: async (report) => {
      const { p } = d,
        next = await details(p)
      if (next.key !== d.key || next.approval !== d.approval || next.now > d.now + 300n) throw Error()
      return sender(p.account, p.provider, report, false, undefined, abi)(call.name, call.args, token)
    },
  }
}
async function warning(d: Details, rate: number, days: number) {
  const [mask, band] = await d.read<[number, Review['band']]>('rateWarnings', d.s.tokens[0], BigInt(days), BigInt(rate))
  if (Boolean(mask) !== band.outside) throw Error()
  if (!band.outside) return
  const average = Number(band.termAverage1e18) / 1e16 + '%'
  return {
    fingerprint: [band.distanceBps,band.above,band.termAverage1e18].join(':'),
    display(language:Language) {
      const distance = (band.above ? '+' : '−') + band.distanceBps
      return repaymentText(language)('I understand this APR is outside the usual range. Difference from the term average ({average}) in basis points',{average}) + ' · ' +
        (language === 'ar' ? '\u2066'+distance+'\u2069' : distance)
    },
  }
}
export const transferred = (d: Details) => !isAddressEqual(d.old.borrower, d.p.account)
export async function createRequest(
  d: Details,
  rate: number,
  days: number,
  expiresAt: bigint,
  label: string,
  language: Language = 'en',
): Promise<Task> {
  const tokenWarning = await requireTokens(legs(d.p.pair), d.p.provider)
  // The existing collateral stays in place only for the wallet that opened the
  // loan. Its vault holds it. Any other holder would have to pledge again.
  if (transferred(d)) throw Error('Transferred position')
  const consent = await warning(d, rate, days)
  const limits = await readStamp(d.read, d.s.tokens[1], d.s.tokens[0])
  const t = { pair: d.p.pair, lend: false, amount: d.old.principal, collateral: d.old.collateralAmount, days, rate }
  const hf = await openingHealth(d.read,d.s.tokens[0],t.amount,d.s.tokens[1],t.collateral,limits.line)
  return {
    label: label + " " + liquidationText(limits,language) + " " +
      repaymentText(language)('Estimated opening health with unchanged principal and collateral') + ' · ' +
      (hf === undefined ? translate(language,'Unavailable') : healthTextAtOpen(hf)),
    warning: [consent?.display(language), tokenNoticeText(tokenWarning,language)].filter(Boolean).join(' '),
    run: async (report) => {
      if (tokenWarning !== await requireTokens(legs(d.p.pair), d.p.provider))
        throw Error('Token risks changed. Review again.')
      const recheck = async () => {
        const next = await details(d.p)
        const live = await readStamp(next.read, d.s.tokens[1], d.s.tokens[0])
        if (
          next.key !== d.key ||
          next.now > d.now + 300n ||
          next.s.funds[1].allowance ||
          live.line !== limits.line ||
          live.discount !== limits.discount ||
          (await warning(next, rate, days))?.fingerprint !== consent?.fingerprint
        )
          throw Error()
      }
      await recheck()
      return postOffer(
        d.p.account,
        d.p.provider,
        report,
        { ...post(t, d.now, !!consent, limits), expiresAt, refinanceTargetLoanId: d.s.id },
        d.now + 300n,
        { carryOver: true },
        recheck,
      )
    },
  }
}
export function permitTask(d: Details): Task {
  const { p, s, offerId, offer, payment } = d,
    token = s.tokens[0],
    amount = payment[4],
    deadline = offer!.expiresAt
  return {
    label:
      'Authorize a single payoff of up to ' +
      exact(amount) +
      ' ' +
      p.pair.coin +
      ' for request #' +
      offerId +
      '. Permit2 approval is separate and may leave a small allowance. Revoke any remainder after settlement.',
    run: async (report) => {
      const { guard, wallet, client } = clients(p.provider, p.account),
        send = sender(p.account, p.provider, report, false, undefined, abi)
      async function check(required: bigint) {
        const next = await details(p)
        if (
          !next.live ||
          next.key !== d.key ||
          next.approval !== required ||
          next.payment[4] > amount ||
          next.now >= deadline ||
          next.s.funds[0].balance < amount ||
          !offer?.refinanceCarryOver ||
          !isAddressEqual(offer.creator, p.account) ||
          payment[5] !== zeroAddress
        )
          throw Error()
      }
      await check(d.approval)
      if (d.approval === 0n) await send('approve', [permit2, amount], token)
      await check(amount)
      const nonce = BigInt(toHex(crypto.getRandomValues(new Uint8Array(32))))
      const typed = {
        domain: { name: 'Permit2', chainId: networkId, verifyingContract: permit2 },
        types: permitTypes,
        primaryType: 'PermitWitnessTransferFrom',
        message: {
          permitted: { token, amount },
          spender: diamond,
          nonce,
          deadline,
          witness: { loanId: s.id, offerId },
        },
      } as const
      await guard()
      report('Sign the single-use payoff limit')
      const signature = await wallet.signTypedData(typed)
      if (!(await client.verifyTypedData({ ...typed, address: p.account, signature }))) throw Error()
      await check(amount)
      return send('setRefinancePayoffPermit', [offerId, amount, nonce, deadline, signature])
    },
  }
}
type Preview = {
  refusal: string
  priced: boolean
  expectedOut: bigint
  floor: bigint
  needed: bigint
  ownBalance: bigint
}
export async function vaultSale(d: Details, asset: SymbolName, amount: bigint, language:Language='en') {
  const addr = assets[asset],
    id = d.s.id,
    unit = d.p.pair.coin
  const q = await d.read<Preview>('previewRepayWithVaultAsset', id, d.p.account, addr, amount, 0n, true, 0n)
  if (q.refusal !== '0x' || !q.priced || amount > q.ownBalance || !q.needed || q.expectedOut < q.needed) throw Error()
  const minOut = q.floor > q.needed ? q.floor : q.needed
  return action(
    d,
    repaymentText(language)('Sell {amount} from the vault. Estimated proceeds {estimate}, minimum {minimum}. The full debt must be covered or the transaction reverts.', {
      amount:exact(amount)+' '+asset, estimate:exact(q.expectedOut)+' '+unit, minimum:exact(minOut)+' '+unit,
    }),
    {
      name: 'repayWithVaultAsset',
      args: [
        {
          loanId: id,
          payAsset: addr,
          sellAmount: amount,
          minOut,
          full: true,
          partialAmount: 0n,
          acceptUnpriced: false,
          validUntil: d.now + 300n,
        },
        d.routes,
      ],
    },
  )
}
