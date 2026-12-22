// Exercise a separate test build. All service calls are intercepted. No live chat or wallet.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { hexToString, verifyMessage } from 'viem'
import { build } from 'vite'

const dir = mkdtempSync(join(tmpdir(), 'alpha06-channels-'))
const agent = 'https://agent.vaipakam.com'
const origin = 'https://alpha06.test'
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_PATH || (!existsSync(chromium.executablePath()) ? '/usr/bin/chromium' : undefined),
  env: { PATH: process.env.PATH, HOME: process.env.HOME },
})
try {
  await build({
    logLevel: 'error',
    define: {
      'import.meta.env.VITE_ALERT_PREFERENCES': '"true"',
      'import.meta.env.VITE_AGENT_ORIGIN': JSON.stringify(agent),
    },
    build: { outDir: dir, emptyOutDir: true },
  })
  for (const light of [true, false]) for (const width of [375, 1280]) {
    const page = await browser.newPage({
      serviceWorkers: 'block',
      viewport: { width, height: 850 },
      permissions: ['notifications'],
    })
    page.setDefaultTimeout(12000)
    const signer = privateKeyToAccount(generatePrivateKey())
    const errors = [],
      paths = []
    let message = '',
      ready = false,
      linkAttempt = 0
    page.on('pageerror', (e) => errors.push(e.name))
    await page.routeWebSocket('**/*', (ws) => ws.close())
    await page.route('**/*', async (route) => {
      const req = route.request(),
        u = new URL(req.url())
      if (u.origin === agent) {
        const headers = {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Headers': 'content-type',
          'Access-Control-Allow-Methods': 'POST,GET,OPTIONS',
        }
        if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
        if (u.pathname === '/thresholds/fields')
          return route.fulfill({ headers, status: ready ? 200 : 403, json: { fields: [] } })
        const data = req.postDataJSON()
        assert.equal(data.chain_id, 84532)
        assert.equal(data.wallet.toLowerCase(), signer.address.toLowerCase())
        assert.ok(await verifyMessage({ address: signer.address, signature: data.signature, message }))
        assert.ok(!message.includes('quiet sunset'))
        if (u.pathname === '/telegram/phrase') {
          assert.equal(data.phrase, 'quiet sunset')
          // #4888 — the marker rides the request; the signed text names neither.
          assert.equal(data.marker, 2)
          assert.ok(!message.includes('\u{1F98A}'))
        }
        paths.push(u.pathname)
        if (u.pathname === '/link/telegram') linkAttempt++
        return route.fulfill({
          headers,
          json: {
            ok: true,
            scope: 'network',
            linked: false,
            chain_id: 84532,
            code: linkAttempt > 1 ? 'ABCDEFGHJKLMNPQRSTUVWXYZ' : 'PRIVATEHIDDEN',
            bot_url: linkAttempt > 2 ? 'https://t.me/VaipakamBot?start=ABCDEFGHJKLMNPQRSTUVWXYZ' : null,
          },
        })
      }
      if (u.origin !== origin) return route.abort()
      if (u.pathname === '/api/market') return route.fulfill({ json: { offers: [], loans: [], time: Date.now() } })
      if (!/^\/(?:assets\/[\w.-]+\.(?:js|css))?$/.test(u.pathname)) return route.abort()
      return route.fulfill({ path: dir + (u.pathname === '/' ? '/index.html' : u.pathname) })
    })
    await page.exposeFunction('rpc', async ({ method, params }) => {
      if (['eth_accounts', 'eth_requestAccounts'].includes(method)) return [signer.address]
      if (method === 'eth_chainId') return '0x14a34'
      if (method === 'personal_sign') {
        message = hexToString(params[0])
        return signer.signMessage({ message })
      }
      if (method.startsWith('eth_send')) errors.push(method)
      throw Error('unsupported')
    })
    await page.addInitScript((light) => {
      localStorage.theme = light ? 'light' : 'dark'
      window.ethereum = { on() {}, removeListener() {}, request: (p) => window.rpc(p) }
    }, light)
    await page.goto(origin + '/?network=84532#/home')
    const button = (name) => page.getByRole('button', { name, exact: true }).first()
    await button('Connect wallet').click()
    await page.getByText(/^Browser Wallet/).click()
    await page.locator('header button.primary').filter({ hasText: /0x/ }).waitFor()
    if (await button('Browse for now').isVisible()) await button('Browse for now').click()
    const card = page.locator('.preferences .channelSettings')
    const refused = page.waitForResponse(agent + '/thresholds/fields')
    await button('Settings').click()
    await refused
    await card.getByText(/Setup unavailable/).waitFor()
    assert.equal(await card.locator('fieldset').count(), 0)
    assert.equal(message, '')
    ready = true
    await button('Retry service check').click()
    const toggles = card.getByRole('checkbox')
    await toggles.first().waitFor()
    assert.equal(message, '')
    assert.equal(await toggles.first().isChecked(), false)
    await toggles.first().check()
    await toggles.last().click()
    await card.locator('input[type=checkbox]:checked').nth(1).waitFor()
    await card.getByText('Device settings saved.').waitFor()
    await button('Check status').click()
    await card.getByText('No linked chat on this network.').waitFor()
    await button('Link chat').click()
    await card.getByText(/did not provide a valid code/).waitFor()
    assert.equal(await card.locator('a').count(), 0)
    assert.ok(!(await card.innerHTML()).includes('PRIVATEHIDDEN'))
    await button('Link chat').click()
    const link = card.getByText('Open Telegram')
    await link.waitFor()
    assert.equal(await link.getAttribute('href'), 'https://t.me/VaipakamBot?start=ABCDEFGHJKLMNPQRSTUVWXYZ')
    assert.ok(!JSON.stringify(await page.evaluate(()=>[localStorage, sessionStorage])).includes('ABCDEFGHJKLMNPQRSTUVWXYZ'))
    await button('Link chat').click()
    await card.getByText('Open Telegram').waitFor()
    await button('Send test').click()
    await card.getByText(/Test accepted/).waitFor()
    await card.getByText('Private phrase and removal').click()
    const input = card.getByRole('textbox')
    await input.fill('ab')
    assert.ok(await button('Set phrase').isDisabled())
    await input.fill('quiet sunset')
    await card.getByLabel(/Marker beside the phrase/).selectOption('2')
    await button('Set phrase').click()
    await card.getByText(/Phrase set/).waitFor()
    assert.equal(await input.inputValue(), '')
    assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage).includes('quiet sunset'))))
    await button('Clear phrase').click()
    await card.getByText(/Phrase cleared/).waitFor()
    await button('Unlink chat').click()
    await card.getByText(/Removal accepted/).waitFor()
    assert.deepEqual(paths, [
      '/telegram/status',
      '/link/telegram',
      '/link/telegram',
      '/link/telegram',
      '/telegram/test',
      '/telegram/phrase',
      '/telegram/phrase/clear',
      '/unlink/telegram',
    ])
    assert.deepEqual(errors, [])
    assert.ok(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await page.close()
    console.log(width, 'notification settings passed')
  }
} finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}
