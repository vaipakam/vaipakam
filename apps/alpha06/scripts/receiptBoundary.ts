import assert from 'node:assert/strict'
import type { Address, EIP1193Provider, Hex } from 'viem'
import { borrowAtomic, previewAtomic } from '../src/atomic.ts'
import { confirmations } from '../src/confirmations.ts'
import { submission } from '../src/instantPending.ts'
import type { Pair, Quote } from '../src/model.ts'
import { diamond, execute, inventory, prepare, type Progress } from '../src/protocol.ts'
import { routeStep } from '../src/routing.ts'

// Both harnesses supply disposable Anvil wallets. Isolate each successful
// retry so the normal journey can still use the original unfilled orders.
export async function receiptBoundary(account: Address, provider: EIP1193Provider, pair: Pair, orders: Quote[]) {
  const record = submission(account, diamond)
  record.assertClear()
  const hash = ('0x' + 'a'.repeat(64)) as Hex
  for (const atomic of [false, true]) {
    const saved = [...(confirmations(account) ?? [])]
    const snapshot = await provider.request({ method: 'evm_snapshot' } as never)
    let sends = 0
    const wallet = { request: async (payload: any) => {
      if (payload.method === 'eth_sendTransaction' &&
          payload.params[0].to.toLowerCase() === diamond.toLowerCase()) sends++
      return provider.request(payload)
    }} as EIP1193Provider
    try {
      const trade = routeStep(pair, orders, 0)
      if (atomic) trade.route!.atomic = true
      else delete trade.route
      async function review() {
        if (atomic) {
          const plan = await previewAtomic(trade, account, wallet)
          return (progress: Progress) => borrowAtomic(plan, progress, true)
        }
        const { review } = await prepare(trade, account, wallet)
        assert.ok(!review.setup && !review.stop)
        return (progress: Progress) => execute(review, progress, false, review.band.outside)
      }
      const loans = async () => (await inventory(account, provider)).loans.map(l => [l.id, l.offerId])
      const before = await loans()
      const submit = await review()
      // Introduce the other tab's hash *after* revalidation and simulation,
      // immediately before the wallet send. Token approval may already be mined.
      const prompt = atomic ? 'Confirm all loans in one transaction.' : 'Confirm the loan in your wallet'
      await assert.rejects(async () => {
        await submit(text => {
          if (text.startsWith(prompt)) record.save({ hash, nonce: 99 })
        })
      }, /Check the previous instant transaction/)
      assert.equal(record.read()?.hash, hash)
      assert.equal(sends, 0)
      assert.deepEqual(await loans(), before)
      record.clear(hash)
      const retry = await review()
      await retry(console.log)
      assert.equal(sends, 1)
      const opened = (await loans()).filter(([id]) => !before.some(([old]) => old === id))
      assert.deepEqual(opened.map(([, offer]) => offer).sort(), orders.slice(0, atomic ? 2 : 1).map(o => o.id).sort())
      console.log('Verified pending refusal and recovered borrowing:', atomic ? 'atomic' : 'direct')
    } finally {
      record.clear(hash)
      assert.ok(await provider.request({method:'evm_revert', params:[snapshot]} as never))
      const history = confirmations(account)
      if (history) history.splice(0, history.length, ...saved)
    }
  }
}
