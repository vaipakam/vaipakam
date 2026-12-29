import { dueByDaysLeft, termChangesAt } from '@vaipakam/lib/dueBy'
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseAbi, encodeFunctionData, decodeEventLog, encodeErrorResult, hashTypedData, recoverTypedDataAddress, keccak256, stringToHex, type Abi } from 'viem'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import cases from './fixtures/wave10.json' with {type:'json'}
import protection from '@vaipakam/contracts/abis/VaultProtection.json' with {type:'json'}
import recovery from '@vaipakam/contracts/abis/VaultRecovery.json' with {type:'json'}
import implementation from '@vaipakam/contracts/abis/VaipakamVaultImplementation.json' with {type:'json'}
import vault from '@vaipakam/contracts/abis/VaultCommitments.json' with {type:'json'}
import { signedBound } from '../src/openingStamp.ts'
const req = createRequire(import.meta.url)
const diamond = JSON.parse(fs.readFileSync(new URL('./diamondAbi.json', 'file://' + req.resolve('@vaipakam/contracts/deployments.json')), 'utf8'))
const transfer = parseAbi(['function safeTransferFrom(address from,address to,uint256 tokenId,bytes data)'])
const abi = [...diamond,...vault,...protection,...recovery,...implementation,...transfer] as Abi
const norm = (x:unknown):unknown => Array.isArray(x) ? x.map(norm) : x && typeof x === 'object' ?
  Object.fromEntries(Object.entries(x).map(([k,y])=>[k,norm(y)])):String(x).toLowerCase()
for(const x of cases.signing) test('Signature · '+x.name, async()=>{
  assert.equal(hashTypedData(x as never),x.digest)
  if(x.typeString) assert.equal(keccak256(stringToHex(x.typeString)),x.typeHash)
  assert.equal(await recoverTypedDataAddress(x as never),x.signer)
})
for(const x of cases.calls) test('Call · '+x.name,()=>{
  assert.equal(x.selector, x.calldata.slice(0,10))
  const fn=abi.find((y:any)=>y.type==='function' && y.name===x.function) as any
  assert.equal(encodeFunctionData({abi:[fn],functionName:x.function,args:fn.inputs.map((i:any)=>(x.args as any)[i.name])}),x.calldata)
})
for(const x of cases.events) test('Event · '+x.name,()=>{
  const decoded=decodeEventLog({abi,topics:x.topics as never,data:x.data as never})
  assert.equal(decoded.eventName,x.event)
  assert.deepEqual(norm(decoded.args),norm(x.decoded))
})
for(const x of cases.errors) test('Refusal · '+x.error,()=>{
  assert.equal(encodeErrorResult({abi,errorName:x.error,args:x.args}),x.data)
})
for(const x of cases.dueBy) test('Due by · '+x.secondsLeft,()=>{
  const days=dueByDaysLeft(BigInt(x.dueBy),BigInt(x.blockTime))
  assert.equal(String(days),x.termDays)
  assert.equal(days>0,x.accepted)
  assert.equal(termChangesAt(BigInt(x.dueBy),BigInt(x.blockTime))?.toString()??null,x.termChangesAt)
})
test('Borrowing requires reviewed limits and zero discount remains binding',()=>{
  const borrower={lend:false,pair:{}}
  assert.throws(()=>signedBound(borrower))
  assert.deepEqual(signedBound(borrower,{line:8000,discount:0}),{minLiquidationLtvBps:8000,maxLiqDiscountBps:0})
  assert.equal(signedBound({...borrower,lend:true}).maxLiqDiscountBps,10000)
})
import { agrees } from '../src/indexAgreement.ts'
import deployments from '@vaipakam/contracts/deployments.json' with {type:'json'}
test('No cross-deployment records or pending reset',()=>{
  const row={chainId:84532,replay: {replaying: false}, deployment:{diamond:deployments[84532].diamond,resetPending:false}}
  assert.ok(agrees({chains:[row]},84532))
  assert.ok(!agrees({chains:[row]},97))
  assert.ok(!agrees({chains:[row,row]},84532))
  assert.ok(!agrees({chains:[{...row,deployment:{...row.deployment,resetPending:true}}]},84532))
  assert.ok(!agrees({chains:[{...row,deployment:{...row.deployment,diamond:'0x'+'0'.repeat(40)}}]},84532))
})
import { confirmed,confirmations } from '../src/confirmations.ts'
import { refusal } from '../src/waveRefusal.ts'
import { predictVaultAddress } from '@vaipakam/lib/offerPostCommitment'
test('Only this wallet and Diamond contribute opening details in a mixed receipt',()=>{
  const contract='0x'+'a'.repeat(40)
  const hash='0x'+'b'.repeat(64)
  const account=cases.events[6].decoded.borrower!
  const log=(i:number)=>({...cases.events[i],address:contract,transactionHash:hash})
  confirmed(account,contract,hash,{transactionHash:hash,from:account,to:contract,status:'success',blockNumber:12n,
    logs:[{...log(0),address:account},log(6),log(7),log(2)]} as never,'borrowInstant')
  const rows=confirmations(account)![0]
  assert.equal(rows.opened.find(l=>l.loanId===101n)?.sourceKind,2)
  assert.equal(rows.opened.find(l=>l.loanId===102n)?.sourceKind,undefined)
  assert.ok(!rows.changes?.some(c=>c.id===0n))
})
test('Verified vault address and recognized refusal without exposing error text',()=>{
  const v=cases.vaultAddress
  assert.equal(predictVaultAddress(v.diamond as never,v.owner as never,v.proxyInitCodeHash as never).toLowerCase(),v.vault.toLowerCase())
  assert.match(refusal({data:cases.errors[0].data})!,/authorization/)
  assert.equal(refusal(new Error('provider unavailable')),undefined)
})
import {scan} from '../feed.mjs'
test('Directory pages exclude unresolved and dated orders and basket collateral',async()=>{
  const offers=[{offerId:1,dueBy:0},{offerId:2,dueBy:1900000000},{offerId:3,dueBy:null},{offerId:4,dueBy:0,collateralLegs:[{}]}]
  const rows=await scan('offers/active','offers',async()=>Response.json({chainId:84532, ingest: {chainId: 84532, replaying: false},offers}))
  assert.deepEqual(rows,[offers[0]])
})

