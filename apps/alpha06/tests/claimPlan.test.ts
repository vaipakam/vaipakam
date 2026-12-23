import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeFunctionData } from 'viem'
import { assets, pairs } from '../src/model.ts'
import { batchAbi, reviewedCalls, creditsFor, maxBatch, plan, type ClaimRow } from '../src/claimPlan.ts'
import type { Holding } from '../src/protocol.ts'

const row: ClaimRow = { id: 18, borrower: true, status: 1, pending: true, credits: [{ coin: 'mWETH', amount: 9n }] }
const loan = { id: 19, status: 0, borrower: true, pair: pairs.find((p) => p.pledge === 'mWETH') } as Holding
test('batch claims are atomic, preserve sides and only withdraw new credits once per token', () => {
  const { calls, credits } = plan([row, { ...row, borrower: false, id: 17 }], 'wallet')
  assert.deepEqual(credits, [{ coin: 'mWETH', amount: 18n }])
  assert.deepEqual(calls.map(c=>c.allowFailure),[false,false,true])
  const decoded = calls.map((c) => decodeFunctionData({ abi: batchAbi, data: c.callData }))
  assert.deepEqual(
    decoded.map((c) => c.functionName),
    ['claimAsBorrower', 'claimAsLender', 'withdrawCredited'],
  )
  assert.deepEqual(decoded[2].args, [0, assets.mWETH, 0n])
  assert.equal(plan([row], 'vault').calls.length, 1)
})
test('invalid or duplicate selections cannot submit', () => {
  for (const rows of [
    [],
    [row, row],
    [{ ...row, pending: false }],
    [{ ...row, status: 0 }],
    [{ ...row, credits: undefined }],
    Array.from({ length: maxBatch + 1 }, (_, id) => ({ ...row, id })),
  ])
    assert.throws(() => plan(rows, 'wallet'))
})
test('collateral must match a different active borrowing and fit the claim estimate', () => {
  const { calls } = plan([row], { loan, amount: 8n })
  assert.deepEqual(decodeFunctionData({ abi: batchAbi, data: calls[1].callData }), {
    functionName: 'addCollateralFromVault',
    args: [19n, 8n],
  })
  for (const amount of [0n, 10n]) assert.throws(() => plan([row], { loan, amount }))
  for (const other of [
    { ...loan, id: 18 },
    { ...loan, borrower: false },
    { ...loan, status: 1 },
    { ...loan, pair: pairs.find((p) => p.pledge !== 'mWETH')! },
  ])
    assert.throws(() => plan([row], { loan: other, amount: 1n }))
})
test('separate surplus, claimed and held amounts', () => {
  const payload: Parameters<typeof creditsFor>[0] = [assets.mWETH, 9n, false, 0, 0n, 0n, 0n, false]
  assert.deepEqual(creditsFor(payload, [assets.mUSDC, 1n, false]), [...row.credits!, { coin: 'mUSDC', amount: 1n }])
  payload[2] = true
  assert.deepEqual(creditsFor(payload, [assets.mUSDC, 1n, true]), [])
  payload[6] = 1n
  assert.equal(creditsFor(payload), undefined)
})

import { payoutSummary, preference } from '../src/claimPlan.ts'
test('payout summaries separate tokens and exclude unverifiable and collected positions', () => {
  assert.deepEqual(
    payoutSummary([
      row,
      { ...row, credits: [{ coin: 'mUSDC', amount: 2n }] },
      { ...row, credits: undefined },
      { ...row, pending: false },
    ]),
    { count: 2, amounts: [...row.credits!, { coin: 'mUSDC', amount: 2n }], missing: 1 },
  )
})
test('destination preference is optional and account scoped', () => {
  const map = new Map()
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: map.get.bind(map), setItem: map.set.bind(map), removeItem: map.delete.bind(map) },
    })
    preference('A', 'vault', 'wallet')
    assert.equal(preference('a', 'vault').mode, 'wallet')
    assert.deepEqual(preference('A', 'vault'), { mode: 'wallet', remember: true })
    preference('A', 'vault', 'vault')
    assert.deepEqual(preference('A', 'vault'), { mode: 'vault', remember: true })
    assert.equal(preference('B', 'vault').remember, false)
    assert.equal(preference('A', 'vault', 'forget').mode, 'vault')
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

test('closing payment plus held principal are counted once only for the matching lender token', () => {
  const data: Parameters<typeof creditsFor>[0] = [assets.mUSDC, 10n, false, 0, 0n, 0n, 1n, false]
  assert.deepEqual(creditsFor(data, undefined, 'mUSDC'), [{ coin: 'mUSDC', amount: 11n }])
  assert.equal(creditsFor(data, undefined, 'mWETH'), undefined)
  assert.equal(creditsFor(data), undefined)
  data[2] = true
  assert.equal(creditsFor(data, undefined, 'mUSDC'), undefined)
})

import { claimReason } from '../src/claimStatus.ts'
test('automatic claims distinguish missing code, off, absent consent and unknown reads', () => {
  assert.match(claimReason(false), /unavailable/)
  assert.match(claimReason(true,false), /switched off/)
  assert.match(claimReason(true,true,false), /No active/)
  assert.match(claimReason(), /could not be verified/)
})

test('refused and zero optional withdrawals never drop the claims or another eligible withdrawal',()=>{
 const second:ClaimRow={...row,id:20,credits:[{coin:'mUSDC',amount:8n}]}
 const {calls}=plan([row,second],'wallet')
 const ok={success:true},no={success:false}
 assert.deepEqual(reviewedCalls(calls,[ok,ok,no,ok],[0n,8n]),[calls[0],calls[1],calls[3]])
 assert.deepEqual(reviewedCalls(calls,[ok,ok,ok,no],[0n,0n]),calls.slice(0,2))
 assert.throws(()=>reviewedCalls(calls,[no,ok,ok,ok],[9n,8n]))
 assert.throws(()=>reviewedCalls(calls,[ok,ok],[9n,8n]))
 const add=plan([row],{loan,amount:5n})
 assert.throws(()=>reviewedCalls(add.calls,[ok,no],[]))
})
