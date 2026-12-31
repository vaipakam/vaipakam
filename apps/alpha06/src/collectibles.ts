import { ACCEPT_COMMITMENT_TYPES, acceptCommitmentMessage } from '@vaipakam/lib/acceptCommitment'
import { parseAbi, type Hex } from 'viem'
import { orderDeadline, canStartTransfer, declined } from './boundOrder.ts'
import { verifyVault, walletUnits } from './vaultDestination.ts'
import { commitmentHash, nftSendData, offerPostCommitment, offerStake, PROOF_SEND, randomCommitmentNonce, vaultProof, type VaultCommitment } from '@vaipakam/lib/offerPostCommitment'
import factory from '@vaipakam/contracts/abis/VaultFactoryFacet.json'
import vaultAbi from '@vaipakam/contracts/abis/VaipakamVaultImplementation.json'
import { borrowerPayout, nftUnits } from './nftLoan.ts'
import defaults from '@vaipakam/contracts/abis/DefaultedFacet.json'
import { phase } from './positionRules.ts'
import type { Abi } from 'viem'
import { requireTokens, legs } from './tokenChecks.ts'
import { rentalMatches, returnQuote, type Rental, validNumber } from './rental.ts'
import { erc721Abi, erc1155Abi, erc20Abi, zeroAddress, type Address, type EIP1193Provider } from 'viem'
import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }
import { networkId } from './chains.ts'
import { assets, type Pair } from './model.ts'
import {
  clients, vaultVersion, acceptanceTerms,
  diamond,
  marketAccess,
  post,
  portfolioAbi,
  postOffer,
  sender,
  signAcceptance,
  type Offer,
  type Review,
  type Progress,
} from './protocol.ts'

