import { automatic, previewAuto, sendAuto } from '../src/automatic.ts'
import { permission, changePermission } from '../src/instant.ts'
import {
  prepare,
  execute,
  walletTerms,
  signTerms,
  marketAccess,
  enableAccess,
  sender,
  diamond,
} from '../src/protocol.ts'
import { assets, pairs } from '../src/model.ts'
import assert from 'node:assert/strict'
import { createPublicClient, http, parseEther, parseAbi, toHex, type Address, type EIP1193Provider } from 'viem'
export async function run(url: string, deployed: Address, refresh: () => Promise<void>) {
  assert.equal(url, 'http://127.0.0.1:8545')
  assert.equal(deployed.toLowerCase(), diamond.toLowerCase())
  const c = createPublicClient({ transport: http(url, { retryCount: 0 }) })
  const call = (method: string, params: unknown[] = []) => c.request({ method, params } as never)
  assert.match(String(await call('web3_clientVersion')), /anvil/i)
  assert.equal(await c.getChainId(), 84532)
  const accounts = (await call('eth_accounts')) as Address[]
  const pair = pairs.find((p) => p.id === 'mUSDC-mWETH')!
  const wallets: EIP1193Provider[] = []
  const forAccount = (account: Address) =>
    ({
      request: async ({ method, params }: any) => {
        if (method === 'eth_accounts') return [account]
        if (method === 'eth_sendTransaction') {
          assert.equal(params[0].from.toLowerCase(), account.toLowerCase())
          if (params[0].chainId !== undefined) assert.equal(Number(params[0].chainId), 84532)
          assert.equal(await c.getChainId(), 84532)
        }
        if (method === 'eth_sendTransaction' && !params[0].gas)
          params[0].gas = toHex((BigInt(await call('eth_estimateGas', params)) * 12n) / 10n + 20000n)
        return call(method, params)
      },
    }) as EIP1193Provider
  for (const [i, account] of accounts.slice(0, 8).entries()) {
    // The harness changes chain ID after deploying. Anvil's unlocked
    // transaction signer still uses 31337. Use local node dispatch for
    // these disposable accounts only, retaining typed wallet signatures.
    await call('anvil_impersonateAccount', [account])
    const provider = forAccount(account)
    wallets.push(provider)
    const terms = await walletTerms(account, provider)
    assert.equal(terms.kind, 'required')
    await signTerms(terms, () => {})
    assert.equal((await walletTerms(account, provider)).kind, 'current')
    for (let n = 0; n < 8; n++) {
      const step = await marketAccess(pair, account, provider)
      if (step.access.unlock) {
        await call('evm_setNextBlockTimestamp', [Number(step.access.unlock) + 1])
        await call('evm_mine')
        await refresh()
      } else if (step.access.setup) await enableAccess(step, () => {})
      else {
        assert.ok(!step.access.stop, step.access.stop)
        break
      }
    }
    await sender(account, provider, () => {})(
      'mint',
      [account, parseEther('10000')],
      i === 1 ? assets.mWETH : assets.mUSDC,
      parseAbi(['function mint(address,uint256)']),
    )
    if (i >= 7)
      await sender(account, provider, () => {})(
        'mint',
        [account, parseEther('20')],
        assets.mWETH,
        parseAbi(['function mint(address,uint256)']),
      )
    console.log('wallet', i)
  }
  async function priceHistory() {
    const latest = await c.getBlock()
    await call('evm_setNextBlockTimestamp', [Number((latest.timestamp / 3600n + 1n) * 3600n)])
    await call('evm_mine')
    await refresh()
    for (let n = 0; n < 2; n++) {
      await sender(lender, lp, () => {})(
        'checkpointHourlyPrices',
        [[assets.mUSDC, assets.mWETH]],
        diamond,
        parseAbi(['function checkpointHourlyPrices(address[])']),
      )
      await call('evm_increaseTime', [3600])
      await call('evm_mine')
      await refresh()
    }
  }
  const [lender] = accounts
  const lp = wallets[0]
  for (let i = 0; i < 30; i++) {
    const amount = parseEther(String([100, 125, 150, 200, 250][i % 5]))
    const lend = i < 15,
      j = lend ? 0 : 1
    const days = [3, 7, 14][Math.floor((i % 15) / 5)]
    const t = { pair, lend, amount, collateral: (amount * 8n) / 10000n, days, rate: (lend ? 500 : 320) + 10 * (i % 15) }
    const { review } = await prepare(t, accounts[j], wallets[j])
    assert.ok(!review.stop && !review.setup, review.stop || review.setup)
    await execute(review, () => {}, false, review.band.outside)
    if (i === 14 || i === 29) console.log(i === 14 ? '15 offers posted' : '15 requests posted')
  }
  for (let i = 2; i < 7; i++) {
    const account = accounts[i],
      provider = wallets[i]
    const key = { account, provider, coin: 'mUSDC' as const }
    const funds = { kind: 'Add funds' as const, amount: parseEther('500') }
    for (let n = 0; n < 2; n++) {
      const balance = await automatic(key)
      const preview = await previewAuto(balance, funds)
      await sendAuto(balance, funds, preview, () => {})
      if (!preview.token) break
    }
    const until = (await automatic(key)).timestamp + 2592000n
    for (let n = 0; n < 2; n++) {
      const balance = await automatic(key)
      const action = {
        kind: 'Create rule' as const,
        plan: {
          pair,
          continuous: false,
          cap: parseEther('250'),
          min: parseEther('100'),
          ltv: 4500,
          days: n ? 14 : 7,
          rate: 465 + 10 * i + n * 40,
          until,
        },
      }
      await sendAuto(balance, action, await previewAuto(balance, action), () => {})
      const source = { account, provider, pair }
      await changePermission(source, await permission(source, n), () => {})
      console.log('rule', i, n)
    }
    const current = await automatic(key)
    assert.equal(current.rules.length, 2)
    assert.equal(current.available, funds.amount)
  }
  await priceHistory()
  await call('anvil_mine', ['0x4', '0x1'])
  await refresh()
  return accounts
}
