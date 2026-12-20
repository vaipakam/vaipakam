import {network} from './chains.ts'
import {ArrowUpRight,ArrowDownLeft,KeyRound,ArrowRight,Bell} from 'lucide-react'
import {type Feed,pairs,pct} from './model.ts'

export function Home({feed,connected,t}:{t:(key:string)=>string;feed?:Feed;connected:boolean}){
return <>
<div className="between"><span className="eyebrow">VAIPAKAM · TESTNET</span>
{connected&&<a href="#/activity/alerts"><Bell/> Needs attention <ArrowRight/></a>}</div>
<h1>{t('What would you like to do?')}</h1>
<section className="choices">
{([['Lend','Earn interest on your tokens.','markets/lend',ArrowUpRight],['Borrow','Use collateral to borrow tokens.','markets/borrow',ArrowDownLeft],['Rent','Explore NFT usage rights.','markets/rent',KeyRound]] as const).map(([name,hint,path,Icon])=>
<a className="panel choice" key={t(name)} href={'#/'+path}><Icon/><div><h2>{t(name)}</h2><span>{t(hint)}</span></div><ArrowRight/></a>)}
</section>
<div className="between section"><h2>{t('Explore markets')}</h2><a href="#/markets">{t('All markets')} →</a></div>
<section className="panel pad">
{feed?.orders.length?pairs.map(pair=>({pair,rows:feed.orders.filter(o=>o.pair===pair.id)})).filter(x=>x.rows.length).sort((a,b)=>b.rows.length-a.rows.length).slice(0,4).map(({pair,rows})=>{
const supply=rows.filter(o=>o.lender)
return <a className="between feature" key={pair.id} href={'#/markets/'+pair.id}><strong>{pair.coin} / {pair.pledge}</strong><span>{supply.length?'Borrow from '+pct(Math.min(...supply.map(o=>o.rate)))+' APR':'Borrow requests only'}</span><ArrowRight/></a>
}):<p>{feed?'No open orders':'Waiting for market data'}</p>}
<p className="note">{network.name} · Indicative posted rates. Check availability and terms before signing.</p>
</section>
</>}
