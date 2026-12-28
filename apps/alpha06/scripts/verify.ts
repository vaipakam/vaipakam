import {manage} from '../src/management.ts'
import deployments from '@vaipakam/contracts/deployments.json'
import {networkId} from '../src/chains.ts'
import type {Address} from 'viem'
import {settings} from '../src/marketSettings.ts'
import {collections} from '../src/collectibles.ts'
import {erc721Abi,parseAbi} from 'viem'
import assert from 'node:assert/strict'
import { isAddressEqual, parseEther as units } from 'viem'
import { automatic } from '../src/automatic.ts'
import { snapshot } from '../src/automationData.ts'
import { balances } from '../src/funds.ts'
import { permission } from '../src/instant.ts'
import { assets } from '../src/model.ts'
import { clients, diamond, inventory, portfolioAbi, walletTerms, type Offer } from '../src/protocol.ts'
import { security } from '../src/protection.ts'
import { details } from '../src/replaceLoan.ts'
import type { Visit } from './direct.ts'

// Read the browser branch before rollback. A successful receipt alone can hide
// an incorrect amount, destination, loan selection or permission.
export async function verified(browser: Visit, ...args: Parameters<Visit>) {
  const [stage, k, fixture] = args
  const { account, provider, pair } = k
  const position = { ...k, id: fixture?.id!, borrower: stage !== 'lender' }
  const portfolio = () => inventory(account, provider)
  const funds = () => balances(account, provider)
  const initial = ['vault', 'release', 'claim', 'reserves'].includes(stage) ? await funds() : undefined
  const start = await clients(provider, account).latest()
  const end = (start.timestamp / 86400n + 36n) * 86400n - 1n
  const prior =
    stage === 'mixed' || stage === 'groupPayment' || stage === 'instant' || stage === 'refinance'
      ? await portfolio()
      : undefined
  await browser(...args)
  switch (stage) {
    case 'renter':
    case 'pledger':
    case 'nftLender':
    case 'rentalOwner':
      assert.ok((await portfolio()).nftPositions.some(x=>x.id===fixture?.id&&x.status===0))
      break
    case 'rentalRequest':
    case 'nftLend':
    case 'rentalListing':
    case 'nftRequest': {
      const {client}=clients(provider,account)
      const holder=await client.readContract({address:collections[0],abi:erc721Abi,functionName:'ownerOf',args:[BigInt(fixture!.id!)]})
      assert.ok(isAddressEqual(holder,fixture!.other??account))
      break
    }
    case 'shortfall': {
      const state = await snapshot(position)
      assert.ok(state.cushion && state.cushion.target > 0n)
      assert.equal(state.reserve?.collateralReserve, state.cushion.target)
      break
    }
    case 'mixed': {
      const opened = (await portfolio()).loans.filter((l) => !prior!.loans.some((old) => old.id === l.id))
      assert.ok(opened[0].borrowingId && opened[0].borrowingId === opened[1].borrowingId)
      assert.deepEqual(opened.map((l) => l.rate).sort(), [500, 550])
      for (const l of opened) {
        assert.ok(l.borrower && !l.status && l.pair.id === pair.id)
        assert.equal(l.principal, units('100'))
        assert.equal(l.collateral, units('0.08'))
      }
      break
    }
    case 'groupPayment': {
      const group = prior!.loans.find((l) => l.id === position.id)!.borrowingId
      assert.ok(group)
      const members = prior!.loans.filter((l) => l.borrowingId === group)
      assert.equal(members.length, 2)
      const after = await portfolio()
      for (const l of members) assert.equal(after.loans.find((x) => x.id === l.id)?.status, 1)
      break
    }
    case 'welcome':
      assert.equal((await walletTerms(account, provider)).kind, 'current')
      break
    case 'privateOffer':
      assert.equal((await portfolio()).loans.length,0)
      break
    case 'backup':
      break // No writes. Playwright checks the signed proof.
    case 'recovery': {
      const state = await security(account, account, provider)
      assert.ok(state && isAddressEqual(state.backup[1], fixture!.other!) && state.backup[2] > start.timestamp)
      break
    }
    case 'limits': {
      const { caps, old } = await details(position)
      assert.ok(caps.enabled)
      assert.equal(caps.maxRateBps, Number(old.interestRateBps))
      assert.equal(caps.maxNewExpiry, end)
      break
    }
    case 'marketAccess':
      assert.equal((await settings(account,provider)).strict,true)
      break
    case 'positions': {
      const config = (await snapshot(position)).group?.instructions
      assert.equal(config?.topUpTriggerHf, units('1.2'))
      assert.equal(config?.topUpTargetHf, units('1.4'))
      assert.ok(!config.payInterest && !config.repayAtDue)
      break
    }
    case 'instruction':{
      const loan=(await portfolio()).loans.find(l=>l.id===position.id)!
      assert.equal((await manage(loan)).instruction?.[1],true)
      break
    }
    case 'listing': {
      const sale = await clients(provider,account).client.readContract({address:diamond,abi:parseAbi(['function getLoanSaleOffer(uint256) view returns(uint256)']),functionName:'getLoanSaleOffer',args:[BigInt(position.id)]})
      assert.ok(sale>0n)
      break
    }
    case 'sell': {
      const loan=(await portfolio()).loans.find(x=>x.id===position.id)
      assert.equal(loan,undefined)
      const ownership=await clients(provider,account).client.readContract({address:diamond,abi:portfolioAbi,functionName:'getLoanDetails',args:[BigInt(position.id)]}) as {lenderTokenId:bigint;status:number}
      assert.equal(ownership.status,0)
      const owner=await clients(provider,account).client.readContract({address:deployments[networkId].positionNFT as Address,abi:erc721Abi,functionName:'ownerOf',args:[ownership.lenderTokenId]})
      assert.ok(isAddressEqual(owner,fixture!.other!))
      break
    }
    case 'elapsed': {
      const current=(await portfolio()).loans.find(x=>x.id===position.id)
      assert.ok(current&&[2,4,5].includes(current.status))
      break
    }
    case 'overdue':
    case 'grace':
      assert.equal((await portfolio()).loans.find(l=>l.id===position.id)?.status,0)
      break
    case 'lender': {
      const caps = (await snapshot(position)).loan!.lc
      assert.ok(caps.enabled)
      assert.equal(caps.minRateBps, 400)
      assert.equal(caps.maxRateBps, 600)
      assert.equal(caps.maxNewExpiry, end)
      break
    }
    case 'rules':
      assert.ok((await permission(k, fixture!.ruleSlot!)).consent.fills)
      break
    case 'returns':
    case 'datedRule':
    case 'createRule': {
      const { rules } = await automatic({ ...k, coin: 'mUSDC' })
      const rule = rules.find(
        (r) => isAddressEqual(r.collateralAsset, assets.WETH) && (stage !== 'returns' || r.slot === fixture?.ruleSlot),
      )
      assert.ok(rule)
      if (stage === 'returns') assert.ok(rule.again)
      else {
        assert.equal(rule.maxExposure, units('100'))
        assert.equal(rule.minFillAmount, units('100'))
        assert.equal(Number(rule.minRateBps), 550)
        assert.equal(Number(rule.maxDurationDays), 3)
        assert.equal(rule.lendUntil, stage === 'datedRule' ? (start.timestamp / 86400n + 4n) * 86400n - 1n : 0n)
        if (stage === 'datedRule') assert.equal(rule.again, false)
        assert.ok(rule.acceptsProRata)
      }
      break
    }
    case 'post':
    case 'request': {
      const { orders } = await portfolio()
      if (stage === 'request') {
        assert.equal(orders.length, 0)
        break
      }
      assert.equal(orders.length, 1)
      const [order] = orders
      assert.ok(order.lender && order.pair.id === pair.id)
      assert.equal(order.open, units('100'))
      const offer = (await clients(provider, account).client.readContract({
        address: diamond,
        abi: portfolioAbi,
        functionName: 'getOfferDetails',
        args: [BigInt(order.id)],
        blockTag: 'latest',
      })) as Offer
      assert.equal(Number(offer.interestRateBps), 500)
      assert.equal(Number(offer.durationDays), 3)
      assert.equal(offer.dueBy, 0n)
      assert.equal(offer.expiresAt, (start.timestamp / 86400n + 1n) * 86400n)
      assert.equal(offer.expiresAt - 1n + offer.durationDays * 86400n, (start.timestamp / 86400n + 4n) * 86400n - 1n)
      assert.equal(offer.collateralAmount, units('0.08'))
      break
    }
    case 'vault':
    case 'release':
    case 'claim':
    case 'reserves': {
      const after = await funds()
      const coin = stage === 'claim' ? 'WETH' : 'mUSDC'
      const token = (s: typeof after) => s.tokens.find((t) => t.coin === coin)!
      const delta = token(after).wallet - token(initial!).wallet
      if (stage === 'claim') {
        assert.equal(delta, 0n)
        assert.equal(token(after).free, token(initial!).free + units('0.08'))
        assert.ok(!(await portfolio()).loans.some((l) => l.id === position.id && l.borrower))
      } else if (stage === 'reserves') {
        assert.equal(delta, -units('10'))
        assert.equal(token(after).free, token(initial!).free + units('10'))
        assert.equal((await snapshot(position)).reserve?.paymentReserve ?? 0n, 0n)
      } else if (stage === 'vault') {
        assert.equal(delta, 0n)
        assert.ok(
          after.queue.some((r) => r.amount === units('10') && r.coin === coin && r.releaseAt > after.timestamp),
        )
      } else {
        assert.equal(delta, units('10'))
        assert.equal(after.queue.length, 0)
      }
      break
    }
    case 'payoff':
    case 'repay': {
      const loan = (await portfolio()).loans.find((l) => l.id === position.id && l.borrower)
      assert.equal(loan?.status, stage === 'repay' ? 0 : 1)
      if (stage === 'repay') assert.equal(loan.principal, units('80'))
      else assert.ok(loan.pending)
      break
    }
    case 'atomic':
    case 'instant':
    case 'refinance': {
      const loans = (await portfolio()).loans.filter(
        (l) =>
          !prior?.loans.some((old) => old.id === l.id) && l.status === 0 && l.borrower === (stage !== 'refinance'),
      )
      assert.equal(loans.length, stage === 'atomic' ? 2 : 1)
      for (const loan of loans) {
        assert.equal(loan.pair.id, pair.id)
        assert.equal(loan.principal, units('100'))
        assert.equal(loan.collateral, units('0.08'))
        if (stage === 'refinance') assert.equal(loan.offerId, position.id)
        assert.equal(
          loan.rate,
          stage === 'atomic'
            ? fixture!.orders!.find((o) => o.id === loan.offerId)?.rate
            : stage === 'instant'
              ? 550
              : 450,
        )
      }
      break
    }
    default:
      throw Error('Missing postcondition for ' + stage)
  }
  console.log('Verified browser branch', stage)
}
