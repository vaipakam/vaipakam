import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createPublicClient, http, toFunctionSelector, zeroAddress } from 'viem'
import deployments from '@vaipakam/contracts/deployments.json' with {type:'json'}
import { chains, tokens } from '../src/chains.ts'
import { agrees } from '../src/indexAgreement.ts'
import { observation } from '../src/keeperScans.ts'
import { indexer } from '../src/network.ts'
import { dashboard, actions } from './readinessView.mjs'

const abi = JSON.parse(readFileSync(new URL('./diamondAbi.json','file://'+createRequire(import.meta.url).resolve('@vaipakam/contracts/deployments.json'))))
const urls = {97:process.env.BNB_TESTNET_RPC_URL,421614:process.env.ARB_SEPOLIA_RPC_URL || process.env.ARBITRUM_SEPOLIA_RPC_URL,84532:process.env.BASE_SEPOLIA_RPC_URL}
async function json(path) {
  const response = await fetch(indexer+path,{signal:AbortSignal.timeout(6000),redirect:'error'})
  if (response.ok) return response.json()
}
const ingest = await json('/health/ingest').catch(()=>undefined)
async function check(chain) {
  const {id,name} = chain
  const address = deployments[id].diamond
  const report = {name,id,address,index:ingest ? agrees(ingest,id) : undefined,scans:{},selectors:{},hours:{}}
  if(report.index) {
    const steps = await json('/keeper/steps?chainId='+id).catch(()=>undefined)
    for (const step of ['payments','topUp','extend','roll','owner alerts'])
      report.scans[step] = observation(steps,address,step,Math.floor(Date.now()/1000),id)
  }
  try {
    const client=createPublicClient({chain,transport:http(urls[id] || chain.rpcUrls.default.http[0],{retryCount:0,timeout:8000,batch:true})})
    if(await client.getChainId()!==id) return report
    const {number:blockNumber,timestamp}=await client.getBlock()
    const read=(functionName,...args)=>client.readContract({abi,address,blockNumber,functionName,args}).catch(()=>undefined)
    report.block=String(blockNumber)
    report.time=new Date(Number(timestamp)*1000).toISOString()
    const hour=timestamp/3600n
    await Promise.all([
      ...actions.map(async action=>{
        const items=abi.filter(f=>f.type==='function' && f.name===action)
        if(items.length!==1) return
        const facet=await read('facetAddress',toFunctionSelector(items[0]))
        if(facet)report.selectors[action]=facet!==zeroAddress
      }),
      ...Object.entries(tokens(id)).map(async ([coin,token])=>{
        const prices=await Promise.all([1n,2n].map(n=>read('getHourlyPriceCheckpoint',token,hour-n)))
        report.hours[coin]=prices.every(v=>typeof v==='bigint') ? prices.filter(v=>v>0n).length : undefined
      }),
      ...['paused','isLenderIntentEnabled','getPartialFillEnabled','getInstantMarketConfig'].map(async key=>{
        const value=await read(key)
        report[key]=Array.isArray(value)?value[0]:value
      }),
    ])
  } catch { /* Unknown. Never include endpoint details in the report. */ }
  return report
}
console.log(dashboard(await Promise.all(chains.map(check))))
