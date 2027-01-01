// Serve one coherent block for the read-only risk panel. No request reaches a network.
import assert from 'node:assert/strict'
import { decodeFunctionData, encodeFunctionResult, erc20Abi } from 'viem'
import { baseSepolia } from 'viem/chains'
import exposure from '@vaipakam/contracts/abis/CollateralConcentrationFacet.json' with { type: 'json' }
import oracle from '@vaipakam/contracts/abis/OracleFacet.json' with { type: 'json' }
import risk from '@vaipakam/contracts/abis/RiskPreviewFacet.json' with { type: 'json' }
import book from '@vaipakam/contracts/abis/OfferBookFacet.json' with { type: 'json' }

const abi = [...exposure, ...oracle, ...risk, ...book, ...erc20Abi]
function reply({ method, params }, coin, now) {
  if (method === 'eth_chainId') return '0x14a34'
  if (method === 'eth_getBlockByNumber') {
    return { number: '0x123', timestamp: '0x' + (now / 1000).toString(16), transactions: [] }
  }
  if (method !== 'eth_call' || params[1] !== '0x123') return
  const { functionName, args } = decodeFunctionData({ abi, data: params[0].data })
  const result = {
    decimals: 18,
    getOpeningStamp: [8000, 500],
    newLoanFigures: [7000, 8000, 10n ** 18n, 1, 1, 1, 0, false],
    getMinOfferAmount: [true, 10n ** 18n],
    initRiskBounds: [0n, true, 1000n * 10n ** 18n],
    getAssetPrice: [String(args?.[0]).toLowerCase() === coin.toLowerCase() ? 1n : 2000n, 0],
  }[functionName]
  if (result !== undefined) return encodeFunctionResult({ abi, functionName, result })
}

