import {useState} from 'react'
import {pct} from './model.ts'
import {scale,healthLabel} from './ltv.ts'
export function RiskRange({lower=1,upper,line,value,change}:{lower?:number;upper:number;line:number;value?:number;change:(bps:number)=>void}){
 const [health,switchMode]=useState(false)
 if(lower>upper||lower<1||upper>10000||line<=0)return null
 const reverse=(n:number)=>health?upper+lower-n:n
 const label=(n:number)=>health?healthLabel(BigInt(line)*scale/BigInt(n)):pct(n)
 const selected=value!==undefined&&value>=lower&&value<=upper
 const text=selected?label(value):value===undefined?'Unset':'Outside range'
 const name=health?'Health factor':'LTV'
 return <div className="riskRange">
 <div className="riskModes">{['LTV','Health factor'].map((s,i)=><button key={s} type="button" aria-pressed={health===!!i} onClick={()=>switchMode(!!i)}>{s}</button>)}</div>
 <label>Target {name} · {text}
 <input type="range" aria-label={'Target '+name} aria-valuetext={text} min={lower} max={upper} step={1} value={reverse(Math.max(lower,Math.min(upper,value??lower)))} onChange={e=>change(reverse(Number(e.target.value)))}/>
 </label>
 <small><span>{label(reverse(lower))}</span><span>{label(reverse(upper))}</span></small>
 {(!selected||lower===upper)&&<button type="button" onClick={()=>change(lower)}>Use {label(lower)} {name}</button>}
 </div>
}
