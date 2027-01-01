import test from 'node:test'
import assert from 'node:assert/strict'
import { projectedCap, permittedOpening, allocate, routeStep, summarize, routeBlocker } from '../src/routing.ts'
import { pairs } from '../src/model.ts'
const query = {
  lend: false,
  pair: pairs[0].id,
  account: 'alice',
  amount: 3000000n,
  collateral: 30n,
  days: 30,
  apr: 600,
}
const settings = [20n, 30n, 0n]
function offer(id: number, amount: number, rate = 500) {
  return {
    id,
    pair: query.pair,
    owner: 'lender' + id,
    lender: true,
    direct: BigInt(amount) * 100000n,
    open: BigInt(amount) * 100000n,
    collateral: BigInt(amount),
    pro: true,
    partial: true,
    filled: false,
    days: 30,
    rate,
    expiry: 200,
  }
}
const a = offer(1, 12, 475),
  b = offer(2, 18, 525)
test('plans exact principal with per-loan fees, weighted APR and separate reviews', () => {
  const p = allocate([a, b], query, 100, settings)!
  assert.equal(p.amount, query.amount)
  assert.equal(p.apr, 505)
  assert.equal(p.cost, 6000n + 4684n + 7767n)
  assert.equal(p.collateral, 30n)
  const t = routeStep(pairs[0], p.orders, 1)
  assert.equal(t.take, b)
  assert.equal(t.amount, b.direct)
  assert.equal(t.route?.index, 1)
})
test('enforces combined collateral, compatibility, direct eligibility and unique orders', () => {
  for (const patch of [
    { owner: 'ALICE' },
    { pair: 'other' },
    { days: 29 },
    { filled: true },
    { pro: false },
    { partial: false },
    { rate: 601 },
    { expiry: 100 },
    { lender: false },
    { id: 1 },
    { collateral: 19n },
  ]) {
    assert.equal(allocate([a, { ...b, ...patch }], query, 100, settings), undefined)
  }
  assert.equal(allocate([a, b], { ...query, account: undefined }, 100, settings), undefined)
  assert.equal(allocate([a, b], { ...query, amount: 2999999n }, 100, settings), undefined)
})
test('finds three legs when a greedy first offer strands a remainder, prefers one loan for equal cost', () => {
  const rows = [offer(1, 14, 200), offer(2, 10), offer(3, 10), offer(4, 10)]
  assert.deepEqual(
    allocate(rows, query, 100, settings)?.orders.map((o) => o.id),
    [2, 3, 4],
  )
  assert.equal(allocate([...rows, offer(5, 30)], query, 100, [0n, 30n, 0n])?.orders.length, 1)
})
test('compares total cost including longer terms and aggregates current principal', () => {
  const long = { ...offer(3, 30, 450), days: 100 }
  assert.equal(allocate([a, b, long], query, 100, settings)?.orders.length, 2)
  assert.deepEqual(
    summarize([
      { principal: 2n, rate: 500, collateral: 1n },
      { principal: 3n, rate: 550, collateral: 5n },
    ]),
    { amount: 5n, apr: 530, collateral: 6n },
  )
})
test('blocks the first take for a later refusal, changed terms or a combined collateral shortfall', () => {
  const previews = [a, b].map((o) => ({
    errorCode: 0,
    effectivePrincipal: o.direct,
    collateralAmount: o.collateral,
    interestRateBps: BigInt(o.rate),
  }))
  const limits = { room: 30n, balance: 30n }
  assert.equal(routeBlocker([a, b], previews, limits), undefined)
  const waiting = routeBlocker([a, b], [previews[0], { ...previews[1], errorCode: 20 }], limits)
  assert.ok(waiting?.includes('Order #' + b.id + ' is in the waiting period'))
  assert.match(routeBlocker([a, b], previews, { ...limits, room: 29n })!, /capacity/)
  assert.match(routeBlocker([a, b], previews, { ...limits, balance: 29n })!, /wallet/)
  for (const patch of [
    { errorCode: 1 },
    { effectivePrincipal: 1n },
    { collateralAmount: 1n },
    { interestRateBps: 0n },
  ]) {
    assert.match(routeBlocker([a, b], [previews[0], { ...previews[1], ...patch }], limits)!, /cannot fill/)
  }
  assert.equal(routeBlocker([b], [previews[1]], { room: 18n, balance: 18n }), undefined)
})
test('a later loan must independently clear current opening and standing risk requirements', () => {
  const limits = { ltv: 7500n, capacity: 7500n, floor: b.collateral, amountCap: b.direct, access: 0 }
  assert.equal(permittedOpening(b, limits), true)
  for (const patch of [{ access: 1 }, { ltv: 7501n }, { floor: b.collateral + 1n }, { amountCap: b.direct - 1n }]) {
    assert.equal(permittedOpening(b, { ...limits, ...patch }), false)
  }
})
test('applies the high concentration cap starting exactly at the prior loans threshold', () => {
  const c = {
    level: 0,
    ratioX100: 0n,
    pledged: 0n,
    depthRef: 1000n,
    highX100: 1000,
    tier: 2,
    regimeCapBps: 7500n,
    loweredCapBps: 6000n,
  }
  assert.equal(projectedCap(8000n, c, 9999n), 8000n)
  assert.equal(projectedCap(8000n, c, 10000n), 6000n)
  assert.equal(projectedCap(8000n, { ...c, tier: 0 }, 10001n), 8000n)
  assert.equal(projectedCap(8000n, { ...c, regimeCapBps: 5900n }, 10001n), 8000n)
  assert.equal(projectedCap(5500n, c, 10001n), 5500n)
})

