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
    let localized = false, saves = 0, changeChain = false, wrongChain = false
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
          'Access-Control-Allow-Methods': 'POST,PUT,GET,OPTIONS',
        }
        if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
        if (u.pathname === '/thresholds/fields')
          return route.fulfill({ headers, status: ready ? 200 : 403, json: { fields: ['vault-outflow'], sending: {'vault-outflow': false} } })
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
        if (u.pathname === '/thresholds') {
          assert.equal(req.method(), 'PUT')
          const {wallet, chain_id, issuedAt, signature, requestKey, ...changes} = data
          assert.match(message, /Vaipakam — Save alert settings/)
          if (typeof localized === 'string') {
            assert.deepEqual(changes, { notify_maturity_approaching:false, notify_vault_outflow:true })
            if (localized === 'unconfirmed') return route.fulfill({headers,status:502,body:'not JSON'})
            if (localized === 'refused') return route.fulfill({headers,status:503,json:{error:'protection-unknown'}})
            return route.fulfill({headers,json:{ok:true,saved:['vault-outflow'],
              waiting:{fields:['due-date-reminders','push'],effective_at:localized === 'mixed' ? 1900000000 : null}}})
          }
          if (!localized && ++saves <= 5) {
            assert.deepEqual(changes, { notify_maturity_approaching: false })
            assert.match(message, /Due-date payment reminders: off/)
            assert.match(message, /Health-factor alerts: unchanged/)
            if (saves === 1) return route.fulfill({headers, status: 409, json: {error: 'request-superseded'}})
            if (saves === 2) return route.fulfill({headers, status: 400, json: {error:'chain-not-configured', reason:'internal detail'}})
            if (saves === 3) return route.fulfill({headers, status: 409, json: {error:'request-already-used'}})
            if (saves === 4) return route.fulfill({headers, status: 502, body:'not JSON'})
            return route.fulfill({headers, status: 200, json: {ok:true, error:'request-superseded'}})
          }
          if (saves > 6) {
            assert.equal(changes.notify_maturity_approaching, false)
            if (saves === 7) return route.fulfill({headers, status:503, json:{error:'protection-unknown'}})
            const scheduled = saves === 8
            assert.deepEqual(changes, scheduled
              ? {notify_maturity_approaching:false,notify_vault_outflow:true}
              : {notify_maturity_approaching:false})
            return route.fulfill({headers, json:{ok:true, saved:scheduled ? ['vault-outflow'] : [],
              waiting:{fields:['due-date-reminders','push'], effective_at:scheduled ? 1900000000 : null}}})
          }
          assert.deepEqual(changes, {warn_hf: 2, alert_hf: 1.5, critical_hf: 1.1, notify_vault_outflow: null})
          assert.match(message, /warn at 2, alert at 1.5, critical at 1.1/)
          assert.match(message, /Due-date payment reminders: unchanged/)
          assert.match(message, /Vault outflow alerts: on while protected/)
          return route.fulfill({headers, json: {ok: true}})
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
      if (method === 'eth_chainId') return wrongChain ? '0x61' : '0x14a34'
      if (method === 'personal_sign') {
        message = hexToString(params[0])
        if (changeChain) wrongChain = true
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
    assert.equal(message, '')
    await button('Check status').click()
    await card.getByText('No linked chat on this network.').waitFor()
    assert.ok(message, 'Reading the wallet’s chat link must request a signature')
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
    const editor = card.locator('.alertPreferences')
    await editor.locator('summary').press('Enter')
    const due = editor.getByLabel('Due-date reminders')
    const vault = editor.getByLabel('Vault outflows')
    const review = editor.getByRole('button', {name: 'Review changes'})
    assert.equal(await due.inputValue(), 'unchanged')
    assert.ok(await review.isDisabled())
    await due.selectOption('off')
    await editor.getByRole('button',{name:'About Saving alert preferences'}).press('Enter')
    await page.locator('.guidePanel.brief').waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await due.inputValue(), 'off')
    await review.click()
    assert.equal(saves, 0)
    await button('Sign and save').click()
    await editor.getByText(/newer request was saved/).waitFor()
    for (const [index, expected] of [
      /does not support this network/, /already used/, /Save unconfirmed/, /Save unconfirmed/,
    ].entries()) {
      const edit = editor.getByRole('button', {name: 'Edit'})
      await edit.click()
      assert.equal(await due.inputValue(), 'off')
      await review.click()
      assert.equal(saves, index + 1)
      await button('Sign and save').click()
      const status = editor.getByRole('status')
      await status.filter({hasText:expected}).waitFor()
      await page.waitForFunction(() => document.activeElement?.matches('.alertPreferences [role=status]'))
      assert.doesNotMatch(await status.innerText(), /internal detail|Saved on/)
      assert.ok(await editor.evaluate(e => e.scrollWidth <= e.clientWidth + 1))
      assert.equal(saves, index + 2)
      if (process.env.ALPHA06_CHANNEL_SHOTS && index < 3) {
        const name = ['refused','repeat','unconfirmed'][index]
        await page.screenshot({path: join(process.env.ALPHA06_CHANNEL_SHOTS, name + '-' + width + (light ? '-light' : '-dark') + '.png')})
      }
    }
    await editor.getByRole('button', {name: 'Edit'}).click()
    assert.equal(await due.inputValue(), 'off')
    await due.selectOption('unchanged')
    await editor.getByLabel('Warning', {exact:true}).fill('2')
    assert.ok(await review.isDisabled())
    await editor.getByLabel('Alert', {exact:true}).fill('1.5')
    await editor.getByLabel('Critical').fill('1.1')
    await vault.selectOption('default')
    const capture = async name => {
      assert.ok(await editor.evaluate(e => e.scrollWidth <= e.clientWidth + 1))
      if (!process.env.ALPHA06_CHANNEL_SHOTS) return
      await editor.evaluate(e => e.scrollIntoView({block:'start'}))
      await page.screenshot({path: join(process.env.ALPHA06_CHANNEL_SHOTS, name + '-' + width + (light ? '-light' : '-dark') + '.png')})
    }
    for (const locale of ['es','fr','de','ta','hi','zh','ja','ko','ar','en']) {
      const picker = page.locator('.preferences .locale')
      await picker.locator('summary').click()
      await picker.locator('button[lang="'+locale+'"]').click()
      await page.locator('html[lang="'+locale+'"]').waitFor({state:'attached'})
      const privacy = card.locator('.channelPrivacy')
      await privacy.locator('summary').press('Enter')
      assert.equal(await privacy.locator('p:visible').count(),2)
      if (locale !== 'en') assert.doesNotMatch(await privacy.innerText(), /Coverage and privacy|personal phrase|payment reminders/i)
      assert.ok(await privacy.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      if (process.env.ALPHA06_CHANNEL_SHOTS) {
        await privacy.evaluate(el=>el.scrollIntoView({block:'center'}))
        await page.screenshot({path:join(process.env.ALPHA06_CHANNEL_SHOTS, 'privacy-'+locale+'-'+width+(light?'-light':'-dark')+'.png')})
      }
      await privacy.locator('summary').press('Enter')
      if (locale === 'en') break
      assert.doesNotMatch(await editor.innerText(), /Alert preferences|Health-factor levels|Keep unchanged|Vault outflows|Review changes/)
      assert.equal(await editor.locator('select').last().inputValue(),'default')
      const tops = await editor.locator('input').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top))
      assert.ok(Math.max(...tops) - Math.min(...tops) < 1, locale)
      await capture('editor-'+locale)
      await editor.locator('button.primary').click()
      const summary = await editor.locator('fieldset p').innerText()
      assert.match(summary, /2.*1\.5.*1\.1/s)
      assert.doesNotMatch(await editor.innerText(), /Sign and save|Warning|Critical|One wallet signature/)
      await capture('review-'+locale)
      localized = true
      await editor.locator('button.primary').click()
      await page.waitForFunction(() => document.activeElement?.matches('.alertPreferences [role=status]'))
      const receipt = editor.locator('[role=status]')
      assert.ok((await receipt.innerText()).includes(summary))
      assert.doesNotMatch(await receipt.innerText(), /Saved on|not sending yet/)
      await receipt.evaluate(el=>el.scrollIntoView({block:'center'}))
      if (process.env.ALPHA06_CHANNEL_SHOTS)
        await page.screenshot({path:join(process.env.ALPHA06_CHANNEL_SHOTS, 'saved-'+locale+'-'+width+(light?'-light':'-dark')+'.png')})
      if (process.env.ALPHA06_CHANNEL_SHOTS) {
        for (const outcome of ['unconfirmed','refused','mixed','pending']) {
          localized = outcome
          if (!await editor.locator('select').count()) {
            await editor.locator('button.primary').locator('..').locator('button').first().click()
          }
          await editor.locator('select').first().selectOption('off')
          await editor.locator('select').last().selectOption('on')
          await editor.locator('button.primary').click()
          await editor.locator('button.primary').click()
          await page.waitForFunction(() => document.activeElement?.matches('.alertPreferences [role=status]'))
          const result = await receipt.innerText()
          assert.ok(result.trim().length > 0)
          assert.doesNotMatch(result, /Save unconfirmed|Account protection could|Pending changes|Applied now/)
          assert.equal(await receipt.locator('li').count(), ['mixed','pending'].includes(outcome) ? 2 : 0)
          assert.ok(await editor.evaluate(e=>e.scrollWidth <= e.clientWidth + 1))
          await receipt.evaluate(el=>el.scrollIntoView({block:'center'}))
          await page.screenshot({path:join(process.env.ALPHA06_CHANNEL_SHOTS, outcome+'-'+locale+'-'+width+(light?'-light':'-dark')+'.png')})
        }
      }
      localized = false
      for (const [i,value] of ['2','1.5','1.1'].entries()) await editor.locator('input').nth(i).fill(value)
      await editor.locator('select').last().selectOption('default')
    }
    await capture('editor')
    await review.click()
    await capture('review')
    await button('Sign and save').click()
    await editor.getByText(/saved, not sending yet/).waitFor()
    await page.waitForFunction(() => document.activeElement?.matches('.alertPreferences [role=status]'))
    assert.equal(await vault.inputValue(), 'unchanged')
    if (process.env.ALPHA06_CHANNEL_SHOTS) {
      await page.screenshot({path: join(process.env.ALPHA06_CHANNEL_SHOTS, 'saved-' + width + (light ? '-light' : '-dark') + '.png')})
    }
    const receipt = editor.getByRole('status')
    for (const name of ['protection', 'scheduled', 'pending']) {
      await due.selectOption('off')
      if (name === 'scheduled') await vault.selectOption('on')
      await review.click()
      await editor.getByText(/changes that reduce alerts/).waitFor()
      await button('Sign and save').click()
      await receipt.filter({hasText:name === 'protection' ? /No settings changed/ : /Pending changes/}).waitFor()
      await page.waitForFunction(() => document.activeElement?.matches('.alertPreferences [role=status]'))
      assert.doesNotMatch(await receipt.innerText(), /Saved on/)
      assert.ok(await editor.evaluate(e => e.scrollWidth <= e.clientWidth + 1))
      await receipt.evaluate(e => e.scrollIntoView({block:'center'}))
      if (process.env.ALPHA06_CHANNEL_SHOTS)
        await page.screenshot({path:join(process.env.ALPHA06_CHANNEL_SHOTS, name + '-' + width + (light ? '-light' : '-dark') + '.png')})
      if (name === 'protection') {
        await editor.getByRole('button',{name:'Edit'}).click()
        assert.equal(await due.inputValue(), 'off')
      } else {
        assert.equal(await due.inputValue(),'unchanged')
        assert.deepEqual(await receipt.locator('li').allTextContents(), ['Due-date reminders', 'Push notifications'])
        if (name === 'scheduled') {
          assert.match(await receipt.innerText(), /2030.*UTC/)
          assert.match(await receipt.innerText(), /Applied now · Vault outflows/)
        } else {
          assert.match(await receipt.innerText(), /Start time not yet known/)
          assert.doesNotMatch(await receipt.innerText(), /Applied now/)
        }
      }
    }
    await due.selectOption('on')
    await review.click()
    changeChain = true
    await button('Sign and save').click()
    await editor.getByText(/stopped before submission/).waitFor()
    assert.ok(wrongChain)
    assert.equal(saves, 9)
    assert.deepEqual(errors, [])
    assert.ok(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await page.close()
    console.log(width, 'notification settings passed')
  }
} finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}
