// Local production build, blocked external requests. Optional screenshot directory.
import { chromium } from 'playwright'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const origin = 'https://alpha06.test'
const output = process.env.LOCALE_OUTPUT && join(process.env.LOCALE_OUTPUT, process.env.LOCALE_WALLET === '1' ? 'wallet' : 'public')
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
const connected = process.env.LOCALE_WALLET === '1'
const routes = connected ? ['portfolio','portfolio/orders','portfolio/funds','portfolio/auto','portfolio/history','portfolio/networks','portfolio/private','activity/mine','activity/alerts','settings'] : ['home','markets','markets/lend','markets/borrow','markets/mUSDC-mWETH','markets/nft','markets/rent','orders','portfolio','activity','activity/mine','activity/alerts','insights','guide','settings']
const errors = []
try {
  for (const locale of ['en','es','fr','de','ta','hi','zh','ja','ko','ar']) {
    if (output) await mkdir(join(output,locale), {recursive:true})
    for (const width of [375,1280]) for(const theme of ['light','dark']) {
      const page = await browser.newPage({serviceWorkers:'block', locale, viewport:{width,height:844}})
      page.setDefaultTimeout(8000)
      page.on('pageerror', e => errors.push([locale,e.message]))
      await page.routeWebSocket('**/*',ws=>ws.close())
      await page.route('**/*',route=>{
        const {origin:host,pathname} = new URL(route.request().url())
        if (host !== origin) return route.abort()
        if (pathname === '/api/market') return route.fulfill({json:{time:Date.now(),offers:[],loans:[]}})
        if (!/^\/(?:assets\/[\w.-]+\.(js|css)|[\w-]+\.svg)?$/.test(pathname)) return route.abort()
        return route.fulfill({path:'dist'+(pathname==='/'?'/index.html':pathname)})
      })
      await page.addInitScript(([lang,mode])=>{localStorage.theme=mode;localStorage.setItem('alpha06.language',lang)},[locale,theme])
      if (connected) await page.addInitScript(() => {
        window.ethereum = {
          on() {}, removeListener() {},
          async request({method}) {
            if (method === 'eth_accounts' || method === 'eth_requestAccounts') return ['0x1111111111111111111111111111111111111111']
            if (method === 'eth_chainId') return '0x14a34'
            throw Error('Read unavailable in offline language review')
          },
        }
      })
      await page.goto(origin+'/?network=84532#/home')
      await page.locator('main h1').first().waitFor()
      if (connected) {
        await page.locator('header button.primary').click()
        await page.getByText(/^Browser Wallet/).click()
        await page.locator('header button.primary').filter({hasText:/0x/}).waitFor()
      }
      const screens = {}
      for (const route of routes) {
        if(route==='settings') await page.locator('header button[aria-haspopup=dialog].icon').last().click()
        else await page.evaluate(path=>{location.hash='#/'+path},route)
        await page.waitForFunction(([path,withWallet]) => {
          if (!document.querySelector('main')?.getClientRects().length) return false
          if (path.startsWith('activity')) return document.querySelector('.activityLinks [aria-current]')?.hash === '#/' + path
          if (path === 'guide') return !!document.querySelector('.userGuide')
          if (path === 'settings') return !!document.querySelector('.preferences .locale')
          if (path === 'markets/nft' || path === 'markets/rent') return !!document.querySelector('main .overview')
          if (path === 'portfolio/private') return !!document.querySelector('.priv')
          if (path.startsWith('portfolio') && withWallet) return document.querySelector('.portfolioTabs [aria-current]')?.hash === '#/' + path
          return location.hash === '#/' + path
        },[route,connected])
        await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))})
        await page.locator('main').waitFor()
        assert.equal(await page.locator('html').getAttribute('lang'),locale)
        const info=await page.evaluate(()=>({text:document.body.innerText,dir:document.documentElement.dir,overflow:document.documentElement.scrollWidth-innerWidth}))
        if(info.text.length<80 || info.overflow>1 || (locale==='ar')!==(info.dir==='rtl'))errors.push([locale,route,width,info.overflow,info.dir])
        if (connected && locale !== 'en') {
          assert.doesNotMatch(info.text, /Indexed deadlines|Cannot check wallet actions|Positions unavailable|Orders unavailable|Loading alert preferences|Could not verify wallet terms|Account updates unavailable|Market data could not refresh/, locale+' '+route)
        }
        screens[route]=info.text
        if(output) await page.screenshot({path:join(output,locale,width+'-'+theme+'-'+route.replace('/','-')+'.png'),fullPage:true,animations:'disabled'})
      }
      if(output)await writeFile(join(output,locale,width+'-'+theme+'.json'),JSON.stringify(screens))
      await page.close()
      console.log(locale,width,theme,'checked')
    }
  }
  assert.deepEqual(errors,[])
} finally {await browser.close()}