test('all two-loan complements remain searchable past the three-leg limit', () => {
  const book = Array.from({ length: 600 }, (_, i) => offer(50 + i, 1, 100))
  const plan = allocate([...book, a, b], query, 100, settings)!
  assert.equal(plan.limited, true)
  assert.deepEqual(
    plan.orders.map((x) => x.id),
    [1, 2],
  )
})
test('cost ordering includes duration and the cheapest affordable complement can differ from the lowest APR', () => {
  const expensive = { ...offer(40, 10, 200), days: 100 }
  const cheap = offer(41, 10, 450)
  const costlyCollateral = { ...offer(42, 10, 300), collateral: 11n }
  const medium = offer(43, 7, 510)
  const large = offer(44, 13, 490)
  const plan = allocate([expensive, cheap, costlyCollateral, medium, large], query, 100, settings)!
  assert.deepEqual(
    plan.orders.map((x) => x.id),
    [41, 44, 43],
  )
  assert.deepEqual(
    allocate([expensive, medium, large], query, 100, settings)?.orders.map((x) => x.id),
    [44, 43, 40],
  )
})
test('repeated sizes retain three distinct best-priced offers', () => {
  const book = Array.from({ length: 550 }, (_, i) => offer(i + 1, 10, 500 - (i % 100)))
  assert.deepEqual(
    allocate(book, query, 100, settings)?.orders.map((x) => x.id),
    [100, 200, 300],
  )
})

test('routing preference prices one avoided split and never loosens the APR limit', () => {
  const parts = [offer(4, 10), offer(5, 20)]
  const pick = (rate: number, preference: 'cost' | 'fewest' | 'balanced') =>
    allocate([...parts, offer(6, 30, rate)], query, 100, settings, preference)!.orders.length
  assert.equal(pick(505, 'cost'), 2)
  assert.equal(pick(505, 'balanced'), 1)
  assert.equal(pick(550, 'balanced'), 2)
  assert.equal(pick(550, 'fewest'), 1)
  assert.equal(pick(610, 'fewest'), 2)
})

