import { Notice } from './Notice.tsx'
import { confirmed, confirmations } from './confirmations.ts'
import {useEffect,useState} from 'react'
import type {Address} from 'viem'
import {networkId,network} from './chains.ts'
import {clients,diamond} from './protocol.ts'
import {useWalletProvider} from './walletContext.ts'
import {changed,historyKey,submissions,saveSubmissions,receiptState,type Submission} from './receiptRecovery.ts'

export function Recovery({account}:{account:string}) {
 const key=historyKey(networkId,diamond,account)
 const provider=useWalletProvider()
 const [rows,update]=useState(()=>submissions(key))
 const [links,setLinks]=useState<Record<string,string>>({})
 const [messages,status]=useState<Record<string,string>>({})
 useEffect(()=>{
   const read=()=>update(submissions(key))
   read()
   window.addEventListener(changed,read)
   const timer=setInterval(read,60000)
   return ()=>{window.removeEventListener(changed,read);clearInterval(timer)}
 },[key])
 if(!rows.length)return null
 async function check(row:Submission){
   const write=(message:string)=>status(old=>({...old,[row.hash]:message}))
   if(!provider)return
   setLinks(old=>({...old,[row.hash]:''}))
   write('Checking…')
   try {
     const {client,guard}=clients(provider,account as Address)
     await guard()
     const receipt=await client.getTransactionReceipt({hash:row.hash})
     await guard()
     const state=receiptState(account,row,receipt)
     if(state==='unknown')throw Error()
     if(state==='confirmed' && receipt.to?.toLowerCase()===diamond.toLowerCase() &&
       !confirmations(account)?.some(r=>r.submission===row.hash || r.hash===row.hash)) {
       confirmed(account,diamond,row.hash,receipt,'recovered')
     }
     // A wallet proposal may have a different execution hash.
     const execution=receipt.logs[0]?.transactionHash
     if(execution && /^0x[0-9a-f]{64}$/i.test(execution) &&
        receipt.logs.every(log=>log.transactionHash===execution))
       setLinks(old=>({...old,[row.hash]:execution}))
     write((state==='confirmed'?'Transaction confirmed':'Transaction reverted')+' · '+receipt.blockNumber)
   }catch{write('Receipt unverified. The transaction may still be pending or replaced.')}
 }
 return <details className="panel portfolioPanel">
   <summary><Notice text="Submitted in this tab"/> · {network.name} · {rows.length}</summary>
   <p><Notice text="Last 24 hours. Checking a receipt never resends a transaction. An approval can remain active if the following step was interrupted. Confirmation alone does not verify each payout."/></p>
   {rows.map(row=><div className="inboxToolbar" key={row.hash}>
     {links[row.hash] ? <a href={network.blockExplorers.default.url+'/tx/'+links[row.hash]} target="_blank" rel="noreferrer">{links[row.hash].slice(0,8)}…{links[row.hash].slice(-6)}</a>
       : <span>{row.hash.slice(0,8)}…{row.hash.slice(-6)}</span>}
     <small>{new Date(row.time).toLocaleString()}</small>
     <button disabled={!provider || messages[row.hash]==='Checking…'} onClick={()=>check(row)}><Notice text="Check receipt"/></button>
     <span role="status"><Notice text={messages[row.hash]?.split(' · ')[0] ?? ''}/>{messages[row.hash]?.includes(' · ') && ' · '+messages[row.hash].split(' · ')[1]}</span>
   </div>)}
   <button onClick={()=>saveSubmissions(key,[])}><Notice text="Clear this tab’s list"/></button>
 </details>
}