const mocks = deployments[networkId].testnetMocks
export const collections = [mocks.rentalNft, mocks.rentalNft2, mocks.multiToken] as Address[]
export { validNumber }
export function collectible(contract: Address, token: bigint, rent: boolean): Pair {
  if (!collections.includes(contract) || token < 0n || token >= 2n ** 256n) throw Error('Invalid collection or token')
  return {
    id: [contract, token, rent].join('-'),
    coin: 'mUSDC',
    pledge: 'mWETH',
    collectible: { contract, token, rent, standard: contract === collections[2] ? 2 : 1 },
  }
}
export type Listing = { stored721?: bigint; cashMaker?: boolean; pair: Pair; quantity: bigint; amount: bigint; days: number; rate: number }
export function parameters(order: Listing, time: bigint) {
  const { amount, rate, pair, days, quantity } = order
  const nft = pair.collectible!
  if (
    !nft ||
    !collections.includes(nft.contract) ||
    quantity <= 0n ||
    quantity >= 2n ** 256n ||
    (nft.standard === 1 && quantity !== 1n) ||
    amount <= 0n ||
    amount >= 2n ** 128n ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > 365 ||
    !Number.isInteger(rate) ||
    rate < 0 ||
    rate > 10000 ||
    (nft.rent && rate)
  )
    throw Error('Check the NFT, amount, rate and term.')
  const common = post({ ...order, lend: order.cashMaker ? !nft.rent : nft.rent, collateral: 0n }, time)
  return {
    ...common,
    allowsPartialRepay: false,
    collateralAsset: nft.rent ? zeroAddress : nft.contract,
    lendingAsset: nft.rent ? nft.contract : assets.mUSDC,
    assetType: nft.rent ? nft.standard : 0,
    tokenId: nft.rent ? nft.token : 0n,
    quantity: nft.rent ? quantity : 1n,
    prepayAsset: nft.rent ? assets.mUSDC : zeroAddress,
    collateralAssetType: nft.rent ? 0 : nft.standard,
    collateralTokenId: nft.rent ? 0n : nft.token,
    collateralQuantity: nft.rent ? 0n : quantity,
  }
}
export function rentalBuffer(live: bigint, snapshot?: number) {
  return snapshot ? BigInt(snapshot) : live
}
export function checkItem(order: Listing, account: Address, provider: EIP1193Provider, id?: bigint) {
  return inspectItem(order, account, provider, id)
}
async function inspectItem(order: Listing, account: Address, provider: EIP1193Provider, id?: bigint, arrival?: Hex) {
  const tokenWarning = await requireTokens(legs(order.pair), provider)
  const { client, guard, latest } = clients(provider, account)
  await guard()
  const block = await latest()
  const params = parameters(order, block.timestamp)
  // Only for an existing ERC-721 pledge. Compare the indexed value with chain
  // on every review, including the rechecks before and after signing.
  if (order.stored721 !== undefined) {
    if (id === undefined || params.collateralAssetType !== 1 || order.stored721 < 0n || order.stored721 >= 2n ** 256n)
      throw Error('Check the NFT, amount, rate and term.')
    params.collateralQuantity = order.stored721
  }
  const read = async <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({
      address: diamond,
      abi: portfolioAbi,
      functionName,
      args,
      blockNumber: block.number,
    }) as Promise<T>
  const previewRental = async () => {
    if (!order.pair.collectible?.rent || id === undefined) return
    const result = await read<import('./routing.ts').Acceptance>('previewAccept', id, account).catch(() => undefined)
    if (!rentalMatches(result, order.amount)) throw Error('Rental unavailable.')
  }
  const { access, fee } = await marketAccess(order.pair, account, provider)
  if (access.stop || access.setup || !fee) throw Error('Review market access and fees first.')
  const nft = order.pair.collectible!
  const [mask, band] = nft.rent
    ? ([0, undefined] as const)
    : await read<[number, Review['band']]>('rateWarnings', assets.mUSDC, BigInt(order.days), BigInt(order.rate))
  if (Boolean(mask) !== Boolean(band?.outside)) throw Error('Rate warning unavailable.')
  const row =
    id === undefined
      ? undefined
      : await read<Offer & Record<string, unknown> & { rentalBufferBpsAtCreate: number }>('getOfferDetails', id)
  const [, live] = await read<[bigint, bigint]>('getRiskConfig')
  const buffer = rentalBuffer(live, row?.rentalBufferBpsAtCreate)
  const share = await read<bigint>('getTreasuryFeeBps')
  const total = nft.rent ? (order.amount * BigInt(order.days) * (10000n + buffer)) / 10000n : order.amount
  let approved = false
  let boundSend = false
  let available = 0n
  let transfer = order.quantity
  let vault: Address | undefined
  let version: bigint | undefined
  let offer: Offer | undefined
  if (row) {
    for (const key of [
      'lendingAsset',
      'assetType',
      'tokenId',
      'quantity',
      'collateralAsset',
      'collateralAssetType',
      'collateralTokenId',
      'collateralQuantity',
      'amount',
      'amountMax',
      'interestRateBps',
      'interestRateBpsMax',
      'durationDays',
      'offerType',
      'prepayAsset',
      'collateralAmount',
      'collateralAmountMax',
      'fillMode',
      'allowsPartialRepay',
      'useFullTermInterest',
    ]) {
      if (String(row[key]).toLowerCase() !== String(params[key as keyof typeof params]).toLowerCase())
        throw Error('This order uses different terms. Review the listing again.')
    }
    if (
      row.id !== id ||
      row.creator.toLowerCase() === account.toLowerCase() ||
      row.accepted ||
      row.amountFilled ||
      row.periodicInterestCadence ||
      row.linkKind ||
      row.dueBy ||
      row.allowsPrepayListing ||
      row.allowsParallelSale ||
      row.refinanceTargetLoanId ||
      row.expiresAt <= block.timestamp ||
      (await read<bigint>('getTakeoverOfferLoan', id)) !== 0n ||
      (await read<bigint>('getOfferLinkedLoanId', id))
    )
      throw Error('Order unavailable.')
    await previewRental()
    offer = row
  }
  const paysCash = Boolean(order.cashMaker) !== Boolean(offer)
  if (paysCash) {
    const token = { address: assets.mUSDC, abi: erc20Abi, blockNumber: block.number }
    if ((await client.readContract({ ...token, functionName: 'balanceOf', args: [account] })) < total)
      throw Error('Insufficient mUSDC for this order.')
    approved = (await client.readContract({ ...token, functionName: 'allowance', args: [account, diamond] })) >= total
  } else {
    const blockNumber = block.number
    const recorded = await client.readContract({
      address:diamond, abi:factory as Abi, functionName:'getUserVaultAddress', args:[account], blockNumber,
    }) as Address
    if (recorded !== zeroAddress) {
      verifyVault(networkId, diamond, account, recorded, deployments[networkId])
      const code = await client.getCode({address:recorded,blockNumber})
      if (!code || code === '0x') throw Error('The vault has no code. Do not send the NFT.')
      const core = await client.readContract({address:recorded,abi:vaultAbi as Abi, functionName:'protectionCore', blockNumber}) as [boolean,boolean,number,Address,boolean]
      if (core[3].toLowerCase() !== account.toLowerCase() || core[4] || core[1]) throw Error('Check your vault ownership and lock.')
      boundSend = core[0]
      vault = recorded
      version = await vaultVersion(client,account,blockNumber)
      available = await read<bigint>('withdrawableNow',account,nft.standard,nft.contract,nft.token)
      transfer = walletUnits(order.quantity, available, boundSend)
      approved = transfer === 0n
    }
    if (arrival) {
      if (!vault || !boundSend) throw Error('Vault settings changed.')
      const [token, quantity, counts] = await client.readContract({
        address: vault, blockNumber, functionName: 'nftSendOf', args: [arrival, nft.contract],
        abi: parseAbi(['function nftSendOf(bytes32,address) view returns (uint256,uint256,bool)']),
      })
      if (!counts || token !== nft.token || quantity !== order.quantity) throw Error('NFT commitment changed.')
    } else if (!approved) {
      const args = {address:nft.contract, blockNumber}
      if (nft.standard === 1) {
        const owner = await client.readContract({...args,abi:erc721Abi,functionName:'ownerOf',args:[nft.token]})
        if (owner.toLowerCase() !== account.toLowerCase()) {
          if (boundSend && owner.toLowerCase() === vault?.toLowerCase()) throw Error('Protected NFT in vault')
          throw Error('This wallet does not own the NFT.')
        }
      } else if (await client.readContract({...args,abi:erc1155Abi,functionName:'balanceOf',args:[account,nft.token]}) < transfer) {
        if (boundSend && available) throw Error('Protected NFT in vault')
        throw Error('Wallet units required · ' + transfer + ' · Available in vault · ' + available)
      }
    }
  }
  await guard()
  return {
    order,
    account,
    provider,
    id,
    offer,
    params,
    band,
    fee,
    share,
    buffer,
    total,
    approved, vault, version, boundSend, transfer, available,
    paysCash,
    tokenWarning,
    block: block.number,
    time: block.timestamp,
  }
}
export type ItemReview = Awaited<ReturnType<typeof checkItem>>
export class OrderDeclined extends Error {
  readonly confirm: (progress: Progress) => Promise<Hex>
  readonly receipt: Hex
  constructor(receipt: Hex, confirm: (progress: Progress) => Promise<Hex>) {
    super('Order confirmation declined.')
    this.receipt = receipt
    this.confirm = confirm
  }
}