import { busyPairs, quickMatches } from '../src/quickMatch.ts'
test('Home ranks only eligible counterparties, by APR, at most ten', () => {
  const orders = Array.from({length:12}, (_,i)=>offer(i+1,30,500+i))
  const outside = [{...orders[0],days:29},{...orders[0],owner:query.account},{...orders[0],expiry:100},
    {...orders[0],collateral:31n},{...orders[0],rate:601}]
  assert.equal(quickMatches(outside,query,100).length,0)
  assert.deepEqual(quickMatches(orders.reverse(),query,100).map(o=>o.rate),Array.from({length:10},(_,i)=>500+i))
  assert.deepEqual(quickMatches(orders,{...query,apr:0},100),[])
  const requests = orders.map(row=>({...row,lender:false}))
  const lend = {...query,lend:true,apr:505,collateral:0n}
  assert.equal(quickMatches(requests,lend,100)[0].rate,511)
  assert.deepEqual(quickMatches(requests,{...lend,days:29},100),[])
  assert.equal(busyPairs([pairs[1],pairs[0]],orders,100)[0].count,12)
  assert.equal(busyPairs(pairs,orders,200)[0].count,0)
  const open = busyPairs(pairs,[orders[0], {...orders[1], open:0n}, {...orders[2],filled:true}, {...orders[3],expiry:99}],100)
  assert.deepEqual(open[0].rows,[orders[0], {...orders[2],filled:true}])
  assert.equal(open[0].count,2)
})

import { amountFilter, initialLimits } from '../src/orderLimits.ts'
import { parse } from '../src/model.ts'
test('direct amounts use exact inclusive asset units, never the remaining order budget', () => {
  const row = {...offer(1,30),direct:parse('100'),open:parse('200')}
  const base = {...initialLimits(),coin:pairs[0].coin,low:'100',high:'100'}
  const fits = amountFilter(base).accepts
  assert.ok(fits(row))
  assert.ok(!fits({...row,direct:row.direct+1n}))
  assert.ok(!fits({...row,direct:row.direct-1n}))
  assert.ok(!fits({...row,filled:true}))
  assert.ok(!fits({...row,pair:pairs.find(p=>p.coin!==base.coin)!.id}))
  assert.ok(amountFilter(initialLimits()).accepts({...row,filled:true}))
  for (const low of ['101','0','1e2','-2','0.0000000000000000001']) {
    const result = amountFilter({...base,low})
    assert.equal(result.error,'range')
    assert.ok(!result.accepts(row))
  }
  assert.ok(amountFilter({...base,high:''}).accepts(row))
  assert.ok(amountFilter({...base,low:''}).accepts(row))
})
test('Home opens a lender ceiling or borrower exact range with matching constraints', () => {
  const home = {pair:pairs[0], lend:false, amount:'100', security:'1', apr:'5', date:'2027-01-31',complete:true}
  const now = Date.parse('2027-01-01')
  const base = initialLimits(home)
  const row = {...offer(1,30), expiry:now/1000+10,direct:parse('100'),open:parse('120')}
  const fits = amountFilter(base, 'alice', now).accepts
  assert.ok(fits(row))
  assert.ok(!fits({...row,rate:501}))
  assert.ok(!fits({...row,days:29}))
  assert.ok(!fits({...row,owner:'alice'}))
  assert.ok(!fits({...row,collateral:parse('2')}))
  assert.ok(!fits({...row,direct:parse('99')}))
  assert.equal(amountFilter(base,'alice',Date.parse(home.date)).error,'date')
  const lender = initialLimits({...home,lend:true})
  assert.equal(lender.low,'')
  assert.ok(amountFilter(lender,'alice',now).accepts({...row,lender:false,direct:parse('99')}))
})

import {homeRule} from '../src/homeRule.ts'
test('Home Auto-lend keeps the UTC deadline across funding days and requires a complete day after the wait',()=>{
 const plan=(now:string,ltv=4500,min=25n)=>homeRule(pairs[0],'2027-01-10',Date.parse(now+'Z'),100n,min,500,ltv,6000,10n,60n)
 const start=plan('2027-01-01T09:00:00')!
 assert.equal(start.continuous,false)
 assert.equal(start.days,9)
 assert.equal(start.until,BigInt(Date.parse('2027-01-10T23:59:59Z')/1000))
 assert.equal(plan('2027-01-06T09:00:00')!.days,4)
 assert.equal(plan('2027-01-06T09:00:00')!.until,start.until)
 assert.equal(plan('2027-01-09T23:58:59')!.days,1)
 assert.equal(plan('2027-01-09T23:59:00'),undefined)
 for(const ltv of [0,6001,NaN])assert.equal(plan('2027-01-02T09:00:00',ltv),undefined)
 for(const min of [0n,9n,101n])assert.equal(plan('2027-01-02T09:00:00',4500,min),undefined)
})

