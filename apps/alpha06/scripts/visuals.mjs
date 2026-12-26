// Read-only Anvil wallet, isolated indexer snapshot and production browser build.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isAddress } from 'viem'
import { chromium } from 'playwright'
import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }
import { testMarkets } from './testMarkets.mjs'

function directory(chain, now, accounts) {
  const m = deployments[chain].testnetMocks
  return {
    time: now,
    loans: [{
      chainId: chain, loanId: 1, status: 'Settled',
      lendingAsset: m.liquidToken2, collateralAsset: m.mWeth,
      assetType: 0, collateralAssetType: 0,
      startTime: now / 1000 - (chain === 97 ? 20 : 10),
      initPrincipal: '1000000000000000000', principal: '0', initDurationDays: 3, initRateBps: 500,
    }],
    offers: testMarkets(chain).direct.map((o, i) => ({
      chainId: chain,
      offerId: i + 1,
      creator: accounts[o.lend ? 0 : 1],
      status: 'active',
      makerTerms: { state: 'current' },
      offerType: o.lend ? 0 : 1,
      assetType: 0,
      collateralAssetType: 0,
      lendingAsset: m.liquidToken2,
      collateralAsset: o.pledge === 'mWETH' ? m.mWeth : m.liquidToken,
      amount: String(o.minimum ?? o.amount),
      amountMax: String(o.amount),
      amountFilled: '0',
      durationDays: o.days,
      collateralAmount: String(o.collateral),
      interestRateBps: o.rate,
      interestRateBpsMax: o.rate,
      expiresAt: now / 1000 + 86400,
      allowsPartialRepay: true,
      useFullTermInterest: false,
    })),
  }
}

