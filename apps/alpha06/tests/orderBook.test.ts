import test from 'node:test'
import assert from 'node:assert/strict'
import { postedRange, suggestedFill, orderBounds, ladder, directGap, displayLevels } from '../src/orderBook.ts'
import type { Trade } from '../src/protocol.ts'
import type { Quote } from '../src/model.ts'
const base = { amount: 120n, collateral: 11n, rate: 525, lend: false } as Trade
test('partial orders respect the token floor and round the borrower pledge up', () => {
  assert.equal(suggestedFill(121n, 1n), 31n)
  assert.equal(suggestedFill(121n, 1n, true), 16n)
  assert.equal(suggestedFill(500n, 100n, true), 100n)
  assert.equal(suggestedFill(120n, 50n), 50n)
  assert.deepEqual(orderBounds({ ...base, limit: true, minimum: 30n }), {
    amount: 30n,
    amountMax: 120n,
    collateralAmount: 3n,
    collateralAmountMax: 11n,
    fillMode: 0,
    interestRateBps: 0n,
    interestRateBpsMax: 525n,
  })
})
test('lenders set a floor and state collateral for full size', () => {
  assert.deepEqual(orderBounds({ ...base, lend: true, limit: true, minimum: 30n }), {
    amount: 30n,
    amountMax: 120n,
    collateralAmount: 11n,
    collateralAmountMax: 11n,
    fillMode: 0,
    interestRateBps: 525n,
    interestRateBpsMax: 10000n,
  })
})
test('exact orders stay exact and ranges cannot leak into refinancing or direct takes', () => {
  assert.deepEqual(orderBounds(base), {
    amount: 120n,
    amountMax: 120n,
    collateralAmount: 11n,
    collateralAmountMax: 11n,
    fillMode: 1,
    interestRateBps: 525n,
    interestRateBpsMax: 525n,
  })
  for (const minimum of [0n, -1n, 121n]) assert.throws(() => orderBounds({ ...base, minimum }))
  assert.throws(() => orderBounds({ ...base, limit: true, refinance: 4n }))
  assert.throws(() => orderBounds({ ...base, take: {} as Quote, minimum: 30n }))
})
test('APR groups keep estimates out of cumulative direct amounts and sort by side', () => {
  const rows = [530, 511, 510].map((rate) => ({ rate, direct: 5n, open: 100n }) as Quote)
  const floors = [
    { rateBps: 512, amount: '17', atLeast: true },
    { rateBps: 501, amount: '23', atLeast: false },
  ]
  const book = ladder(rows, floors, false, 10)
  assert.deepEqual(
    book.map((g) => [g.low, g.high, g.auto, g.direct, g.cumulative]),
    [
      [501, 501, 23n, 0n, 0n],
      [510, 512, 17n, 10n, 10n],
      [530, 530, 0n, 5n, 15n],
    ],
  )
  assert.deepEqual(
    ladder(rows, floors, true, 1).map((g) => [g.low, g.auto, g.cumulative]),
    [
      [530, 0n, 5n],
      [511, 0n, 10n],
      [510, 0n, 15n],
    ],
  )
})

test('totals grow away from the gap without reversing the routing inputs', () => {
  const quotes = (rates: number[], amounts: number[]) =>
    rates.map((rate,i)=>({rate,direct:BigInt(amounts[i])}) as Quote)
  const asks = quotes([550,590,630,670,710],[20,30,40,50,60])
  const bids = quotes([250,290,330,370,410],[10,10,10,10,10])
  const offers = ladder(asks, [], false, 1)
  const requests = ladder(bids, [], true, 1)
  assert.deepEqual(displayLevels(offers,false,12).map(l=>l.cumulative),[200n,140n,90n,50n,20n])
  assert.deepEqual(displayLevels(requests,true,12).map(l=>l.cumulative),[10n,20n,30n,40n,50n])
  assert.equal(offers[0].low,550)
  assert.deepEqual(directGap(asks,bids),{ask:550,bid:410,difference:140})
  assert.equal(directGap(asks,[]) ,undefined)
  assert.equal(directGap([],bids),undefined)
  assert.equal(directGap(asks,asks.slice(0,1))?.difference,0)
  assert.equal(directGap(asks,quotes([650],[10]))?.difference,-100)
})

test('large books keep the inside levels visible when expanding either side',()=>{
  const rows=Array.from({length:150},(_,rate)=>({rate,direct:10n}) as Quote)
  const offers=ladder(rows,[],false,1)
  const requests=ladder(rows,[],true,1)
  for(const count of [12,24,156]){
    const top=displayLevels(offers,false,count)
    const bottom=displayLevels(requests,true,count)
    assert.equal(top.length,Math.min(count,150))
    assert.equal(top.at(-1)?.low,0)
    assert.equal(bottom[0].low,149)
    assert.equal(top[0].cumulative,BigInt(top.length)*10n)
    assert.equal(bottom.at(-1)?.cumulative,BigInt(bottom.length)*10n)
  }
})

test('the APR preview follows the posted bounds at basis point precision', () => {
  for (const [rate, label] of [[1, '0.01%'], [525, '5.25%'], [9999, '99.99%'], [10000, '100.00%']] as const) {
    for (const lend of [true, false]) {
      const trade = { ...base, lend, rate, limit: true }
      const bounds = orderBounds(trade)
      assert.equal(bounds.interestRateBps, lend ? BigInt(rate) : 0n)
      assert.equal(bounds.interestRateBpsMax, lend ? 10000n : BigInt(rate))
      const ceiling = rate === 10000 ? '100%' : label
      assert.equal(postedRange(trade), lend ? label + '–100%' : '0%–' + ceiling)
    }
  }
})

import { feeMinimum } from '../src/orderBook.ts'
test('fee-based suggestions use 10 bps, honor both floors and never silently require the entire amount', () => {
  assert.equal(feeMinimum(1000000n,100000n,200n),200000n)
  assert.equal(feeMinimum(1000000n,250000n,200n),250000n)
  assert.equal(feeMinimum(1000001n,1n,1n),125001n)
  for (const fee of [-1n,0n,1000n,2000n]) assert.equal(feeMinimum(1000000n,100000n,fee),undefined)
  assert.equal(feeMinimum(10n,10n,1n),undefined)
})
