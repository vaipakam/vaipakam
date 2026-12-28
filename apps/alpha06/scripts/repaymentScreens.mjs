// Render actual forms, with deterministic read results and no provider or submission.
import {build} from 'vite'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {advancedText} from '../src/advancedText.ts'
import {automationText} from '../src/automationCopy.ts'
import {mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {languages} from '../src/language.ts'
import {instantText} from '../src/instantCopy.ts'
import {repaymentText} from '../src/repaymentCopy.ts'

const entry=resolve('repayment-review.jsx')
const result=await build({
  configFile:false,logLevel:'error',
  build:{write:false,target:'es2022',rolldownOptions:{input:entry,output:{codeSplitting:false}}},
  plugins:[{
    name:'read-only-forms',
    resolveId(id){if(id===entry)return id},
    transform(code,id){
      if(id.endsWith('/src/Portfolio.tsx'))return code
        .replace('inspect(position, 0n)','Promise.resolve({l:{status:1}})')
        .replace('claimStatus(position)','Promise.resolve(window.claimKey)')+'\nexport {Manage}'
      if(id.endsWith('/src/Automation.tsx'))return code+'\nexport {Reserves,Protection,Renewal}'
      if(id.endsWith('/src/Advanced.tsx'))return code+'\nexport {Sale,Refinance}'
      if(id.endsWith('/src/Instant.tsx'))return code.replace('availability(access)','Promise.resolve(undefined)')
        .replace('await permission(k, rule.slot)','({rule:{termsSetAt:1n},consent:{fills:false},age:3600n,ready:0n,now:1n})')
    },
    load(id){
      if(id!==entry)return
      return `
import {Manage} from './src/Portfolio.tsx'
import {Protection,Reserves,Renewal} from './src/Automation.tsx'
import {RenewalChecks} from './src/RenewalChecks.tsx'
import {createRoot} from 'react-dom/client'
import {DisplayLanguage} from './src/displayContext.ts'
import {Sale,Refinance} from './src/Advanced.tsx'
import {Dialog} from './src/ui.tsx'
import {InstantBorrow,InstantRule} from './src/Instant.tsx'
import {pairs,assets} from './src/model.ts'
import './src/style.css'
import './src/accessibility.css'
import './src/controls.css'
window.checkSetting=(scenario)=>{
  const cap={enabled:false,maxExtensionFee:0n,minRateBps:350,maxRateBps:500,maxNewExpiry:1809086400n}
  const funds=[zero,unit,unit,4n*unit,5n*unit]
  const state={pair,p:{pair},time:1800000000n,automated:false,paused:false,borrower:true,term:[7],config:{},
    funds:[{balance:unit,allowance:0n},{balance:unit,allowance:0n}],
    loan:{l:{interestRateBps:450},due:1800086400n,bc:cap,lc:cap,funding:funds},
    checks:{borrower:{...cap,enabled:true},lender:cap,until:2n**64n-1n,aboveLimit:true,funding:funds,fee:unit},
    cushion:{target:4n*unit,gap:3n*unit}}
  const Component={payments:Protection,reserves:Reserves,renewal:Renewal,fee:RenewalChecks}[scenario]
  root.render(<DisplayLanguage.Provider value={document.documentElement.lang}>
    <Dialog key={scenario} title={pair.id} close={()=>{}}><div className="automation">
      <Component s={state} prepare={false} review={()=>{throw Error('Unexpected submission')}}/>
    </div></Dialog></DisplayLanguage.Provider>)
}
const root=createRoot(document.querySelector('#root'))
const pair=pairs.find(p=>p.id==='mUSDC-mWETH')
const zero='0x'+'0'.repeat(40), account='0x'+'1'.repeat(40)
const unit=10n**18n
window.show=(lang,theme,scenario)=>{
  document.documentElement.lang=lang
  document.documentElement.dir=lang==='ar'?'rtl':'ltr'
  document.querySelector('#root').className='app '+theme
  if(scenario.startsWith('claim')){
    window.claimKey=scenario
    const borrower=scenario!=='claimAuthorized'
    const credits=[borrower?{amount:8n*unit/100n,coin:'mWETH'}:{amount:100n*unit,coin:'mUSDC'}]
    const target={account,pair,status:1,id:42,borrower,pending:true,credits}
    root.render(<DisplayLanguage.Provider value={lang}>
      <Manage key={lang+theme+scenario} close={()=>{}} account={account} combine={()=>{}} target={target}/>
    </DisplayLanguage.Provider>)
    return
  }
  if(scenario==='instant'){
    root.render(<DisplayLanguage.Provider value={lang}><div className="automation panel pad" key={lang+theme}>
      <InstantBorrow access={{pair,account}} terms={{pair,days:30,apr:500,amount:unit,collateral:unit}} ready={true}/>
      <InstantRule data={{coin:pair.coin,account}} rule={{collateralAsset:assets[pair.pledge],detail:{termsSetAt:1n},slot:0,maxDurationDays:30,minRateBps:450,maxExposure:10n*unit}} changed={()=>{}}/>
    </div></DisplayLanguage.Provider>)
    return
  }
  const d={p:{pair,account},s:{funds:[{balance:0n},{allowance:0n}],paused:false},
    old:{interestRateBps:500n,collateralAmount:unit},routes:[],hold:[2,1800086400n],
    now:1800000000n,grace:1800086400n,auto:false,caps:{enabled:true,maxRateBps:550,maxNewExpiry:1809086400n},
    live:true,offerId:scenario==='permit'?42n:0n,offer:{interestRateBps:500,durationDays:30,expiresAt:1800086400n,refinanceCarryOver:true},
    payment:[0n,10n*unit,0n,unit,2n*unit,zero],approval:0n}
  const Component=scenario==='convert'?Sale:Refinance
  root.render(<DisplayLanguage.Provider value={lang}><Dialog key={lang+theme+scenario} title={pair.id} close={()=>{}}>
    <div className="automation"><Component d={d} review={()=>{throw Error('Unexpected submission')}}/></div>
  </Dialog></DisplayLanguage.Provider>)
}`
    }
  }]
})
const directory=process.env.LOCALE_OUTPUT
if(directory)await mkdir(directory,{recursive:true})
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try{
  const page=await browser.newPage()
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',r=>r.request().resourceType()==='document'?r.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div>'}):r.abort())
  await page.goto('https://alpha06.test')
  for(const item of result.output)if(item.fileName.endsWith('.css'))await page.addStyleTag({content:item.source})
  await page.addScriptTag({type:'module',content:result.output.find(item=>item.isEntry).code})
  await page.waitForFunction(()=>!!window.show)
  for(const lang of languages){
    const r=repaymentText(lang)
    for(const width of [375,1280])for(const theme of ['dark','light']){
      await page.setViewportSize({width,height:width===375?835:970})
      for(const state of ['claimDisabled','claimAuthorized','claimUnverified','claimInactive','claimUnavailable']){
        const key=[state,lang,width,theme].join('-')
        await page.evaluate(args=>window.show(...args),[lang,theme,state])
        const dialog=page.locator('dialog[open]')
        const panel=dialog.locator('.claimPermission')
        await panel.getByText(advancedText(lang)(state),{exact:true}).waitFor({timeout:5000})
        if(state==='claimDisabled'){
          await panel.locator('.topicInfo').press('Enter')
          await page.locator('dialog.guidePanel[open]').waitFor()
          await page.keyboard.press('Escape')
          await page.locator('dialog.guidePanel[open]').waitFor({state:'hidden'})
        }
        assert.deepEqual(errors,[],key)
        assert.equal(await dialog.locator('.claimAction').count(),2,key)
        assert.ok(await dialog.evaluate(d=>[d,...d.querySelectorAll('.claimAction')].every(el=>el.scrollWidth<=el.clientWidth+1)),key)
        if(directory)await page.screenshot({path:resolve(directory,key+'.png')})
      }
    }
    for(const width of [390,1366])for(const theme of ['dark','light']){
      await page.setViewportSize({width,height:844})
      for(const scenario of ['permit','limits','convert','instant']){
        const key=[scenario,lang,width,theme].join('-')
        await page.evaluate(async args=>{window.show(...args);await new Promise(res=>requestAnimationFrame(()=>requestAnimationFrame(res)))},[lang,theme,scenario])
        assert.deepEqual(errors,[],key)
        const dialog=page.locator('dialog[open]')
        if(scenario==='instant'){
          const t=instantText(lang)
          await page.getByText(t('Check instant rate'),{exact:true}).waitFor({timeout:2500})
          if(directory)await page.screenshot({path:resolve(directory,'borrow-'+key+'.png')})
          await page.getByText(t('Instant lending settings'),{exact:true}).click()
          assert.deepEqual(errors,[],key)
          const content=await dialog.innerText({timeout:2500})
          assert.ok(content.includes(t('Instant fills disabled.')),key)
          assert.match(content,/3600/)
          assert.match(content,/10 mUSDC/)
          assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1),key)
          if(directory)await page.screenshot({path:resolve(directory,key+'.png')})
          continue
        }
        const text=await dialog.innerText()
        assert.ok(text.includes(r(scenario==='permit'?'Maximum wallet share through expiry':scenario==='limits'?'New term':'Use pledged collateral')),key)
        assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1),key)
        if(scenario==='permit'){
          assert.match(text,/#42/)
          assert.match(text,/2 mUSDC/)
          assert.ok(await dialog.locator('.automation button:disabled').count()>0,key)
        }
        if(scenario==='convert'){
          const menu=dialog.locator('select')
          assert.equal(await menu.inputValue(),'mWETH')
          if(await menu.evaluate(n=>getComputedStyle(n).appearance==='base-select'))await menu.click()
        }
        if(directory)await page.screenshot({path:resolve(directory,key+'.png')})
        if(scenario==='convert')await page.keyboard.press('Escape')
      }
      for(const scenario of ['payments','reserves','renewal','fee']){
        const key=[scenario,lang,width,theme].join('-')
        const t=automationText(lang)
        await page.evaluate(async scenario=>{window.checkSetting(scenario);await new Promise(res=>requestAnimationFrame(()=>requestAnimationFrame(res)))},scenario)
        assert.deepEqual(errors,[],key)
        const dialog=page.locator('dialog[open]')
        const text=await dialog.innerText()
        if(scenario==='payments'){
          assert.ok(text.includes(t('No periodic interest on this loan.')),key)
          assert.equal(await dialog.locator('input:checked').count(),0,key)
          await dialog.getByRole('checkbox').first().check()
          await dialog.locator('input[type=number]').fill('86401')
          assert.equal(await dialog.getByRole('alert').innerText(),t('Choose 0 to 86,400 whole seconds.'),key)
          assert.ok(await dialog.locator('.automation > button').isDisabled(),key)
        }
        if(scenario==='reserves'){
          assert.ok(text.includes(t('Remaining gap after full wallet balance')),key)
          assert.ok(text.includes('2 mWETH'),key)
        }
        if(scenario==='renewal')assert.ok(text.includes(t('Automated renewals are switched off by the protocol.')),key)
        if(scenario==='fee'){
          assert.ok(text.includes('2 mUSDC')&&text.includes(t('The quoted fee exceeds the borrower’s limit.')),key)
          assert.ok(text.includes(' UTC') && text.includes('—') && !text.includes('Invalid Date'),key)
        }
        assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1),key)
        if(directory)await page.screenshot({path:resolve(directory,key+'.png')})
      }
    }
    console.log(lang,'passed')
  }
}finally{await browser.close()}
