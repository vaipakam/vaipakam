import { acceptanceReason } from './routing.ts'
import { NO_PRICE_LIMIT } from '@vaipakam/lib/signedOfferWire'
import { networkId } from './chains.ts'
import deployments from '@vaipakam/contracts/deployments.json'
import { deployment, linkState, obsolete } from './privateDeployment.ts'
import { progressAt } from './publication.ts'
import { signedBy } from './privateSignature.ts'
import signed from '@vaipakam/contracts/abis/SignedOfferFacet.json'
import preview from '@vaipakam/contracts/abis/OfferPreviewFacet.json'
import {
  erc20Abi,
  hashTypedData,
  zeroAddress,
  zeroHash,
  toHex,
  type Address,
  type Hex,
  type EIP1193Provider,
  type Abi,
} from 'viem'
import { address } from './contacts.ts'
import ready from '@vaipakam/contracts/abis/ReadyBalanceFacet.json'
import { feeRate, exact, assets, pairs } from './model.ts'
import {
  clients, vaultVersion,
  diamond,
  post,
  prepare,
  sender,
  signAcceptance,
  type Offer,
  type Progress,
  type Trade,
  type Review,
} from './protocol.ts'
export const currentDeployment = deployment(diamond, deployments[networkId].deployedAt, networkId)
const abi = [...signed, ...preview] as Abi
const fields = signed
  .find((f) => f.name === 'acceptSignedOffer')!
  .inputs[0].components!.map(({ name, type }) => ({ name, type }))
const set = { others: [], index: 0 },
  auth = { validUntil: 0n, coSignature: '0x', takerProof: [] }
