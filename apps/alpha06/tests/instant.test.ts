import test from 'node:test'
import assert from 'node:assert/strict'
import { instantArgs, fullQuote, instantBlock, requiredValue, type Preview } from '../src/instantPlan.ts'
import { pairs, assets, symbol } from '../src/model.ts'
const pair = pairs.find((p) => p.id === 'mUSDC-WETH')!
const t = { stamp:{line:8000,discount:500}, pair, days: 3, amount: 100n, collateral: 80n, apr: 600 }
const source = { owner: '0x0000000000000000000000000000000000000001' as const, slot: 2 }
const fill = { amount: 100n, collateral: 80n, rateBps: 570n, loanId: 0n, sourceIndex: 0n }
test('wrapped test ETH and the mock are distinct markets', () => {
  assert.equal(symbol(assets.WETH), 'WETH')
  assert.notEqual(assets.WETH, assets.mWETH)
  assert.equal(instantBlock(true, true, true), undefined)
  for (const bits of [
    [false, true, true],
    [true, false, true],
    [true, true, false],
  ])
    assert.ok(instantBlock(bits[0], bits[1], bits[2]))
})
test('one exact fixed-term slot with the principal floor and short expiry', () => {
  const [req, slots] = instantArgs(t, source, 500n)
  assert.equal(req.minLiquidationLtvBps,8000)
  assert.equal(req.maxLiqDiscountBps,500)
  assert.throws(()=>instantArgs({...t,stamp:undefined},source,500n),/Liquidation/)
  assert.equal(req.minTotal, req.amountWanted)
  assert.equal(req.maxRateBps, 600n)
  assert.equal(req.termDays, 3)
  assert.equal(req.validUntil, 500n)
  assert.equal(req.rateFarFromAverageAcknowledged, false)
  assert.equal(req.allowsPartialRepay, true)
  assert.deepEqual(slots, [{ ...source, kind: 0, offerId: 0n }])
  for (const patch of [{ apr: -1 }, { amount: 0n }, { days: 366 }, { days: 0 }, { collateral: 0n }])
    assert.throws(() => instantArgs({ ...t, ...patch }, source, 500n))
})
test('verify vault and wallet split, refuse skipped, partial, wrong-source and over-limit quotes', () => {
  assert.deepEqual(fullQuote(t, [[fill], [], 100n, 30n, 50n]), { rate: 570, vault: 30n, wallet: 50n })
  const failures: Preview[] = [
    [[fill], [{}], 100n, 30n, 50n],
    [[], [], 0n, 0n, 0n],
    [[fill], [], 99n, 30n, 50n],
    [[fill], [], 100n, 30n, 49n],
    ...[{ amount: 99n }, { collateral: 81n }, { rateBps: 601n }, { sourceIndex: 1n }].map(
      (p) => [[{ ...fill, ...p }], [], 100n, 30n, 50n] as Preview,
    ),
  ]
  for (const p of failures) assert.equal(fullQuote(t, p), undefined)
})
test('round lender collateral up before checking the protocol floor', () => {
  const debt = 100n * 10n ** 18n
  const floor = 62500000000000000n
  const collateral = (cap: number) => (requiredValue(debt, cap) + 2999n) / 3000n
  assert.ok(collateral(6000) < floor)
  assert.ok(collateral(4500) >= floor)
  assert.equal(requiredValue(1n, 6000), 2n)
})

import { matchesInstantReceipt, observeInstant, submission } from '../src/instantPending.ts'
test('zero-interest fills keep the zero cap at submission', () => {
  const q = fullQuote(t, [[{ ...fill, rateBps: 0n }], [], 100n, 0n, 80n])
  assert.equal(q?.rate, 0)
  assert.equal(instantArgs({ ...t, apr: q!.rate }, source, 10n)[0].maxRateBps, 0n)
})
test('only a settled receipt for the original wallet, deployment and hash matches', () => {
  const hash = '0x1234'
  const receipt = { transactionHash: hash, from: source.owner, to: assets.WETH, status: 'success' } as const
  const matches = (r: Parameters<typeof matchesInstantReceipt>[0]) =>
    matchesInstantReceipt(r, hash, source.owner, assets.WETH)
  assert.ok(matches(receipt))
  assert.ok(matches({ ...receipt, status: 'reverted' }))
  assert.equal(matches({ ...receipt, transactionHash: '0x00' }), false)
  assert.equal(matches({ ...receipt, from: assets.mUSDC }), false)
  assert.equal(matches({ ...receipt, to: null }), false)
  assert.equal(matches({ ...receipt, to: assets.mUSDC }), false)
  assert.equal(matches({ ...receipt, status: undefined as never }), false)
})
test('a lost receipt blocks another instant request for this wallet until reconciled', () => {
  const record = submission(source.owner, assets.WETH)
  const hash = ('0x' + '1'.repeat(64)) as `0x${string}`
  const seen: (string | undefined)[] = []
  const stop = observeInstant(() => seen.push(record.read()?.hash))
  record.save({ hash, nonce: 12 })
  const reopened = submission(source.owner, assets.WETH)
  assert.throws(reopened.assertClear)
  submission(assets.mUSDC, assets.WETH).assertClear()
  reopened.clear('0x00')
  assert.deepEqual(record.read(), { hash, nonce: 12 })
  reopened.clear(hash)
  record.assertClear()
  stop()
  assert.deepEqual(seen, [hash, undefined])
})

