import { createRequire } from 'node:module'
import type { Abi } from 'viem'
import test from 'node:test'
import assert from 'node:assert/strict'
import {currentOrders, supportedDate, dueWindow, checkWindow, maxOfferDurationDays} from '../src/datedOrder.ts'
import {assets,quote,type Listing} from '../src/model.ts'

const order = {chainId:84532,offerType:1,offerId:88,lendingAsset:assets.mUSDC,collateralAsset:assets.mWETH,
  amount:'5',amountMax:'5',amountFilled:'0',collateralAmount:'2',assetType:0,collateralAssetType:0,
  status:'active',makerTerms:{state:'current'},durationDays:90,dueBy:259300,expiresAt:172900} as Listing

test('one active request ages across whole days even without a new feed',()=>{
 const row=quote(order,100)!
 assert.equal(row.days,3)
 assert.equal(currentOrders([row],101)[0].days,2)
 assert.equal(currentOrders([row],86501)[0].days,1)
 assert.deepEqual(currentOrders([row],172900),[])
 assert.equal(row.days,3)
})
test('unverified dates and unsupported vehicles never use stored dated days',()=>{
 for(const override of [{dueBy:null},{dueBy:undefined},{dueBy:-1},{dueBy:1.5},{expiresAt:0},{expiresAt:172901},{offerType:0},{assetType:1},{collateralAssetType:1}]){
  assert.equal(supportedDate({...order,...override}),false)
 }
 assert.equal(quote({...order,dueBy:0},101)?.days,90)
})

test('dated posts name only the date and never extend the funding window',()=>{
 const deadline=dueWindow('2028-02-29')!
 const now=BigInt(deadline.dueBy-3*86400)
 checkWindow(deadline.dueBy,deadline.expiry,3,now)
 assert.equal(deadline.expiry,deadline.dueBy-86400)
 assert.equal(dueWindow('2027-02-29'),undefined)
 assert.throws(()=>checkWindow(deadline.dueBy,deadline.expiry,3,now+1n))
 assert.throws(()=>checkWindow(deadline.dueBy,deadline.expiry,1,BigInt(deadline.expiry-60),60n))
})

test('the network term limit follows the named output even when another uint is appended', () => {
  const config = createRequire(import.meta.url)('@vaipakam/contracts/abis/ConfigFacet.json') as Abi
  const bundle = config.find(item => item.type === 'function' && item.name === 'getProtocolConfigBundle')
  assert.ok(bundle?.type === 'function')
  const values = bundle.outputs.map(o => o.name === 'maxOfferDurationDays' ? 45n : 1n)
  assert.equal(maxOfferDurationDays(config, values), 45n)
  const extended = {...bundle, outputs:[...bundle.outputs, {name:'otherLimit',type:'uint256'}]}
  assert.equal(maxOfferDurationDays([extended], [...values, 999n]), 45n)
  assert.equal(maxOfferDurationDays([extended], values), undefined)
  assert.equal(maxOfferDurationDays([], values), undefined)
  assert.equal(maxOfferDurationDays([ {...bundle, outputs:[{name:'otherLimit',type:'uint256'}]} ], [999n]), undefined)
  assert.equal(maxOfferDurationDays(config, values.map(String)), undefined)
})

test('shortening funding preserves the repayment deadline and never rolls overnight', () => {
  const date = '2026-12-30'
  const midnight = Date.parse('2026-12-24T00:00:00Z') / 1000
  const standard = dueWindow(date)!
  const early = dueWindow(date, midnight)!
  assert.equal(standard.expiry, standard.dueBy - 86400)
  assert.deepEqual(early, {dueBy: standard.dueBy, expiry: midnight})
  assert.equal(dueWindow(date, standard.expiry + 1), undefined)
  assert.equal(dueWindow(date, 0), undefined)
  checkWindow(early.dueBy, early.expiry, 7, BigInt(midnight - 60))
  assert.throws(() => checkWindow(early.dueBy, early.expiry, 7, BigInt(midnight - 60), 60n))
  assert.throws(() => checkWindow(early.dueBy, early.expiry, 6, BigInt(midnight)))
})