export async function checkRisk({ page, ticket, coin, now, capture, activate, language }) {
  const retry = ticket.locator('.riskRetry')
  await retry.waitFor()
  assert.equal(await ticket.locator('.ltvChoices').count(), 0)
  if (language !== 'en') assert.doesNotMatch(await retry.innerText(), /unavailable|Retry/)
  // The public route is offline in this fixture. Verify recovery on the testnet proxy.
  const url = language === 'en' ? 'https://rpc.vaipakam.com/rpc/84532' : baseSepolia.rpcUrls.default.http[0]
  const publicUrl = baseSepolia.rpcUrls.default.http[0]
  const partial = language === 'en' && page.viewportSize().width === 390
  let lostPrice = false
  const rpc = async route => {
    const request = route.request().postDataJSON()
    if (partial && route.request().url().startsWith(publicUrl) && request.method === 'eth_call'
        && request.params[0].data === '0x313ce567') {
      lostPrice = true
      return route.abort()
    }
    let result
    try { result = reply(request, coin, now) } catch { return route.abort() }
    if (result === undefined) return route.abort()
    await route.fulfill({ json: { id: request.id, jsonrpc: '2.0', result } })
  }
  if (partial) await page.route(publicUrl, rpc)
  await page.route(url, rpc)
  try {
    await activate(retry)
    const panel = ticket.locator('.draftRisk')
    await panel.waitFor()
    if (partial) assert.ok(lostPrice)
    const inputs = ticket.locator('input[inputmode=decimal]')
    await inputs.nth(1).fill('0.01')
    const range = panel.locator('.riskRange')
    await range.locator('input').waitFor()
    assert.equal(await range.getAttribute('data-band'),'over')
    // 15 / (2000 × pledge) straddles the 70% cap one base unit apart.
    for (const [pledge, ratio, band] of [
      ['0.010714285714285714', '70.01%', 'over'],
      ['0.010714285714285715', '70.00%', 'near'],
    ]) {
      await inputs.nth(1).fill(pledge)
      assert.equal(await range.getAttribute('data-band'), band)
      assert.equal(await panel.locator('.draftMetrics dd').first().textContent(), ratio)
      assert.ok((await range.locator('input').getAttribute('aria-valuetext')).startsWith(ratio))
    }
    await inputs.nth(1).fill('0.015')
    assert.equal(await range.getAttribute('data-band'),'below')
    await activate(panel.locator('summary'))
    const scenarios = panel.getByRole('table')
    await scenarios.waitFor()
    assert.equal(await scenarios.getByRole('columnheader').count(), 3)
    assert.equal(await scenarios.getByRole('rowheader').count(), 4)
    assert.deepEqual(await panel.locator('.draftMetrics dd').allTextContents(), ['50.00%', '1.60'])
    const last = scenarios.getByRole('row').last()
    assert.equal(await last.getByRole('rowheader').textContent(), '−30%')
    assert.deepEqual(await last.getByRole('cell').allTextContents(), ['71.43%', '1.12'])
    assert.ok(await scenarios.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth))
    const ltv = await range.locator('input').getAttribute('aria-label')
    await activate(range.locator('button').nth(1))
    const health = await range.locator('input').getAttribute('aria-label')
    assert.notEqual(ltv, health)
    if (language !== 'en') {
      assert.doesNotMatch([ltv, health, await panel.innerText()].join(' '),
        /Draft amounts|Opening cap|Health factor|Target LTV|Keep fixed|Collateral price scenarios|Below cap/)
    }
    const checked = panel.locator('[role=status][aria-busy=false]')
    await checked.waitFor()
    if (language === 'en') assert.equal(await checked.textContent(),'Amount bounds checked')
    await panel.evaluate(el=>el.scrollIntoView({block:'center'}))
    await capture('risk')
    await activate(panel.locator('.topicInfo'))
    const help = page.locator('.guidePanel[open]')
    await help.waitFor()
    assert.equal(await help.getAttribute('lang'),language)
    await page.keyboard.press('Escape')
    await help.waitFor({ state: 'hidden' })
    assert.equal(await inputs.first().inputValue(),'15')
    assert.equal(await inputs.nth(1).inputValue(),'0.015')
    await inputs.nth(1).fill('')
    const side = ticket.locator(':scope > .switch').first().locator('button')
    const post = ticket.locator(':scope > .switch.section button').nth(1)
    await activate(side.first())
    await activate(post)
    await panel.waitFor()
    await inputs.first().fill('0.5')
    assert.equal(await panel.locator('.ltvChoices').count(), 0)
    await inputs.first().fill('14')
    const choice = panel.locator('.ltvChoices button').first()
    await choice.press('Enter')
    assert.equal(await inputs.nth(1).inputValue(), '0.02')
    await inputs.first().fill('')
    assert.equal(await inputs.nth(1).inputValue(), '')
    await inputs.first().fill('28')
    assert.equal(await inputs.nth(1).inputValue(), '0.04')
    await panel.locator('.ltvResult').evaluate(el=>el.scrollIntoView({block:'center'}))
    assert.ok(await ticket.evaluate(el=>el.scrollWidth <= el.clientWidth + 1))
    await capture('ltv-target')
    await activate(panel.locator('.ltvResult button'))
    await inputs.first().fill('14')
    assert.equal(await inputs.nth(1).inputValue(), '0.04')
    await activate(choice)
    await inputs.nth(1).fill('0.09')
    await inputs.first().fill('28')
    assert.equal(await inputs.nth(1).inputValue(), '0.09')
    await activate(choice)
    const previousChoice = await choice.elementHandle()
    await activate(panel.locator(':scope > button').last())
    // Refresh clears the panel asynchronously. Wait for the new quote's controls.
    await previousChoice.waitForElementState('hidden')
    await choice.waitFor()
    assert.equal(await choice.getAttribute('aria-pressed'), 'false')
    await activate(ticket.locator('.dateTrigger'))
    await activate(page.getByRole('button', {name:'2026-12-30',exact:true}))
    await ticket.locator('.rateLimit input').fill('5')
    const details = ticket.locator('.matchBreakdown')
    await details.locator('summary').press('Enter')
    await details.evaluate(el=>el.scrollIntoView({block:'center'}))
    assert.ok(await details.evaluate(el=>el.scrollWidth <= el.clientWidth + 1))
    const subset = details.locator('.smallerOrders')
    await subset.waitFor()
    assert.deepEqual(await subset.locator('bdi').allTextContents(), ['2', '20 mUSDC'])
    await capture('match-reasons')
    await page.evaluate(() => document.documentElement.style.fontSize = '200%')
    await subset.evaluate(el => el.scrollIntoView({block:'center'}))
    assert.ok(await details.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await capture('match-large')
    await page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
    await inputs.first().fill('10')
    await subset.waitFor({state:'hidden'})
    assert.equal(await ticket.locator('.rateLimit input').inputValue(), '5')
    await inputs.first().fill('28')
    await subset.waitFor()
    await activate(ticket.locator('.endDate .between button'))
    await activate(side.last())
    await activate(post)
  } finally {
    if (partial) await page.unroute(publicUrl, rpc)
    await page.unroute(url, rpc)
  }
}
