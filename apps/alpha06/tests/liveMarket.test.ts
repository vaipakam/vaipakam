import test from 'node:test'
import assert from 'node:assert/strict'
import { relevant } from '../src/marketPush.ts'

test('only public market changes from Base Sepolia request a refresh', () => {
  const signal = { t: 'invalidate', chainId: 84532, keys: ['activity.appended'] }
  assert.equal(relevant(JSON.stringify(signal)), true)
  for (const row of [null, { ...signal, chainId: 1 }, { ...signal, keys: ['notification.created'] }, { ...signal, t: 'hello' }])
    assert.equal(relevant(JSON.stringify(row)), false)
  assert.equal(relevant('{'), false)
})

import { provisional } from '../src/provisional.ts'
test('replace tentative events on reorg, reject stale and cross-chain rows and dedupe logs', () => {
  const e = { chainId:84532, final:false, txHash:'0x'+'ab'.repeat(32), logIndex:0, blockNumber:11, kind:'OfferAccepted', offerId:2 }
  const p = { readAt:1000, finalThrough:10, throughBlock:12, complete:false, events:[e,e,{...e,chainId:1,logIndex:1}] }
  assert.deepEqual(provisional(p,1001)?.changes,[{kind:'order',id:2n}])
  assert.equal(provisional(p,1001)?.items.length,1)
  assert.equal(provisional(p,1121), undefined)
  assert.equal(provisional({...p,finalThrough:11},1001)?.items.length,0)
  assert.equal(provisional({...p,events:[]},1001)?.items.length,0)
})

test('a modification requires the wallet to reach the latest affected block', () => {
  const e = { chainId:84532, final:false, txHash:'0x'+'ab'.repeat(32), logIndex:0, blockNumber:11, kind:'OfferModified', offerId:2 }
  const preview = provisional({ readAt:1000, finalThrough:10, throughBlock:12, complete:true,
    events:[e,{...e,logIndex:1,blockNumber:12}] },1001)
  assert.equal(preview?.minimum,12n)
  assert.deepEqual(preview?.changes,[{kind:'order',id:2n}])
})
