export const actions=['createOffer','acceptOffer','acceptSignedOffer','cancelSignedOffer','borrowInstant','addLendingBalance','fundBorrowingReserve']
const escape=value=>String(value??'Unknown').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const yes=value=>value===true?'Yes':value===false?'No':'Unknown'
export function dashboard(reports) {
  const row=(label,value)=>'<dt>'+escape(label)+'</dt><dd>'+escape(value)+'</dd>'
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Alpha06 deployment checks</title><style>body{font:1rem/1.5 system-ui;background:#0b131a;color:#eef7ff;margin:4vw}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr));gap:1rem}article{background:#14232d;padding:1rem;border-radius:1rem}h2,dd{color:#7ae2cc}dl{display:grid;grid-template-columns:1fr 1fr;gap:.6rem}dd{margin:0;text-align:right}*{overflow-wrap:anywhere}</style>
<h1>Alpha06 · Wave 9 deployment checks</h1><p>${new Date().toISOString()} · Read-only snapshot. A selector shows a registered route. It cannot verify the implementation version. Price counts show nonzero records for the previous two completed UTC hours. Verify price validity, alert receipt and real execution separately.</p>
<main>${reports.map(r=>`<article><h2>${escape(r.name)} · ${escape(r.id)}</h2><p>${escape(r.address)}</p><dl>
${row('Block',r.block)}${row('Block time',r.time)}${row('Indexer agrees',yes(r.index))}
${row('Paused',yes(r.paused))}${row('Auto-lend',yes(r.isLenderIntentEnabled))}${row('Partial fills',yes(r.getPartialFillEnabled))}${row('Instant market',yes(r.getInstantMarketConfig))}
</dl><h3>Registered selectors</h3><dl>${actions.map(a=>row(a,yes(r.selectors[a]))).join('')}</dl>
<h3>Hourly records</h3><dl>${['mUSDC','mWETH','tLIQ','WETH'].map(c=>row(c,r.hours[c]===undefined?'Unknown':r.hours[c]+' / 2')).join('')}</dl>
<h3>Network scans</h3><dl>${['payments','topUp','extend','roll','owner alerts'].map(k=>{
 const s=r.scans[k]
 return row(k,s?(s.scanned?'Scanned':'Off')+' · '+new Date(s.at*1000).toISOString()+' '+(s.reason??''):'Unknown')
}).join('')}</dl></article>`).join('')}</main></html>`
}
