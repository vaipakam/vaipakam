// Run after build. Exercise the production chunks with no wallet or live service.
import deployments from '@vaipakam/contracts/deployments.json' with {type:'json'}
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { topicIds } from '../src/help/topics.ts'
import { languages } from '../src/language.ts'
import { article, terms } from '../src/help/navigation.ts'
import { loadGuide } from '../src/help/catalogue.ts'

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || (existsSync(chromium.executablePath()) ? undefined : '/usr/bin/chromium'),
})
const output = process.env.ALPHA06_CAPTURE_DIR
const origin = 'https://alpha06.test'
async function screen(language, width, theme) {
  await loadGuide(language)
  const page = await browser.newPage({
    locale: language, viewport: {width, height: width === 390 ? 844 : 900}, isMobile: width === 390,
    hasTouch: width === 390, reducedMotion: 'reduce', serviceWorkers: 'block',
  })
  const key = [language, width, theme].join('-')
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(theme => { localStorage.theme = theme }, theme)
  await page.routeWebSocket('**/*', w => w.close())
  await page.route('**/*', route => {
    const u = new URL(route.request().url())
    if (u.pathname === '/health/ingest') return route.fulfill({headers:{'access-control-allow-origin':origin},json:{chains:[84532,421614,97].map(chainId=>({
      chainId,replay: {replaying: false}, deployment:{diamond:deployments[chainId].diamond,resetPending:false},
    }))}})
    if (u.origin !== origin) return route.abort()
    if (u.pathname === '/api/market') return route.fulfill({json:{offers:[], loans:[], time:Date.now()}})
    if (!/^\/(?:assets\/[\w.-]+\.(js|css)|[\w-]+\.svg)?$/.test(u.pathname)) return route.abort()
    return route.fulfill({path:'dist'+(u.pathname === '/' ? '/index.html' : u.pathname)})
  })
  async function capture(id) {
    const overflow = await page.evaluate(async () => {
      await document.fonts.ready
      const nodes = [document.documentElement,...document.querySelectorAll('.userGuide, .userGuide :is(h2,h3,dd,p,a),.guidePanel')]
      return nodes.filter(n => n.clientWidth && n.scrollWidth > n.clientWidth + 1).map(n=>n.tagName)
    })
    assert.deepEqual(overflow, [],key+' '+id)
    if (!output) return
    const prefix = output+'/'+key+'-'+id.replace('/','-')
    await page.evaluate(() => scrollTo({top:0,behavior:'instant'}))
    await page.screenshot({path:prefix+'.png', animations:'disabled'})
    if (['settings/channels','glossary','index','lending/exit'].includes(id)) {
      const end = await page.evaluate(() => document.documentElement.scrollHeight-innerHeight)
      if (end > 0) {
        await page.evaluate(top => scrollTo({top,behavior:'instant'}),end)
        await page.screenshot({path:prefix+'-end.png', animations:'disabled'})
        await page.evaluate(() => scrollTo({top:0,behavior:'instant'}))
      }
    }
  }
  try {
    await page.goto(origin+'/#/guide')
    await page.locator(theme==='dark'?'.app:not(.light)':'.app.light').waitFor()
    await page.locator('.userGuide details[lang="'+language+'"]').waitFor()
    const cards = page.locator('.guideGrid a')
    assert.equal(await cards.count(),topicIds.length)
    await capture('index')
    await page.locator('.userGuide summary').click()
    assert.deepEqual(await page.locator('.userGuide dd').allTextContents(),terms('',language).map(r=>r[2]))
    assert.ok(await page.locator('.userGuide details dt').evaluateAll(labels => labels.every(dt =>
      dt.nextElementSibling.getBoundingClientRect().top >= dt.getBoundingClientRect().bottom - 1
    )), key+' glossary definitions below terms')
    await capture('glossary')
    const query = page.locator('.userGuide input')
    await query.fill('nonexistent-00000')
    await page.locator('.userGuide [role=status]').waitFor()
    await capture('empty')
    await query.fill(article('portfolio/vault', language).title)
    await page.locator('.guideGrid a[href="#/guide/portfolio/vault"]').click()
    await page.locator('.guideArticle').waitFor()
    for (const id of topicIds) {
      const expected = article(id, language)
      await page.evaluate(id => { location.hash = '#/guide/'+id },id)
      await page.waitForFunction(title => document.querySelector('.guideArticle h2')?.textContent===title,expected.title)
      const panel = page.locator('.guideArticle')
      assert.equal(await panel.getAttribute('lang'),language,key+' '+id)
      assert.deepEqual(await panel.locator('.guideBody > h3 ~ p').allTextContents(),expected.detail.split('\n'))
      assert.equal(await panel.locator('.guideLinks a').count(),Math.min(3,topicIds.filter(k=>k!==id && k.split('/')[0]===id.split('/')[0]).length))
      if (id === 'settings/channels') {
        assert.equal(await panel.locator('bdi[dir=ltr]').textContent(), '@VaipakamBot')
      }
      await capture(id)
    }
    await page.evaluate(()=>{location.hash='#/guide/unknown-topic'})
    await page.locator('.userGuide [role=status]').first().waitFor()
    await capture('unknown')
    await page.goto(origin+'/#/home')
    const opener = page.locator('main .topicInfo').first()
    await opener.press('Enter')
    const dialog = page.locator('dialog.guidePanel')
    await dialog.waitFor()
    assert.equal(await dialog.getAttribute('lang'),language)
    await dialog.locator(':scope > button').click()
    const link = dialog.locator('a[href^="#/guide/"]')
    const topic = (await link.getAttribute('href')).slice('#/guide/'.length)
    assert.equal(await dialog.locator('h2').textContent(),article(topic,language).title)
    await capture('context')
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    assert.ok(await opener.evaluate(el=>el===document.activeElement))
    assert.deepEqual(errors,[])
    console.log(key, topicIds.length, 'articles passed')
  } finally { await page.close() }
}
try {
  for (const language of process.env.ALPHA06_ALL_LANGUAGES ? languages : ['en','ta','ar'])
    for (const theme of ['dark','light'])
      await Promise.all([390,1366].map(width => screen(language, width, theme)))
} finally { await browser.close() }
