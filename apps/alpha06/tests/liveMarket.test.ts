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

import { positionSignal } from '../src/provisional.ts'
test('the lender sees a verified opening despite a later acceptance or payment for the same loan', () => {
  const lender = '0x' + 'ab'.repeat(20)
  const e = {chainId:84532, final:false, blockNumber:21, kind:'LoanInitiated', offerId:58, loanId:33,
    txHash:'0x'+'ef'.repeat(32), logIndex:3, amount:'115', args:{principal:'115',lender}}
  const p = {readAt:1000, finalThrough:20, throughBlock:22, complete:true, events:[
    {...e,kind:'PartialRepaid',blockNumber:22,logIndex:5,args:{}},
    {...e,kind:'OfferAccepted',logIndex:4,args:{}},e]}
  const data = provisional(p,1001)!
  assert.deepEqual(data.changes.find(c => c.kind==='loan')?.opening,{block:21n,principal:115n})
  assert.equal(positionSignal(data.items,lender,[],[]).minimum,21n)
  assert.equal(positionSignal(data.items,'other',[{id:33}],[]).minimum,22n)
  assert.deepEqual(positionSignal(data.items,'other',[],[]),{signal:'',minimum:0n})
  assert.equal(provisional({...p,readAt:1001},1002)?.revision,data.revision)
  assert.notEqual(provisional({...p,events:[]},1002)?.revision,data.revision)
  assert.equal(provisional({...p,events:[{...e,amount:'999'}]},1002)?.changes.find(c=>c.kind==='loan')?.opening,undefined)
})

import { readQueue } from '../src/readQueue.ts'
test('fifteen selected networks share up to three reads and cancel obsolete work', async () => {
  const c = new AbortController()
  const calls: number[] = []
  const finish: (()=>void)[] = []
  const queue = readQueue<number>(c.signal, async id => {
    calls.push(id)
    await new Promise<void>(resolve => finish.push(resolve))
  })
  queue(Array.from({length:15},(_,i)=>i))
  queue([0,1,2,3])
  assert.deepEqual(calls,[0,1,2])
  finish[0]()
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(calls,[0,1,2,3])
  c.abort()
  finish.forEach(f=>f())
  queue([2])
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,4)
})
test('completed reads allow independent retries',async()=>{
  const calls:number[]=[]
  const queue=readQueue<number>(new AbortController().signal, async id=>{ calls.push(id) })
  queue([97,421614])
  await new Promise(resolve=>setImmediate(resolve))
  queue([97])
  assert.deepEqual(calls,[97,421614,97])
})
