import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isolated } from '../scripts/local/build.mjs'

test('only the preview adapter selects Anvil and the disposable connector', () => {
  const plugin = isolated()
  for (const file of ['chains.ts', 'walletOptions.ts', 'wallet.tsx', 'readRecovery.ts', 'network.ts']) {
    const source = readFileSync('src/' + file, 'utf8')
    const local = plugin.transform(source, '/src/' + file)
    assert.doesNotMatch(source, /window\.demo|127\.0\.0\.1:8545/)
    assert.doesNotMatch(local, /https:\/\/(rpc|indexer)\.vaipakam\.com|window\.ethereum/)
    if (file === 'wallet.tsx') {
      assert.match(local, /multiInjectedProviderDiscovery:false/)
      assert.match(local, /else show\(\)/)
      assert.doesNotMatch(local, /choose\(\{connector:config/)
    }
    if (file === 'walletOptions.ts') assert.match(local, /Anvil · Account 7/)
    if (file === 'walletOptions.ts') assert.match(local, /provider:window\.demo/)
    if (file === 'chains.ts') assert.match(local, /name:'Anvil'/)
  }
  plugin.buildEnd()
})
test('refuse a changed RPC adapter or missing isolation points', () => {
  const plugin = isolated()
  assert.throws(() => plugin.transform('const rpc="new"', '/src/readRecovery.ts'), /Review/)
  assert.throws(() => plugin.buildEnd(), /Incomplete/)
})
