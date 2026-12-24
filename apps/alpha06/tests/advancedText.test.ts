import { repaymentWindow } from '../src/loanTools.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { advanced, advancedText, windowLabels, repaymentLabels } from '../src/advancedText.ts'
import { languages } from '../src/language.ts'

test('every language keeps the exact named fields and every numeric limit in conditional copy', () => {
  const slots = (s:string) => s.match(/\{\w+\}/g)?.sort() ?? []
  for (const [key, row] of Object.entries(advanced)) {
    assert.deepEqual(Object.keys(row).sort(), [...languages].sort(), key)
    for (const lang of languages) {
      assert.ok(row[lang].trim(),key+' '+lang)
      assert.deepEqual(slots(row[lang]), slots(row.en),key+' '+lang)
      if (key === 'search') for (const n of ['256','48','16']) assert.ok(row[lang].includes(n))
    }
  }
})

test('transaction fields stay intact even when languages reorder amounts or use RTL', () => {
  for (const lang of languages) {
    const a=advancedText(lang)
    const amount='0.006500000000000012 mWETH', net='10.000005 mUSDC'
    const sale=a('sale',{amount,net})
    assert.ok(sale.includes(amount) && sale.includes(net))
    assert.equal(sale.includes('\u2066'+amount+'\u2069'),lang==='ar')
    assert.match(a('scheduled',{cutoff:'2026-12-31 23:00 UTC',due:'2027-01-31'}),/2027-01-31/)
    assert.notEqual(a('above'),a('below'))
    assert.notEqual(a('allNFT'),a('oneNFT'))
    assert.notEqual(a('continuous'),a('noReinvest'))
    assert.notEqual(a('reinvest'),a('manual'))
    assert.notEqual(a('payReserve'),a('collReserve'))
    assert.notEqual(a('renew'),a('disableRenew'))
    assert.ok(a('permitReset',{amount}).includes('Permit2'))
    assert.throws(()=>a('sale', {amount} as never), /Missing review value/)
  }
})

test('management actions and exceptional claim outcomes stay distinct', () => {
  for (const lang of languages) {
    const a = advancedText(lang)
    for (const kind of ['release','setRule','clearRule','list','sell','advance','repayAdvance','default','retry','cancel','extend','claim','finish'] as const) {
      assert.ok(a(kind) && a(`${kind}Note` as const))
    }
    assert.ok(a('releaseReserve',{amount:'42 mUSDC'}).includes('42 mUSDC'))
    assert.notEqual(a('separateWithdrawal'),a('claimLock'))
    assert.notEqual(a('claimFallback'), a('claimNote'))
    assert.notEqual(a('cancelPrivate'), a('cancel'))
    assert.notEqual(a('unknownRenewal'), a('off'))
  }
})

test('repayment reviews keep the exact maturity and grace boundaries in every language', () => {
  for (const lang of languages) {
    const a = advancedText(lang)
    const at = (now: bigint) => a(windowLabels[repaymentWindow(now,10n,20n)])
    assert.equal(at(10n),a('inTerm'))
    assert.equal(at(11n),a('inGrace'))
    assert.equal(at(20n),a('inGrace'))
    assert.equal(at(21n),a('pastGrace'))
    assert.equal(a(windowLabels[repaymentWindow(11n,0n,0n)]),a('noDeadline'))
    assert.equal(new Set(Object.values(repaymentLabels).map(k=>a(k))).size,4)
  }
})
