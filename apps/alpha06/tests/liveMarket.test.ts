import test from 'node:test'
import assert from 'node:assert/strict'
import { relevant } from '../src/marketPush.ts'

test('only public market changes from Base Sepolia request a refresh', () => {
  const signal = { t: 'invalidate', chainId: 84532, keys: ['activity.appended'] }
  assert.equal(relevant(JSON.stringify(signal)), true)
  for (const row of [null, { ...signal, chainId: 1 }, { ...signal, keys: ['notification.created'] }, { ...signal, t: 'hello' }])
    assert.equal(relevant(JSON.stringify(row)), false)
  assert.equal(relevant('{'), false)
})
