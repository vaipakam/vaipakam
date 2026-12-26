import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buyer,
  installment,
  releaseBalance,
  releaseHealth,
  orderedSources,
  instructionTimes,
  phase,
  settlementAmount,
  listingWindow,
} from '../src/positionRules.ts'
import { zeroAddress } from 'viem'
test('effective deadlines distinguish maturity, final grace second and uncompleted settlement', () => {
  assert.equal(phase(2n, 10n, 13n, 3n), 'In term')
  assert.equal(phase(3n, 10n, 13n, 3n), 'Near maturity')
  assert.equal(phase(10n, 10n, 13n), 'Due now')
  assert.equal(phase(11n, 10n, 13n), 'In grace')
  assert.equal(phase(13n, 10n, 13n), 'In grace')
  assert.equal(phase(14n, 10n, 13n), 'Grace ended')
  assert.throws(() => phase(1n, 3n, 2n))
})
test('sale listings clamp to maturity and refuse impossible windows', () => {
  assert.deepEqual(listingWindow('1', 1n, 3601n), { seconds: 3600n, expiry: 3601n })
  assert.equal(listingWindow('720', 1n, 4000n).expiry, 4000n)
  for (const v of ['0', '721', '1e1', '-1', '3.5']) assert.throws(() => listingWindow(v, 0n, 4000n))
  assert.throws(() => listingWindow('2', 1n, 3600n))
})
test('whole-position buyer input cannot cross source types', () => {
  const address = '0x2222222222222222222222222222222222222222'
  assert.deepEqual(buyer(1, '23', '5'), { kind: 1, offerId: 23n, slotOwner: zeroAddress, slot: 0 })
  for (const kind of [0, 2]) {
    assert.equal(buyer(kind, address, '0').slotOwner, address)
    for (const slot of ['', '256', '0.5', '-1']) assert.throws(() => buyer(kind, address, slot))
    assert.throws(() => buyer(kind, zeroAddress, '1'))
  }
  assert.throws(() => buyer(1, address, '1'))
  assert.throws(() => buyer(1, '0', '1'))
})
test('settlement holds the reviewed amount through interest drift and refuses a changed route', () => {
  assert.equal(settlementAmount(0n, 0n), 0n)
  assert.equal(settlementAmount(20000n, 20200n), 20002n)
  assert.equal(settlementAmount(20000n, 20001n), 20001n)
  assert.equal(settlementAmount(20001n, 20100n, 20002n), 20002n)
  assert.throws(() => settlementAmount(20003n, 20100n, 20002n))
  assert.throws(() => settlementAmount(0n, 0n, 20002n))
  assert.throws(() => settlementAmount(20000n, 20100n, 0n))
})

test('sale alternatives preserve order, exclude duplicates and stop at eight', () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ kind: 1, ref: String(i + 1), slot: '' }))
  assert.throws(() => orderedSources([]))
  assert.throws(() => orderedSources(rows))
  assert.throws(() => orderedSources([rows[0], rows[0]]))
  assert.deepEqual(
    orderedSources(rows.slice(0, 8)).map((s) => s.offerId),
    [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n],
  )
})
test('sale permission uses whole hours within maturity and 90 days', () => {
  assert.deepEqual(instructionTimes('0', '1', 10n, 3610n), { earliest: 0n, end: 3610n })
  assert.deepEqual(instructionTimes('1', '1', 10n, 7210n), { earliest: 3610n, end: 7210n })
  for (const [delay, hours] of [
    ['1', '2160'],
    ['0', '0'],
    ['', '1'],
    ['1', '1.5'],
  ])
    assert.throws(() => instructionTimes(delay, hours, 1n, 10000000n))
  assert.throws(() => instructionTimes('0', '1', 10n, 3609n))
})

test('partial quote counts the late fee once and refuses inconsistent or refused quotes', () => {
  const q = { interestCharged: 7n, lateFee: 2n, remainingAfter: 60n, payerTotal: 47n, refusal: '0x' }
  assert.equal(installment(100n, 40n, q), q)
  for (const changed of [{ interestCharged: 1n }, { payerTotal: 49n }, { remainingAfter: 59n }, { refusal: '0x1234' }])
    assert.equal(installment(100n, 40n, { ...q, ...changed }), undefined)
  assert.equal(installment(100n, 100n, { ...q, remainingAfter: 0n, payerTotal: 107n }), undefined)
})
test('collateral release needs a positive verified limit and collateral left on the loan', () => {
  assert.equal(releaseBalance(100n, 25n, 25n), 75n)
  for (const n of [0n, -1n, 26n, 100n]) assert.equal(releaseBalance(100n, 25n, n), undefined)
  assert.equal(releaseBalance(100n, undefined, 1n), undefined)
  assert.equal(releaseBalance(100n, 100n, 100n), undefined)
})

