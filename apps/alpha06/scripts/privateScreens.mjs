// Render actual forms, with deterministic read results and no provider or submission.
import {build} from 'vite'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {languages} from '../src/language.ts'
import {privateText} from '../src/privateCopy.ts'

const entry=resolve('private-editor.jsx')
const result=await build({
  configFile:false,logLevel:'error',
  build:{write:false,target:'es2022',rolldownOptions:{input:entry,output:{codeSplitting:false}}},
  plugins:[{
    name:'read-only-forms',
    resolveId(id){if(id===entry)return id},
    load(id){
      if(id!==entry)return
      return `
import {createRoot} from 'react-dom/client'
import {DisplayLanguage} from './src/displayContext.ts'
import Private from './src/Private.tsx'
import {WalletContext} from './src/walletContext.ts'
import './src/style.css'
import './src/accessibility.css'
import './src/controls.css'
const root=createRoot(document.querySelector('#root'))
const account='0x'+'1'.repeat(40)
const provider={request(){throw Error('Unexpected wallet request')}}
window.show=(lang,theme)=>{
  document.documentElement.lang=lang
  document.documentElement.dir=lang==='ar'?'rtl':'ltr'
  document.querySelector('#root').className='app '+theme
  root.render(<DisplayLanguage.Provider value={lang}><WalletContext.Provider value={provider}>
    <Private key={lang+theme} account={account}/>
  </WalletContext.Provider></DisplayLanguage.Provider>)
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
    const t=privateText(lang)
    for(const width of [390,1366])for(const theme of ['dark','light']){
      const key=['private',lang,width,theme].join('-')
      await page.setViewportSize({width,height:844})
      await page.evaluate(args=>window.show(...args),[lang,theme])
      const editor=page.locator('.priv')
      await editor.getByText(t('Review private offer'),{exact:true}).waitFor({timeout:4000})
      const expiry=editor.locator('select').last()
      assert.deepEqual(await expiry.locator('option').evaluateAll(nodes=>nodes.map(n=>n.value)),['1','24','72','168'],key)
      if(lang==='en')assert.deepEqual(await expiry.locator('option').allTextContents(),['1 hour','24 hours','72 hours','168 hours'],key)
      await expiry.selectOption('72')
      await editor.getByText(t('Review private offer'),{exact:true}).click()
      await editor.getByRole('status').filter({hasText:t('Enter positive amounts, APR up to 100% with at most two decimals and a term of 1–365 days.')}).waitFor({timeout:3000})
      assert.equal(await expiry.inputValue(),'72',key)
      assert.ok(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth+1),key)
      if(directory)await page.screenshot({path:resolve(directory,key+'.png'),fullPage:true})
      if(await expiry.evaluate(el=>getComputedStyle(el).appearance==='base-select')){
        await expiry.click()
        if(directory)await page.screenshot({path:resolve(directory,key+'-expiry.png')})
        await page.keyboard.press('Escape')
      }
      await editor.getByText(t('Sent offers'),{exact:true}).click()
      await editor.getByText(t('No private offers saved here.'),{exact:true}).waitFor({timeout:3000})
      assert.deepEqual(errors,[],key)
    }
    console.log(lang,'passed')
  }
}finally{await browser.close()}