import { suggestedFill } from '../src/orderBook.ts'
test('Home keeps smaller loans eligible and refuses a cap below the market floor', () => {
  const plan = (cap: bigint) => homeRule(pairs[0], '2027-01-10', Date.parse('2027-01-01T00:00Z'),
    cap, suggestedFill(cap, 100n), 300, 4500, 6000, 100n, 60n)
  assert.equal(plan(95n), undefined)
  assert.equal(plan(100n)?.min, 100n)
  assert.equal(plan(250n)?.min, 100n)
  assert.equal(plan(501n)?.min, 126n)
})

import { fundingApproval } from '../src/planning.ts'
test('Add funds skips approvals for zero wallet debit and clears mismatches for positive shortfalls', () => {
  assert.equal(fundingApproval(250n,500n), 0n)
  assert.equal(fundingApproval(750n,500n), 0n)
  assert.equal(fundingApproval(500n,0n), undefined)
  assert.equal(fundingApproval(2n ** 256n - 1n,0n), undefined)
  assert.equal(fundingApproval(500n,1n), 0n)
  assert.equal(fundingApproval(0n,0n), undefined)
  assert.equal(fundingApproval(0n,125n), 125n)
  assert.equal(fundingApproval(125n,125n), undefined)
})

import { fundingOptions, type FundingBook, type FundedRule } from '../src/homeFunding.ts'
test('Home projects one funded slot per lender and filters live Due By boundaries', () => {
  const owner = '0x1111111111111111111111111111111111111111'
  const account = '0x2222222222222222222222222222222222222222'
  const rule: FundedRule = { owner, slot:0, balance:100n, couldFill:100n, maxExposure:100n,
    livePrincipal:0n, minFillAmount:50n, minRateBps:500n, maxDurationDays:3, maxInitLtvBps:5000,
    lendUntil:259201n, acceptsProRata:true, requiresKeeperAuth:false }
  const book: FundingBook = {timestamp:1n, prices:{debt:[1n,0],pledge:[1n,0]}, rules:[rule],limited:false}
  const q = {account,amount:100n, minimum:100n,collateral:200n,apr:500,dueBy:259202} as const
  const run = (patch:Partial<FundedRule>) => fundingOptions({...book,rules:[{...rule,...patch}]},q)
  assert.equal(run({}).length,1)
  for(const change of [{owner:account},{couldFill:99n},{balance:99n},{livePrincipal:1n},{minFillAmount:101n},
      {minRateBps:501n},{maxDurationDays:2},{maxInitLtvBps:4999},{lendUntil:259200n},
      {acceptsProRata:false},{requiresKeeperAuth:true}] as Partial<FundedRule>[]) assert.deepEqual(run(change),[])
  assert.equal(fundingOptions(book,{...q,dueBy:86400}).length,0)
  const shared = {...book,rules:[rule,{...rule,slot:1,minRateBps:400n,couldFill:60n}]}
  assert.deepEqual(fundingOptions(shared,q).map(x=>x.size),[100n])
  assert.deepEqual(fundingOptions(shared,{...q,minimum:50n}).map(x=>x.size),[100n])
  assert.deepEqual(fundingOptions(shared,{...q,minimum:50n,apr:400}).map(x=>x.size),[60n])
  assert.deepEqual(fundingOptions(shared,{...q,collateral:199n}),[])
})

import { potentialFunding } from '../src/homeFunding.ts'
test('displayed funding respects every minimum and never exceeds the request', () => {
  const fill = (floor: bigint, size: bigint) => ({floor, size})
  assert.equal(potentialFunding([],100n),0n)
  assert.equal(potentialFunding([fill(60n,70n),fill(60n,80n)],100n),80n)
  assert.equal(potentialFunding([fill(40n,70n),fill(60n,80n)],100n),100n)
  assert.equal(potentialFunding([fill(75n,80n),fill(50n,50n),fill(50n,50n)],100n),100n)
  assert.equal(potentialFunding([fill(25n,30n),fill(30n,40n)],100n),70n)
  assert.equal(potentialFunding([fill(10n,100n),fill(20n,100n)],100n),100n)
})

