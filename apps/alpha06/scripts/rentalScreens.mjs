import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { marketPage, origin } from './marketPage.mjs'
import { now, offers, m } from './orderFixture.mjs'

const amount = '2000000000000000000'
const rows = offers.slice(0, 3).map((o, i) => ({
  ...o,
  allowsPartialRepay: false,
  useFullTermInterest: false,
  assetType: i === 2 ? 2 : 1,
  offerType: i === 1 ? 1 : 0,
  lendingAsset: [m.rentalNft, m.rentalNft2, m.multiToken][i],
  amount,
  amountMax: amount,
  prepayAsset: m.liquidToken2,
  tokenId: String(117 + i),
  quantity: i === 2 ? '4' : '1',
  interestRateBps: 0,
  interestRateBpsMax: 0,
}))
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_PATH || (!existsSync(chromium.executablePath()) ? '/usr/bin/chromium' : undefined),
})
const dir = process.env.ALPHA06_CAPTURE_DIR
let cases = 0
try {
  for (const language of ['en', 'ta', 'ar', 'fr', 'de', 'hi', 'zh', 'ja', 'ko', 'es'])
    for (const width of [1366, 390])
      for (const theme of ['dark', 'light']) {
        const page = await marketPage(browser, language, width, theme)
        const errors = []
        page.on('pageerror', (e) => errors.push(e.message))
        await page.route('**/api/market*', (r) =>
          r.fulfill({
            json: { time: now, loans: [], offers: new URL(r.request().url()).searchParams.has('network') ? [] : rows },
          }),
        )
        async function capture(stage) {
          await page.evaluate(() => document.fonts.ready)
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            [stage, width, language].join('/'),
          )
          assert.equal(await page.locator('.app.light').count(), Number(theme === 'light'))
          assert.deepEqual(errors, [])
          if (dir)
            await page.screenshot({
              path: dir + '/' + [stage, width, language, theme].join('-') + '.png',
              fullPage: true,
            })
          cases++
        }
        await page.goto(origin + '/#/markets/rent')
        const links = page.locator('.rentRow')
        await links.nth(2).waitFor()
        assert.equal(await page.locator('html').getAttribute('lang'), language)
        await capture('market')
        const filters = page.locator('.rentFilters button')
        await filters.last().click()
        assert.equal(await links.count(), 1)
        assert.match(await links.first().innerText(), /Art NFT/)
        await filters.first().click()
        const search = page.locator('.rentFilters input')
        await search.fill('missing')
        assert.equal(await links.count(), 0)
        await search.fill('#119')
        assert.equal(await links.count(), 1)
        assert.match(await links.first().innerText(), /14 mUSDC/)
        await links.first().click()
        await page.locator('.rentSummary').waitFor()
        assert.equal(await page.locator('.assetForm input:enabled').count(), 0)
        assert.match(await page.locator('.rentFigures').innerText(), /14 mUSDC/)
        await capture('multi')
        for (const route of ['new', 'request', '1', '2']) {
          await page.evaluate((route) => (location.hash = '/markets/rent/' + route), route)
          const editing = ['new', 'request'].includes(route)
          const inputs = page.locator('.rentEditor input[inputmode]')
          if (editing) {
            if (route === 'new') await page.locator('.rentFields select').selectOption({ index: 1 })
            await inputs.nth(0).fill(route === 'new' ? '118' : '117')
            const other = page.locator('.rentEditor a[href="#/markets/rent/' + (route === 'new' ? '2' : '1') + '"]')
            const terms = await other.innerText({ timeout: 4000 })
            assert.doesNotMatch(terms, /APR/)
            assert.match(terms, /2 mUSDC/)
            assert.ok(terms.includes(route === 'new' ? '20 mUSDC' : '14 mUSDC'))
            if (language === 'en') assert.match(terms, /Daily rent/)
            await inputs.nth(1).fill('2.125')
            await inputs.nth(2).fill('366')
            assert.doesNotMatch(await page.locator('.rentFigures').innerText(), /mUSDC/)
            await inputs.nth(2).fill('3')
            assert.match(await page.locator('.rentFigures').innerText(), /6.375 mUSDC/)
            const help = page.locator('.rentSummary h3 button')
            await help.focus()
            await page.keyboard.press('Enter')
            await page.locator('dialog[open]').waitFor()
            await page.keyboard.press('Escape')
            assert.equal(await inputs.nth(1).inputValue(), '2.125')
          } else {
            await page
              .locator('.rentHeading h2')
              .filter({ hasText: '#' + route })
              .waitFor()
            assert.equal(await page.locator('.assetForm input:enabled').count(), 0)
          }
          await capture(route)
        }
        await page.close()
      }
  // Exercise the widest possible token number at the narrowest supported width.
  const tokenId = String(2n ** 256n - 1n)
  for (const theme of ['light', 'dark']) {
    const page = await marketPage(browser, 'ta', 320, theme)
    await page.route('**/api/market*', (route) =>
      route.fulfill({ json: { time: now, loans: [], offers: [{ ...rows[2], tokenId }] } }),
    )
    await page.goto(origin + '/#/markets/rent')
    await page.locator('.rentRow').first().waitFor()
    assert.ok(
      await page
        .locator('.rentFilters button')
        .evaluateAll((buttons) => buttons.length === 3 && buttons.every((b) => b.clientHeight < 82)),
    )
    if (dir) await page.screenshot({ path: dir + '/market-320-ta-' + theme + '.png', fullPage: true })
    await page.locator('.rentRow').first().click()
    const value = page.locator('.rentFields output').first()
    assert.equal(await value.textContent(), tokenId)
    assert.ok(
      await value.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          el.scrollHeight <= el.clientHeight + 1 &&
          document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    )
    if (dir) await page.screenshot({ path: dir + '/multi-320-ta-' + theme + '.png', fullPage: true })
    await page.close()
  }
  console.log('Rental screen checks', cases, 'and 4 narrow layouts')
} finally {
  await browser.close()
}
