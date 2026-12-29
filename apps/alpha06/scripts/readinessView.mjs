import { actions, registrationReport } from './deploymentActions.mjs'
const escape=value=>String(value??'Unknown').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const time=value=>typeof value === 'string' ? value.replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)(?:\.\d+)?Z$/, '$1 $2 UTC') : undefined
const yes=value=>value===true?'Yes':value===false?'No':'Unknown'
export function dashboard(reports) {
  const row=(label,value,registered=false)=>'<dt>'+escape(label)+'</dt><dd'+(registered?' class="ok"':'')+'>'+escape(value)+'</dd>'
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Alpha06 deployment checks</title><style>
:root { color-scheme:dark; --bg:#0a1117; --panel:#111b24; --text:#ecf4fa; --muted:#a6bacc; --rule:#273542; --ink:#68dfc3; --shade:#16342f }
@media (prefers-color-scheme:light) {
  :root { color-scheme:light; --bg:#f4f7fa; --panel:white; --text:#172b3d; --muted:#4f6476; --rule:#d8e1e9; --ink:#006752; --shade:#e5f6f0 }
}
* { box-sizing:border-box; overflow-wrap:anywhere }
body { margin:0 auto; max-width:1460px; padding:clamp(14px,3vw,44px); background:var(--bg); color:var(--text); font:1rem/1.5 system-ui }
h1,h2,h3,p,dl { margin:0 }
h1 { font-size:clamp(1.5rem,3vw,2.1rem); line-height:1.2 }
body>p { max-width:90ch; color:var(--muted); margin-block:12px 24px }
main { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr)); gap:18px }
article { background:var(--panel); border:1px solid var(--rule); padding:clamp(16px,2vw,24px); border-radius:18px; min-width:0 }
h2 { font-size:1.2rem }
h2+p { font: .875rem/1.6 ui-monospace,monospace; color:var(--muted); margin-top:6px }
h3 { border-top:1px solid var(--rule); margin-top:20px; padding-top:18px; font-size:1.05rem }
h3+p { margin-top:10px; padding:9px 12px; background:var(--bg); border-radius:8px; font-size:.9rem }
dl { margin-top:14px; display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:10px 12px; font-size:.9rem }
dt { color:var(--muted) }
dd { margin:0; text-align:end; font-variant-numeric:tabular-nums }
@media(min-width:1100px) { h3+p { min-height:62px; display:flex; align-items:center } }
.routes { grid-template-columns:minmax(0,1fr) auto }
.routes dd { max-width:8em }
.routes dd.ok { color:var(--ink); background:var(--shade); border-radius:6px; padding-inline:8px; justify-self:end }
</style>
<h1>Alpha06 · Wave 10 deployment checks</h1><p>Read-only snapshot · ${time(new Date().toISOString())}<br> A selector shows a registered route. It cannot verify the implementation version. Price counts show nonzero records for the previous two completed UTC hours. Verify price validity, alert receipt and real execution separately.</p>
<main>${reports.map(r=>`<article><h2>${escape(r.name)} · ${escape(r.id)}</h2><p>${escape(r.address)}</p><dl>
${row('Block',r.block)}${row('Block time',time(r.time))}${row('Indexer agrees',yes(r.index))}
${row('Paused',yes(r.paused))}${row('Auto-lend',yes(r.isLenderIntentEnabled))}${row('Partial fills',yes(r.getPartialFillEnabled))}${row('Instant market',yes(r.getInstantMarketConfig))}
</dl><h3>Registered selectors</h3><p>${escape(registrationReport(r.selectors).summary)}</p><dl class="routes">${actions.map(a=>row(a,yes(r.selectors[a]),r.selectors[a]===true)).join('')}</dl>
<h3>Hourly records</h3><dl>${['mUSDC','mWETH','tLIQ','WETH'].map(c=>row(c,r.hours[c]===undefined?'Unknown':r.hours[c]+' / 2')).join('')}</dl>
<h3>Network scans</h3><dl>${['payments','topUp','extend','roll','owner alerts'].map(k=>{
 const s=r.scans[k]
 return row(k,s?(s.scanned?'Scanned':'Off')+' · '+time(new Date(s.at*1000).toISOString())+' '+(s.reason??''):'Unknown')
}).join('')}</dl></article>`).join('')}</main></html>`
}
