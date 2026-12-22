import { test } from 'node:test'
import assert from 'node:assert/strict'
import { delegateOf, supportedTerms, termsHash } from '../src/terms.ts'
test('only sign the published version and fingerprint together', () => {
  assert.ok(supportedTerms(1, termsHash))
  assert.ok(!supportedTerms(2, termsHash))
  assert.ok(!supportedTerms(1, '0x' + '0'.repeat(64)))
})
test('distinguish delegated accounts from ordinary and contract wallets', () => {
  const address = 'ab'.repeat(20)
  assert.equal(delegateOf('0xef0100' + address), '0x' + address)
  for (const code of ['0x', '0xef0100', '0xef0100' + address + '00', '0x600000' + address])
    assert.equal(delegateOf(code), undefined)
})
