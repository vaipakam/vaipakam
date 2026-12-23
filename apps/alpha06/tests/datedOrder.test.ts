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
