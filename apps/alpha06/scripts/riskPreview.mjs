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
    newLoanInitLtvCapBps: [7000n, 1, 1, false],
    getMinOfferAmount: [true, 10n ** 18n],
    initRiskBounds: [0n, true, 1000n * 10n ** 18n],
    getAssetPrice: [String(args?.[0]).toLowerCase() === coin.toLowerCase() ? 1n : 2000n, 0],
  }[functionName]
  if (result !== undefined) return encodeFunctionResult({ abi, functionName, result })
}

export async function checkRisk({ page, ticket, coin, now, capture, activate, language }) {
  const retry = ticket.locator('.riskRetry')
  await retry.waitFor()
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
    assert.deepEqual(await last.getByRole('cell').allTextContents(), ['71.42%', '1.12'])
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
  } finally {
    if (partial) await page.unroute(publicUrl, rpc)
    await page.unroute(url, rpc)
  }
}