export async function submitItem(review: ItemReview, progress: Progress, acknowledge = false) {
  if (acknowledge !== Boolean(review.band?.outside)) throw Error('Check the unusual annual rate.')
  const { account, provider, order, id, approved, offer, time } = review
  const nft = order.pair.collectible!
  const deadline = orderDeadline(time, offer?.expiresAt ?? review.params.expiresAt)
  const recheck = async (arrival?: Hex) => {
    const fresh = await inspectItem(order, account, provider, id, arrival)
    if (
      fresh.tokenWarning !== review.tokenWarning ||
      fresh.band?.outside !== review.band?.outside ||
      fresh.band?.termAverage1e18 !== review.band?.termAverage1e18 ||
      fresh.time > (arrival ? deadline : time + 300n) ||
      fresh.time < time ||
      fresh.transfer !== review.transfer || (!arrival && fresh.available !== review.available) ||
      fresh.boundSend !== review.boundSend || fresh.vault !== review.vault || fresh.version !== review.version ||
      fresh.approved !== approved ||
      fresh.total !== review.total ||
      fresh.share !== review.share ||
      fresh.buffer !== review.buffer ||
      String(fresh.fee) !== String(review.fee) ||
      fresh.offer?.creator !== offer?.creator ||
      fresh.offer?.expiresAt !== offer?.expiresAt
    )
      throw Error('Review changed or expired.')
  }
  await recheck()
  const send = sender(account, provider, progress)
  if (!approved) {
    if (review.paysCash) return send('approve', [diamond, review.total], assets.mUSDC)
    if (!review.vault) return send('getOrCreateUserVault',[account],diamond,factory as Abi)
    if (review.version === undefined) throw Error('Vault settings unavailable.')
    // A protected NFT can only be committed by the transfer that brings
    // it in. Bind that transfer to this order, including nonce and deadline.
    const params = {...review.params,rateFarFromAverageAcknowledged:acknowledge}
    let commitment: VaultCommitment | null = null
    let terms: Awaited<ReturnType<typeof acceptanceTerms>> | undefined
    if (review.boundSend) {
      if (offer) {
        terms = await acceptanceTerms({
          account, provider, trade:{...order,lend:params.offerType===1,collateral:0n},band:{outside:acknowledge},
        },offer,deadline)
        if (terms.settingsVersion !== review.version) throw Error('Vault settings changed.')
        commitment = {primaryType:'Accept', types:ACCEPT_COMMITMENT_TYPES, message:acceptCommitmentMessage(terms),
          stake:{asset:nft.contract,tokenId:nft.token,amount:order.quantity,erc20:false}}
      } else {
        commitment = offerPostCommitment(params,offerStake(params),{nonce:randomCommitmentNonce(),deadline})
      }
      const m = commitment.message
      if (String(m.setAsideAsset).toLowerCase() !== nft.contract.toLowerCase() ||
          BigInt(String(m.setAsideTokenId)) !== nft.token || BigInt(String(m.setAsideAmount)) !== order.quantity)
        throw Error('NFT commitment changed.')
    }
    const { client, guard, latest } = clients(provider, account)
    if (commitment && !canStartTransfer(time, (await latest()).timestamp, deadline))
      throw Error('Review changed or expired.')
    const data = nftSendData(commitment,review.version)
    const args = [account,review.vault,nft.token]
    const receipt = nft.standard === 2
      ? await send('safeTransferFrom',[...args,review.transfer,data],nft.contract,erc1155Abi)
      : await send('safeTransferFrom',[...args,data],nft.contract,erc721Abi)
    if (!commitment) return receipt
    const arrival = commitmentHash(commitment)
    const proof = offer ? undefined : vaultProof(commitment, PROOF_SEND, '0x')
    // Only the second step is retained. A timeout, replacement or ambiguous
    // broadcast must never offer another submission.
    let available = true
    const confirm = async (notify: Progress): Promise<Hex> => {
      if (!available) throw Error('Review changed or expired.')
      available = false
      await guard()
      const included = await client.getTransactionReceipt({ hash: receipt })
      if (included.status !== 'success' || included.transactionHash !== receipt ||
          included.from.toLowerCase() !== account.toLowerCase() ||
          included.to?.toLowerCase() !== nft.contract.toLowerCase()) throw Error('NFT commitment changed.')
      await recheck(arrival)
      const head = await latest(included.blockNumber)
      if (head.timestamp > deadline || await vaultVersion(client,account,head.number)!==review.version)
        throw Error('Review changed or expired.')
      const [confirmed, pending] = await Promise.all([
        client.getTransactionCount({address:account, blockTag:'latest'}),
        client.getTransactionCount({address:account, blockTag:'pending'}),
      ])
      if (confirmed !== pending) throw Error('Pending wallet transaction.')
      if (offer && nft.rent) {
        const result = await client.readContract({ address: diamond, abi: portfolioAbi, functionName: 'previewAccept',
          args: [offer.id, account], blockNumber: head.number }) as import('./routing.ts').Acceptance
        if (!rentalMatches(result, order.amount)) throw Error('Rental unavailable.')
      }
      let submitted = false
      const post = sender(account, provider, (status, hash) => {
        if (hash) submitted = true
        notify(status, hash)
      })
      try {
        return offer ? await post('acceptOffer',[offer.id,terms,'0x'])
          : await post('createOffer',[params,deadline,proof])
      } catch (error) {
        if (submitted || !declined(error)) throw error
        available = true
        throw new OrderDeclined(receipt, confirm)
      }
    }
    return confirm(progress)
  }
  if (!offer)
    return postOffer(
      account,
      provider,
      progress,
      { ...review.params, rateFarFromAverageAcknowledged: acknowledge },
      time + 300n,
      { rentalBufferBps: review.buffer },
      recheck,
    )
  const args = await signAcceptance(
    {
      account,
      provider,
      trade: { ...order, lend: review.params.offerType === 1, collateral: 0n },
      band: { outside: acknowledge },
    },
    offer,
    time + 300n,
    progress,
  )
  await recheck()
  return send('acceptOffer', args)
}