export async function visuals(url, chain, block) {
  assert.ok([421614, 97].includes(chain))
  const accounts = [process.env.LENDER_ADDRESS, process.env.BORROWER_ADDRESS]
  assert.ok(
    accounts.every((a) => a && isAddress(a)) && accounts[0].toLowerCase() !== accounts[1].toLowerCase(),
    'Set two distinct public test wallet addresses',
  )
  const now = Number(block.timestamp) * 1000
  const origin = 'https://alpha06.test'
  const dir = process.env.ALPHA06_SCREENSHOTS
  if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const feed = process.env.ALPHA06_MARKET_FILE
    ? JSON.parse(readFileSync(process.env.ALPHA06_MARKET_FILE, 'utf8'))
    : directory(chain, now, accounts)
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH || (!existsSync(chromium.executablePath()) ? '/usr/bin/chromium' : undefined),
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  })
  try {
    for (const [i, account] of accounts.entries()) {
      const role = i ? 'borrower' : 'lender'
      const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: 'UTC', locale: 'en-US' })
      page.setDefaultTimeout(30000)
      const errors = []
      page.on('pageerror', (e) => errors.push(e.name))
      await page.clock.setFixedTime(new Date(now))
      await page.routeWebSocket('**/*', (ws) => ws.close())
      await page.route('**/*', (route) => {
        const u = new URL(route.request().url())
        if (u.origin === 'https://indexer.vaipakam.com' && u.pathname === '/health/ingest') {
          return route.fulfill({ headers: { 'access-control-allow-origin': origin }, json: {
            chains: [97,421614,84532].map(chainId => ({
              chainId, replay: {replaying:false}, deployment: {diamond:deployments[chainId].diamond,resetPending:false},
            })),
          } })
        }
        if (u.origin === 'https://indexer.vaipakam.com' && u.pathname === '/notifications/'+account.toLowerCase()) {
          return route.fulfill({headers:{'access-control-allow-origin':origin}, json:{
            address:account, chainId:chain, nextBefore:null,
            notifications:[{id:42,kind:'protection_changed',createdAt:Math.floor(now/1000)-20,blockNumber:123,
              data:{step:'protection_role',role:3,newAddr:'0x9011'+'1'.repeat(32)+'1ddd'}}],
          }})
        }
        if (u.origin !== origin) return route.abort()
        if (u.pathname === '/api/market') {
          const id = Number(u.searchParams.get('network') ?? 84532)
          return route.fulfill({
            json:
              id === chain ? feed : id === 84532 ? { offers: [], loans: [], time: now } : directory(id, now, accounts),
          })
        }
        if (!/^\/(?:assets\/[\w.-]+\.(?:js|css)|(?:mark|icon-dark|logo-light|logo-dark)\.svg)?$/.test(u.pathname))
          return route.abort()
        return route.fulfill({ path: 'dist' + (u.pathname === '/' ? '/index.html' : u.pathname) })
      })
      let calls = 0
      await page.exposeBinding('rpc', async ({ frame }, { method, params }) => {
        assert.ok(frame === page.mainFrame() && new URL(frame.url()).origin === origin)
        if (['eth_accounts', 'eth_requestAccounts'].includes(method)) return [account]
        if (
          !/^eth_(chainId|call|blockNumber|get(BlockByNumber|Balance|Code|TransactionCount|TransactionReceipt))$/.test(
            method,
          )
        ) {
          errors.push('Unexpected method ' + method)
          throw Error('Read-only wallet')
        }
        const r = await (
          await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params ?? [] }),
          })
        ).json()
        if (r.error) throw Error('Fork read failed')
        if (method === 'eth_call') calls++
        return r.result
      })
      await page.addInitScript(() => {
        localStorage.theme = 'dark'
        window.ethereum = {
          on() {},
          removeListener() {},
          request: async (p) => {
            if (p.method.startsWith('wallet_')) throw Object.assign(Error('Unsupported'), { code: 4200 })
            return window.rpc(p)
          },
        }
      })
      await page.goto(origin + '/?network=' + chain + '#/home')
      const button = (name) => page.getByRole('button', { name, exact: true }).first()
      await button('Connect wallet').click()
      await page.getByText(/^Browser Wallet/).click()
      const connected = page.locator('header button.primary').filter({ hasText: /0x/ })
      await connected.waitFor()
      await page.getByText('Checking wallet terms…', { exact: true }).waitFor({ state: 'hidden' })
      if (await button('Browse for now').isVisible()) await button('Browse for now').click()
      assert.equal(await page.getByText(/Could not verify wallet terms/).count(), 0)
      for (const theme of ['dark', 'light']) {
        if (theme === 'light') {
          await button('Settings').click()
          await page.locator('[data-theme=light]').click()
          await page.locator('dialog[open]').getByRole('button', { name: 'Close' }).first().click()
        }
        await page.locator(theme === 'light' ? '.app.light' : '.app:not(.light)').waitFor()
        for (const width of [1280, 375]) {
          await page.setViewportSize({ width, height: 844 })
          const capture = async (name) => {
            await page.evaluate(async () => {
              await document.fonts.ready
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
            })
            await connected.waitFor()
            assert.ok(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
              name + ' overflow at ' + width,
            )
            if (dir)
              await page.screenshot({
                path: join(dir, [chain, role, theme, width, name.replaceAll('/', '-')].join('-') + '.png'),
                fullPage: true,
                animations: 'disabled',
              })
          }
          async function exerciseSearch(label) {
            const input = page.getByLabel(label, { exact: true })
            if (!await input.count()) return // wallets can have no rows
            const row = page.locator('.accountRow').first()
            const id = (await row.innerText()).match(/#(\d+)/)?.[1]
            assert.ok(id)
            await input.fill('#'+id)
            await row.waitFor()
            await input.fill('no-matching-asset')
            await button('Clear filter').click()
            assert.equal(await input.inputValue(), '')
            await row.waitFor()
          }
          for (const route of [
            'home', 'guide', 'insights',
            'markets',
            'orders',
            'markets/mUSDC-mWETH',
            'markets/nft',
            'markets/nft/new',
            'markets/rent',
            'markets/rent/new',
            'portfolio/private',
            'activity',
            'activity/mine',
            'activity/alerts',
            'portfolio',
          ]) {
            await page.evaluate((r) => (location.hash = '/' + r), route)
            const section = route.split('/')[0]
            if (route.endsWith('/new')) await page.locator('h2').filter({ hasText: 'New order' }).waitFor()
            else if (route === 'markets/nft' || route === 'markets/rent')
              await page.getByLabel('Order network').waitFor()
            else if (!route.includes('/') || section === 'activity') {
              const title = {
                guide: 'User guide', insights: 'Insights',
                home: 'What would you like to do?',
                markets: 'Fixed-rate markets',
                orders: 'Orders',
                activity: 'Activity',
                portfolio: 'Portfolio',
              }[section]
              await page.locator('h1').filter({ hasText: title }).waitFor()
            }
            if (section === 'activity')
              await page.locator('.activityLinks a[aria-current="page"][href="#/' + route + '"]').waitFor()

            if (route === 'markets') {
              await page.locator('.pairline .chainTag').first().waitFor()
              if (!process.env.ALPHA06_MARKET_FILE) {
                const markets = page.locator('.loanMarket')
                await markets.nth(1).waitFor()
                assert.match(await markets.first().innerText(), /Arbitrum Sepolia/)
                assert.match(await markets.nth(1).innerText(), /BNB Smart Chain Testnet/)
                assert.match(await markets.nth(chain === 97 ? 0 : 1).getAttribute('href'),
                  new RegExp('network=' + (chain === 97 ? 421614 : 97) + '#/markets/'))
              }
              const trigger = page.locator('.networkTrigger')
              await trigger.click()
              await capture('network-filter')
              await button('Only Arbitrum Sepolia').click()
              assert.equal(await page.evaluate(()=>localStorage.getItem('alpha06.networks')), '421614')
              await page.locator('.pairline .chainTag').filter({hasNotText:'Arbitrum'}).first().waitFor({state:'hidden'})
              await page.locator('.loanMarket').filter({hasNotText:'Arbitrum'}).first().waitFor({state:'hidden'})
              await trigger.click()
              await page.getByRole('checkbox', {name:/Base Sepolia/}).check()
              await button('Apply').click()
              await page.evaluate(()=>location.hash='/orders')
              await page.getByRole('heading',{name:'Orders',exact:true}).first().waitFor()
              assert.match(await trigger.getAttribute('aria-label'), /Base Sepolia, Arbitrum Sepolia/)
              await button('Refresh selected networks').click()
              await page.evaluate(()=>location.hash='/markets')
              await page.locator('.hero').waitFor()
              await trigger.click()
              await button('Reset').click()
              await button('Apply').click()
              assert.equal(await page.evaluate(()=>localStorage.getItem('alpha06.networks')), '')
            }
            if (route === 'portfolio') {
              await page.locator('.networkNav > button').click()
              const picker = page.locator('.networkNav dialog')
              await picker.locator('a[href="?network=84532#/' + route + '"]').waitFor()
              await capture(route+'-networks')
              await page.keyboard.press('Escape')
            }
            if (route === 'markets/mUSDC-mWETH') {
              await page
                .locator('.tag .chainTag')
                .filter({ hasText: chain === 97 ? 'BNB' : 'Arbitrum' })
                .waitFor()
              await page.locator('.comparison summary').click()
              const other = chain === 97 ? 421614 : 97
              await page
                .locator('.comparison[open] a[href^="?network=' + other + '"]')
                .filter({ hasText: i ? 'offered' : 'No matching orders' })
                .waitFor()
            }
            if (route === 'activity/mine' || route === 'activity') {
              const previous = await page.evaluate(()=>localStorage.getItem('alpha06.networks'))
              await page.locator('.scopeBar .networkTrigger').click()
              const picker = page.locator('dialog[open]')
              await picker.getByRole('button',{name:'Only Base Sepolia'}).click()
              await page.locator('.networkTrigger .scopeName').filter({hasText:'Base Sepolia'}).waitFor({state:'attached'})
              if(route === 'activity/mine') await page.locator('.inboxToolbar .chainTag').filter({hasText:'Base Sepolia'}).waitFor()
              await capture(route+'-base')
              await page.locator('.scopeBar .networkTrigger').click()
              await picker.getByRole('button',{name:'Reset'}).click()
              await picker.getByRole('button',{name:/Apply/}).click()
              assert.equal(await page.evaluate(()=>localStorage.getItem('alpha06.networks')),previous)
            }
            if (route === 'portfolio/private') await page.getByText(/Open private offers on Base Sepolia/).waitFor()
            if (route === 'portfolio') {
              await button('Refresh portfolio').waitFor()
              // A cold archive fork hydrates hundreds of storage slots for active portfolios.
              await page.getByText('Reading position tokens…').waitFor({ state: 'hidden', timeout: 600000 })
              assert.equal(await page.getByText(/Could not verify your positions/).count(), 0)
              await page.locator('.portfolioTabs [aria-current][href="#/portfolio"]').waitFor()
            }
            await page.waitForTimeout(200)
            if (route === 'activity/alerts') {
              await page.getByText('Recovery address update · 0x9011…1ddd').waitFor()
              await page.locator('.changeDot').waitFor()
              await button('About Account changes').click()
              await button('How it works →').click()
              await page.locator('.guideArticle a[href="#/guide/settings/changes"]').waitFor()
              await page.keyboard.press('Escape')
            }
            if (route === 'home') {
              assert.equal(await page.locator('.overview').count(),0)
              await button('About Explore markets').click()
              await capture('brief')
              assert.equal(await page.locator('.guidePanel').evaluate(el => getComputedStyle(el,'::backdrop').backdropFilter), 'none')
              await button('How it works →').click()
              await capture('article')
              await page.keyboard.press('Escape')
              assert.ok(await button('About Explore markets').evaluate(b=>document.activeElement===b))
            }
            if (route === 'guide') {
              const query=page.getByLabel('Search guide')
              await query.fill('unknown-topic-123')
              await page.getByText(/No topics found/).waitFor()
              await query.fill('reinvestment')
              await page.locator('a[href="#/guide/lending/reinvestment"]').click()
              await page.locator('.guideArticle').waitFor()
              await capture('deep-link')
              await page.getByText('← All topics').click()
              await query.waitFor()
            }
            await capture(route)
            if (route === 'markets') {
              await page.locator('.pairline .chainTag').first().waitFor()
              const trigger = page.locator('.networkTrigger')
              await trigger.click()
              await capture('network-filter')
              await button('Only Arbitrum Sepolia').click()
              assert.equal(await page.evaluate(()=>localStorage.getItem('alpha06.networks')), '421614')
              await page.locator('.pairline .chainTag').filter({hasNotText:'Arbitrum'}).first().waitFor({state:'hidden'})
              await trigger.click()
              await page.getByRole('checkbox', {name:/Base Sepolia/}).check()
              await button('Apply').click()
              await page.evaluate(()=>location.hash='/orders')
              await page.getByRole('heading',{name:'Orders',exact:true}).first().waitFor()
              assert.match(await trigger.getAttribute('aria-label'), /Base Sepolia, Arbitrum Sepolia/)
              await button('Refresh selected networks').click()
              await page.evaluate(()=>location.hash='/markets')
              await page.locator('.hero').waitFor()
              await trigger.click()
              await button('Reset').click()
              await button('Apply').click()
              assert.equal(await page.evaluate(()=>localStorage.getItem('alpha06.networks')), '')
            }
            if (route === 'portfolio') {
              await page.locator('.networkNav > button').click()
              const picker = page.locator('.networkNav dialog')
              await picker.locator('a[href="?network=84532#/' + route + '"]').waitFor()
              await capture(route+'-networks')
              await page.keyboard.press('Escape')
            }
            if (route === 'markets/mUSDC-mWETH') {
              const views = page.locator('.bookViews')
              await views.getByText('Lend offers', { exact: true }).click()
              assert.equal(await page.locator('.levels.supply').count(), 0)
              await views.getByText('Borrow requests', { exact: true }).click()
              assert.equal(await page.locator('.levels:not(.supply)').count(), 0)
              await views.getByText('Both', { exact: true }).click()
              await button('About Rate gap').click()
              await capture('market-gap')
              await page.keyboard.press('Escape')
              if (!process.env.ALPHA06_MARKET_FILE) {
                // The fixture wallet owns all five orders on one side.
                await page.locator('.myDepth summary').waitFor()
                assert.match(await page.locator('.rateGap').innerText(), /unavailable/)
                const rates = page.locator('.level .copyRate')
                assert.deepEqual(await rates.allTextContents(), i
                  ? ['7.10%', '6.70%', '6.30%', '5.90%', '5.50%']
                  : ['4.10%', '3.70%', '3.30%', '2.90%', '2.50%'])
                await page.locator('.expandLevel').first().click()
                await page.locator('.level .leg').first().waitFor()
                await rates.first().click()
                await page.waitForFunction(value =>
                  [...document.querySelectorAll('.ticket input')].some(el => el.value === value), i ? '7.1' : '4.1')
                await page.locator('.aprTrigger').click()
                await page.locator('.aprChoices button').last().click()
                await page.locator('.bookLine > b').first().waitFor()
                await capture('market-grouped')
              }
              for (const name of ['Rates', 'Orders', 'Loan history', 'Risk']) {
                const tab = page.locator('.marketTabs').getByRole('button', { name, exact: true })
                await tab.click()
                assert.equal(await tab.getAttribute('aria-pressed'), 'true')
                await capture('market-' + name.replace(' ', '-'))
              }
            }
            if (route === 'portfolio') {
              await exerciseSearch('Filter positions')
              for (const section of ['orders','funds','history','networks','auto']) {
                const tab = page.locator('.portfolioTabs a[href="#/portfolio/' + section + '"]')
                await tab.click()
                await page.locator('.portfolioTabs [aria-current][href="#/portfolio/' + section + '"]').waitFor()
                if(section==='orders') await page.locator('.privateEntry[href^="?network=84532"]').waitFor()
                if(section==='orders') await exerciseSearch('Filter open orders')
                if(section==='funds') {
                  const hide = page.getByLabel('Hide zero balances')
                  await hide.waitFor({timeout:120000})
                  const cards = page.locator('.funds article')
                  await cards.first().getByText('Vault total', {exact:true}).waitFor()
                  await cards.first().locator('.claimEstimate').getByText(/Do not add/).waitFor()
                  const total = await cards.count()
                  await hide.check()
                  assert.ok(await cards.count() <= total)
                  await hide.uncheck()
                  assert.equal(await cards.count(), total)
                }
                if(section==='networks') await page.locator('.overview').waitFor()
                if(section!=='auto') await capture('tab-'+section)
              }
              await page
                .locator('#auto')
                .getByText(/Automatic reinvestment status unavailable/)
                .waitFor({ timeout: 300000 })
              await capture('auto')
            }
          }
          await button('Settings').click()
          await page.getByLabel('Appearance').waitFor()
          const channel = page.locator('.preferences .channelSettings')
          await channel.getByText(/Notification setup is off/).waitFor()
          assert.equal(await channel.locator('a').count(), 0)
          await channel.locator('summary').click()
          await capture('channel-details')
          await channel.getByRole('button', { name: 'About Telegram notifications' }).click()
          await button('How it works →').click()
          await page.locator('.guideArticle a[href="#/guide/settings/channels"]').waitFor()
          await page.keyboard.press('Escape')
          await channel.locator('summary').click()
          await capture('settings')
          await page.locator('dialog[open]').getByRole('button', { name: 'Close' }).first().click()
          console.log(chain, role, theme, width, 'layouts passed', calls, 'contract reads')
        }
      }
      assert.ok(calls > 0)
      assert.deepEqual(errors, [])
      await page.close()
    }
  } finally {
    await browser.close()
  }
}
