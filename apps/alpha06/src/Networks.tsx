import {useEffect,useState} from 'react'
import {chains,networkId,destination,type Network} from './chains.ts'
import {snapshot,marketPath,type Feed} from './model.ts'
export type Books={id:Network;feed:Feed}[]
export function useNetworks(active:boolean,current:Feed|undefined,failed:boolean){
 const [others,set]=useState<Partial<Record<Network,Feed|null>>>({})
 const [ids,filter]=useState<Network[]>(()=>{
  try{const saved=sessionStorage.getItem('network-filter')?.split(',')
  const known=chains.filter(n=>saved?.includes(String(n.id))).map(n=>n.id)
  if(known.length)return known}catch{}
  return chains.map(n=>n.id)
 })
 useEffect(()=>{
  if(!active)return
  const controller=new AbortController()
  for(const {id} of chains)if(id!==networkId){
    const save=(feed:Feed|null)=>{if(!controller.signal.aborted)set(old=>({...old,[id]:feed}))}
    fetch(marketPath(id),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(30000)])}).then(async r=>{
     if(!r.ok)throw Error()
     save(snapshot(await r.json(),id))
    }).catch(()=>save(null))
  }
  return ()=>controller.abort()
 },[active,current?.time,failed])
 const books:Books=[]
 const states=chains.map(n=>{
 const feed=n.id===networkId?current:others[n.id]
 if(ids.includes(n.id)&&feed)books.push({id:n.id,feed})
 return {...n,state:feed===null?'Unavailable':n.id===networkId&&failed?'Refresh failed':feed?'Fetched '+new Date(feed.time).toLocaleTimeString():'Loading…'}
 })
 function change(ids:Network[]){
 const next=ids.length?ids:chains.map(n=>n.id)
 filter(next)
 try{sessionStorage.setItem('network-filter',next.join(','))}catch{}
 }
 return {books,states,ids,change}
}
export function NetworkFilters({data,all}:{data:ReturnType<typeof useNetworks>;all:string}){
 const {states,ids,change}=data
 return <div className="networks"><button aria-pressed={ids.length===chains.length} onClick={()=>change([])}>{all}</button>
 {states.map(({id,name,state})=><label key={id}><input type="checkbox" checked={ids.includes(id)} onChange={e=>change(e.target.checked?[...ids,id]:ids.filter(v=>v!==id))}/><span>{name}<small>{state}</small></span></label>)}</div>
}
export function Badge({id}:{id:Network}){
 return <small className="chainTag"><i style={{background:id===97?'#e0a800':id===421614?'#56bfe4':'#478aff'}}/>{chains.find(c=>c.id===id)?.name}</small>
}
export function marketLink(id:Network,path:string){return id===networkId?'#/'+path:destination(id,path)}
