// Actual account components with deterministic snapshots. No wallet or network.
import { build } from 'vite'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
const entry = resolve('protection-review.jsx')
const result = await build({
  configFile: false,
  logLevel: 'error',
  build: { write: false, target: 'es2022', rolldownOptions: { input: entry, output: { codeSplitting: false } } },
  plugins: [
    {
      name: 'protection-review',
      resolveId(id) {
        if (id === entry) return id
      },
      load(id) {
        if (id === entry)
          return `
import React from 'react'
import {createRoot} from 'react-dom/client'
import {DisplayLanguage} from './src/displayContext.ts'
import {Settings,ProtectionCenter} from './src/Security.tsx'
import {WalletContext} from './src/walletContext.ts'
import {translate} from './src/language.ts'
import {repaymentText} from './src/repaymentCopy.ts'
window.refreshText=lang=>repaymentText(lang)('Refresh details')
window.translate=translate
import {Workflow} from './src/Advanced.tsx'
import {describe} from './src/marketSettings.ts'
import {vaultFact} from './src/vaultFacts.ts'
window.fact=vaultFact
import {Dialog} from './src/ui.tsx'
import './src/style.css'
import './src/accessibility.css'
import './src/controls.css'
const root=createRoot(document.getElementById('root'))
const address=n=>'0x'+String(n).repeat(40)
window.show=(theme,state,lang='en')=>{
 document.documentElement.lang=lang
 document.documentElement.dir=lang==='ar'?'rtl':'ltr'
 document.getElementById('root').className='app '+theme
 const owner=address(1),backup=address(2),none=address(0),now=1800000000n
 if(state==='missingWallet' || state==='wrongNetwork') {
   window.calls=[]
   const provider={request:async ({method})=>{
     window.calls.push(method)
     if(method==='eth_accounts')return [owner]
     if(method==='eth_chainId')return '0x61'
     throw Error('Unexpected request')
   }}
   root.render(<DisplayLanguage.Provider value={lang}><WalletContext.Provider value={state==='missingWallet'?undefined:provider}>
     <ProtectionCenter key={theme+state+innerWidth+lang} start="access" account={owner} refresh={()=>{}}/>
   </WalletContext.Provider></DisplayLanguage.Provider>)
   return
 }
 if(state==='access') {
   const access={account:owner,chosen:0,effective:0,version:0n,delay:600n,gate:false}
   window.writes=0
   root.render(<Workflow key={theme+innerWidth} title="Account controls" close={()=>{}}>{review=>
     <button onClick={()=>review({...describe(access,{level:2}),
       warning:'I understand how this changes access on Base Sepolia. Funds can be lost.',
       run:async()=>{window.writes++}})}>Review tier</button>
   }</Workflow>)
   return
 }
 const locked=state==='locked'
 const s={owner,account:['backup','claim'].includes(state)?backup:owner,vault:address(3),now,
 core:[state!=='setup',locked,259200,owner,false],bounds:[172800n,432000n],
 dates:new Map([[2,[now,now+86400n]],[4,[now,now+86400n]],[3,[state==='mixed'?now+60n:now,now+86400n]]]),
 pending:[172800,state==='shorter'||state==='mixed'?now:0n,locked?now:0n,state==='mixed'?now+60n:state==='off'?now:0n,locked?now-172800n:0n],
 backup:[['setup','backup','pending'].includes(state)?none:backup,state==='pending'?backup:none,now+345600n,false,0n],
 claim:state==='claim'?[true,2592000,0,0n,backup,now-2592000n,now,now+86400n,0n]:[false,0,0,0n,none,0n,0n,0n,0n],
 roles:[true,false,172800,0n,none,[address(5)],[address(7)]],coverage:'Coverage unknown.',cosign:true,cosignOffAt:0n,alerts:'Recovery claim alerts · coverage unknown.',
 movable:state==='unknown'?undefined:[[10n**18n,0n,0n,0n],backup,false,[true,true,false,true]]}
 root.render(<DisplayLanguage.Provider value={lang}><Dialog key={theme+state+innerWidth+lang} title="Account controls" close={()=>{}}><div className="automation"><div className="vaultControls"><Settings s={s} review={task=>{window.review=task.label}}/></div></div></Dialog></DisplayLanguage.Provider>)
}`
      },
    },
  ],
})
const directory = process.env.ALPHA06_CAPTURE_DIR
if (directory) await mkdir(directory, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) =>
    r.request().resourceType() === 'document'
      ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
      : r.abort(),
  )
  await page.goto('https://alpha06.test')
  for (const item of result.output) if (item.fileName.endsWith('.css')) await page.addStyleTag({ content: item.source })
  await page.addScriptTag({ type: 'module', content: result.output.find((item) => item.isEntry).code })
  await page.waitForFunction(() => !!window.show)
  page.setDefaultTimeout(4000)
  for (const width of [390, 1366])
    for (const theme of ['dark', 'light']) {
      await page.setViewportSize({ width, height: 844 })
      await page.evaluate(theme => window.show(theme,'access'), theme)
      const openTier = page.getByText('Review tier')
      await openTier.click()
      const review = page.locator('.accessReview')
      await review.getByText(/Restricted to Custom assets after 10 min/).waitFor()
      await review.getByText(/Risk terms version 0/).waitFor()
      await review.getByText(/Enforcement is off/).waitFor()
      const confirm = page.getByRole('button',{name:'Confirm in wallet'})
      const ack = page.getByRole('checkbox')
      assert.ok(await confirm.isDisabled())
      await page.locator('.reviewConsent span').click()
      assert.ok(await ack.isChecked() && await confirm.isEnabled())
      assert.ok(await review.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      const box = await ack.boundingBox()
      const text = await page.locator('.reviewConsent span').boundingBox()
      assert.ok(box.x+box.width < text.x && Math.abs(box.y-text.y)<5)
      if(directory) await page.screenshot({path:resolve(directory,'access-'+width+'-'+theme+'.png')})
      await page.getByRole('button',{name:'Back',exact:true}).click()
      await openTier.click()
      assert.ok(!(await ack.isChecked()) && await confirm.isDisabled())
      assert.equal(await page.evaluate(()=>window.writes),0)
      for (const state of [
        'setup',
        'backup',
        'pending',
        'locked',
        'claim',
        'unknown',
        'delay',
        'claims',
        'roles',
        'shorter',
        'mixed',
        'off',
      ]) {
        await page.evaluate(
          async (args) => {
            window.show(...args)
            await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)))
          },
          [theme, state],
        )
        assert.deepEqual(errors, [])
        const panel = page.locator('dialog[open]')
        await panel.waitFor()
        const button = (name) => panel.getByRole('button', { name })
        if (state === 'roles') {
          await panel.getByText('Signers and destinations').click()
          await panel.getByText('Additional signers · 1').waitFor()
        }
        if (state === 'setup') {
          await panel.getByText('Set up a recovery address').click()
          assert.ok(await button('Verify and review').isDisabled())
        }
        if (state === 'backup') await button('Sign backup proof').waitFor()
        if (state === 'pending') assert.equal(await panel.getByText('Permanent recovery', { exact: true }).count(), 0)
        if (['locked', 'shorter', 'mixed', 'off'].includes(state)) {
          const apply = panel.getByRole('button',{name:/^Review and apply/})
          assert.equal(await apply.count(),1)
          await apply.click()
          const message = await page.evaluate(() => window.review)
          if (state === 'off') {
            assert.match(message, /Queued payouts can prevent switch-off/)
            assert.match(message, /If switch-off applies, it removes signers/)
          } else assert.doesNotMatch(message, /switch.off|removes signers/i)
          if (state === 'locked') assert.match(message, /Unlock ·/)
          if (state === 'shorter' || state === 'mixed') assert.match(message, /Shorter delay · 2 days/)
        }
        if (state === 'unknown' || state === 'claim') {
          await panel.getByText('Permanent recovery', { exact: true }).click()
          if (state === 'unknown') assert.equal(await button('Review recovery').count(), 0)
          else {
            assert.ok(await button('Review recovery').isDisabled())
            await panel.getByLabel('Type RECOVER').fill('RECOVER')
            await button('Review recovery').click()
            assert.match(await page.evaluate(() => window.review), /mWETH 1/)
          }
        }
        if (state === 'delay' || state === 'claims') {
          await panel
            .locator('summary')
            .filter({ hasText: state === 'delay' ? 'Withdrawal delay' : 'Lost-wallet recovery' })
            .click()
          const input = panel.getByLabel(state === 'delay' ? 'Delay in days' : 'Wait in days')
          const review = button(state === 'delay' ? 'Review delay' : 'Review enabling claims')
          await input.fill(state === 'delay' ? '6' : '29')
          assert.ok(await review.isDisabled())
          await input.fill(state === 'delay' ? '4' : '30')
          assert.ok(await review.isEnabled())
        }
        const section = panel.locator('details[open] .vaultSection')
        if (await section.count()) {
          assert.equal(await section.evaluate((el) => getComputedStyle(el).display), 'grid')
          await section.evaluate((el) => el.closest('details').scrollIntoView({ block: 'start' }))
        }
        assert.ok(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), state)
        if (directory) await page.screenshot({ path: resolve(directory, [state, width, theme].join('-') + '.png') })
      }
    }
  for (const lang of ['en','es','fr','de','ta','hi','zh','ja','ko','ar']) {
    for (const width of [390,1366]) for (const theme of ['light','dark']) {
      await page.setViewportSize({ width, height:844 })
      for (const state of ['missingWallet','wrongNetwork']) {
        const [title,back,refresh] = await page.evaluate(([theme,state,lang])=>{
          window.show(theme,state,lang)
          return [window.translate(lang,'Market access'),window.translate(lang,'Account controls'),window.fact(lang,'Refresh access')]
        },[theme,state,lang])
        const panel = page.locator('dialog[open]')
        const status = panel.locator('.accessPanel [role=status]')
        await status.waitFor()
        await panel.locator('.accessPanel h3').filter({hasText:title}).waitFor()
        const retry = panel.getByRole('button',{name:refresh,exact:true})
        const general = panel.getByRole('button',{name:await page.evaluate(lang=>window.refreshText(lang),lang),exact:true})
        assert.equal(await general.count(),0)
        if (state==='missingWallet') {
          assert.ok(await retry.isDisabled())
          assert.match(await status.innerText(), /Base Sepolia/)
          assert.deepEqual(await page.evaluate(()=>window.calls), [])
        } else {
          const refused = await page.evaluate(lang=>window.fact(lang,'Could not verify your tier, waiting period or Strict mode. Refresh before changing access.'),lang)
          await status.filter({hasText:refused}).waitFor()
          await retry.press('Enter')
          await page.waitForFunction(()=>window.calls.filter(x=>x==='eth_accounts').length>=2)
          await status.filter({hasText:refused}).waitFor()
          assert.ok(await page.evaluate(()=>window.calls.every(x=>['eth_chainId','eth_accounts'].includes(x))))
        }
        assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
        if(directory) await page.screenshot({path:resolve(directory,[state,lang,width,theme].join('-')+'.png')})
        await panel.getByRole('button',{name:back,exact:true}).press('Enter')
        await panel.getByRole('button',{name:title,exact:true}).waitFor()
        await general.waitFor()
      }
      for (const [state, key] of [
        ['setup','Set up a recovery address'], ['backup','Sign backup proof'], ['roles','Signers and destinations'],
        ['delay','Withdrawal delay'], ['claims','Lost-wallet recovery'], ['pending','New recovery address'],
      ]) {
        const title = await page.evaluate(([theme,lang,state,key])=>{
          window.show(theme,state,lang)
          return window.fact(lang,key)
        },[theme,lang,state,key])
        const panel = page.locator('dialog[open]')
        const target = panel.locator(state==='backup'?'button':state==='pending'?'strong':'summary').filter({hasText:title})
        await target.waitFor()
        if (state !== 'backup' && state !== 'pending') await target.click()
        if (state === 'setup') {
          const form = panel.locator('details[open]')
          await form.locator('input').fill('0x'+'1'.repeat(40))
          await form.locator('[role=alert]').waitFor()
          assert.ok(await form.locator('button').isDisabled())
          assert.equal(await form.locator('textarea').getAttribute('dir'),'ltr')
        }
        if (state === 'delay' || state === 'claims') {
          const form = panel.locator('details[open]')
          await form.locator('input').fill(state==='delay'?'1':'29')
          assert.ok(await form.locator('button').first().isDisabled())
          await form.locator('input').fill(state==='delay'?'4':'30')
          assert.ok(await form.locator('button').first().isEnabled())
        }
        assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1),[state,lang,width,theme].join('-'))
        await target.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}))
        if (directory) await page.screenshot({path:resolve(directory,[state,lang,width,theme].join('-')+'.png')})
      }
      await page.evaluate(([theme,lang]) => window.show(theme, 'claim',lang),[theme,lang])
      const panel = page.locator('dialog[open]')
      const claim = panel.locator('.vaultCard[role=alert]')
      await claim.waitFor()
      await page.waitForFunction(lang=>document.documentElement.lang===lang,lang)
      assert.equal(await claim.locator('dd bdi').count(),3)
      assert.ok((await claim.locator('dd').allTextContents()).every(x=>x.endsWith(' UTC')))
      if (lang !== 'en') assert.doesNotMatch(await claim.innerText(), /Execution opens|Recovery requested/)
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await claim.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
      if (directory) await page.screenshot({path:resolve(directory,['window',lang,width,theme].join('-')+'.png')})
      const title = await page.evaluate(lang => window.fact(lang, 'Permanent recovery'), lang)
      const section = panel.locator('details').filter({has: page.getByText(title,{exact:true})})
      await section.locator('summary').click()
      const input = section.getByLabel(/RECOVER/)
      const submit = section.getByRole('button')
      await input.fill('recover')
      assert.ok(await submit.isDisabled())
      await input.fill('RECOVER')
      assert.ok(await submit.isEnabled())
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await section.locator('.vaultNotice').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
      if (directory) await page.screenshot({path:resolve(directory,['permanent',lang,width,theme].join('-')+'.png')})
      await submit.click()
      const review = await page.evaluate(()=>window.review)
      for (const digit of ['1','2','3']) assert.ok(review.includes('0x'+digit.repeat(40)))
      assert.match(review,/mWETH 1/)
      assert.ok(review.includes(await section.locator('.vaultNotice').innerText()))
      if(lang!=='en') assert.doesNotMatch(review,/permanently locks|Destination wallet|Zero or unreadable/)
    }
  }
  assert.deepEqual(errors, [])
  console.log('80 access connection cases, 48 protection checks, 240 setup and role cases and 40 localized recovery windows and 40 permanent recovery forms passed')
} finally {
  await browser.close()
}
