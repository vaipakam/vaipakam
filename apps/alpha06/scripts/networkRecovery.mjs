// Run after npm run build. No extension, real wallet, RPC or external requests.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const origin = 'https://alpha06.test'
const output = process.env.RECOVERY_OUTPUT
if (output) await mkdir(output, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || (!existsSync(chromium.executablePath()) ? '/usr/bin/chromium' : undefined) })
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ serviceWorkers: 'block', colorScheme: theme, locale: 'en-US' })
    await page.addInitScript(() => {
      window.ethereum = {
        on() {}, removeListener() {},
        async request({method}) {
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return ['0x1111111111111111111111111111111111111111']
          if (method === 'eth_chainId') return '0x14a34'
          throw Error('Offline fixture')
        },
      }
    })
    page.setDefaultTimeout(8000)
    let replay=false
    let offline=false
    let recover=false
    let calls={}
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.routeWebSocket('**/*', ws => ws.close())
    await page.route('**/*', route => {
      const {origin: host, pathname} = new URL(route.request().url())
      if (host === 'https://indexer.vaipakam.com' && pathname === '/health/ingest') {
        return route.fulfill({
          headers: {'access-control-allow-origin': origin},
          json: {chains: [84532, 421614, 97].map(chainId => ({
            chainId, replay: {replaying: replay && chainId===84532}, deployment: {diamond: deployments[chainId].diamond, resetPending: false},
          }))},
        })
      }
      if (host !== origin) return route.abort()
      if (pathname === '/api/market') {
        const id = new URL(route.request().url()).searchParams.get('network') || '84532'
        calls[id]=(calls[id]||0)+1
        if (offline || (id==='97' && !recover)) return route.fulfill({status:503})
        return route.fulfill({json:{time:Date.now(),offers:[],loans:[]}})
      }
      if (!/^\/(?:assets\/[\w.-]+\.(js|css)|[\w-]+\.svg)?$/.test(pathname)) return route.abort()
      return route.fulfill({ path: 'dist' + (pathname === '/' ? '/index.html' : pathname) })
    })
    await page.addInitScript(value => {localStorage.theme = value}, theme)
    for (const [route, selector] of [['markets','.pairs']]) {
      await page.goto(origin+'/?network=84532#/'+route)
      await page.locator(selector).first().waitFor()
      await page.locator(theme === 'light' ? '.app.light' : '.app:not(.light)').waitFor()
      for (const width of [390,1366]) {
        await page.setViewportSize({width,height:844})
        const id = [route,theme,width].join('-')
        await page.evaluate(async () => {
          await document.fonts.ready
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
        })
        const retry=page.getByRole('button',{name:/Retry BNB/})
        await retry.waitFor()
        assert.equal(await page.locator('.directoryTools [role=alert]').count(),0)
        await page.locator('footer').getByText('2/3', {exact:true}).waitFor()
        assert.equal(await page.locator('.networkFailure').count(),1)
        assert.ok(await page.getByRole("button",{name:"Watchlist",exact:true}).evaluate(button=>{
          const range=document.createRange()
          range.selectNodeContents(button.lastChild)
          return range.getClientRects().length===1
        }),id+" watchlist label")
        if(output)await page.screenshot({path:join(output,id+'-unavailable.png')})
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
        const before = {...calls}
        recover=true
        await retry.click()
        await page.locator('footer').getByText('3/3', {exact:true}).waitFor()
        assert.deepEqual(calls,{...before,97:before[97]+1})
        const timing = await page.evaluate(()=>({
          domMs:Math.round(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd),
          scriptBytes:performance.getEntriesByType('resource').filter(r=>r.name.endsWith('.js')).reduce((sum,r)=>sum+r.decodedBodySize,0)
        }))
        console.log(JSON.stringify({id,calls,...timing}))

        if (output) await page.screenshot({path:join(output,id+'.png'),fullPage:true,animations:'disabled'})
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1), id+' overflow')
        assert.deepEqual(errors,[],id)
        // All three reads fail, then only the current network recovers.
        offline=true
        await page.reload()
        await page.waitForFunction(()=>document.querySelectorAll('.networkFailure').length===3)
        assert.deepEqual(await page.locator('.hero .metrics strong').allTextContents(),['—','—','—'])
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
        if(output)await page.screenshot({path:join(output,id+'-offline.png')})
        const offlineCalls={...calls}
        offline=false
        await page.getByRole('button',{name:'Retry Base Sepolia'}).click()
        await page.waitForFunction(()=>document.querySelectorAll('.networkFailure').length===2)
        assert.deepEqual(calls,{...offlineCalls,84532:offlineCalls[84532]+1})
        // A matching address can report partial history. Other networks remain usable.
        replay=true
        calls={}
        await page.reload()
        await page.locator('footer').getByText('2/3',{exact:true}).waitFor()
        await page.getByRole('button',{name:'Retry Base Sepolia'}).waitFor()
        assert.equal(calls[84532],undefined)
        assert.ok(calls[97] && calls[421614])
        if(output)await page.screenshot({path:join(output,id+'-replay.png')})
        replay=false
        if(width===390) {
          calls={}
          recover=false
          await page.reload()
        }
      }
      console.log(route,theme,'2 widths passed')
    }
    let populated = false
    const reads = {}
    await page.route('https://indexer.vaipakam.com/activity**', route => {
      const query = new URL(route.request().url()).searchParams
      const chainId = Number(query.get('chainId'))
      const wallet = query.get('wallet')
      const headers = { 'access-control-allow-origin': origin }
      reads[chainId] = (reads[chainId] || 0) + 1
      if (chainId === 84532 && reads[chainId] === 1) return route.fulfill({status:503, headers})
      const events = populated && chainId === 84532
        ? [
          {chainId,kind:'TermsAccepted',logIndex:0,blockAt:1798459354,txHash:'0x'+'a'.repeat(64)},
          {chainId,kind:'ClaimRunFor',loanId:7,blockNumber:200,logIndex:6,blockAt:1798459344,txHash:'0x'+'b'.repeat(64),
            args:{loanId:'7',holder:wallet,runner:'0x'+'2'.repeat(40),borrowerSide:false}},
          {chainId,kind:'LenderFundsClaimed',loanId:7,blockNumber:200,logIndex:4,blockAt:1798459344,txHash:'0x'+'b'.repeat(64),
            args:{loanId:'7',claimant:'0x'+'3'.repeat(40)}},
          {chainId,kind:'ClaimRunConsentSet',loanId:7,blockNumber:150,logIndex:1,blockAt:1798459300,txHash:'0x'+'c'.repeat(64),
            args:{loanId:'7',holder:wallet,by:wallet,borrowerSide:false,allowed:true}},
        ]
        : []
      return route.fulfill({headers,json:{chainId,wallet,events,walletComplete:true,nextBefore:null}})
    })
    await page.goto(origin+'/?network=84532&fixture=activity#/home')
    await page.locator('header button.primary').click()
    assert.ok(await page.evaluate(() => !!window.ethereum))
    await page.getByText(/^Browser Wallet/).click()
    await page.locator('header button.primary').filter({hasText:/0x/}).waitFor()
    await page.evaluate(()=>{location.hash='#/activity/mine'})
    await page.getByText('No supported events found in this range.',{exact:true}).first().waitFor({timeout:12000})
    await page.waitForFunction(()=>!document.body.innerText.includes('Checking activity…'),null,{timeout:12000})
    assert.equal(reads[84532],2)
    assert.equal(await page.getByText(/Could not load activity/).count(),0)
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:844})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
      await page.getByText('No supported events found in this range.', {exact:true}).first().evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
      if (output) await page.screenshot({path:join(output,'activity-'+theme+'-'+width+'.png')})
    }
    populated = true
    const panel = page.locator('.inbox').filter({has:page.locator('.inboxToolbar .chainTag', {hasText:'Base Sepolia'})})
    await panel.getByRole('button',{name:'Refresh'}).click()
    const receipt = panel.getByText('Terms accepted',{exact:true})
    await receipt.waitFor()
    await panel.getByText('Automatic claim permission granted',{exact:true}).waitFor()
    assert.equal(await panel.getByText('Funds released in the vault',{exact:true}).count(),1)
    assert.equal(await panel.locator('.alertRow').count(),3)
    for (const width of [1366,390,320]) {
      await page.setViewportSize({width,height:1100})
      await panel.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}))
      if (output) await panel.screenshot({path:join(output,'wallet-'+theme+'-'+width+'.png')})
      const details = panel.locator('.txDetails summary')
      await details.press('Enter')
      await panel.getByText(/Automatic claim recorded/).waitFor()
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      if (output) await panel.screenshot({path:join(output,'wallet-events-'+theme+'-'+width+'.png')})
      await details.press('Enter')
      const box = selector => panel.locator(selector).first().boundingBox()
      const title = await box('.inboxToolbar strong')
      const help = await box('.topicInfo')
      const row = await box('.alertRow > svg')
      assert.ok(Math.abs(title.y + title.height/2 - help.y - help.height/2) < 2, 'Help beside title')
      for (const selector of ['.listQuery input','.returns']) {
        assert.ok(Math.abs((await box(selector)).x - row.x) < 2, selector+' aligns with receipt')
      }
      await panel.locator('.returns summary').press('Enter')
      await panel.getByText('No confirmed returns in the loaded records.').waitFor()
      await panel.getByRole('button',{name:'Reserve history'}).click()
      await receipt.waitFor({state:'hidden'})
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await panel.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}))
      if (output) await panel.screenshot({path:join(output,'filtered-'+theme+'-'+width+'.png')})
      await panel.getByRole('button',{name:'Clear filters'}).click()
      await receipt.waitFor()
      await panel.locator('.returns summary').press('Enter')
    }
    await page.evaluate(()=>{ location.hash='#/markets/mUSDC-mWETH' })
    const pair = page.locator('.pairDetails')
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:900})
      for (const name of ['comparison','tokenCheck']) {
        const summary = pair.locator('.'+name+' > summary')
        await summary.hover()
        if (output) await pair.screenshot({path:join(output,name+'-'+theme+'-'+width+'.png')})
        assert.ok(await summary.evaluate(el => {
          const outer = getComputedStyle(el.parentElement)
          const inner = getComputedStyle(el)
          return parseFloat(inner.borderTopLeftRadius) === parseFloat(outer.borderTopLeftRadius) - parseFloat(outer.borderLeftWidth)
        }), name+' follows the inside of the panel border')
        await summary.press('Enter')
        await pair.locator('.'+name+'[open]').waitFor()
        await summary.press('Enter')
        await pair.locator('.'+name+'[open]').waitFor({state:'detached'})
      }
      const choose = page.locator('#date-sources .chooseTermDate')
      const calendar = page.locator('dialog[open]:has(.monthDays)')
      await choose.press('Enter')
      await calendar.waitFor()
      if (output) await page.screenshot({path:join(output,'calendar-'+theme+'-'+width+'.png')})
      const available = calendar.locator('.monthDays button:enabled').first()
      const date = await available.getAttribute('aria-label')
      await available.click()
      await calendar.waitFor({state:'hidden'})
      await page.waitForFunction(()=>document.activeElement?.matches('.chooseTermDate'))
      await choose.click()
      assert.equal(await calendar.locator('[aria-pressed=true]').getAttribute('aria-label'),date)
      await page.keyboard.press('Escape')
      await calendar.waitFor({state:'hidden'})
    }
    await page.close()
  }
} finally {
  await browser.close()
}
