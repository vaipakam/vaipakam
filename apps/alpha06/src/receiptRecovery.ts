import type {Hex} from 'viem'

export type Submission = {hash:Hex; target:Hex; time:number}
const address = /^0x[0-9a-f]{40}$/i
export function historyKey(chain:number, diamond:string, owner:string) {
  return ['alpha06:submissions',chain,diamond,owner].join(':').toLowerCase()
}
export function recentSubmissions(raw:string|null,now=Date.now()):Submission[] {
  try {
    const rows=JSON.parse(raw??'[]')
    const seen=new Set<string>()
    if(!Array.isArray(rows))return []
    return rows.filter(row=>{
      if(typeof row?.hash!=='string'||!/^0x[0-9a-f]{64}$/i.test(row.hash)||seen.has(row.hash.toLowerCase())||
         typeof row.target!=='string'||!address.test(row.target)||!Number.isSafeInteger(row.time)||row.time>now||now-row.time>=86400000)return false
      seen.add(row.hash.toLowerCase())
      return true
    }).slice(0,12)
  }catch{return []}
}
export const changed='alpha06:submissions'
export function submissions(key:string) {
  try{return recentSubmissions(sessionStorage.getItem(key))}catch{return []}
}
export function saveSubmissions(key:string,rows:Submission[]){
  try{
    const valid=recentSubmissions(JSON.stringify(rows))
    if(valid.length)sessionStorage.setItem(key,JSON.stringify(valid))
    else sessionStorage.removeItem(key)
    window.dispatchEvent(new Event(changed))
  }catch{/* Storage is optional and never affects transaction handling. */}
}
export function submitted(chain:number,diamond:string,owner:string,target:Hex,hash:Hex){
  if(typeof window==='undefined')return
  const key=historyKey(chain,diamond,owner)
  saveSubmissions(key,[{hash,target,time:Date.now()},...submissions(key)])
}
export function receiptState(owner:string,item:Submission,r:{transactionHash:string;from:string;to:string|null;status:string}) {
  if(r.transactionHash.toLowerCase()!==item.hash.toLowerCase()||r.from.toLowerCase()!==owner.toLowerCase()||
     r.to?.toLowerCase()!==item.target.toLowerCase())return 'unknown'
  return r.status==='success'?'confirmed':r.status==='reverted'?'reverted':'unknown'
}
