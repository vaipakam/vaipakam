// In-memory fixture for conditional review screens. Render the real components
// without RPC access, signing capability, transaction submission or persisted state.
import { build } from 'vite'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import {lenderText} from '../src/lenderCopy.ts'
import { languages } from '../src/language.ts'
const entry = resolve('advanced-review.jsx')
const result = await build({
  configFile:false, logLevel:'error',
  build:{write:false,target:'es2022',rollupOptions:{input:entry,output:{codeSplitting:false}}},
  plugins:[{
    name:'advanced-fixtures', enforce:'pre',
    resolveId(id){if(id===entry)return id},
    load(id){
      if(id!==entry)return
      return `
import { createRoot } from 'react-dom/client'
import { DisplayLanguage } from './src/displayContext.ts'
import { WalletContext } from './src/walletContext.ts'
import {SalePermission} from './src/SalePermission.tsx'
import {Management} from './src/LenderOptions.tsx'
import { Transfer } from './src/Balances.tsx'
import { Confirm, NewRule } from './src/Auto.tsx'
import { Dialog } from './src/ui.tsx'
import { ReviewDialog } from './src/ReviewDialog.tsx'
import { AtomicDialog } from './src/AtomicDialog.tsx'
import { InstantReview } from './src/Instant.tsx'
import { Review } from './src/Private.tsx'
import { pairs } from './src/model.ts'
import { Release } from './src/LoanPreview.tsx'
import './src/style.css'
import './src/accessibility.css'
import './src/controls.css'
const root=createRoot(document.querySelector('#root'))
const account='0x'+'1'.repeat(40), other='0x'+'2'.repeat(40)
const provider={request(){throw Error('Wallet access forbidden')}}
const pair=pairs.find(p=>p.id==='mUSDC-mWETH')
const amount=10n**19n,collateral=6500000000000000n
const props={account,close(){},refresh(){}}
window.renderRule=(lang,theme)=>{
  document.documentElement.lang=lang
  document.documentElement.dir=lang==='ar'?'rtl':'ltr'
  document.querySelector('#root').className='app '+theme
  const data={rules:[],timestamp:BigInt(Math.floor(Date.now()/1000)),coin:pair.coin,limits:{},lines:{},stops:{},enabled:true,available:amount}
  root.render(<DisplayLanguage.Provider value={lang}><Dialog key={lang+theme} title={pair.id} close={props.close}>
    <NewRule data={data} market={{pair,ready:true,date:new Date(Date.now()+30*86400000).toISOString().slice(0,10),setDate(){}}} choose={()=>{throw Error('Unexpected rule submission')}}/>
  </Dialog></DisplayLanguage.Provider>)
}
window.renderReview=(lang,side,theme)=>{
  document.documentElement.lang=lang
  document.documentElement.dir=lang==='ar'?'rtl':'ltr'
  document.querySelector('#root').className='app '+theme
  const lend=side==='offer'||side==='privateOffer'
  const trade={pair,lend,amount,collateral,days:30,rate:500}
  if(side==='offer'||side==='request') Object.assign(trade,{limit:true,minimum:2n*10n**18n})
  if(side==='request')trade.schedule={cutoff:1800086400n,due:'2027-02-14'}
  if(side==='refinance')trade.refinance=35n
  if(side==='separate')trade.route={orders:[{},{}],index:1}
  const o={pair:pair.id,maker:account,taker:other,amount:String(amount),pledge:String(collateral),expiry:'1800086400',nonce:'1',rate:500,share:500,fee:30,days:30,ack:true}
  const r=window.fixture={trade,stake:lend?amount:collateral,fee:[10n,30n,20n],share:500n,balance:20n*10n**18n,allowance:0n,gate:true,ltv:6000n,cap:7500n,time:1800000000n,band:{available:true,outside:true,above:lend,distanceBps:250,termAverage1e18:lend?25000000000000000n:75000000000000000n},floor:5n*10n**15n,amountCap:12n*10n**18n}
  const legs=[1,2].map(id=>({o:{id,owner:id===1?account:other,direct:amount/2n,collateral:collateral/2n,rate:500,days:30},r,fee:5n*10n**15n,interest:2n*10n**16n}))
  window.batch={legs,amount,stake:collateral,apr:500,fee:10n**16n,interest:4n*10n**16n,allowance:0n}
  window.quote={...window.batch,health:[1600000000000000000n,1750000000000000000n],rate:500,gate:true,unusual:true,limited:true,cost:5n*10n**16n,until:1800000100n,wallet:collateral/2n,vault:collateral/2n,ltv:6000n,direct:{review:r},fills:legs.map(({o})=>({amount:o.direct,collateral:o.collateral,rateBps:500n})),sources:[{owner:account,offerId:1},{owner:other,slot:0}]}
  root.render(<DisplayLanguage.Provider value={lang}><WalletContext.Provider value={provider}>
   <div key={lang+side+theme}>
   {side==='instruction'?<Dialog title={pair.id} close={props.close}><div className="management">
      <SalePermission s={{instruction:[{kind:0},false],at:1800000000n,dates:[0n,0n,1802592000n],loan:{principal:amount},p:{pair}}} review={()=>{throw Error('Unexpected review')}}/>
    </div></Dialog>:
    side==='settlement'?<Dialog title={pair.id} close={props.close}><Management s={{stage:'Fallback pending',block:88n,p:{pair,borrower:false},loan:{status:4},finish:[0,0,1802592000n,true],split:[amount,amount/10n,amount/2n,0,0,true,false]}} review={()=>{throw Error('Unexpected review')}}/></Dialog>:
    side==='releaseField'?<Dialog title={pair.id} close={props.close}><Release s={{p:{pair},loan:{collateralAmount:amount},releasable:collateral}} review={()=>{throw Error('Unexpected review')}}/></Dialog>:
    side==='withdraw'||side==='release'?<Transfer close={props.close} preview={side==='release'?amount/2n:0n}
        funds={{coin:pair.coin,account,amount,id:side==='release'?1n:undefined}}/>:
    side==='add'||side==='take'?<Confirm data={{rules:[],coin:pair.coin}} action={{kind:side==='add'?'Add funds':'Take back',amount}} close={props.close}/>:
    side==='batch'?<AtomicDialog {...props} trade={trade}/>:
    side==='mixed'?<InstantReview {...props} terms={trade} provider={provider}/>:
    side.startsWith('private')?<Dialog title={pair.id}><Review v={{o,r}} close={props.close}/></Dialog>:
    <ReviewDialog {...props} trade={trade}/>}
   </div></WalletContext.Provider></DisplayLanguage.Provider>)
}`
    },
    transform(code,id){
      if(id.endsWith('/src/ReviewDialog.tsx'))return code.replace('prepare(trade, account, provider)','Promise.resolve({review:window.fixture})')
      if(id.endsWith('/src/AtomicDialog.tsx'))return code.replace('previewAtomic(trade, account, selectedProvider)','Promise.resolve(window.batch)')
      if(id.endsWith('/src/Auto.tsx'))return code.replace('await previewAuto(data, action)',"{gate:true,debit:action.amount,token:action.kind==='Add funds'}")+'\nexport { Confirm, NewRule }'
      if(id.endsWith('/src/Private.tsx'))return code+'\nexport { Review }'
      if(id.endsWith('/src/Instant.tsx'))return code.replace('await reconcile({ pair, account, provider }, report)','false').replace('await quoteInstant({ pair, account, provider }, terms)','window.quote')+'\nexport { InstantReview }'
    }
  }]
})
const folder=process.env.LOCALE_OUTPUT
if(folder)await mkdir(folder,{recursive:true})
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try{
  const page=await browser.newPage({timezoneId:'UTC'})
  page.setDefaultTimeout(4000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>route.request().resourceType()==='document'
    ?route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><div id="root"></div>'}):route.abort())
  await page.goto('https://alpha06.test/')
  for(const a of result.output)if(a.fileName.endsWith('.css'))await page.addStyleTag({content:a.source})
  await page.addScriptTag({type:'module',content:result.output.find(a=>a.isEntry).code})
  await page.waitForFunction(()=>!!window.renderReview)
  const baseline=new Map()
  for(const lang of languages){
    for(const width of [375,1280]){
      await page.setViewportSize({width,height:900})
      for(const theme of ['light','dark'])for(const side of ['instruction','settlement','releaseField','offer','request','refinance','separate','batch','mixed','privateOffer','privateBorrow','withdraw','release','add','take']){
        const key=[lang,width,theme,side].join('-')
        await page.evaluate(async args=>{window.renderReview(...args);await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))},[lang,side,theme])
        const dialog=page.locator('dialog[open]')
        if(side==='instruction'||side==='settlement'){
          const t=lenderText(lang)
          if(side==='instruction'){
            await dialog.locator('summary').click()
            const hours=dialog.locator('input').last()
            await hours.fill('721')
            assert.ok((await dialog.innerText()).includes(t('End within 90 days and no later than maturity.')),key)
            await hours.fill('24')
            const check=dialog.getByRole('checkbox')
            const review=dialog.getByRole('button',{name:t('Review instruction'),exact:true})
            assert.ok(await review.isDisabled(),key)
            await check.check()
            assert.ok(await review.isEnabled(),key)
            await dialog.locator('select').selectOption('2')
            await dialog.locator('input[inputmode=decimal]').fill('50')
            assert.ok(await review.isDisabled(),key)
            assert.ok((await dialog.innerText()).includes('5 mUSDC'),key)
          }else{
            const text=await dialog.innerText()
            assert.ok(text.includes(t('Review claim with swap retry')),key)
            assert.deepEqual(await dialog.locator('dt').allTextContents(),['Lender','Borrower','Protocol'].map(t),key)
            assert.deepEqual(await dialog.locator('dd').allTextContents(),['10','5','1'],key)
          }
          assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1),key)
          if(folder)await page.screenshot({path:resolve(folder,key+'.png')})
          continue
        }
        if(side==='releaseField'){
          await dialog.locator('summary').click()
          const field=dialog.locator('.input input')
          await field.focus()
          assert.deepEqual(await field.evaluate(el=>[el,el.parentElement].map(n=>getComputedStyle(n).outlineStyle)),['none','solid'],key)
          if(folder)await page.screenshot({path:resolve(folder,key+'.png')})
          const review=dialog.locator('.releaseLoan > button')
          await field.fill('1')
          assert.ok(await review.isDisabled(),key)
          await field.fill('0.001')
          assert.ok(await review.isEnabled(),key)
          assert.deepEqual(errors,[],key)
          continue
        }
        const auto=side==='add'||side==='take'
        const transfer=side==='withdraw'||side==='release'
        if(auto){
          await dialog.locator('button.primary').click()
          await dialog.locator('input[type=checkbox]').waitFor()
        } else await dialog.locator('.fundFlow').waitFor().catch(e=>{throw Error(key+' '+(errors.join()||e.message))})
        assert.deepEqual(errors,[],key)
        const amount=auto?(await dialog.innerText()).match(/\d+ mUSDC/)?.[0]:await dialog.locator('.fundFlow strong').innerText()
        if(auto)assert.match(await dialog.innerText(),/10 mUSDC/)
        assert.equal(amount,auto||transfer||side==='offer'||side==='privateOffer'?'10 mUSDC':'0.0065 mWETH',key)
        const figures=(await dialog.locator('dd').allTextContents()).map(v=>v.match(/[\d.,%]+/g))
        if(lang==='en')baseline.set(side,figures)
        assert.deepEqual(figures,baseline.get(side),key)
        const check=dialog.getByRole('checkbox'),submit=dialog.locator('button.primary')
        assert.equal(await check.count(),transfer?0:auto?1:side.startsWith('private')?1:side==='mixed'?3:2,key)
        assert.equal(await submit.isDisabled(),!transfer,key)
        assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,key)
        const text=await dialog.innerText()
        if(lang!=='en')assert.doesNotMatch(text,/Each fill is a separate loan|I agree to all loan|Sign private offer|Funding must arrive|I accept the unusual|Borrow now|Refinance loan|Each confirmation opens/)
        if(side==='request')assert.match(text,/2027-02-14/)
        if(side==='refinance')assert.match(text,/35/)
        if(folder){
          const style=await page.addStyleTag({content:'dialog[open]{position:relative;max-height:none;height:auto;inset:auto;margin:0 auto}'})
          await dialog.screenshot({path:resolve(folder,key+'.png')})
          await style.evaluate(s=>s.remove())
        }
        if(transfer)continue
        assert.equal(await check.last().isChecked(),false,key)
        await check.last().check()
        if(!auto&&!side.startsWith('private')){
          assert.equal(await submit.isDisabled(),true,key)
          await check.first().check()
        }
        assert.equal(await submit.isEnabled(),true,key)
      }
    }
    const {ruleText}=await import('../src/ruleCopy.ts')
    const t=ruleText(lang)
    for(const width of [375,1280])for(const theme of ['light','dark']){
      await page.setViewportSize({width,height:900})
      await page.evaluate(args=>window.renderRule(...args),[lang,theme])
      const dialog=page.locator('dialog[open]')
      await dialog.getByText(t('New Auto-lend rule'),{exact:true}).waitFor()
      const key=[lang,width,theme,'rule'].join('-')
      const text=await dialog.innerText()
      assert.ok(text.includes(t('Opening limit unavailable for this collateral.')),key)
      assert.ok(text.includes(t('Minimum loan size unavailable. Refresh before creating a rule.')),key)
      assert.ok(await dialog.getByRole('button',{name:t('Review rule'),exact:true}).isDisabled(),key)
      assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1),key)
      if(folder)await page.screenshot({path:resolve(folder,key+'.png')})
      await dialog.locator('.dateTrigger').click()
      const calendar=page.getByRole('dialog',{name:t('End date · UTC')})
      await calendar.getByRole('button',{name:t('Next month')}).waitFor()
      assert.equal(await calendar.locator('.monthDays small').count(),7,key)
      assert.ok(await calendar.evaluate(d=>d.scrollWidth<=d.clientWidth+1),key)
      if(folder)await page.screenshot({path:resolve(folder,key+'-calendar.png')})
      await page.keyboard.press('Escape')
      assert.deepEqual(errors,[],key)
    }
    console.log(lang,'passed')
  }
}finally{await browser.close()}
