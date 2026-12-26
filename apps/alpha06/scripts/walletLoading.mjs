// Built app only. No RPC, relay, private key or extension.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'
import { marketPage, origin } from './marketPage.mjs'

const folder = process.env.ALPHA06_SCREENSHOTS
if (folder) await mkdir(folder, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
const chunk = /\/assets\/WalletDialog-[\w-]+\.js$/
const account = '0x' + '1'.repeat(40)
const choice = 'alpha06.selectedWallet'
const shots = (page, name) => folder && page.screenshot({ path: folder + '/' + name + '.png' })

async function visit(width, theme) {
  const page = await marketPage(browser, 'en', width, theme)
  const errors = []
  const requests = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('request', req => { if (chunk.test(req.url())) requests.push(req.url()) })
  await page.addInitScript(address => {
    const listeners = new Map()
    window.prompts = []
    window.ethereum = {
      on(name, fn) {
        if (!listeners.has(name)) listeners.set(name, new Set())
        listeners.get(name).add(fn)
      },
      removeListener(name, fn) { listeners.get(name)?.delete(fn) },
      async request({ method }) {
        if (method === 'eth_chainId') return '0x14a34'
        if (method === 'eth_accounts') return [address]
        if (method === 'eth_requestAccounts') {
          window.prompts.push(method)
          return [address]
        }
        if (/switch|sign|sendTransaction|createSession/i.test(method)) window.prompts.push(method)
        throw Object.assign(Error('Unsupported'), { code: 4200 })
      },
    }
  }, account)
  await page.goto(origin + '/#/markets')
  const field = page.locator('.search input').first()
  await field.fill('mUSDC')
  const header = page.locator('header button.primary')
  const tile = page.getByText(/^Browser Wallet/)
  const prompts = () => page.evaluate(() => window.prompts)
  assert.equal(requests.length, 0, 'Browsing requested the wallet picker')
  const finish = async () => {
    assert.deepEqual(errors, [])
    await page.close()
  }
  return { page, requests, field, header, tile, prompts, finish }
}

try {
  for (const width of [390, 1366]) for (const theme of ['dark', 'light']) {
    const { page, requests, field, header, tile, prompts, finish } = await visit(width, theme)
    const name = width + '-' + theme
    await header.click()
    await tile.waitFor()
    assert.equal(requests.length, 1)
    assert.deepEqual(await prompts(), [])
    if (folder) {
      await tile.click({ trial: true })
      await page.waitForLoadState('networkidle')
      await shots(page, 'picker-' + name)
    }
    await page.keyboard.press('Escape')
    await tile.waitFor({ state: 'hidden' })
    assert.equal(await field.inputValue(), 'mUSDC', 'Opening the picker remounted the page')
    await header.click()
    await tile.click()
    const connected = header.filter({ hasText: /0x1111/ })
    await connected.waitFor()
    assert.deepEqual(await prompts(), ['eth_requestAccounts'])
    await page.waitForFunction(key => sessionStorage.getItem(key), choice)
    await page.reload()
    await connected.waitFor()
    assert.deepEqual(await prompts(), [], 'Restoring the saved choice requested access')
    assert.equal(requests.length, 1, 'Restoring the saved choice loaded the picker')
    if (width === 390) {
      await page.route(chunk, route => route.abort())
      await header.click()
      await page.getByText(/wallet menu could not load/).waitFor()
    }
    await header.click()
    await page.getByText('Disconnect', { exact: true }).click()
    await header.filter({ hasText: 'Connect wallet' }).waitFor()
    assert.equal(await page.evaluate(key => sessionStorage.getItem(key), choice), null)
    assert.deepEqual(await prompts(), [])
    await finish()
    console.log('Picker, restore and disconnect passed', name)
  }

  {
    const { page, header, tile, requests, prompts, finish } = await visit(390, 'light')
    await header.click()
    await tile.click()
    await header.filter({ hasText: /0x1111/ }).waitFor()
    await page.waitForFunction(key => sessionStorage.getItem(key), choice)
    await page.evaluate(key => {
      const [id] = JSON.parse(sessionStorage.getItem(key))
      sessionStorage.setItem(key, JSON.stringify([id, '0x' + '2'.repeat(40)]))
    }, choice)
    await page.reload()
    await page.waitForFunction(key => !sessionStorage.getItem(key), choice)
    await header.filter({ hasText: 'Connect wallet' }).waitFor()
    assert.deepEqual(await prompts(), [])
    assert.equal(requests.length, 1)
    await finish()
    console.log('Mismatched account stayed disconnected')
  }

  for (const action of ['touch', 'Escape', 'navigate', 'fail']) {
    const { page, field, header, tile, prompts, finish } = await visit(390, 'dark')
    const gate = Promise.withResolvers()
    await page.route(chunk, async route => {
      await gate.promise
      return action === 'fail' ? route.abort() : route.fallback()
    })
    const request = page.waitForRequest(chunk)
    await header.click()
    await request
    const cancel = page.getByRole('button', { name: 'Cancel opening the wallet menu' })
    await cancel.waitFor()
    if (action === 'touch') {
      assert.ok((await cancel.boundingBox()).height >= 44)
      await shots(page, 'picker-loading')
      await cancel.tap()
    }
    if (action === 'Escape') await page.keyboard.press('Escape')
    if (action === 'navigate') await page.evaluate(() => { location.hash = '#/home' })
    if (action !== 'fail') await header.filter({ hasText: 'Connect wallet' }).waitFor()
    const complete = action === 'fail' ? undefined : page.waitForResponse(chunk)
    gate.resolve()
    if (complete) await (await complete).finished()
    if (action === 'fail') {
      await page.getByText(/wallet menu could not load/).waitFor()
      assert.equal(await field.inputValue(), 'mUSDC')
      await shots(page, 'picker-failed')
    }
    await page.waitForLoadState('networkidle')
    assert.ok(await header.isEnabled())
    assert.equal(await tile.count(), 0, 'A late response opened the picker')
    if (action === 'touch') {
      assert.equal(await field.inputValue(), 'mUSDC')
      await header.tap()
      await tile.waitFor()
      await page.keyboard.press('Escape')
      await tile.waitFor({ state: 'hidden' })
    }
    assert.deepEqual(await prompts(), [])
    await finish()
    console.log('Slow picker passed', action)
  }

  // Two independently announced wallets. The language must not alter which
  // provider receives the connection request or which account is restored.
  for (const [lang, width, theme] of [['ta', 390, 'dark'], ['es', 1366, 'light']]) {
    const page = await marketPage(browser, lang, width, theme)
    await page.addInitScript(() => {
      window.prompts = []
      function register(id) {
        const listeners = new Map()
        const address = '0x' + String(id).repeat(40)
        const provider = {
          on(name, fn) {
            if (!listeners.has(name)) listeners.set(name, new Set())
            listeners.get(name).add(fn)
          },
          removeListener(name, fn) { listeners.get(name)?.delete(fn) },
          async request({ method }) {
            if (method === 'eth_chainId') return '0x14a34'
            if (method === 'eth_accounts') return [address]
            if (method === 'eth_requestAccounts') {
              window.prompts.push(id)
              return [address]
            }
            if (/sign|sendTransaction|switch|createSession/i.test(method)) window.prompts.push(method)
            throw Object.assign(Error('Unsupported'), { code: 4200 })
          },
        }
        const info = {
          name: 'Test wallet ' + id,
          uuid: 'df7f6dbc-5c41-44cf-8152-29eb2d8d3eb' + id,
          rdns: 'org.test.wallet' + id,
          icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" />',
        }
        const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
          detail: Object.freeze({ info, provider }),
        }))
        window.addEventListener('eip6963:requestProvider', announce)
        announce()
        return provider
      }
      window.ethereum = register(1)
      window.addSecond = () => { register(2) }
    })
    await page.goto(origin + '/#/home')
    const header = page.locator('header button.primary')
    await header.waitFor()
    await page.evaluate(() => window.addSecond())
    await header.click()
    const second = page.getByText(/^Test wallet 2/)
    await second.waitFor()
    assert.deepEqual(await page.evaluate(() => window.prompts), [])
    if (folder) {
      await second.click({ trial: true })
      await shots(page, 'picker-two-' + lang)
    }
    await second.click()
    await header.filter({ hasText: /0x2222/ }).waitFor()
    await page.waitForFunction(key => sessionStorage.getItem(key), choice)
    assert.deepEqual(await page.evaluate(() => window.prompts), [2])
    await page.reload()
    await page.evaluate(() => window.addSecond())
    await header.filter({ hasText: /0x2222/ }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.prompts), [])
    await page.close()
    console.log('Explicit second wallet selected and restored', lang, width)
  }

  // Local iframe fixtures only. Preserve the host handshake without an extension or picker.
  for (const blocked of [false, true]) {
    const page = await browser.newPage({ serviceWorkers: 'block' })
    page.setDefaultTimeout(10000)
    await page.routeWebSocket('**/*', ws => ws.close())
    await page.route('**/*', route => {
      const u = new URL(route.request().url())
      if (u.origin !== origin || !/^\/(?:assets\/[\w.-]+\.(?:js|css)|[\w-]+\.svg)?$/.test(u.pathname))
        return route.abort()
      return route.fulfill({ path: 'dist' + (u.pathname === '/' ? '/index.html' : u.pathname) })
    })
    const pickers = []
    page.on('request', req => { if (chunk.test(req.url())) pickers.push(req.url()) })
    const host = 'https://app.safe.global/'
    await page.route(host, route => route.fulfill({
      contentType: 'text/html',
      body: `<script>
        window.handshakes = 0
        addEventListener('message', event => {
          if (event.origin !== '${origin}' || event.data?.method !== 'getSafeInfo') return
          window.handshakes++
          event.source.postMessage({
            id: event.data.id, version: '1.0.0', success: true,
            data: { safeAddress: '${account}', chainId: 84532, owners: [], threshold: 1 }
          }, event.origin)
        })
      </script><iframe src="${origin}/#/home" width="1080" height="750"></iframe>`,
    }))
    // Give the cross-site frame deterministic, tab-local test storage.
    await page.addInitScript(block => {
      if (window.parent === window) return
      for (const key of ['localStorage', 'sessionStorage']) {
        const values = new Map()
        const storage = {
          getItem: k => values.get(k) ?? null,
          setItem: (k, v) => values.set(k, String(v)),
          removeItem: k => values.delete(k),
        }
        Object.defineProperty(window, key, {
          get() {
            if (block) throw new DOMException('Storage blocked', 'SecurityError')
            return storage
          },
        })
      }
    }, blocked)
    await page.goto(host)
    const frame = page.frameLocator('iframe')
    if (blocked) {
      await frame.getByText(/Browser storage is blocked/).waitFor()
      assert.equal(await page.evaluate(() => window.handshakes), 0)
    } else {
      const connected = frame.locator('header button.primary').filter({ hasText: /0x1111/ })
      await connected.waitFor()
      assert.ok(await page.evaluate(() => window.handshakes) > 0)
      await connected.click()
      await frame.getByText('Disconnect', { exact: true }).click()
      await frame.locator('header button.primary').filter({ hasText: 'Connect wallet' }).waitFor()
    }
    assert.deepEqual(pickers, [])
    await page.close()
    console.log('Simulated Safe host passed', blocked ? 'blocked storage' : 'reconnect')
  }
} finally {
  await browser.close()
}
