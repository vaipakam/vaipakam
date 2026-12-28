import deployments from '@vaipakam/contracts/deployments.json' with {type:'json'}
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
        let rpc = 'walletOnly'
        await page.route('**/*', (r) => {
          const u = new URL(r.request().url())
          if (u.href === 'https://rpc.vaipakam.com/rpc/84532') {
            const {id,method,params} = r.request().postDataJSON()
            assert.ok(['eth_chainId','eth_getTransactionCount'].includes(method))
            const result = method === 'eth_chainId' ? (rpc === 'wrong' ? '0x61' : '0x14a34')
              : rpc === 'pending' && params[1] === 'pending' ? '0x3' : '0x2'
            return r.fulfill({headers:{'Access-Control-Allow-Origin':'https://alpha06.test'},json:{jsonrpc:'2.0',id,result}})
          }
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
                if (method === 'eth_getTransactionReceipt' || method === 'eth_getTransactionByHash') {
                  if (window.readFailure) throw Error('Offline')
                  return null
                }
                if (method === 'eth_blockNumber') return '0x123'
                if (method === 'eth_getBlockByNumber')
                  return { number: '0x123', timestamp: '0x6789', transactions: [] }
                if (method === 'eth_getCode') return '0xef0100' + (window.changed ? 'b' : 'a').repeat(40)
                if (method === 'eth_getTransactionCount')
                  return params[1] === 'pending' && window.queue ? '0x3' : '0x2'
                if (method === 'eth_call') {
                  const selector = params[0].data.slice(0, 10)
                  if (selector === '0xd5cc1f3f') return '0x' + '0'.repeat(63) + (window.current ? '1' : '0')
                  if (selector === '0xfa4a326d')
                    return (
                      '0x' + '0'.repeat(63) + '1c532127269b264af1f4c6549739a7c5687e7f8a8a56f2c8aff30a8f3242e405a'
                    )
                  return '0x'
                }
                if (method === 'eth_sendTransaction') {
                  window.lastTx = params[0]
                  window.count++
                  if (window.hold) return '0x' + 'd'.repeat(64)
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
          const key = 'access:84532:' + deployments[84532].diamond + ':0x' + '1'.repeat(40)
          await page.evaluate(key => {
            localStorage.setItem(key,JSON.stringify({hash:'0x'+'c'.repeat(64),terms:true}))
          },key)
          await page.locator('header button.primary').click()
          await page.getByText(/^Browser Wallet/).click()
          const d = page.locator('dialog:has(.welcome)'),
            boxes = d.locator('.welcome > label input, .risk input'),
            send = d.locator('button.primary')
          const forget = page.locator('.missingTerms button')
          await forget.waitFor()
          if (out) await page.screenshot({path:out+'/missing-'+lang+'-'+width+'-'+theme+'.png'})
          assert.equal(await page.evaluate(()=>window.count),0)
          if (lang === 'en') {
            // A failed read or another access action must never be removable here.
            await page.evaluate(key=>{
              if (window.innerWidth === 390) window.readFailure = true
              else localStorage.setItem(key, JSON.stringify({hash:'0x'+'c'.repeat(64)}))
            },key)
            await forget.click()
            await forget.waitFor({state:'detached'})
            await page.locator('.termsNotice a').waitFor()
            assert.ok(await page.evaluate(key=>!!localStorage.getItem(key),key))
            await page.evaluate(key=>{
              window.readFailure = false
              localStorage.setItem(key, JSON.stringify({hash:'0x'+'c'.repeat(64),terms:true}))
            },key)
            await page.locator('.termsNotice > button').click()
            await forget.waitFor()
          }
          if (theme === 'dark') {
            // A different hash mined the same acceptance. Clear only the Terms reference.
            await page.evaluate(()=>{window.current=true})
            await page.locator('.termsNotice > button').click()
            await page.waitForFunction(key=>!localStorage.getItem(key),key)
            assert.equal(await page.evaluate(()=>window.count),0)
            await page.reload()
            if (!await d.isVisible() && await page.locator('header button.primary').isVisible()) {
              await page.locator('header button.primary').click()
              await page.getByText(/^Browser Wallet/).click()
            }
          } else {
            await forget.click()
            await d.waitFor()
            assert.equal(await page.evaluate(key=>localStorage.getItem(key),key),null)
            assert.equal(await page.evaluate(()=>window.count),0)
          }
          await boxes.first().check()
          await boxes.last().check()
          await send.click()
          await d.locator('.queueRetry').waitFor()
          assert.equal(await page.evaluate(() => window.count), 0)
          assert.ok((await boxes.first().isChecked()) && (await boxes.last().isChecked()))
          if (out) await page.screenshot({ path: out + '/queue-' + lang + '-' + width + '-' + theme + '.png' })
          const extra = d.locator('.termsQueue input')
          await extra.waitFor()
          assert.ok(await send.isDisabled())
          await extra.check()
          assert.ok(await send.isEnabled())
          if (out) await page.screenshot({ path: out+'/choice-'+lang+'-'+width+'-'+theme+'.png' })
          assert.ok(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
          // A changed network observation during the final preflight must stop the request.
          rpc = 'pending'
          await send.click()
          await extra.waitFor({state:'detached'})
          assert.equal(await page.evaluate(()=>window.count),0)
          assert.equal(await d.locator('.termsQueue bdi').last().innerText(),'3'.padStart(5,'2 / '))
          rpc = 'wrong'
          await d.locator('.queueRetry').click()
          await d.locator('.termsQueue bdi').filter({hasText:'—'}).waitFor()
          assert.equal(await extra.count(),0)
          rpc = 'walletOnly'
          await d.locator('.queueRetry').click()
          await extra.check()
          await send.click()
          await page.waitForFunction(()=>window.count===1)
          const tx = await page.evaluate(()=>window.lastTx)
          assert.equal(tx.nonce,undefined)
          assert.equal(tx.from.toLowerCase(),'0x'+'1'.repeat(40))
          assert.ok(tx.data.endsWith('c532127269b264af1f4c6549739a7c5687e7f8a8a56f2c8aff30a8f3242e405a'))
          await d.locator('button.primary:not(.queueRetry):enabled').waitFor()
          await send.click()
          await extra.waitFor()
          await page.evaluate(() => {
            window.count = 0
            window.queue = false
          })
          await d.locator('.queueRetry').click()
          await d.locator('.queueRetry').waitFor({state:'detached'})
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
          // Returning an ID does not establish broadcast. Never keep pre-signing
          // advice or a retry action on screen while waiting for confirmation.
          await page.evaluate(() => { window.hold = true; window.queue = true })
          await boxes.first().check()
          await boxes.last().check()
          await send.click()
          await extra.check()
          await send.click()
          const waiting = d.locator('.termsSubmitted')
          await waiting.waitFor()
          assert.equal(await d.locator('.queueRetry, .termsQueue, input, button.primary').count(), 0)
          assert.equal(await waiting.locator('bdi[dir=ltr]').innerText(),'0x'+'d'.repeat(64))
          assert.ok((await waiting.locator('a').getAttribute('href')).endsWith('/tx/0x'+'d'.repeat(64)))
          assert.ok(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
          assert.equal(await page.evaluate(()=>window.count),2)
          if (out) await page.screenshot({ path: out + '/waiting-' + lang + '-' + width + '-' + theme + '.png' })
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