import { fundingAllowed } from '../src/homeFunding.ts'
test('a lender must always be able to open loans and only needs pair access while gated', () => {
  for (const gated of [true, false]) {
    assert.equal(fundingAllowed(true, false, gated, true), false)
    assert.equal(fundingAllowed(false, true, gated, true), false)
    assert.equal(fundingAllowed(true, true, gated, true), true)
    assert.equal(fundingAllowed(true, true, gated, false), !gated)
  }
})

import { slotReady } from '../src/homeFunding.ts'
test('even aged rules wait for the on-chain post-pause deadline', () => {
  assert.equal(slotReady([5000n, true], 6000n), false)
  assert.equal(slotReady([5000n, false], 4999n), false)
  assert.equal(slotReady([5000n, false], 5000n), true)
})

import { requestBundle } from '../src/multiLoan.ts'
test('direct combinations enforce the ceiling on each part before averaging', () => {
  const rows = [offer(1,15,500),offer(2,15,600)]
  assert.equal(allocate(rows,{...query,apr:550},100,settings),undefined)
  assert.equal(allocate(rows,query,100,settings)?.apr,550)
  assert.equal(allocate(rows,{...query,collateral:29n},100,settings),undefined)
})
test('compare whole requests by weighted rate then count within lender limits', () => {
  const q = {...query,lend:true,apr:500,collateral:5n}
  const request = (id:number,size:number,rate:number) => ({...offer(id,size,rate),lender:false})
  const x = request(1,10,600), y = request(2,20,510), z = request(3,10,550), w = request(4,10,570)
  assert.equal(requestBundle([x,y],q,100)?.apr,540)
  const any = {...q,days:Infinity}
  assert.equal(requestBundle([x,y],any,100)?.apr,540)
  assert.equal(requestBundle([x,{...y,days:365}],{...any,apr:0},100)?.apr,540)
  for (const days of [0,366,Infinity,NaN])
    assert.equal(requestBundle([x,{...y,days}],any,100),undefined)
  assert.deepEqual(requestBundle([x,y,z,w],q,100)?.orders,[x,w,z])
  assert.deepEqual(requestBundle([x,y,z,w,request(9,30,590)],q,100)?.options.map(p=>p.orders.length),[1,3,2])
  assert.equal(requestBundle([x,{...y,rate:560},z,w],q,100)?.orders.length,2)
  for (const change of [{id:1},{rate:499},{days:31},{expiry:100},{owner:'Alice'},{collateral:4n},{filled:true},{pair:'other'}])
    assert.equal(requestBundle([x,{...y,...change}],q,100),undefined)
  assert.equal(requestBundle([x,y],{...q,account:undefined},100),undefined)
  assert.equal(requestBundle([x,y],{...q,amount:q.amount-1n},100),undefined)
})

test('direct alternatives keep the lowest cost at each exact loan count and honor preferences', () => {
  const rows = [a,b,offer(3,30,590),offer(4,30,580),offer(5,10,400),offer(6,10,400),offer(7,10,400)]
  const byCost = allocate(rows,query,100,settings,'cost')!
  assert.deepEqual(byCost.options.map(p=>p.orders.length),[3,2,1])
  assert.equal(byCost.options[2].orders[0].id,4)
  assert.ok(byCost.options.every(p=>p.amount===query.amount && p.cost===p.interest+p.fee))
  assert.equal(allocate(rows,query,100,settings,'fewest')?.orders[0].id,4)
})

test('repeated small offers cannot crowd a distinct exact three-loan combination out of the shortlist', () => {
  const repeated = Array.from({ length: 600 }, (_, i) => offer(100 + i, 1, 100))
  const book = [...repeated, offer(1, 11), offer(2, 18)]
  const plan = allocate(book, query, 100, settings)
  assert.ok(plan)
  assert.deepEqual(plan.orders.map(o => o.id).sort((x, y) => x - y), [1, 2, 100])
  assert.equal(allocate(book, { ...query, collateral: 29n }, 100, settings), undefined)
  assert.equal(allocate(book, { ...query, apr: 499 }, 100, settings), undefined)
  const triple = allocate(repeated, { ...query, amount: 300000n }, 100, settings)!
  assert.equal(new Set(triple.orders.map(o => o.id)).size, 3)
})