import { payoffParts } from '../src/positionRules.ts'
import { extensionChecks, extensionReason } from '../src/extensionChecks.ts'
import { toFunctionSelector } from 'viem'

test('full repayment groups late charges only after the due second and never guesses a missing quote', () => {
  assert.deepEqual(payoffParts(100n, 110n, 10n, 10n), { label: 'Interest due', amount: 10n })
  assert.deepEqual(payoffParts(100n, 112n, 11n, 10n), { label: 'Interest and late charges', amount: 12n })
  assert.equal(payoffParts(100n, 99n, 10n, 10n), undefined)
  assert.equal(payoffParts(100n, undefined, 10n, 10n), undefined)
})

test('renewal separates the first refusal from permissions, missing funding and fee cap', async () => {
  const cap = { enabled: true, maxExtensionFee: 3n }
  const values: Record<string, unknown> = {
    getAutoExtendBorrowerCaps: cap,
    getAutoExtendLenderCaps: cap,
    getAutoExtendLendUntil: 0n,
    previewExtension: [500, 2n, '0x'],
    quoteExtensionFee: [4n, 3n, 0n, 0n],
    getExtendFunding: [zeroAddress, 1n, 2n, 3n, 5n],
  }
  const run = () =>
    extensionChecks(
      async <T>(name: string) => values[name] as T,
      1n,
      zeroAddress,
      100n,
      zeroAddress,
      async () => zeroAddress,
    )
  assert.equal((await run()).plan?.newEnd, 172900n)
  values.quoteExtensionFee = [4n, 4n, 0n, 0n]
  assert.equal((await run()).aboveLimit, true)
  assert.equal((await run()).plan, undefined)
  values.quoteExtensionFee = [4n, 2n, 0n, 0n]
  values.getAutoExtendLenderCaps = { ...cap, enabled: false }
  assert.equal((await run()).plan, undefined)
  values.getAutoExtendLenderCaps = cap
  delete values.getExtendFunding
  assert.equal((await run()).plan, undefined)
  values.previewExtension = [0, 0n, toFunctionSelector('BothSideAutoExtendRequired()')]
  assert.match((await run()).reason!, /Both current permissions/)
  assert.match(extensionReason('0x00000000')!, /unavailable/)
})

import { readFileSync } from 'node:fs'
import { renewalMessages } from '../src/extensionChecks.ts'
import { recordedClaim } from '../src/positionRules.ts'

test('renewal labels match the exported catalogue and keep unknown revert data private', () => {
  const path = new URL('./errorCatalogue.json', import.meta.resolve('@vaipakam/contracts/error-catalogue'))
  const catalogue = JSON.parse(readFileSync(path, 'utf8')).errors
  for (const [signature, message] of renewalMessages) {
    const selector = toFunctionSelector(signature)
    assert.equal(catalogue[selector]?.signature, signature)
    assert.equal(extensionReason(selector + '00'.repeat(64)), message)
  }
  assert.equal(
    extensionReason(toFunctionSelector('PeriodicCadenceMustSettleFirst()')),
    "Loans with scheduled interest payments can't be extended.",
  )
  assert.match(extensionReason('0xdeadbeef')!, /unavailable/)
})

test('claim follows the recorded asset and never assumes unknown amounts are zero', () => {
  const loan = { principalAsset: '0xAa', collateralAsset: '0xBb' }
  const pair = { coin: 'mUSDC', pledge: 'mWETH' }
  const show = (asset: string, amount = 2n, claimKnown = true) =>
    recordedClaim({ claimKnown, claimableNow: { asset, amount } }, loan, pair)
  assert.deepEqual(show('0xbb'), { amount: 2n, symbol: 'mWETH' })
  assert.deepEqual(show('0xaa'), { amount: 2n, symbol: 'mUSDC' })
  assert.equal(show('0xcc'), undefined)
  assert.equal(show('0xbb', 0n, false), undefined)
  assert.equal(show(zeroAddress), undefined)
  assert.deepEqual(show(zeroAddress, 0n), { amount: 0n, symbol: '' })
})

test('collateral release compares health at the same prices and leaves unknowns unquoted', () => {
  assert.deepEqual(releaseHealth(2n * 10n ** 18n, 100n, 75n), { before: 2n * 10n ** 18n, after: 15n * 10n ** 17n })
  for (const hf of [undefined, 0n, (1n << 256n) - 1n]) assert.equal(releaseHealth(hf, 100n, 75n), undefined)
  assert.equal(releaseHealth(1n, 0n, 0n), undefined)
})
