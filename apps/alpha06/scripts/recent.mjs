import { createPublicClient, http } from 'viem'
import { registeredActions, registrationReport } from './deploymentActions.mjs'
import assert from 'node:assert/strict'
import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }

// No historical wallet or order fixtures are assumed at the recent head.
export async function smoke(url, block, chain = 84532) {
  async function call(method, params = []) {
    const reply = await (
      await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
      })
    ).json()
    assert.ok(!reply.error && reply.result != null, method + ' failed on local fork')
    return reply.result
  }
  assert.match(await call('web3_clientVersion'), /anvil/i)
  assert.equal(Number(await call('eth_chainId')), chain)
  assert.equal(Number(await call('eth_blockNumber')), Number(block.number))
  const { diamond, testnetMocks: m, weth } = deployments[chain]
  const client = createPublicClient({ transport: http(url, { retryCount: 0 }) })
  const blockNumber = BigInt(block.number)
  const routes = registrationReport(await registeredActions(client, diamond, blockNumber))
  console.log('Local Anvil', blockNumber, routes.summary)
  assert.ok(routes.complete, routes.summary)
  for (const to of [diamond, m.mWeth, m.liquidToken, m.liquidToken2, weth]) {
    const code = await call('eth_getCode', [to, 'latest'])
    assert.match(code, /^0x([a-f0-9]{2})+$/i, 'Missing deployed contract')
    if (to !== diamond) assert.equal(Number(await call('eth_call', [{ to, data: '0x313ce567' }, 'latest'])), 18)
  }
  console.log('Recent contract and token checks passed')
}
