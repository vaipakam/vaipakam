import {test} from 'node:test'
import assert from 'node:assert/strict'
import {historyKey, recentSubmissions, receiptState} from '../src/receiptRecovery.ts'
const owner='0x'+'12'.repeat(20)
const row={target:'0x'+'34'.repeat(20),time:10,hash:'0x'+'aa'.repeat(32)} as const
test('tab history is bounded, malformed entries and stale receipts are ignored',()=>{
 const key=historyKey(97,row.target,owner)
 assert.notEqual(key,historyKey(84532,row.target,owner))
 assert.notEqual(key,historyKey(97,owner,owner))
 assert.notEqual(key,historyKey(97,row.target,row.target))
 assert.deepEqual(recentSubmissions(JSON.stringify([null,row,row,{...row,hash:'bad'}]),11),[row])
 assert.deepEqual(recentSubmissions(JSON.stringify([row]),86400010),[])
 assert.deepEqual(recentSubmissions('{'),[])
})
test('a replacement or another account cannot confirm the original transaction',()=>{
 const tx={transactionHash:row.hash,to:row.target,from:owner,status:'success'}
 const item=recentSubmissions(JSON.stringify([row]),11)[0]
 assert.equal(receiptState(owner,item,tx),'confirmed')
 assert.equal(receiptState(owner,item,{...tx,status:'reverted'}),'reverted')
 for(const update of [{from:row.target},{to:null},{transactionHash:'0x0'}])
   assert.equal(receiptState(owner,item,{...tx,...update}),'unknown')
})
