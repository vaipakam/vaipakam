// Run after npm run build. No extension, real wallet, RPC or external requests.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const origin = 'https://alpha06.test'
const output = process.env.LAYOUT_OUTPUT
if (output) await mkdir(output, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || (!existsSync(chromium.executablePath()) ? '/usr/bin/chromium' : undefined) })
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ serviceWorkers: 'block', colorScheme: theme, locale: 'en-US' })
    page.setDefaultTimeout(8000)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.routeWebSocket('**/*', ws => ws.close())
    await page.route('**/*', route => {
      const {origin: host, pathname} = new URL(route.request().url())
      if (host === 'https://indexer.vaipakam.com' && pathname === '/health/ingest') {
        return route.fulfill({
          headers: {'access-control-allow-origin': origin},
          json: {chains: [84532, 421614, 97].map(chainId => ({
            chainId, replay: {replaying: false}, deployment: {diamond: deployments[chainId].diamond, resetPending: false},
          }))},
        })
      }
      if (host !== origin) return route.abort()
      if (pathname === '/api/market') return route.fulfill({json:{time:Date.now(),offers:[],loans:[]}})
      if (!/^\/(?:assets\/[\w.-]+\.(js|css)|[\w-]+\.svg)?$/.test(pathname)) return route.abort()
      return route.fulfill({ path: 'dist' + (pathname === '/' ? '/index.html' : pathname) })
    })
    await page.addInitScript(value => {localStorage.theme = value}, theme)
    for (const [route, selector] of [['home','h1'],['markets','.pairs'],['guide','.userGuide']]) {
      await page.goto(origin+'/?network=84532#/'+route)
      await page.locator(selector).first().waitFor()
      if (route === 'home') await page.getByText('No open orders', {exact:true}).waitFor()
      if (route === 'markets') await page.getByText('No matching markets.', {exact:false}).waitFor()
      await page.locator(theme === 'light' ? '.app.light' : '.app:not(.light)').waitFor()
      for (const width of [320,360,390,430,768,1024,1366,1920]) {
        await page.setViewportSize({width,height:844})
        const id = [route,theme,width].join('-')
        await page.evaluate(async () => {
          await document.fonts.ready
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
        })
        if (output) await page.screenshot({path:join(output,id+'.png'),fullPage:true,animations:'disabled'})
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1), id+' overflow')
        assert.deepEqual(errors,[],id)
      }
      console.log(route,theme,'8 widths passed')
    }
    // A disconnected visitor can enter ID zero even when the token report stalls or fails.
    for (const width of [390, 1366]) {
      await page.setViewportSize({width, height:844})
      await page.goto(origin+'/?network=84532#/markets/rent/new')
      const editor = page.locator('.rentEditor')
      const token = editor.getByRole('textbox', { name:'Token ID', exact:true })
      const access = editor.getByRole('button', { name:'Connect to check market access', exact:true })
      await token.fill('-1')
      assert.equal(await editor.locator('.access').count(), 0)
      const pattern = '**/api/token-check?*'
      const held = Promise.withResolvers()
      const intercept = route => { held.resolve(route) }
      await page.route(pattern, intercept)
      try {
        await token.fill('0')
        const pending = editor.locator('.tokenCheck summary')
        await pending.filter({hasText:'Checking'}).waitFor()
        await access.waitFor()
        assert.ok(await access.isEnabled())
        const request = await Promise.race([held.promise, new Promise(resolve => setTimeout(() => resolve(null), 5000).unref())])
        assert.ok(request, 'Token report was not requested')
        await request.abort()
        await pending.filter({hasText:'Limited coverage'}).waitFor()
        assert.equal(await token.inputValue(), '0')
        assert.ok(await access.isVisible() && await access.isEnabled())
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1))
        if (output) await page.screenshot({path:join(output,'rental-'+theme+'-'+width+'.png'),fullPage:true})
        await token.fill('-1')
        await access.waitFor({state:'detached'})
        assert.deepEqual(errors, [])
      } finally {
        await page.unroute(pattern, intercept)
      }
    }
    await page.close()
  }
} finally {
  await browser.close()
}