import { expiredTerm } from '../src/accountFilters.ts'
test('An expired request needs a verified fixed term before it can seed another draft', () => {
  const order = { id: 42, tokenId: 6n }
  const detail = { id: 42n, positionTokenId: 6n, dueBy: 0n }
  assert.equal(expiredTerm(order, detail), 'fixed')
  assert.equal(expiredTerm(order, { ...detail, dueBy: 123n }), 'dated')
  assert.equal(expiredTerm(order, { ...detail, positionTokenId: 7n }), 'unknown')
  assert.equal(expiredTerm(order, { ...detail, id: 43n }), 'unknown')
  assert.equal(expiredTerm(order), 'unknown')
})

import {readStamp} from '../src/openingStamp.ts'
test('no ERC-20 borrower signature with zero, fractional or invalid liquidation terms',async()=>{
 const borrower={lend:false,pair:{}}
 for(const [line,discount] of [[0,0],[0,300],[1.2,0],[-1,1],[10001,0],[8000,10001],[8000,-1],[8000,NaN]]) {
   await assert.rejects(readStamp(async()=>[line,discount],'0x00','0x01'),/Liquidation terms/)
   assert.throws(()=>signedBound(borrower,{line,discount}),/Liquidation terms/)
 }
 assert.equal(signedBound(borrower,{line:1,discount:0}).minLiquidationLtvBps,1)
 assert.equal(signedBound({lend:false,pair:{collectible:true}}).minLiquidationLtvBps,0)
})

test('a matching deployment can still be rebuilding or have unknown history',()=>{
  const row={chainId:84532,deployment:{diamond:deployments[84532].diamond,resetPending:false}}
  for(const replay of [undefined,null,{replaying:true},{replaying:null},{replaying:'false'}]){
    assert.equal(agrees({chains:[{...row,replay}]},84532),false)
  }
})
