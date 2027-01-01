import { itemBalance, withdrawItem } from '../src/itemVault.ts'
import { toFunctionSelector, createWalletClient, encodeFunctionData, http, erc721Abi, erc1155Abi, toHex } from 'viem'
import assert from 'node:assert/strict'
import { parseAbi, parseEventLogs, parseEther, type Address, type EIP1193Provider } from 'viem'
import { assets } from '../src/model.ts'
import {
  clients,
  inventory,
  postOffer,
  diamond,
  enableAccess,
  marketAccess,
  sender,
  signTerms,
  walletTerms,
  portfolioAbi,
  type Offer,
} from '../src/protocol.ts'
import {
  validNumber,
  rentalBuffer,
  settlement,
  settle,
  collections,
  collectible,
  checkItem,
  OrderDeclined,
  submitItem,
} from '../src/collectibles.ts'
import type { Visit } from './direct.ts'
type Actor = Parameters<Visit>[1]
export async function items(a: Actor, b: Actor, visit: Visit, rentalsOnly = false, collateralOnly = false) {
  assert.equal(rentalBuffer(100n, 200), 200n)
  assert.equal(rentalBuffer(100n, 0), 100n)
  assert.ok(validNumber(String(2n ** 256n - 1n)))
  assert.ok(!validNumber(String(2n ** 256n)))
  const mint = parseAbi(['function mint(address,uint256)'])
  const { client } = clients(a.provider, a.account)
  const mine = () => a.provider.request({ method: 'anvil_mine', params: ['0x4', '0x15180'] } as never)
  for (const actor of [a, b]) {
    const { account, provider } = actor
    const terms = await walletTerms(account, provider)
    if (terms.kind === 'required') await signTerms(terms, console.log)
    await sender(account, provider, console.log)('mint', [account, parseEther('500')], assets.mUSDC, mint)
  }
  const cases = [true, false].flatMap((cashMaker) =>
    (rentalsOnly ? [true] : collateralOnly ? [false] : [false, true]).map((rent) => ({
      cashMaker,
      rent,
      multi: false,
    })),
  )
  if (rentalsOnly || collateralOnly) cases.unshift({ cashMaker: false, rent: rentalsOnly, multi: true })
  for (const { cashMaker, rent, multi } of cases) {
    const collection = collections[multi ? 2 : 0]
    const token = (rent ? 50012834n : 50012835n) + (cashMaker ? 2n : 0n)
    const pair = collectible(collection, token, rent)
    const order = {
      cashMaker,
      pair,
      quantity: multi ? 4n : 1n,
      amount: parseEther(rent ? '2' : '100'),
      rate: rent ? 0 : 500,
      days: 3,
    }
    if (multi)
      await sender(a.account, a.provider, console.log)(
        'mint',
        [a.account, token, 4n],
        collection,
        parseAbi(['function mint(address,uint256,uint256)']),
      )
    else await sender(a.account, a.provider, console.log)('mint', [a.account, token], collection, mint)
    for (const { account, provider } of [a, b]) {
      for (let n = 0; n < 6; n++) {
        const check = await marketAccess(pair, account, provider)

        if (check.access.unlock) {
          await provider.request({
            method: 'evm_setNextBlockTimestamp',
            params: [Number(check.access.unlock) + 1],
          } as never)
          await mine()
          continue
        }
        if (!check.access.setup) {
          assert.ok(!check.access.stop, check.access.stop)
          break
        }
        await enableAccess(check, console.log)
        await mine()
      }
    }
    if (!multi)
      await visit(
        cashMaker ? (rent ? 'rentalRequest' : 'nftLend') : rent ? 'rentalListing' : 'nftRequest',
        cashMaker ? b : a,
        { id: Number(token), other: a.account },
      )
    if (multi) await assert.rejects(checkItem({ ...order, quantity: 5n }, a.account, a.provider), /Wallet units required · 5 · Available in vault · 0/)
    else if (!cashMaker) await assert.rejects(checkItem(order, b.account, b.provider), /does not own/)
    // Reproduce external ERC-721 encodings without adding a way to post them in Alpha06.
    const raw = collateralOnly && !multi ? (cashMaker ? 0n : 2n) : undefined
    const run = async ({ account, provider }: Actor, id?: bigint) => {
      const read = () => checkItem(id ? { ...order, stored721: raw } : order, account, provider, id)
      let review = await read()
      for (let step=0; step<2 && !review.approved; step++) {
        if (!review.paysCash && review.vault) assert.notEqual(review.vault,diamond)
        await submitItem(review, console.log, Boolean(review.band?.outside))
        review = await read()
      }
      assert.ok(review.approved)
      if (raw !== undefined && !id) {
        assert.equal(review.params.collateralQuantity, 1n)
        const fixture = { ...review.params, collateralQuantity: raw, rateFarFromAverageAcknowledged: !!review.band?.outside }
        const hash = await postOffer(account, provider, console.log, fixture, review.time + 300n, {}, read)
        return client.getTransactionReceipt({ hash })
      }
      if (raw !== undefined) assert.equal(review.params.collateralQuantity, raw)
      return client.getTransactionReceipt({
        hash: await submitItem(review, console.log, Boolean(review.band?.outside)),
      })
    }
    if (collateralOnly && !cashMaker) await protectedOrder(a, order, visit)
    const posted = await run(cashMaker ? b : a)
    const id = parseEventLogs({
      abi: parseAbi(['event OfferCreated(uint256 indexed offerId,address indexed creator,uint8 offerType)']),
      logs: posted.logs,
    })[0].args.offerId
    await a.provider.request({ method: 'anvil_mine', params: ['0x4', '0xa'] } as never)
    await assert.rejects(
      checkItem({ ...order, days: 2 }, (cashMaker ? a : b).account, (cashMaker ? a : b).provider, id),
    )
    if (raw !== undefined) {
      const taker = cashMaker ? a : b
      await assert.rejects(checkItem(order, taker.account, taker.provider, id), /different terms/)
    }
    if ((rentalsOnly || collateralOnly) && !multi) {
      const taker = cashMaker ? a : b
      await visit(rent ? (cashMaker ? 'supplyRental' : 'takeRental') : cashMaker ? 'pledgeTake' : 'lendTake', taker, {
        id: Number(id),
        other: (cashMaker ? b : a).account,
      })
    }
    if (rent) {
      const taker = cashMaker ? a : b
      const selector = toFunctionSelector('previewAccept(uint256,address)')
      const missing = {request: async (request: { method: string; params?: readonly unknown[] }) => {
        const call = request.params?.[0]
        if (request.method === 'eth_call' && call && typeof call === 'object' && 'data' in call &&
          typeof call.data === 'string' && call.data.startsWith(selector)) return '0x'
        return taker.provider.request(request as never)
      }} as EIP1193Provider
      await assert.rejects(checkItem(order, taker.account, missing, id), /Rental unavailable/)
    }
    if (collateralOnly && cashMaker) await protectedOrder(a, { ...order, stored721: raw }, visit, id)
    const accepted = await run(cashMaker ? a : b, id)
    assert.equal(accepted.status, 'success')
    const row = (await client.readContract({
      address: diamond,
      abi: portfolioAbi,
      functionName: 'getOfferDetails',
      args: [id],
    })) as Offer
    assert.ok(row.accepted)
    const loanId = parseEventLogs({
      abi: parseAbi([
        'event LoanInitiated(uint256 indexed loanId,uint256 indexed offerId,address indexed lender,address borrower,uint256 principal,uint256 collateralAmount,address lenderHolder,address borrowerHolder)',
      ]),
      logs: accepted.logs,
    })[0].args.loanId
    const borrower = rent ? b : a,
      lender = rent ? a : b
    const read = () => settlement(borrower.account, borrower.provider, loanId, true)
    await assert.rejects(settlement(lender.account, lender.provider, loanId, true))
    if (raw !== undefined) {
      const active = await read()
      assert.equal(active.storedQuantity, raw)
      assert.equal(active.quantity, 1n)
      console.log('Verified stored ERC-721 quantity', String(raw))
    }
    async function pending(blockNumber: bigint, borrowerPending: boolean, lenderPending: boolean) {
      const flags = await client.readContract({
        address: diamond, abi: portfolioAbi, functionName: 'getClaimPendingBatch',
        args: [[loanId, loanId], [true, false]], blockNumber,
      })
      assert.deepEqual(flags, [borrowerPending, lenderPending])
    }
    if (multi) {
      await visit(rent ? 'multiRenter' : 'multiBorrower', borrower, { id: Number(loanId) })
      await visit(rent ? 'multiOwner' : 'multiLender', lender, { id: Number(loanId) })
    }
    if (rentalsOnly) {
      if (!multi) {
        const right = await client.readContract({
          address: collection,
          abi: parseAbi(['function userOf(uint256) view returns (address)']),
          functionName: 'userOf',
          args: [token],
        })
        assert.equal(right.toLowerCase(), b.account.toLowerCase())
      }
      const quote = await read()
      assert.equal(quote.quantity, order.quantity)
      assert.equal(quote.prepay, parseEther('6'))
      assert.equal(quote.rental?.refund, parseEther('4') + quote.buffer)
    }
    if (cashMaker) {
      const position = await settlement(lender.account, lender.provider, loanId, false)
      assert.equal(position.rent, rent)
      await assert.rejects(settle(position, () => {}))
      const held = await inventory(lender.account, lender.provider)
      assert.ok(held.nftPositions.some((x) => !x.borrower && x.id === Number(loanId) && x.itemId === token))
      await visit(rent ? 'renter' : 'pledger', borrower, { id: Number(loanId) })
      await visit(rent ? 'rentalOwner' : 'nftLender', lender, { id: Number(loanId) })
      const rpc = (method: string, params: unknown[] = []) => a.provider.request({ method, params } as never)
      const saved = await rpc('evm_snapshot')
      try {
        const jump = async (time: bigint) => {
          await rpc('evm_setNextBlockTimestamp', [Number(time)])
          await rpc('evm_mine')
        }
        if (rent) {
          await assert.rejects(settle(position, () => {}, 'day'))
          await jump(position.last + 86401n)
          const next = await settlement(lender.account, lender.provider, loanId, false)
          if (rentalsOnly) await visit('rentalCharge', lender, { id: Number(loanId) })
          await settle(next, () => {}, 'day')
          assert.equal((await read()).prepay, position.prepay - position.principal)
          await assert.rejects(settle(next, () => {}, 'day'))
        }
        if (rentalsOnly || collateralOnly) {
          await jump(position.deadlines![2] + 1n)
          const grace = await read()
          assert.equal(grace.stage, 'In grace')
          if (rent) assert.ok(grace.rental)
          else assert.ok(grace.due >= position.principal)
          await visit(rent ? 'rentalGrace' : 'pledgeGrace', borrower, { id: Number(loanId) })
        }
        await jump(position.deadlines![3] + 1n)
        const late = await read()
        await assert.rejects(settle(late, () => {}))
        assert.ok(late.canDefault)
        if (rentalsOnly) await visit('rentalLate', borrower, { id: Number(loanId) })
        if (collateralOnly) await visit('pledgeLate', lender, { id: Number(loanId) })
        await settle(late, () => {}, 'default')
        const outcome = await settlement(lender.account, lender.provider, loanId, false)
        assert.equal(outcome.status, 2)
        assert.ok(outcome.claim?.available)
        if (collateralOnly) {
          const noPayout = await read()
          assert.equal(noPayout.block, outcome.block)
          await pending(outcome.block, false, true)
          assert.ok(noPayout.claim?.empty)
          assert.ok(!noPayout.claim.available)
          await assert.rejects(settle(noPayout, () => {}), /Review again/)
          await visit('noPayout', borrower, { id: Number(loanId) })
          assert.ok(outcome.claim.nft.endsWith('#' + token))
          await visit('defaultClaim', lender, { id: Number(loanId) })
          await settle(outcome, console.log)
          assert.equal((await itemBalance(lender.account, lender.provider, collection, token)).free, order.quantity)
        }
        console.log('Verified item default', rent ? 'rental' : 'collateral')
      } finally {
        const tip = BigInt(await a.provider.request({ method: 'eth_blockNumber' }))
        assert.ok(await rpc('evm_revert', [saved]))
        await rpc('anvil_mine', [toHex(tip - BigInt(await a.provider.request({ method: 'eth_blockNumber' }))), '0xa'])
      }
    }
    let close = await read()
    if (!close.approved) {
      await settle(close, console.log)
      close = await read()
    }
    assert.ok(close.approved)
    await settle(close, console.log)
    const claim = await read()
    assert.equal(claim.status, 1)
    assert.ok(claim.claim?.available)
    if (rent) assert.equal(claim.claim.amount, close.rental?.refund)
    if (collateralOnly) {
      const lenderClaim = await settlement(lender.account, lender.provider, loanId, false)
      assert.equal(lenderClaim.block, claim.block)
      assert.ok(lenderClaim.claim?.available)
      assert.ok(claim.claim.nft.startsWith(String(order.quantity) + ' × '))
      await pending(claim.block, true, true)
    }
    if (collateralOnly && cashMaker) {
      assert.ok(claim.claim.nft.endsWith('#' + token))
      await visit('pledgeReturn', borrower, { id: Number(loanId) })
      await visit('proceeds', lender, { id: Number(loanId) })
    }
    if (rentalsOnly && cashMaker) {
      await visit('rentalRefund', borrower, { id: Number(loanId) })
      await visit('rentalClaim', lender, { id: Number(loanId) })
    }
    await settle(claim, console.log)
    await settle(await settlement(lender.account, lender.provider, loanId, false), console.log)
    const settled = (await client.readContract({
      address: diamond,
      abi: portfolioAbi,
      functionName: 'getLoanDetails',
      args: [loanId],
    })) as { status: number }
    assert.equal(settled.status, 3)
    const balance = await itemBalance(a.account, a.provider, collection, token)
    assert.equal(balance.free, order.quantity)
    await withdrawItem(balance, console.log)
    if (multi) {
      assert.equal(
        await client.readContract({
          address: collection,
          abi: erc1155Abi,
          functionName: 'balanceOf',
          args: [a.account, token],
        }),
        4n,
      )
      console.log('Verified four-unit ERC-1155', rent ? 'rental' : 'pledge')
    } else
      assert.equal(
        (
          await client.readContract({ address: collection, abi: erc721Abi, functionName: 'ownerOf', args: [token] })
        ).toLowerCase(),
        a.account.toLowerCase(),
      )
    console.log('Verified NFT', cashMaker ? 'cash maker' : 'NFT maker', rent ? 'rental' : 'collateral')
  }
}