import { instantPlan, comparePlans } from '../src/instantPlan.ts'
test('compare complete routes by borrower cost before using Auto-lend as a tie-break', () => {
  const terms = { ...t, amount: 10000000n }
  const direct = { ...source, offerId: 9n }
  const settings = [20n, 30n, 0n]
  const plan = (s: typeof source, rate: bigint) =>
    instantPlan(
      terms,
      [s],
      [[{ ...fill, amount: terms.amount, rateBps: rate }], [], terms.amount, 0n, 80n],
      settings,
    )!
  assert.ok(comparePlans(plan(direct, 500n), plan(source, 550n)) < 0)
  assert.ok(comparePlans(plan(source, 500n), plan(direct, 500n)) < 0)
  const [, args] = instantArgs(terms, direct, 999n)
  assert.equal(args[0].kind, 1)
  assert.equal(args[0].offerId, 9n)
})
test('mixed allocation preserves each term, weighted rate and total collateral or refuses', () => {
  const sources = [{ ...source, offerId: 1n }, source]
  const fills = [
    { ...fill, amount: 40n, collateral: 32n, rateBps: 500n },
    { ...fill, sourceIndex: 1n, amount: 60n, collateral: 48n, rateBps: 550n },
  ]
  const settings = [20n, 30n, 0n]
  const preview: Preview = [fills, [], 100n, 0n, 80n]
  const plan = instantPlan(t, sources, preview, settings)!
  assert.equal(plan.apr, 530)
  assert.equal(plan.rate, 550)
  assert.equal(plan.auto, 60n)
  assert.equal(instantPlan(t, [source, source], preview, settings), undefined)
  assert.equal(instantPlan(t, sources, [fills, [], 100n, 0n, 79n], settings), undefined)
  assert.equal(instantPlan(t, sources, [fills, [{}], 100n, 0n, 80n], settings), undefined)
  assert.equal(instantPlan({ ...t, apr: 549 }, sources, preview, settings), undefined)
})

import { coversPostedCollateral } from '../src/instantPlan.ts'
test('exclude undercollateralized offers before comparing their rates with slots', () => {
  const order = { amountMax: 100n, collateralAmount: 200n }
  assert.equal(coversPostedCollateral(order, fill), false)
  assert.equal(coversPostedCollateral(order, { ...fill, collateral: 200n }), true)
  assert.equal(coversPostedCollateral(order, { ...fill, amount: 40n }), true)
  assert.equal(coversPostedCollateral(order, { ...fill, amount: 41n }), false)
  assert.equal(coversPostedCollateral({ ...order, amountMax: 0n }, { ...fill, amount: 40n }), false)
  assert.equal(coversPostedCollateral({ ...order, amountMax: 3n }, { amount: 1n, collateral: 66n }), true)
})

import { withinPostedRange } from '../src/instantPlan.ts'
test('respect live principal minimum, remaining capacity and all-or-nothing restrictions', () => {
  const offer = { amount: 100n, amountMax: 200n, amountFilled: 50n, fillMode: 0 }
  assert.equal(withinPostedRange(offer, 50n), false)
  assert.ok(withinPostedRange(offer, 100n))
  assert.ok(withinPostedRange(offer, 150n))
  assert.equal(withinPostedRange(offer, 151n), false)
  const whole = { ...offer, fillMode: 1, amountFilled: 0n, amountMax: 100n }
  assert.ok(withinPostedRange(whole, 100n))
  assert.equal(withinPostedRange({ ...whole, amountFilled: 1n }, 100n), false)
})

import { postedReady } from '../src/instantPlan.ts'
test('refuse guarded, unknown and unaged offers before ranking and on refresh', () => {
  assert.ok(postedReady(0, 10n, 5n, 15n))
  assert.ok(postedReady(0, 0n, 5n, 1n))
  assert.equal(postedReady(0, 10n, 5n, 14n), false)
  for (const refusal of [1, 2, 3, 4, 5, 6, 7, 99]) assert.equal(postedReady(refusal, 0n, 5n, 15n), false)
})

import { firstVerified } from '../src/instantPlan.ts'
test('a stale direct acceptance cannot hide another plan or switch signed sources', async () => {
  const seen: string[] = []
  const prepare = async (route: string) => {
    seen.push(route)
    if (route === 'mixed') throw Error('Live collateral changed')
    return route
  }
  assert.equal(await firstVerified(['mixed', 'slot', 'other'], prepare), 'slot')
  assert.deepEqual(seen, ['mixed', 'slot'])
  await assert.rejects(firstVerified(['mixed'], prepare), /Live collateral changed/)
  assert.deepEqual(seen, ['mixed', 'slot', 'mixed'])
})

