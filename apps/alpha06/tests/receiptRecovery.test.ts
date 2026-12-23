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

import { submitted, submissions, saveSubmissions } from '../src/receiptRecovery.ts'
test('submission history is optional and clearing it preserves unrelated guards',()=>{
 const data=new Map([['guard','active']])
 const key=historyKey(97,row.target,owner)
 const add=()=>submitted(97,row.target,owner,row.target,row.hash)
 const globals={window:new EventTarget(),sessionStorage:{
   getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>data.set(k,v),removeItem:(k:string)=>data.delete(k)
 }}
 const prior=Object.getOwnPropertyDescriptors(globalThis)
 try {
   for(const [k,value] of Object.entries(globals))Object.defineProperty(globalThis,k,{value,configurable:true})
   add()
   assert.equal(submissions(key)[0].hash,row.hash)
   saveSubmissions(key,[])
   assert.deepEqual([...data],[['guard','active']])
   Object.defineProperty(globalThis,'sessionStorage',{get(){throw Error('storage disabled')},configurable:true})
   assert.doesNotThrow(add)
   assert.deepEqual(submissions(key),[])
 }finally{
   for(const k of Object.keys(globals)){
     if(prior[k])Object.defineProperty(globalThis,k,prior[k])
     else Reflect.deleteProperty(globalThis,k)
   }
 }
})