type PositionNFT = Rental &
  import('./protocol.ts').LiveLoan & {
    tokenId: bigint
    collateralTokenId: bigint
    quantity: bigint
    collateralQuantity: bigint
    prepayAsset: Address
    prepayAmount: bigint
    bufferAmount: bigint
  }
export async function settlement(account: Address, provider: EIP1193Provider, id: bigint, borrower: boolean) {
  const { client, guard, latest } = clients(provider, account)
  await guard()
  const block = await latest()
  const read = <T>(functionName: string, ...extra: unknown[]) =>
    client.readContract({
      address: diamond,
      abi: portfolioAbi,
      functionName,
      args: [id, ...extra],
      blockNumber: block.number,
    }) as Promise<T>
  const loan = await read<PositionNFT>('getLoanDetails')
  const rent = !!loan.assetType
  const contract = rent ? loan.principalAsset : loan.collateralAsset
  if (
    loan.id !== id ||
    !collections.some((c) => c.toLowerCase() === contract.toLowerCase()) ||
    !(rent || loan.collateralAssetType) ||
    ![0, 1, 2].includes(loan.status) ||
    (rent && !!loan.collateralAssetType) ||
    (rent ? loan.prepayAsset : loan.principalAsset).toLowerCase() !== assets.mUSDC.toLowerCase()
  )
    throw Error('Unsupported position')
  const holder = await client.readContract({
    address: deployments[networkId].positionNFT as Address,
    abi: erc721Abi,
    functionName: 'ownerOf',
    args: [borrower ? loan.borrowerTokenId : loan.lenderTokenId],
    blockNumber: block.number,
  })
  if (holder.toLowerCase() !== account.toLowerCase()) throw Error('Position changed')
  async function claimPreview() {
    const [asset, amount, claimed, kind, token, units, held, returnsNFT] = await read<
      [Address, bigint, boolean, number, bigint, bigint, bigint, boolean]
    >('getClaimable', !borrower)
    const supported = (a: Address) => a.toLowerCase() === assets.mUSDC.toLowerCase()
    if ((claimed && !borrower) || (!claimed && !kind && amount && !supported(asset))) throw Error()
    let available = true
    if (held) {
      const [coin, value, , ready] = await read<[Address, bigint, Address, boolean]>('getHeldForLender')
      if (value !== held || !supported(coin)) throw Error()
      available = ready
    }
    const [coin, extra, paid] = borrower
      ? await read<[Address, bigint, boolean]>('getBorrowerSurplusClaim')
      : ([zeroAddress, 0n, false] as const)
    if (!paid && extra && !supported(coin)) throw Error()
    // Only borrowers need an open payout lane. A lender may retire a recorded zero claim.
    const { surplus, empty } = borrower
      ? borrowerPayout(claimed, kind, amount, paid, extra)
      : { surplus: 0n, empty: false }
    if (claimed && empty) throw Error()
    return {
      amount: claimed || kind ? 0n : amount,
      held,
      available: available && !empty,
      empty,
      surplus,
      nft: claimed ? '' : returnsNFT ? 'Rental NFT return' : kind ? String(nftUnits(kind, units)) + ' × ' + asset + ' #' + token : '',
    }
  }
  const claim = loan.status ? await claimPreview().catch(() => undefined) : undefined
  const deadlines = loan.status === 0 ? await read<bigint[]>('getLoanDeadlines') : undefined
  const stage = deadlines
    ? phase(block.timestamp, deadlines[2], deadlines[3])
    : loan.status === 1
      ? 'Repaid'
      : 'Defaulted'
  const overdue = stage === 'Grace ended'
  const due = loan.status || overdue ? 0n : await read<bigint>('calculateRepaymentAmount')
  const daily = !!(
    rent &&
    deadlines &&
    !overdue &&
    loan.lastDeductTime >= loan.startTime &&
    loan.lastDeductTime < loan.startTime + loan.durationDays * 86400n &&
    block.timestamp >= loan.lastDeductTime + 86400n &&
    loan.prepayAmount >= loan.principal
  )
  const canDefault =
    overdue &&
    (await client
      .simulateContract({
        account,
        address: diamond,
        abi: defaults as Abi,
        functionName: 'triggerDefault',
        args: [id, 0n, []],
        blockNumber: block.number,
      })
      .then(
        () => true,
        () => false,
      ))
  const cap = rent || !due ? 0n : due + (loan.principal * loan.interestRateBps * 600n) / 315360000000n + 1n
  const approved =
    !borrower ||
    !cap ||
    (await client.readContract({
      address: assets.mUSDC,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [account, diamond],
      blockNumber: block.number,
    })) >=
      due + (cap - due) / 2n
  await guard()
  return {
    account,
    provider,
    id,
    borrower,
    stage,
    deadlines,
    daily,
    canDefault,
    overdue,
    principal: loan.principal,
    rate: loan.interestRateBps,
    prepay: loan.prepayAmount,
    buffer: loan.bufferAmount,
    usageEnd: loan.startTime + loan.durationDays * 86400n,
    fullTerm: loan.useFullTermInterest,
    last: loan.lastDeductTime,
    block: block.number,
    position: borrower ? loan.borrowerTokenId : loan.lenderTokenId,
    rent,
    contract,
    token: rent ? loan.tokenId : loan.collateralTokenId,
    quantity: rent ? loan.quantity : nftUnits(loan.collateralAssetType, loan.collateralQuantity),
    storedQuantity: loan.collateralQuantity,
    due,
    rental: rent && !loan.status ? returnQuote(loan, block.timestamp, due) : undefined,
    cap,
    approved,
    status: loan.status,
    claim,
    time: block.timestamp,
  }
}
export async function settle(
  s: Awaited<ReturnType<typeof settlement>>,
  progress: Progress,
  action: 'settle' | 'day' | 'default' = 'settle',
) {
  const { account, provider, id, borrower } = s
  const now = await settlement(account, provider, id, borrower)
  if (
    s.status !== now.status ||
    s.stage !== now.stage ||
    now.time > s.time + 300n ||
    s.contract !== now.contract ||
    s.position !== now.position ||
    s.token !== now.token ||
    s.quantity !== now.quantity ||
    s.storedQuantity !== now.storedQuantity ||
    s.principal !== now.principal ||
    s.prepay !== now.prepay ||
    s.buffer !== now.buffer ||
    s.last !== now.last ||
    s.deadlines?.[2] !== now.deadlines?.[2] ||
    s.deadlines?.[3] !== now.deadlines?.[3]
  )
    throw Error('Review again')
  if (action === 'day') {
    if (!s.daily || !now.daily) throw Error('Daily charge unavailable.')
    return sender(account, provider, progress)('autoDeductDaily', [id])
  }
  if (action === 'default') {
    if (!s.canDefault || !now.canDefault) throw Error('Default unavailable.')
    return sender(account, provider, progress, false, undefined, defaults as Abi)('triggerDefault', [id, 0n, []])
  }
  if (!s.status && (!borrower || s.overdue || (!s.rent && !s.due))) throw Error('Repayment unavailable.')
  if (
    (s.status &&
      (!s.claim?.available ||
        !now.claim?.available ||
        s.claim.amount !== now.claim.amount ||
        s.claim.held !== now.claim.held ||
        s.claim.surplus !== now.claim.surplus ||
        s.claim.nft !== now.claim.nft)) ||
    (s.rent &&
      !s.status &&
      (!s.rental || !now.rental || now.rental.refund !== s.rental.refund || now.rental.rent !== s.rental.rent)) ||
    now.approved !== s.approved ||
    now.status !== s.status ||
    now.time > s.time + 300n ||
    now.due > (s.rent ? s.due : s.cap)
  )
    throw Error('Review again')
  const send = sender(account, provider, progress)
  if (!s.approved) return send('approve', [diamond, s.cap], assets.mUSDC)
  return send(s.status ? (borrower ? 'claimAsBorrower' : 'claimAsLender') : 'repayLoan', [id])
}
export async function cancelItem(account: Address, provider: EIP1193Provider, id: bigint, progress: Progress) {
  const { client, guard, latest } = clients(provider, account)
  await guard()
  const blockNumber = (await latest()).number
  const offer = (await client.readContract({
    address: diamond,
    abi: portfolioAbi,
    functionName: 'getOfferDetails',
    args: [id],
    blockNumber,
  })) as Offer
  if (offer.id !== id || offer.accepted || (!offer.assetType && !offer.collateralAssetType)) throw Error()
  const holder = await client.readContract({
    address: deployments[networkId].positionNFT as Address,
    abi: erc721Abi,
    functionName: 'ownerOf',
    args: [offer.positionTokenId],
    blockNumber,
  })
  if (holder.toLowerCase() !== account.toLowerCase()) throw Error()
  return sender(account, provider, progress)('cancelOffer', [id])
}
