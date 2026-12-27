import {useEffect, useState} from 'react'
import type {Quote} from './model.ts'
import {fillTerm} from './datedOrder.ts'

// A snapshot can remain unchanged while its executable term changes.
export function useOrderClock(rows: Quote[]) {
  const [,tick] = useState(0)
  const now = Date.now()/1000
  let next = Infinity
  for(const row of rows) {
    if (!row.dueBy || row.expiry <= now) continue
    const change = fillTerm(row.dueBy,now).changesAt
    next = Math.min(next,row.expiry,change ? Number(change) : Infinity)
  }
  useEffect(()=>{
    if(!Number.isFinite(next)) return
    const refresh = () => tick(x=>x+1)
    const timer = setTimeout(refresh, Math.max(0,next*1000-Date.now()+1))
    document.addEventListener('visibilitychange',refresh)
    return ()=>{ clearTimeout(timer); document.removeEventListener('visibilitychange',refresh) }
  },[next])
}
