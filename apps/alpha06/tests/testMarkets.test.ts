import test from 'node:test'
import assert from 'node:assert/strict'
import { testMarkets } from '../scripts/testMarkets.mjs'
test('additional testnet samples cover both sides without crossing rates', () => {
  assert.throws(() => testMarkets(1))
  for (const id of [97, 421614]) {
    const { direct, rules, items } = testMarkets(id)
    const supply = direct.filter((o) => o.lend)
    const requests = direct.filter((o) => !o.lend)
    assert.equal(supply.length, 10)
    assert.equal(requests.length, 10)
    assert.equal(rules.length, 5)
    assert.equal(new Set(rules.map(r=>r.days)).size,4)
    assert.ok(rules.every(r => r.min >= 100n * 10n ** 18n && r.cap >= r.min))
    assert.ok(Math.max(...requests.map((o) => o.rate)) < Math.min(...[...supply, ...rules].map((o) => o.rate)))
    assert.equal(new Set(items.map((o) => o.token)).size, 12)
    for (const cash of [true, false])
      for (const rent of [true, false])
        assert.equal(items.filter((x) => x.rent === rent && x.cashMaker === cash).length, 3)
  }
})
