import { itemBalance, withdrawItem } from '../src/itemVault.ts'
import { erc721Abi, toHex } from 'viem'
import assert from 'node:assert/strict'
import { parseAbi, parseEventLogs, parseEther, type Address, type EIP1193Provider } from 'viem'
import { assets } from '../src/model.ts'
import {
  clients,
  inventory,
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
  submitItem,
} from '../src/collectibles.ts'
import type { Visit } from './direct.ts'
type Actor = Parameters<Visit>[1]
export async function items(a: Actor, b: Actor, visit: Visit) {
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
  for (const cashMaker of [true, false])
    for (const rent of [false, true]) {
      const token = (rent ? 50012834n : 50012835n) + (cashMaker ? 2n : 0n)
      const pair = collectible(collections[0], token, rent)
      const order = {
        cashMaker,
        pair,
        quantity: 1n,
        amount: parseEther(rent ? '2' : '100'),
        rate: rent ? 0 : 500,
        days: 3,
      }
      await sender(a.account, a.provider, console.log)('mint', [a.account, token], collections[0], mint)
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
      await visit(
        cashMaker ? (rent ? 'rentalRequest' : 'nftLend') : rent ? 'rentalListing' : 'nftRequest',
        cashMaker ? b : a,
        { id: Number(token), other: a.account },
      )
      if (!cashMaker) await assert.rejects(checkItem(order, b.account, b.provider), /does not own/)
      const run = async ({ account, provider }: Actor, id?: bigint) => {
        const read = () => checkItem(order, account, provider, id)
        let review = await read()
        if (!review.approved) {
          await submitItem(review, console.log, Boolean(review.band?.outside))
          review = await read()
        }
        assert.ok(review.approved)
        return client.getTransactionReceipt({
          hash: await submitItem(review, console.log, Boolean(review.band?.outside)),
        })
      }
      const posted = await run(cashMaker ? b : a)
      const id = parseEventLogs({
        abi: parseAbi(['event OfferCreated(uint256 indexed offerId,address indexed creator,uint8 offerType)']),
        logs: posted.logs,
      })[0].args.offerId
      await a.provider.request({ method: 'anvil_mine', params: ['0x4', '0xa'] } as never)
      await assert.rejects(
        checkItem({ ...order, days: 2 }, (cashMaker ? a : b).account, (cashMaker ? a : b).provider, id),
      )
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
      if (cashMaker) {
        const position = await settlement(lender.account, lender.provider, loanId, false)
        assert.equal(position.rent, rent)
        await assert.rejects(settle(position, () => {}))
        const held = await inventory(lender.account, lender.provider)
        assert.ok(held.nftPositions.some((x) => !x.borrower && x.id === Number(loanId)))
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
            await settle(next, () => {}, 'day')
            assert.equal((await read()).prepay, position.prepay - position.principal)
            await assert.rejects(settle(next, () => {}, 'day'))
          }
          await jump(position.deadlines![3] + 1n)
          const late = await read()
          await assert.rejects(settle(late, () => {}))
          assert.ok(late.canDefault)
          await settle(late, () => {}, 'default')
          const outcome = await settlement(lender.account, lender.provider, loanId, false)
          assert.equal(outcome.status, 2)
          assert.ok(outcome.claim?.available)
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
      await settle(claim, console.log)
      await settle(await settlement(lender.account, lender.provider, loanId, false), console.log)
      const settled = (await client.readContract({
        address: diamond,
        abi: portfolioAbi,
        functionName: 'getLoanDetails',
        args: [loanId],
      })) as { status: number }
      assert.equal(settled.status, 3)
      const balance = await itemBalance(a.account, a.provider, collections[0], token)
      assert.equal(balance.free, 1n)
      await withdrawItem(balance, console.log)
      assert.equal(
        (
          await client.readContract({ address: collections[0], abi: erc721Abi, functionName: 'ownerOf', args: [token] })
        ).toLowerCase(),
        a.account.toLowerCase(),
      )
      console.log('Verified NFT', cashMaker ? 'cash maker' : 'NFT maker', rent ? 'rental' : 'collateral')
    }
}
