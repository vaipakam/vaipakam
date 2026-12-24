import { checkRisk } from './riskPreview.mjs'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }
import { existsSync } from 'node:fs'
const now = Date.parse('2026-12-23T12:00:00Z'),
  m = deployments[84532].testnetMocks
const offers = [7, 10, 7, 14, 6].map((days, i) => ({
  chainId: 84532,
  offerId: i + 1,
  creator: '0x' + String(i + 1).repeat(40),
  status: 'active',
  makerTerms: { state: 'current' },
  offerType: 0,
  assetType: 0,
  collateralAssetType: 0,
  lendingAsset: m.liquidToken2,
  collateralAsset: m.mWeth,
  amount: '10000000000000000000',
  amountMax: String(BigInt(i + 1) * 10000000000000000000n),
  amountFilled: '0',
  durationDays: days,
  collateralAmount: '10000000000000000',
  interestRateBps: 510 + 20 * i,
  interestRateBpsMax: 510 + 20 * i,
  expiresAt: now / 1000 + 4 * 86400,
  allowsPartialRepay: true,
  useFullTermInterest: i === 2 || i === 3,
  dueBy: 0,
}))
const requests = [6, 7, 10].map((days, i) => ({
  ...offers[0],
  offerType: 1,
  offerId: 10 + i,
  durationDays: i === 0 ? 30 : days,
  dueBy: i === 0 ? Date.parse('2026-12-29T23:59:59Z') / 1000 : 0,
  amountMax: String(BigInt(i + 1) * 10000000000000000000n),
}))
const b = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_PATH || (existsSync(chromium.executablePath()) ? undefined : '/usr/bin/chromium'),
})
try {
  const languages = process.env.ALPHA06_ALL_LANGUAGES
    ? ['en','es','fr','de','hi','ta','zh','ja','ko','ar'] : ['en','ar']
  for (const language of languages)
  for (const width of [390, 1366])
    for (const theme of ['dark', 'light']) {
      const p = await b.newPage({
        viewport: { width, height: 900 },
        locale: language === 'en' ? 'en-US' : language,
        isMobile: width === 390,
        hasTouch: width === 390,
        timezoneId: width === 390 ? 'Asia/Kolkata' : 'UTC',
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      })
      p.setDefaultTimeout(15000)
      await p.clock.setFixedTime(new Date(now))
      await p.addInitScript((t) => (localStorage.theme = t), theme)
      await p.routeWebSocket('**/*', (w) => w.close())
      await p.route('**/*', (r) => {
        const u = new URL(r.request().url())
        if (u.pathname === '/health/ingest')
          return r.fulfill({
            headers: { 'access-control-allow-origin': '*' },
            json: {
              chains: [
                { chainId: 84532, deployment: { diamond: deployments[84532].diamond, resetPending: false } },
              ],
            },
          })
        if (u.origin !== 'https://alpha06.test') return r.abort()
        if (u.pathname === '/api/market')
          return r.fulfill({
            json: {
              offers: u.searchParams.has('network') ? [] : [...offers, ...requests],
              loans: [],
              time: now,
            },
          })
        if (u.pathname === '/' || /^\/assets\/[\w.-]+\.(js|css)$|^\/[\w-]+\.svg$/.test(u.pathname))
          return r.fulfill({ path: 'dist' + (u.pathname === '/' ? '/index.html' : u.pathname) })
        return r.abort()
      })
      const errors = []
      p.on('pageerror', (e) => errors.push(e.name))
      await p.goto('https://alpha06.test/#/markets/mUSDC-mWETH/post-borrow')
      const ticket = p.locator('.ticket')
      const panel = p.locator('#date-sources')
      const terms = panel.locator('.termChoices button')
      const shot = async (name) => {
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
        assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
        const folder = process.env.ALPHA06_CAPTURE_DIR
        if (folder)
          await p.screenshot({
            path: folder + '/' + name + '-' + width + '-' + theme + '.png',
            fullPage: true,
          })
      }
      const capture = async (name) => {
        const dir = process.env.ALPHA06_CAPTURE_DIR
        if (dir) await p.screenshot({path: dir + '/' + language + '-' + name + '-' + width + '-' + theme + '.png'})
      }
      const choose = async (days) => {
        const btn = terms.filter({ hasText: new RegExp('· ' + days + 'd') })
        await btn.press('Enter')
        await p.waitForFunction(() => document.activeElement?.matches('.termChoices [aria-pressed=true]'))
        assert.ok(
          await ticket
            .locator('.dateTrigger')
            .innerText()
            .then((s) => s.includes(days + 'd')),
        )
      }
      const button = (name) => ticket.getByRole('button', { name, exact: true })
      const amounts = () => terms.locator(':scope > bdi').allTextContents()
      await terms.first().waitFor()
      assert.deepEqual(await amounts(), ['80', '30', '20'])
      assert.equal(await p.locator('html').getAttribute('lang'), language)
      assert.ok(await p.locator('.pairHeading').evaluate(el => {
        const pair = el.querySelector('.identity').getBoundingClientRect()
        const info = el.querySelector('.topicInfo').getBoundingClientRect()
        return info.top < pair.bottom && pair.top < info.bottom
      }))
      const choice = ticket.locator('.timingChoice')
      const tip = choice.locator('.topicInfo')
      const modes = choice.locator('.switch button')
      const activate = (control) => width === 390 ? control.tap() : control.click()
      const descriptions = new Set()
      for (const i of [1,2,0]) {
        await activate(modes.nth(i))
        descriptions.add(await choice.locator('small').innerText())
      }
      assert.equal(descriptions.size,3)
      await ticket.locator('input[inputmode=decimal]').first().fill('15')
      await choice.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await ticket.locator('.riskRetry').waitFor()
      assert.ok(await ticket.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
      await capture('selector')
      if (width === 390 && language === 'ta') {
        for (const compact of [{width:320,height:640},{width:360,height:740}]) {
          await p.setViewportSize(compact)
          const shortcuts = ticket.locator('.milestones')
          assert.ok(await shortcuts.evaluate(el => el.scrollWidth <= el.clientWidth))
          assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), compact.width)
          await activate(tip)
          const brief = p.locator('.guidePanel.brief[open]')
          await brief.waitFor()
          for (const action of [brief.locator('.icon'), brief.locator(':scope > button')]) {
            const box = await action.boundingBox()
            assert.ok(box && box.x >= 0 && box.x + box.width <= compact.width)
            assert.ok(box.y >= 0 && box.y + box.height <= compact.height && box.height >= 44)
          }
          const dir = process.env.ALPHA06_CAPTURE_DIR
          if (dir) await p.screenshot({path: dir + '/ta-brief-' + compact.width + '-' + theme + '.png'})
          await activate(brief.locator('.icon'))
          await brief.waitFor({state:'hidden'})
        }
        await p.setViewportSize({width,height:900})
      }
      await tip.press('Enter')
      const help = p.locator('.guidePanel[open]')
      await help.waitFor()
      assert.equal(await help.getAttribute('lang'), language)
      assert.equal(await help.getAttribute('dir'), language === 'ar' ? 'rtl' : 'ltr')
      assert.deepEqual(await help.locator('dt').allTextContents(),await modes.allTextContents())
      assert.ok(await help.evaluate(el=>el.scrollWidth<=el.clientWidth))
      await capture('brief')
      await help.locator(':scope > button').click()
      const article = help.locator('article')
      await article.waitFor()
      assert.equal(await article.locator('a').getAttribute('href'),'#/guide/borrowing/timing')
      assert.ok(await help.evaluate(el=>el.scrollWidth<=el.clientWidth))
      await capture('example')
      await p.keyboard.press('Escape')
      await help.waitFor({state:'hidden'})
      assert.ok(await tip.evaluate(el => document.activeElement === el))
      assert.equal(await ticket.locator('input[inputmode=decimal]').first().inputValue(),'15')
      // Exercise an actual date selection, an expired cutoff and a valid cutoff
      // that falls on the next local day in the mobile context.
      await activate(modes.nth(1))
      await activate(ticket.locator('.dateTrigger'))
      await activate(p.getByRole('button', { name: '2026-12-30', exact: true }))
      const clock = ticket.locator('input[type=time]')
      const window = ticket.locator('.fundingWindow')
      const stamp = () => window.locator('time').getAttribute('datetime')
      assert.equal(await stamp(), '2026-12-24T00:00:00.000Z')
      await clock.fill('12:00')
      assert.ok(await ticket.locator('.dueWindow [role=alert]').isVisible())
      assert.equal(await window.count(), 0)
      await clock.fill('19:00')
      assert.equal(await stamp(), '2026-12-23T19:00:00.000Z')
      assert.equal(await ticket.locator('.dueWindow [role=alert]').count(), 0)
      if (language === 'en') {
        assert.equal(await window.locator('dd').last().textContent(), '≈ 7 hours')
        assert.match(await ticket.locator('.fillChoice').innerText(), /Partial fill availability is unknown/)
        assert.doesNotMatch(await ticket.locator('.fillChoice').innerText(), /One fill for the full amount/)
      }
      const expected = await p.evaluate(lang => new Intl.DateTimeFormat(lang, {
        dateStyle:'medium', timeStyle:'short', hourCycle:'h23', calendar:'gregory',
      }).format(new Date('2026-12-23T19:00:00Z')), language)
      assert.equal(await window.locator('dd').nth(1).textContent(),expected)
      assert.match(await window.locator('small').innerText(), /2026-12-30/)
      assert.ok(await window.evaluate(el => el.scrollWidth <= el.clientWidth))
      await window.evaluate(el => el.scrollIntoView({block:'center'}))
      await capture('cutoff')
      await activate(ticket.locator('.fillChoice .topicInfo'))
      await help.waitFor()
      assert.equal(await help.getAttribute('lang'), language)
      assert.ok(await help.evaluate(el => el.scrollWidth <= el.clientWidth))
      await capture('partial-fills')
      await p.keyboard.press('Escape')
      await help.waitFor({state:'hidden'})
      await activate(modes.nth(2))
      assert.equal(await window.count(), 0)
      if (language !== 'en') assert.doesNotMatch(await ticket.innerText(), /Term from funding|Allow partial fills|Annual rate/)
      await activate(modes.first())
      await activate(ticket.locator('.endDate .between button'))
      assert.equal(await ticket.locator('input[inputmode=decimal]').first().inputValue(),'15')
      await checkRisk({ page: p, ticket, coin: m.liquidToken2, now, capture, activate, language })
      await ticket.locator('input[inputmode=decimal]').first().fill('')
      if (language !== 'en') {
        await terms.first().click()
        await panel.locator('summary').click()
        await panel.evaluate(el=>el.scrollIntoView({block:'center'}))
        await capture('comparison')
        assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth))
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width)
        assert.deepEqual(errors, [])
        console.log('Localized market help passed',language,width,theme)
        await p.close()
        continue
      }
      await shot('borrow-browse')
      await ticket.locator('.dateTrigger').click()
      const calendar = p.getByRole('dialog', {name: 'End date · UTC'})
      await calendar.getByRole('button',{name:'About Repayment timing'}).click()
      await help.waitFor()
      await p.keyboard.press('Escape')
      await calendar.waitFor()
      await p.getByRole('button', { name: '2026-12-30', exact: true }).click()
      const inputs = ticket.locator('input[inputmode=decimal]')
      await inputs.first().fill('15')
      await inputs.nth(1).fill('0.01')
      await inputs.nth(2).fill('5.3')
      await ticket.locator('.compareTerm').click()
      await p.waitForFunction(() => document.activeElement?.id === 'date-sources')
      assert.deepEqual(await panel.locator('dd').allTextContents(), ['10', '20', 'Unavailable'])
      assert.match(await panel.locator('.termFit').innerText(), /^1 /)
      assert.match(await ticket.locator('.compareTerm').innerText(), /30 mUSDC/)
      await shot('due-by')
      await panel.locator('summary').press('Enter')
      assert.deepEqual(await panel.locator('tbody td').allTextContents(), ['30', '80', '30', 'Unknown'])
      await shot('interest-modes')
      await panel.getByRole('button', { name: 'About Funding by term' }).click()
      const folder = process.env.ALPHA06_CAPTURE_DIR
      if (folder) await p.screenshot({ path: folder + '/help-' + width + '-' + theme + '.png' })
      await p.getByRole('button', { name: 'Close help' }).click()
      await choose(6)
      assert.deepEqual(await panel.locator('dd').allTextContents(), ['50', '30', 'Unavailable'])
      assert.deepEqual(await amounts(), ['80', '80', '30'])
      assert.match(await ticket.locator('.compareTerm').innerText(), /80 mUSDC/)
      await shot('earlier-date')
      await choose(7)
      await choose(10)
      assert.deepEqual(await panel.locator('dd').allTextContents(), ['20', '0', 'Unavailable'])
      await panel.getByRole('button', { name: 'Edit date' }).click()
      assert.ok(await ticket.locator('.dateTrigger').evaluate((el) => el === document.activeElement))
      assert.deepEqual(await inputs.evaluateAll((nodes) => nodes.map((el) => el.value)), [
        '15',
        '0.01',
        '5.3',
      ])
      await button('Due on').click()
      await shot('due-on')
      await button('Fixed term').click()
      await shot('fixed')
      await button('Find matches').click()
      await panel.getByText(/Search uses a minimum term/).waitFor()
      await shot('borrow-search')
      await button('Lend').click()
      await panel.waitFor({ state: 'hidden' })
      await button('One-time').click()
      await panel.getByText('Shorter requests').waitFor()
      await choose(7)
      assert.deepEqual(await amounts(), ['10', '30', '60'])
      assert.deepEqual(await panel.locator('dd').allTextContents(), ['20', '10'])
      await shot('lend')
      await panel.getByRole('button',{name:'About Requests by term'}).click()
      await help.getByText(/Your time-based offer sets/).waitFor()
      await capture('lend-help')
      await p.keyboard.press('Escape')
      await button('Find matches').click()
      await panel.getByText(/Search uses a maximum term/).waitFor()
      await shot('lend-search')
      await p.clock.setFixedTime(new Date('2026-12-24T00:00:00Z'))
      await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await panel.getByText('Exact · 6d').waitFor()
      assert.deepEqual(await panel.locator('dd').allTextContents(), ['0', '10'])
      await shot('utc-rollover')
      await activate(p.locator('.marketTabs button').nth(2))
      const filter = p.locator('.termFilter select')
      await filter.evaluate(el => el.scrollIntoView({block:'center'}))
      if (await filter.evaluate(el => getComputedStyle(el).appearance === 'base-select')) {
        await activate(filter)
        await p.waitForFunction(() => !!document.querySelector('select:open'))
        await capture('dropdown')
        await p.keyboard.press('Escape')
      }
      await filter.selectOption('7')
      assert.equal(await filter.inputValue(),'7')
      assert.deepEqual(errors, [])
      console.log('Funding comparison passed', width, theme)
      await p.close()
    }
} finally {
  await b.close()
}
