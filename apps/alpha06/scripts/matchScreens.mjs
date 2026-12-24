// Offline search. The direct order data has three eligible offers and two with full-term interest.
import { chromium } from 'playwright'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { languages } from '../src/language.ts'
import { matchText } from '../src/matchText.ts'
import { marketPage, origin } from './marketPage.mjs'

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || (existsSync(chromium.executablePath()) ? undefined : '/usr/bin/chromium'),
})
const output = process.env.ALPHA06_CAPTURE_DIR
async function run(language,width,theme) {
  const page=await marketPage(browser,language,width,theme)
  const msg=matchText(language)
  const key=[language,width,theme].join('-')
  const ticket=page.locator('.ticket')
  const results=ticket.locator('.directResults')
  const routing=ticket.locator('.routingOptions')
  const amount=ticket.locator('input[inputmode=decimal]').first()
  const rates=ticket.locator('.rateLimit input')
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const capture=async(name,el)=>{
    await el.evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}))
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),key+' '+name)
    assert.ok(await ticket.evaluate(t=>t.scrollWidth<=t.clientWidth+1),key+' '+name)
    if(output)await page.screenshot({path:output+'/'+key+'-'+name+'.png',animations:'disabled'})
  }
  try {
    await page.goto(origin+'/#/markets/mUSDC-mWETH')
    await page.locator(theme==='dark'?'.app:not(.light)':'.app.light').waitFor()
    await results.getByText(msg('offers'),{exact:true}).waitFor()
    const count=results.locator('[role=status] bdi')
    assert.equal(await count.textContent(),'3',key)
    await routing.locator('summary').press('Enter')
    for (const key of ['fewest','cost','balanced']) {
      const control=routing.getByRole('button',{name:msg(key),exact:true})
      await control.press('Enter')
      assert.equal(await control.getAttribute('aria-pressed'),'true')
      assert.equal(await routing.locator('p').textContent(),msg(key+'Note'))
    }
    await capture('routing',routing)
    await routing.locator('summary').press('Enter')
    await capture('offers',results)
    await amount.fill('15')
    assert.equal(await count.textContent(),'0')
    await results.getByText(msg('smaller')).waitFor()
    const opener=ticket.locator('h2 .topicInfo').first()
    await opener.press('Enter')
    await page.locator('dialog.guidePanel.brief > button').press('Enter')
    const guide=page.locator('dialog.guidePanel.article')
    await guide.locator('a[href="#/guide/borrowing/routes"]').waitFor()
    const detail=await guide.innerText()
    for (const key of ['compare','costNote','fewestNote','balancedNote','searchLimit']) assert.ok(detail.includes(msg(key)))
    assert.ok(await guide.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await capture('route-guide',guide)
    await page.keyboard.press('Escape')
    assert.equal(await amount.inputValue(),'15')
    assert.ok(await opener.evaluate(el=>el===document.activeElement))
    await results.locator('summary').click()
    await results.getByText(msg('amount'),{exact:true}).waitFor()
    await results.getByText(msg('early'),{exact:true}).waitFor()
    await capture('differences',results.locator('details'))
    await capture('smaller',results.locator('.match'))
    await rates.fill('1')
    assert.equal(await results.locator('.match').count(),0)
    await ticket.locator('.dateOffers summary').click()
    await capture('alternatives',ticket.locator('.dateOffers'))
    await results.getByRole('button',{name:msg('clear')}).click()
    assert.equal(await amount.inputValue(),'')
    assert.equal(await rates.inputValue(),'')
    assert.equal(await count.textContent(),'3')
    await page.goto(origin+'/#/markets/mUSDC-mWETH/lend')
    await page.reload()
    await results.getByText(msg('requests'),{exact:true}).waitFor()
    await rates.fill('90')
    await results.locator('summary').click()
    await results.getByText(msg('low'),{exact:true}).waitFor()
    await capture('requests',results)
    assert.deepEqual(errors,[])
    console.log(key,'routing, individual orders and exclusions passed')
  } catch(error) {
    console.log(key,await ticket.innerText({timeout:1000}).catch(()=>''),errors)
    throw error
  } finally {await page.close()}
}
try {
  for (const lang of process.env.ALPHA06_ALL_LANGUAGES ? languages : ['en','ar','ta'])
    for(const theme of ['dark','light']) await Promise.all([390,1366].map(width=>run(lang,width,theme)))
} finally {await browser.close()}
