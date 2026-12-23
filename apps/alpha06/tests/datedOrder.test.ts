import test from 'node:test'
import assert from 'node:assert/strict'
import {currentOrders, supportedDate} from '../src/datedOrder.ts'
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

import {dueWindow,checkWindow} from '../src/datedOrder.ts'
import {post} from '../src/protocol.ts'
import {pairs} from '../src/model.ts'

test('dated posts name only the date and never extend the funding window',()=>{
 const deadline=dueWindow('2028-02-29')!
 const now=BigInt(deadline.dueBy-3*86400)
 const trade={deadline,pair:pairs[0],amount:100n,collateral:10n,rate:500,days:3,limit:true,lend:false}
 const stamp={line:7500,discount:0}
 const params=post(trade,now,false,stamp)
 assert.equal(params.durationDays,0n)
 assert.equal(params.dueBy,BigInt(deadline.dueBy))
 assert.equal(params.expiresAt,params.dueBy-86400n)
 assert.equal(dueWindow('2027-02-29'),undefined)
 assert.throws(()=>post({...trade,lend:true},now,false,stamp))
 assert.throws(()=>post(trade,now+1n,false,stamp))
 assert.throws(()=>checkWindow(deadline.dueBy,deadline.expiry,1,BigInt(deadline.expiry-60),60n))
 assert.equal(post({...trade,deadline:undefined},now,false,stamp).durationDays,3n)
})
