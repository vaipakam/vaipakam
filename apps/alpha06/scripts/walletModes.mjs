// Exercise the built app with isolated browser providers. No secrets, relay or live writes.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { isAddress, toHex } from 'viem'
import { chains } from '../src/chains.ts'

const origin = 'https://alpha06.test'
const dir = process.env.ALPHA06_SCREENSHOTS
if (dir) mkdirSync(dir, { recursive: true })
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_PATH || (!existsSync(chromium.executablePath()) ? '/usr/bin/chromium' : undefined),
  env: { PATH: process.env.PATH, HOME: process.env.HOME },
})
try {
  for (const chain of chains)
    for (const [i, role] of ['LENDER', 'BORROWER'].entries()) {
      const address = process.env[role + '_ADDRESS'] ?? '0x' + String(i + 1).repeat(40)
      assert.ok(isAddress(address))
      const other = chains.find((c) => c.id !== chain.id)
      for (const multi of [false, true]) {
        const width = i ? 375 : 1280
        const page = await browser.newPage({ viewport: { width, height: 850 }, serviceWorkers: 'block' })
        page.setDefaultTimeout(10000)
        const errors = []
        page.on('pageerror', (e) => errors.push(e.name))
        await page.routeWebSocket('**/*', (ws) => ws.close())
        await page.route('**/*', (route) => {
          const req = route.request()
          const url = new URL(req.url())
          if (url.origin === new URL(chain.rpcUrls.default.http[0]).origin && req.method() === 'POST') {
            const reply = ({ method, id }) => ({
              jsonrpc: '2.0',
              id,
              ...(method === 'eth_chainId'
                ? { result: toHex(chain.id) }
                : { error: { code: -32000, message: 'Offline' } }),
            })
            const rpc = req.postDataJSON()
            return route.fulfill({
              json: Array.isArray(rpc) ? rpc.map(reply) : reply(rpc),
              headers: { 'access-control-allow-origin': origin },
            })
          }
          if (url.origin !== origin) return route.abort()
          if (url.pathname === '/api/market')
            return route.fulfill({ json: { offers: [], loans: [], time: Date.now() } })
          if (!/^\/(?:assets\/[\w.-]+\.(?:js|css)|(?:mark|icon-dark|logo-light|logo-dark)\.svg)?$/.test(url.pathname))
            return route.abort()
          return route.fulfill({ path: 'dist' + (url.pathname === '/' ? '/index.html' : url.pathname) })
        })
        await page.addInitScript(
          ({ address, multi, source, id, light }) => {
            localStorage.theme = light ? 'light' : 'dark'
            const handlers = new Map()
            window.active = source
            window.switches = 0
            window.unexpected = []
            window.ethereum = {
              on(event, fn) {
                if (!handlers.has(event)) handlers.set(event, new Set())
                handlers.get(event).add(fn)
              },
              removeListener(event, fn) {
                handlers.get(event)?.delete(fn)
              },
              async request({ method, params }) {
                if (method === 'eth_chainId') return window.active
                if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [address]
                if (method === 'wallet_getSession' && multi)
                  return {
                    sessionScopes: {
                      [light ? 'eip155' : 'eip155:' + id]: {
                        references: light ? [String(id)] : undefined,
                        accounts: ['eip155:' + id + ':' + address],
                        methods: ['eth_signTypedData_v4', 'eth_sendTransaction'],
                      },
                    },
                  }
                if (method === 'wallet_switchEthereumChain') {
                  window.switches++
                  if (window.switches === 1) throw Object.assign(Error('Declined'), { code: 4001 })
                  window.active = params[0].chainId
                  handlers.get('chainChanged')?.forEach((fn) => fn(window.active))
                  return null
                }
                if (/invokeMethod|sign|sendTransaction|createSession/i.test(method)) window.unexpected.push(method)
                throw Object.assign(Error('Unsupported'), { code: 4200 })
              },
            }
          },
          { address, multi, source: toHex(other.id), id: chain.id, light: !!i },
        )
        await page.goto(origin + '/?network=' + chain.id + '#/home')
        await page.locator('header button.primary').click()
        await page.getByText(/^Browser Wallet/).click()
        await page.locator('header button.primary').filter({ hasText: /0x/ }).waitFor()
        assert.equal(await page.locator('.walletRoute').count(), 0)
        await page.evaluate(() => (location.hash = '/markets/mUSDC-mWETH'))
        const panel = page.locator('.walletRoute')
        const action = panel.getByRole('button', { name: 'Switch to ' + chain.name })
        if (multi) await page.getByText('Requests use ' + chain.name, { exact: false }).waitFor()
        else await action.waitFor()
        assert.equal(await page.evaluate(() => window.switches), 0)
        assert.equal(await page.evaluate(() => window.active), toHex(other.id))
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
        if (dir)
          await page.screenshot({
            path: dir + '/' + chain.id + '-' + role + '-' + (multi ? 'multi' : 'single') + '.png',
          })
        if (!multi) {
          await action.click()
          await panel.getByRole('alert').waitFor()
          assert.equal(await page.evaluate(() => window.active), toHex(other.id))
          await action.click()
          await panel.waitFor({ state: 'hidden' })
          await page.locator('header button.primary').filter({ hasText: /0x/ }).waitFor()
          assert.equal(await page.evaluate(() => window.active), toHex(chain.id))
          assert.equal(await page.evaluate(() => window.switches), 2)
        } else assert.equal(await panel.count(), 0)
        assert.deepEqual(await page.evaluate(() => window.unexpected), [])
        assert.deepEqual(errors, [])
        await page.close()
        console.log(chain.id, role, multi ? 'scoped' : 'single network', 'passed')
      }
    }
} finally {
  await browser.close()
}