import { mixedParts } from '../src/instantPlan.ts'
test('only a distinct direct and instant receipt pair offers grouping in either order', () => {
  const direct = { loanId: 3n, borrowingId: 0n }
  const slot = { loanId: 4n, borrowingId: 5n }
  for (const loans of [
    [direct, slot],
    [slot, direct],
  ])
    assert.deepEqual(mixedParts(loans), { direct: 3n, auto: 4n, group: 5n })
  for (const loans of [[slot], [direct, direct], [slot, slot], [direct, { ...slot, loanId: 3n }]])
    assert.equal(mixedParts(loans), undefined)
})

import { missingCheckpoint } from '../src/instantPlan.ts'
import { toFunctionSelector } from 'viem'
test('only the missing pair checkpoint refusal explains the two-hour gate', () => {
  assert.ok(missingCheckpoint([{reason:toFunctionSelector('IntentPairNoCheckpoint(address,address)')}]))
  assert.equal(missingCheckpoint([null, {reason:'0x12345678'}, {}]),false)
})

import { sourceLists, sameFills, jointRate } from '../src/instantPlan.ts'
test('source search respects the live fill limit and only joint quotes prove coverage', () => {
  const rows = [40n,60n,75n].map((amount,slot)=>({source:{...source,slot},fill:{...fill,amount}}))
  assert.deepEqual(sourceLists(rows,100n,1),[])
  assert.ok(sourceLists(rows,100n,2).every(x=>x.length===2))
  assert.ok(sourceLists(rows,100n,3).some(x=>x.length===3))
  const sources=rows.slice(0,2).map(x=>x.source)
  const fills=rows.slice(0,2).map(({fill},i)=>({...fill,sourceIndex:BigInt(i),collateral:i?48n:32n}))
  assert.equal(instantPlan(t,sources,[fills,[],99n,0n,80n],[20n,30n,0n]),undefined)
  assert.ok(instantPlan(t,sources,[fills,[],100n,30n,50n],[20n,30n,0n]))
  assert.equal(jointRate(fills),Number(fills[0].rateBps))
  const mixed = [{...fills[0],rateBps:550n},{...fills[1],rateBps:650n}]
  assert.equal(jointRate(mixed),undefined)
  assert.deepEqual(sourceLists(mixed.map((fill,i)=>({fill,source:sources[i]})),100n,2),[])
  assert.ok(sameFills(fills,fills))
  for (const patch of [{amount:59n},{collateral:47n},{sourceIndex:0n},{rateBps:580n}])
    assert.equal(sameFills([fills[0],{...fills[1],...patch}],fills),false)
})

import { verifiedChoices } from '../src/instantPlan.ts'
test('compare the first verified route per type and size, without substituting a failed candidate', async () => {
  const order = {...source,offerId:7n}
  const rows = [[source],[source],[source],[order],[source,order],[source,{...source,slot:4}]]
    .map((sources,id)=>({sources,id}))
  const attempts: number[] = []
  const results = await verifiedChoices(rows,async row => {
    attempts.push(row.id)
    if (!row.id) throw Error('stale')
    return row.id
  })
  assert.deepEqual(results,[1,3,4,5])
  assert.deepEqual(attempts,[0,1,3,4,5])
  await assert.rejects(verifiedChoices(rows,async()=>{throw Error('unavailable')}),/unavailable/)
})

import { settledSplit } from '../src/instantPlan.ts'
test('mined native allocations can shift only within verified sources, totals, rounding and common APR', () => {
  const reviewed = [0n,1n].map(sourceIndex=>({...fill,sourceIndex,amount:50n,collateral:40n}))
  const first = {...fill,loanId:10n,borrowingId:7n}
  const summary = {borrowingId:7n,totalBorrowed:100n,collateralLocked:80n,loansOpened:1n,skipped:[]}
  assert.ok(settledSplit(t,reviewed,[first],summary))
  assert.ok(settledSplit(t,reviewed,[{...first,sourceIndex:1n}],{...summary,skipped:[{sourceIndex:0n}]}))
  const legs = [{...first,amount:39n,collateral:31n},{...first,loanId:11n,sourceIndex:1n,amount:61n,collateral:49n}]
  const two = {...summary,loansOpened:2n}
  assert.ok(settledSplit(t,reviewed,legs,two))
  for(const change of [{amount:62n},{rateBps:571n},{loanId:10n},{borrowingId:1n},{sourceIndex:0n},{sourceIndex:3n},{collateral:50n}])
    assert.equal(settledSplit(t,reviewed,[legs[0],{...legs[1],...change}],two),false)
  for (const change of [{totalBorrowed:101n},{collateralLocked:81n},{loansOpened:2n},{skipped:[{sourceIndex:0n}]}])
    assert.equal(settledSplit(t,reviewed,[first],{...summary,...change}),false)
})
