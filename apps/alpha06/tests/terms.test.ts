import { readFileSync } from "node:fs"
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { delegateOf, supportedTerms, termsHash, termsProblem } from '../src/terms.ts'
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

test('explain failed terms steps without disclosing wallet errors', () => {
  assert.match(termsProblem({ cause: { code: 4001 } }, 'wallet'), /declined/)
  assert.match(termsProblem({ code: -32002 }, 'wallet'), /pending request/)
  assert.match(
    termsProblem(Error('Wait for pending wallet transactions before changing access.'), 'check'),
    /pending wallet/,
  )
  assert.match(termsProblem(Error('Wallet or terms changed.'), 'check'), /Review again/)
  assert.match(termsProblem({ name: 'InsufficientFundsError' }, 'wallet'), /gas tokens/)
  assert.match(termsProblem(Error('private'), 'check'), /simulate/)
  assert.match(termsProblem({ code: 4001 }, 'receipt'), /receipt/)
  assert.doesNotMatch(termsProblem(Error('private'), 'wallet'), /private/)
})

import { termsLabels } from '../src/termsLabels.ts'
test('wallet risk and retry labels cover nine locales with the gas details intact', () => {
  for (const [english, row] of Object.entries(termsLabels)) {
    assert.equal(row.length, 9)
    for (const text of row) {
      assert.ok(text.trim())
      assert.deepEqual(text.match(/{\w+}/g)?.sort(), english.match(/{\w+}/g)?.sort())
    }
  }
})

import { knownDelegate, metaMaskDelegate } from '../src/terms.ts'
test('a delegate label requires the exact testnet, address and runtime fingerprint', () => {
  const hash = '0x83805f9ac7395294043b10c3b7c1839b7e4582a3e693028c36df84978b09d4e2'
  assert.ok(knownDelegate(84532, metaMaskDelegate, hash))
  assert.ok(!knownDelegate(84532, metaMaskDelegate))
  assert.ok(!knownDelegate(84532, metaMaskDelegate, '0x'))
  assert.ok(!knownDelegate(84532, '0x'+'0'.repeat(40), hash))
  assert.ok(!knownDelegate(1, metaMaskDelegate, hash))
})

test('a verified delegation name has its own line before the risk explanation', () => {
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8')
  const label = css.match(/\.welcome \.risk > small\s*\{([^}]*)\}/)?.[1] ?? ''
  assert.match(label, /display:\s*block/)
  assert.match(label, /margin-block-end:\s*\.?[1-9]/)
  assert.match(label, /overflow-wrap:\s*anywhere/)
})

import { queueState } from '../src/termsQueue.ts'

test('only one extra wallet entry with matching network confirmation can offer wallet numbering', () => {
  assert.equal(queueState([2,3],[2,2]), 'walletOnly')
  assert.equal(queueState([2,3],[2,3]), 'pending')
  assert.equal(queueState([2,3]), 'unknown')
  for (const counts of [[2,2],[2,1],[2,4],[1,2],[3,4]] as const)
    assert.equal(queueState(counts,[2,2]), 'disagree')
  for (const counts of [[2,1],[3,3],[1,1],[1,2]] as const)
    assert.equal(queueState([2,3], counts), 'disagree')
  for (const value of [-1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 1.5])
    assert.equal(queueState([value, value+1], [value,value]), 'unknown')
})

test('a wallet ID must stay readable on mobile and distinct from confirmed acceptance in every locale', () => {
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8')
  const id = css.match(/\.termsSubmitted > bdi\s*\{([^}]*)\}/)?.[1] ?? ''
  assert.match(id, /overflow-wrap:\s*anywhere/)
  const waiting = termsLabels['Your wallet returned an ID. It may not appear in the explorer until the network receives it.']
  const help = termsLabels['Check your wallet’s Activity on this network. An earlier pending request can hold up the queue. Do not sign again while either request is pending.']
  const accepted = termsLabels['Terms accepted for']
  assert.equal(waiting.length, 9)
  for (let i = 0; i < waiting.length; i++) {
    assert.equal(new Set([waiting[i], help[i], accepted[i], termsLabels['Waiting for confirmation…'][i]]).size, 4)
  }
})
