// Render real review components against deterministic read-only fixtures.
// No server, wallet, RPC, signing or production bundle overrides.
import { build } from 'vite'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const entry = resolve('review-fixture.jsx')
const result = await build({
  configFile:false, logLevel:'error',
  build:{write:false, target:'es2022', rollupOptions:{input:entry,output:{codeSplitting:false}}},
  plugins:[{
    name:'offline-review', enforce:'pre',
    resolveId(id) { if(id===entry)return id },
    load(id) {
      if(id===entry) return `
import { createRoot } from 'react-dom/client'
import { DisplayLanguage } from './src/displayContext.ts'
import { WalletContext } from './src/walletContext.ts'
import { ReviewDialog } from './src/ReviewDialog.tsx'
import { pairs } from './src/model.ts'
import './src/style.css'
const [lang,side]=location.hash.slice(1).split('/')
document.documentElement.lang=lang
document.documentElement.dir=lang==='ar'?'rtl':'ltr'
const trade={pair:pairs.find(p=>p.id==='mUSDC-mWETH'),lend:side==='lend'||side==='fill',amount:10n**19n,collateral:6500000000000000n,days:30,rate:500}
const deadline={dueBy:1802592600,expiry:1802506200}
if (side==='dated') Object.assign(trade,{deadline,limit:true})
if (side==='fill') trade.take={...deadline,id:14,pro:true,partial:true}
createRoot(document.getElementById('root')).render(
  <DisplayLanguage.Provider value={lang}><WalletContext.Provider value={{}}>
    <ReviewDialog trade={trade} account={'0x'+'1'.repeat(40)} close={()=>{}} refresh={()=>{}}/>
  </WalletContext.Provider></DisplayLanguage.Provider>)
`
    },
    transform(code,id) {
      if(!id.endsWith('/src/ReviewDialog.tsx')) return
      assert(code.includes('prepare(trade, account, provider)'))
      return code.replace('prepare(trade, account, provider)', `Promise.resolve({review:{
        stake:lend?amount:collateral, fee:[10n,30n,20n], share:500n,
        balance:20n*10n**18n, allowance:0n, gate:true, ltv:6000n,cap:7500n,
        time:1800000000n, band:{available:false,outside:false}
      }})`)
    }
  }]
})
const assets=result.output
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
const folder=process.env.LOCALE_OUTPUT
if(folder)await mkdir(folder,{recursive:true})
const baseline=new Map()
try{
  for(const lang of ['en','es','fr','de','ta','hi','zh','ja','ko','ar']){
    for(const width of [375,1280])for(const theme of ['light','dark'])for(const side of ['lend','borrow','dated','fill']){
      const page=await browser.newPage({viewport:{width,height:900}})
      page.setDefaultTimeout(5000)
      const errors=[]
      page.on('pageerror',err=>errors.push(err.message))
      await page.route('**/*',route=>route.request().resourceType()==='document'
        ?route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><div id="root" class="app '+theme+'"></div>'})
        :route.abort())
      await page.goto('https://alpha06.test/#'+lang+'/'+side)
      for(const a of assets)if(a.fileName.endsWith('.css'))await page.addStyleTag({content:a.source})
      await page.addScriptTag({type:'module',content:assets.find(a=>a.isEntry).code})
      const dialog=page.locator('dialog')
      await dialog.locator('.fundFlow').waitFor().catch(e=>{throw Error(errors.join()||e.message)})
      assert.deepEqual(errors,[])
      const amount=await dialog.locator('.fundFlow strong').innerText()
      assert.equal(amount,(side==='lend'||side==='fill')?'10 mUSDC':'0.0065 mWETH')
      if(side==='dated'||side==='fill'){
        const stamps=dialog.locator('dd').filter({hasText:/ UTC$/})
        assert.equal(await stamps.count(),4)
        assert.equal(await stamps.first().textContent(),new Date(1802592600000).toISOString().slice(0,19).replace('T',' ')+' UTC')
        if(lang!=='en')assert.doesNotMatch(await dialog.innerText(),/Funding closes|Posting locks collateral|Your signature binds|One wallet signature/)
      }else assert.equal(await dialog.locator("dd").filter({hasText:/^\d{4}-\d{2}-\d{2}$/}).evaluate(el=>el.firstElementChild.getBoundingClientRect().height < 32),true,lang+" date wrap")
      const figures=(await dialog.locator('dd').allTextContents()).map(v=>v.match(/[\d.,%]+/g))
      if(lang==='en')baseline.set(side,figures)
      assert.deepEqual(figures,baseline.get(side))
      const check=dialog.getByRole('checkbox'),submit=dialog.locator('button.primary')
      assert.equal(await check.isChecked(),false)
      assert.equal(await submit.isDisabled(),true)
      assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,lang+' '+width+' '+side)
      if(lang!=='en')assert.doesNotMatch(await dialog.innerText(),/You lend|You borrow|Confirm order|Network fees may apply separately/)
      if(folder){
        await page.addStyleTag({content:'dialog[open]{position:relative;max-height:none;height:auto;inset:auto;margin:0 auto}'})
        await dialog.screenshot({path:resolve(folder,[lang,width,theme,side].join('-')+'.png')})
      }
      await check.check()
      assert.equal(await submit.isEnabled(),true)
      await page.close()
    }
    console.log(lang,'passed')
  }
}finally{await browser.close()}