export type Invite = {
  maker: Address
  taker: Address
  pair: string
  amount: string
  pledge: string
  days: number
  rate: number
  expiry: string
  nonce: string
  share: number
  fee: number
  settingsVersion: string
  ack: boolean
}
type Link = { offer: Invite; signature: Hex }
const uint = (n: string) => typeof n === 'string' && /^[1-9]\d{0,77}$/.test(n) && BigInt(n) < 2n ** 256n
export function tradeFor(o: Invite, lend: boolean): Trade {
  const pair = pairs.find((p) => p.id === o.pair)
  if (
    !pair ||
    address(o.maker) !== o.maker ||
    address(o.taker) !== o.taker ||
    o.maker === o.taker ||
    !uint(o.amount) ||
    !uint(o.pledge) ||
    !uint(o.expiry) ||
    BigInt(o.expiry) > 253402300799n ||
    !uint(o.nonce) ||
    ![o.rate, o.share, o.fee, o.days].every((n) => Number.isInteger(n) && n >= 0 && n <= 10000) ||
    o.days < 1 ||
    o.days > 365 ||
    typeof o.ack !== 'boolean'
  )
    throw Error('Check the recipient, positive amounts, APR and 1–365 day term.')
  return { pair, lend, rate: o.rate, days: o.days, amount: BigInt(o.amount), collateral: BigInt(o.pledge) }
}
export function typed(o: Invite) {
  if (typeof o.settingsVersion !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(o.settingsVersion) || BigInt(o.settingsVersion) >= 2n**64n)
    throw Error('Signed offer version unavailable.')
  const values: Record<string, unknown> = {
    ...NO_PRICE_LIMIT,
    settingsVersion: BigInt(o.settingsVersion),
    // Private offers are restricted to priced, liquid ERC-20 pairs.
    lendingAssetIlliquid: false,
    collateralAssetIlliquid: false,
    ...post(tradeFor(o, true), 0n, o.ack),
    expiresAt: BigInt(o.expiry),
    deadline: BigInt(o.expiry),
    nonce: BigInt(o.nonce),
    signer: o.maker,
    allowedTaker: o.taker,
    coSigner: zeroAddress,
    creatorFull: false,
    creatorMaxCStar: 0n,
    creatorAllowFullDowngrade: false,
    maxTreasuryFeeBps: o.share,
    maxLoanInitiationFeeBps: o.fee,
    setKind: 0,
    setLow: 0n,
    setHigh: 0n,
    setRoot: zeroHash,
    setListCount: 0,
    setListHash: zeroHash,
    exclusionsHash: zeroHash,
    loans: 0n,
    startTime: 0n,
    // One named wallet, open from signing. No list of wallets and no opening date.
    takerRoot: zeroHash,
    listOpenAt: 0n,
    openToAllAt: 0n,
  }
  // A field this version does not set means the format moved on. Never sign or send it.
  if (fields.some((f) => values[f.name] === undefined))
    throw Error('Signed offer version unavailable.')
  const message = Object.fromEntries(fields.map((f) => [f.name, values[f.name]]))
  return {
    domain: currentDeployment.domain,
    types: { SignedOffer: fields },
    primaryType: 'SignedOffer',
    message,
  } as const
}
export async function decode(raw: string, p: EIP1193Provider): Promise<Link> {
  if (raw.length > 25000) throw Error('Invalid link.')
  const { offer, signature, deployment: tag } = JSON.parse(atob(raw))
  const match = linkState(tag, currentDeployment)
  if (match !== 'current') throw Error(match === 'retired' ? obsolete : 'Unsupported offer deployment.')
  if (!(await signedBy(offer.maker, hashTypedData(typed(offer)), signature, p))) throw Error('Invalid offer signature.')
  return { offer, signature }
}
function caps(r: Review) {
  const [num, den] = feeRate(r.trade.days, r.fee)
  return { share: Number(r.share), fee: Number((num + den - 1n) / den) }
}
export async function draft(t: Trade, maker: Address, taker: Address, p: EIP1193Provider, hours: number) {
  const { review: r } = await prepare(t, maker, p, true)
  const o: Invite = {
    settingsVersion: String(await vaultVersion(clients(p, maker).client, maker)),
    maker: address(maker),
    taker: address(taker),
    pair: t.pair.id,
    amount: String(t.amount),
    pledge: String(t.collateral),
    days: t.days,
    rate: t.rate,
    expiry: String(r.time + BigInt(hours) * 3600n),
    nonce: String(BigInt(toHex(crypto.getRandomValues(new Uint8Array(32))))),
    ack: r.band.outside,
    ...caps(r),
  }
  return check(o, maker, p)
}
export async function state(o: Invite, account: Address, p: EIP1193Provider) {
  const { client, guard, latest } = clients(p, account)
  await guard()
  const block = await latest()
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ abi, address: diamond, blockNumber: block.number, functionName, args }) as Promise<T>
  const data = typed(o)
  const [digest, key, floor, used] = await Promise.all([
    read<Hex>('hashSignedOffer', data.message),
    read<Hex>('signedOfferOrderHash', data.message),
    read<bigint>('signedOfferCancelFloor', o.maker),
    read<boolean>('isSignedOfferNonceUsed', o.maker, BigInt(o.nonce)),
  ])
  if (digest !== hashTypedData(data)) throw Error('This deployment uses a different offer format.')
  // Cancellation ends the hash without replacing a partial fill with its ceiling.
  const [consumed, ended] = await Promise.all([
    read<bigint>('signedOfferFilledAmount', key),
    read<boolean>('isSignedOfferEnded', key),
  ])
  const total = BigInt(o.amount)
  const status =
    used || floor > BigInt(o.nonce)
      ? 'Cancelled'
      : ended || consumed >= total
        ? 'Filled or cancelled'
        : block.timestamp >= BigInt(o.expiry)
          ? 'Expired'
          : consumed > 0n
            ? 'Partly filled'
            : 'Outstanding'
  return { key, status, block: block.number, consumed }
}
export async function details(o: Invite, account: Address, p: EIP1193Provider) {
  const result = await state(o, account, p)
  const { client, guard } = clients(p, account)
  const spendable = await client
    .readContract({
      address: diamond,
      abi: ready as Abi,
      functionName: 'readySpendable',
      args: [o.maker, typed(o).message.lendingAsset],
      blockNumber: result.block,
    })
    .then((value) => value as bigint)
    .catch(() => undefined)
  await guard()
  return { ...result, ...progressAt(BigInt(o.amount), result.consumed, !canCancel(result.status), spendable) }
}
export function canCancel(status: string) {
  return status === 'Outstanding' || status === 'Partly filled'
}
export async function check(o: Invite, account: Address, p: EIP1193Provider, signature?: Hex) {
  const lend = !signature
  if (address(account) !== (lend ? o.maker : o.taker)) throw Error('Connect the wallet named in the offer.')
  const { status, key } = await state(o, account, p)
  if (status !== 'Outstanding') throw Error(status)
  const { review: r } = await prepare(tradeFor(o, lend), account, p, lend)
  if ((r.stop && !(lend && r.stop === 'Add funds to your vault before signing.')) || r.setup)
    throw Error(r.stop || 'Complete ' + r.setup + ' in this market first.')
  if (r.time >= BigInt(o.expiry) || caps(r).share > o.share || caps(r).fee > o.fee || (!o.ack && r.band.outside))
    throw Error('Expiry, rates or fees changed. Request new terms.')
  const { client } = clients(p, account)
  if (lend && await vaultVersion(client, account) !== BigInt(o.settingsVersion))
    throw Error('Vault settings changed. Review the private offer again.')
  const available = (await client.readContract({
    address: diamond,
    abi: ready as Abi,
    functionName: 'readySpendable',
    args: [o.maker, assets[r.trade.pair.coin]],
  })) as bigint
  // Depositing can fix a free-balance gap, never assume it removes a Ready limit.
  if (available < r.trade.amount && (!lend || available < r.balance)) {
    throw Error(
      'Lender Ready balance is short by ' +
        exact(r.trade.amount - available) +
        ' ' +
        r.trade.pair.coin +
        '. Check vault funding and protection limits.',
    )
  }
  if (signature) {
    const result = (await client.readContract({
      abi,
      address: diamond,
      functionName: 'previewSignedOfferAccept',
      args: [typed(o).message, signature, set, account, auth],
    })) as { orderHash: Hex; makerFreeHolding: bigint; stakeRequired: bigint; accept: { errorCode: number } }
    if (result.makerFreeHolding < result.stakeRequired) throw Error('The lender needs more free funds in their vault.')
    if (result.orderHash !== key || result.accept.errorCode !== 0)
      throw Error(acceptanceReason(result.accept.errorCode) ?? 'The protocol refused this offer. Check access, collateral and both wallets before retrying.')
  }
  return { o, r, key, signature }
}
export type Checked = Awaited<ReturnType<typeof check>>
async function recheck({ o, r, key, signature }: Checked) {
  const v = await check(o, r.account, r.provider, signature)
  if (
    v.r.stop ||
    r.stop ||
    v.key !== key ||
    r.digest !== v.r.digest ||
    r.time + 600n < v.r.time ||
    v.r.ltv !== r.ltv ||
    v.r.cap !== r.cap ||
    v.r.warning !== r.warning
  )
    throw Error('Conditions changed. Review again.')
  return v.r
}
export async function signPrivate(v: Checked) {
  const { o, r } = v
  if (v.signature || address(r.account) !== o.maker) throw Error('Only the lender can sign.')
  await recheck(v)
  const { wallet, guard } = clients(r.provider, r.account)
  await guard()
  const signature = await wallet.signTypedData(typed(o))
  const raw = btoa(JSON.stringify({ offer: o, signature, deployment: currentDeployment }))
  // Hand the signed payload to durable storage before any more wallet reads.
  return raw
}
export async function fill(v: Checked, progress: Progress) {
  const { o, r, signature, key } = v
  if (!signature) throw Error('Missing signature.')
  const send = sender(r.account, r.provider, progress)
  const now = await recheck(v)
  if (now.allowance !== r.allowance) throw Error('Approval changed. Review again.')
  if (!now.allowance) await send('approve', [diamond, r.stake], r.token)
  else if (now.allowance !== r.stake) throw Error('Reset the collateral allowance in Portfolio first.')
  if ((await recheck(v)).allowance !== r.stake) throw Error('Check collateral approval.')
  const message = typed(o).message
  const deadline = BigInt(o.expiry) < r.time + 600n ? BigInt(o.expiry) : r.time + 600n
  const [, terms, sig] = await signAcceptance(
    r,
    { ...message, creator: o.maker, id: 0n } as unknown as Offer,
    deadline,
    progress,
    key,
  )
  await recheck(v)
  return send('acceptSignedOffer', [message, signature, set, terms, sig, auth], diamond, abi)
}
export async function cancel(o: Invite, a: Address, p: EIP1193Provider, progress: Progress) {
  if (address(a) !== o.maker || !canCancel((await state(o, a, p)).status))
    throw Error('Only the maker can cancel an outstanding offer.')
  return sender(a, p, progress)('cancelSignedOffer', [typed(o).message], diamond, abi)
}

export async function depositGap(t: Trade, a: Address, p: EIP1193Provider, gap: bigint, progress: Progress) {
  const checkAmount = async () => {
    const { review: r } = await prepare(t, a, p, true)
    if (
      !t.lend ||
      gap <= 0n ||
      r.stake - r.balance !== gap ||
      r.setup ||
      r.stop !== 'Add funds to your vault before signing.'
    )
      throw Error('Balance or access changed. Review again.')
    return r
  }
  const r = await checkAmount()
  const { client } = clients(p, a)
  if ((await client.readContract({ address: r.token, abi: erc20Abi, functionName: 'balanceOf', args: [a] })) < gap)
    throw Error('Your wallet cannot cover the shortfall. Reduce the loan size or add tokens.')
  if (r.allowance && r.allowance !== gap) throw Error('Reset the existing approval in Portfolio before depositing.')
  const send = sender(a, p, progress)
  if (!r.allowance) await send('approve', [diamond, gap], r.token)
  if ((await checkAmount()).allowance !== gap) throw Error('Check token approval in Portfolio.')
  return send('depositToVault', [0, r.token, 0n, gap])
}
