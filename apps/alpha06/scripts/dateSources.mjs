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
const b = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_PATH || (existsSync(chromium.executablePath()) ? undefined : '/usr/bin/chromium'),
})
try {
  for (const width of [390, 1366])
    for (const theme of ['dark', 'light']) {
      const p = await b.newPage({
        viewport: { width, height: 900 },
        locale: 'en-US',
        timezoneId: 'UTC',
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      })
      p.setDefaultTimeout(6000)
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
            json: { offers: u.searchParams.has('network') ? [] : offers, loans: [], time: now },
          })
        if (u.pathname === '/' || /^\/assets\/[\w.-]+\.(js|css)$|^\/[\w-]+\.svg$/.test(u.pathname))
          return r.fulfill({ path: 'dist' + (u.pathname === '/' ? '/index.html' : u.pathname) })
        return r.abort()
      })
      const errors = []
      p.on('pageerror', (e) => errors.push(e.name))
      await p.goto('https://alpha06.test/#/markets/mUSDC-mWETH/post-borrow')
      await p.locator('.dateTrigger').first().click()
      await p.getByRole('button', { name: '2026-12-30', exact: true }).click()
      const principal = p.locator('.ticket input[inputmode=decimal]').first()
      await principal.fill('25')
      await p.getByRole('button', { name: 'Compare funding for 7d' }).click()
      const panel = p.locator('#date-sources')
      await panel.waitFor()
      assert.ok(await panel.evaluate((el) => el === document.activeElement))
      assert.deepEqual(await panel.locator('dd').allTextContents(), ['30', '30 1 unchecked', 'Unavailable'])
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
      const folder = process.env.ALPHA06_CAPTURE_DIR
      if (folder)
        await p.screenshot({ path: folder + '/after-' + width + '-' + theme + '.png', fullPage: true })
      await panel.locator('summary').press('Enter')
      assert.deepEqual(await panel.locator('tbody td').allTextContents(), ['30', '80', '30', 'Unknown'])
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
      if (folder)
        await p.screenshot({ path: folder + '/details-' + width + '-' + theme + '.png', fullPage: true })
      await panel.getByRole('button', { name: 'About Funding by term' }).click()
      await p.getByRole('button', { name: 'Close help' }).click()
      await panel.getByRole('button', { name: 'Edit date' }).click()
      assert.ok(await p.locator('.ticket .dateTrigger').evaluate((el) => el === document.activeElement))
      assert.equal(await principal.inputValue(), '25')
      assert.deepEqual(errors, [])
      console.log('Funding comparison passed', width, theme)
      await p.close()
    }
} finally {
  await b.close()
}