// Only the local fresh journey supplies this URL and disposable accounts.
async function protectedOrder(actor: Actor, order: Parameters<typeof checkItem>[0], visit: Visit, id?: bigint) {
  const { account: lender, provider: lp } = actor
  const { client: c } = clients(lp, lender)
  const url = 'http://127.0.0.1:8548'
  const rpc = (method: string, params: unknown[] = []) => lp.request({ method, params } as never)
  assert.match(String(await rpc('web3_clientVersion')), /anvil/i)
  const saved = await rpc('evm_snapshot')
  try {
    let review = await checkItem(order, lender, lp, id)
    if (!review.vault) {
      await submitItem(review, console.log, !!review.band?.outside)
      review = await checkItem(order, lender, lp, id)
    }
    const vault = review.vault
    assert.ok(vault)
    const recovery = (await createWalletClient({transport:http(url)}).getAddresses())[5]
    const expiry = (await c.getBlock()).timestamp + 3600n
    const wallet = createWalletClient({ account: recovery, transport: http(url) })
    const sig = await wallet.signTypedData({
      domain: { name: 'Vaipakam Vault', version: '1', chainId: 84532, verifyingContract: vault },
      types: {
        RecoveryProof: [
          { name: 'account', type: 'address' },
          { name: 'diamond', type: 'address' },
          { name: 'nonce', type: 'uint256' },
          { name: 'expiry', type: 'uint64' },
        ],
      },
      primaryType: 'RecoveryProof',
      message: { account: lender, diamond, nonce: 0n, expiry },
    })
    const owner = [lender, 0n, '0x'] as const
    const protection = parseAbi([
      'function requestRecoveryAddress(address,(address,uint64,bytes),(address,uint64,bytes))',
      'function enable(uint32,(address,uint64,bytes))',

    ])
    for (const data of [
      encodeFunctionData({
        abi: protection,
        functionName: 'requestRecoveryAddress',
        args: [recovery, owner, [recovery, expiry, sig]],
      }),
      encodeFunctionData({ abi: protection, functionName: 'enable', args: [172800, owner] }),

    ])
      await sender(lender, lp, console.log)(
        'protect',
        [data],
        vault,
        parseAbi(['function protect(bytes) returns (bytes)']),
      )

    if (!id && order.pair.collectible?.standard === 1)
      await visit('protectedTransfer', actor, { id: Number(order.pair.collectible.token) })
    const writes: string[] = []
    const provider = {request: async (request: any) => {
      if (request.method === 'eth_sendTransaction') {
        writes.push(request.params[0].data)
        if (writes.length === 2) throw Object.assign(Error('User rejected request'), {code:4001})
      }
      return lp.request(request)
    }} as EIP1193Provider
    const bound = await checkItem(order, lender, provider, id)
    assert.ok(bound.boundSend)
    const refused = await submitItem(bound, console.log, !!bound.band?.outside).catch(e=>e)
    assert.ok(refused instanceof OrderDeclined, String(refused))
    assert.equal(writes.length, 2)
    await rpc('evm_increaseTime',[360])
    await rpc('evm_mine')
    const hash = await refused.confirm(console.log)
    assert.equal((await c.getTransactionReceipt({hash})).status,'success')
    assert.equal(writes.length, 3)
    assert.equal(writes[1],writes[2])
    await assert.rejects(refused.confirm(console.log))
    console.log('Confirmed only the protected NFT order after six minutes', id ? 'accept' : 'post')
  } finally {
    assert.ok(await rpc('evm_revert',[saved]))
    await rpc('anvil_mine',['0x8','0x1'])
  }
}
