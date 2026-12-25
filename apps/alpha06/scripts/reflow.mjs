// Layout equivalents of a 1280×1024 window at browser zoom, plus text-only
// enlargement. Device scale alone would leave the CSS layout unchanged.
import { chromium } from 'playwright'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { marketPage, origin } from './marketPage.mjs'
import { modes, layoutIssues } from './reflowCases.mjs'
import { languages } from '../src/language.ts'

const output=process.env.ALPHA06_CAPTURE_DIR
const browser=await chromium.launch({
  executablePath:process.env.CHROMIUM_PATH || (existsSync(chromium.executablePath()) ? undefined : '/usr/bin/chromium'),
})
const failures=[]
async function run(language,theme,[mode,width,height,scale]) {
  const page=await marketPage(browser,language,width,theme,height,{desktop: mode.startsWith('zoom')})
  const key=[language,theme,mode].join('-')
  const errors=[]
  page.setDefaultTimeout(20000)
  page.on('pageerror',e=>errors.push(e.message))
  async function inspect(name,selector) {
    const subject=page.locator(selector).first()
    await subject.waitFor()
    const metrics=await page.evaluate(async ({selector,scale})=>{
      const target=document.querySelector(selector)
      await document.fonts.ready
      // Capture original computed sizes first to avoid compounding inherited sizes.
      if(scale!==1) {
        const nodes=[...document.querySelectorAll('.app, .app *')].filter(n=>n instanceof HTMLElement)
        const initial=nodes.map(n=>parseFloat(getComputedStyle(n).fontSize))
        nodes.forEach((n,i)=>n.style.setProperty('font-size',initial[i]*scale+'px','important'))
      }
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      const focus=target.querySelector('.orderDifferences') ?? target
      focus.scrollIntoView({block:focus.offsetHeight>innerHeight*.7?'start':'center',behavior:'instant'})
      const elements=[target,...target.querySelectorAll('h1,h2,h3,summary,p,button,a,dt,dd,small,.guideQuery span'),
        ...document.querySelectorAll('header button,header .navigation,header nav a')]
      return {
        width:document.documentElement.scrollWidth,
        elements:elements.filter(el=>el.checkVisibility()).map(el=>({
          label:el.tagName+' '+el.className+' '+el.textContent.slice(0,22),
          width:el.clientWidth,height:el.clientHeight,scrollWidth:el.scrollWidth,scrollHeight:el.scrollHeight,
          scrollable:['auto','scroll'].includes(getComputedStyle(el).overflowY),
        })),
      }
    },{selector,scale})
    const problems=layoutIssues(width,metrics.width,metrics.elements)
    if(problems.length) {failures.push(key+'-'+name);console.log(key,name,JSON.stringify(problems.slice(0,8)))}
    if(output)await page.screenshot({path:join(output,key+'-'+name+'.png'),animations:'disabled'})
  }
  try {
    let step=0
    const go=async path=>{
      await page.goto(origin+'/?network=84532&view='+(++step)+'#/'+path)
      await page.locator(theme==='dark'?'.app:not(.light)':'.app.light').waitFor()
      await page.locator('main h1').first().waitFor()
      await page.locator('html[lang="'+language+'"]').waitFor()
    }
    await go('guide/settings/channels')
    await page.locator('.guideArticle[lang="'+language+'"]').waitFor()
    await inspect('article','.guideArticle')
    await page.evaluate(()=>scrollTo(0,0))
    if(output)await page.screenshot({path:join(output,key+'-navigation.png')})
    await go('guide')
    await page.locator('.userGuide details[lang="'+language+'"] summary').click()
    await inspect('glossary','.userGuide')
    await go('markets/mUSDC-mWETH')
    const ticket=page.locator('.ticket')
    await ticket.locator('.routingOptions summary').press('Enter')
    await ticket.locator('input[inputmode=decimal]').first().fill('15')
    await ticket.locator('.orderDifferences summary').click()
    await ticket.locator('.dateOffers summary').press('Enter')
    await inspect('orders','.ticket')
    if(output) {
      await ticket.locator('.compareTerm').evaluate(el=>el.scrollIntoView({block:'center'}))
      await page.screenshot({path:join(output,key+'-comparison.png'),animations:'disabled'})
    }
    await go('markets/mUSDC-mWETH/post-borrow')
    const opener=ticket.locator('.timingChoice .topicInfo')
    await opener.press('Enter')
    await inspect('timing','dialog.guidePanel.brief')
    const panel=page.locator('dialog.guidePanel')
    for(const selector of ['.icon',':scope > button']) {
      const action=panel.locator(selector)
      // A full-height desktop popover can scroll. Mobile keeps actions in view.
      if(width>=700)await action.scrollIntoViewIfNeeded()
      const box=await action.boundingBox()
      if(!box || box.x<0 || box.x+box.width>width || box.y<0 || box.y+box.height>height)
        failures.push(key+'-'+selector)
      await action.click({trial:true})
    }
    const rows=panel.locator('.timingRows')
    if(await rows.evaluate(el=>el.scrollHeight>el.clientHeight)) {
      await panel.locator('.icon').focus()
      await page.keyboard.press('Tab')
      assert.ok(await rows.evaluate(el=>el===document.activeElement),key+' scroll focus')
      await page.keyboard.press('End')
      await page.waitForFunction(()=>{
        const el=document.querySelector('dialog.guidePanel .timingRows')
        return el && el.scrollHeight-el.scrollTop-el.clientHeight<2
      })
    }
    await page.keyboard.press('Escape')
    assert.ok(await opener.evaluate(el=>el===document.activeElement))
    assert.deepEqual(errors,[])
    console.log(key,'checked')
  } finally {await page.close()}
}
try {
  for(const lang of process.env.ALPHA06_ALL_LANGUAGES ? languages : ['en','ta','ar']) {
    for(const theme of ['dark','light']) {
      await Promise.all(modes.map(mode=>run(lang,theme,mode)))
    }
  }
  assert.deepEqual(failures,[])
} finally {await browser.close()}
