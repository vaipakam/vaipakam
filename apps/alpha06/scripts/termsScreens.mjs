import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
const out = process.env.LOCALE_OUTPUT
if (out) mkdirSync(out, { recursive: true })
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  env: { PATH: process.env.PATH, HOME: process.env.HOME },
})
try {
  for (const lang of process.argv.slice(2).length ? process.argv.slice(2) : ['en'])
    for (const width of [390, 1366])
      for (const theme of ['dark', 'light']) {
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          colorScheme: theme,
          serviceWorkers: 'block',
        })
        page.setDefaultTimeout(6300)
        await page.routeWebSocket('**/*', (ws) => ws.close())
        await page.route('**/*', (r) => {
          const u = new URL(r.request().url())
          if (u.pathname === '/api/market') return r.fulfill({ json: { offers: [], loans: [] } })
          if (
            u.origin !== 'https://alpha06.test' ||
            !/^\/(?:assets\/[\w.-]+\.(js|css)|[\w-]+\.svg)?$/.test(u.pathname)
          )
            return r.abort()
          return r.fulfill({ path: 'dist' + (u.pathname === '/' ? '/index.html' : u.pathname) })
        })
        await page.addInitScript(
          ([lang, theme]) => {
            localStorage.theme = theme
            localStorage.setItem('alpha06.language', lang)
            const address = '0x' + '1'.repeat(40)
            window.queue = true
            window.count = 0
            window.changed = false
            window.ethereum = {
              on() {},
              removeListener() {},
              async request({ method, params }) {
                if (['eth_accounts', 'eth_requestAccounts'].includes(method)) return [address]
                if (method === 'eth_chainId') return '0x14a34'
                if (method === 'eth_getBlockByNumber')
                  return { number: '0x123', timestamp: '0x6789', transactions: [] }
                if (method === 'eth_getCode') return '0xef0100' + (window.changed ? 'b' : 'a').repeat(40)
                if (method === 'eth_getTransactionCount')
                  return params[1] === 'pending' && window.queue ? '0x3' : '0x2'
                if (method === 'eth_call') {
                  const selector = params[0].data.slice(0, 10)
                  if (selector === '0xd5cc1f3f') return '0x' + '0'.repeat(64)
                  if (selector === '0xfa4a326d')
                    return (
                      '0x' + '0'.repeat(63) + '1c532127269b264af1f4c6549739a7c5687e7f8a8a56f2c8aff30a8f3242e405a'
                    )
                  return '0x'
                }
                if (method === 'eth_sendTransaction') {
                  window.count++
                  throw Object.assign(Error('rejected'), { code: 4001 })
                }
                throw Error('Unavailable')
              },
            }
          },
          [lang, theme],
        )
        try {
          await page.goto('https://alpha06.test/?network=84532#/home')
          await page.locator('header button.primary').click()
          await page.getByText(/^Browser Wallet/).click()
          const d = page.locator('dialog:has(.welcome)'),
            boxes = d.locator('input[type=checkbox]'),
            send = d.locator('button.primary')
          await boxes.first().check()
          await boxes.last().check()
          await send.click()
          await d.locator('.queueRetry').waitFor()
          assert.equal(await page.evaluate(() => window.count), 0)
          assert.ok((await boxes.first().isChecked()) && (await boxes.last().isChecked()))
          if (out) await page.screenshot({ path: out + '/queue-' + lang + '-' + width + '-' + theme + '.png' })
          await page.evaluate(() => {
            window.queue = false
          })
          await d.locator('.queueRetry').click()
          await d.locator('button.primary:not(.queueRetry)').waitFor()
          assert.equal(await page.evaluate(() => window.count), 0)
          await send.click()
          await page.waitForFunction(() => window.count === 1)
          await d.locator('.welcome [role=status]').waitFor()
          await page.waitForFunction(
            () =>
              document.querySelector('dialog .termsStatus') &&
              !document.querySelector('dialog button.primary').disabled,
          )
          assert((await boxes.first().isChecked()) && (await boxes.last().isChecked()))
          await d.locator('.welcome [role=status]').waitFor()
          if (out) await page.screenshot({ path: out + '/terms-' + lang + '-' + width + '-' + theme + '.png' })
          assert(await d.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
          await page.evaluate(() => (window.changed = true))
          await send.click()
          await d.locator('bdi').filter({ hasText: /bbbb/ }).waitFor()
          assert(!(await boxes.first().isChecked()) && !(await boxes.last().isChecked()))
          assert.equal(await page.evaluate(() => window.count), 1)
          console.log(lang, width, theme, 'ok')
        } catch (e) {
          console.log((await page.locator('body').innerText()).slice(-480))
          throw e
        }
        await page.close()
      }
} finally {
  await browser.close()
}
