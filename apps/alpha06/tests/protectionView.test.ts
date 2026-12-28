import test from 'node:test'
import assert from 'node:assert/strict'
import { zeroAddress } from 'viem'
import { protectionView, delaySeconds } from '../src/protectionView.ts'

const owner = '0x1111111111111111111111111111111111111111'
const backup = '0x2222222222222222222222222222222222222222'
const other = '0x3333333333333333333333333333333333333333'
const snapshot = (): Parameters<typeof protectionView>[0] => ({
  owner,
  account: owner,
  now: 100n,
  core: [true, false, 172800, owner, false],
  backup: [backup, zeroAddress, 0n, false, 0n],
  pending: [0, 0n, 0n, 0n, 0n],
  claim: [false, 0, 0, 0n, zeroAddress, 0n, 0n, 0n, 0n],
  movable: undefined,
})
test('whole days inside the read bounds, including non-day network boundaries', () => {
  for (const bad of ['', '0', '02', '1.9', '-2', '6', '1e2', '123456'])
    assert.equal(delaySeconds(bad, [172800n, 432000n]), undefined)
  assert.equal(delaySeconds('2', [172800n, 432000n]), 172800)
  assert.equal(delaySeconds('5', [172801n, 432000n]), 432000)
  assert.equal(delaySeconds('2', [172801n, 432000n]), undefined)
})
test('a pending destination cannot recover or start a claim', () => {
  const s = snapshot()
  s.account = backup
  s.backup = [zeroAddress, backup, 200n, false, 0n]
  assert.equal(protectionView(s).pendingBackup, true)
  assert.equal(protectionView(s).canRecover, false)
  assert.equal(protectionView(s).canStart, false)
  assert.equal(protectionView(s).canProve, false)
  s.account = owner
  assert.equal(protectionView(s).canRecover, false)
})
test('active backup needs separate consent and waits for the pause and execution window', () => {
  const s = snapshot()
  s.account = backup
  assert.equal(protectionView(s).canStart, false)
  s.claim = [true, 2592000, 0, 0n, zeroAddress, 0n, 0n, 0n, 101n]
  assert.equal(protectionView(s).canStart, false)
  s.now = 101n
  assert.equal(protectionView(s).canStart, true)
  s.claim = [true, 2592000, 0, 0n, backup, 101n, 202n, 303n, 0n]
  assert.equal(protectionView(s).canRecover, false)
  s.now = 202n
  assert.equal(protectionView(s).canRecover, true)
  s.account = other
  assert.equal(protectionView(s).canRecover, false)
  s.account = backup
  s.now = 303n
  assert.equal(protectionView(s).canRecover, true)
  s.now = 304n
  assert.equal(protectionView(s).canRecover, false)
})
test('lock, recovery and application are distinct from scheduled changes', () => {
  const s = snapshot()
  s.pending = [172800, 101n, 0n, 102n, 0n]
  assert.equal(protectionView(s).canApply, false)
  s.now = 101n
  assert.deepEqual(
    protectionView(s).changes.map((c) => [c.id, c.due]),
    [
      [2, true],
      [3, false],
    ],
  )
  s.core[1] = true
  s.pending = [0, 0n, 101n, 0n, 99n]
  assert.equal(protectionView(s).canEnableClaims, false)
  assert.equal(protectionView(s).state, 'Locked')
  assert.equal(protectionView(s).canApply, true)
  s.backup[3] = true
  assert.equal(protectionView(s).state, 'Recovered')
  s.account = backup
  assert.equal(protectionView(s).canRecover, true)
  assert.equal(protectionView(s).canStart, false)
})

test('localized recovery keeps the literal confirmation and distinguishes later transfers', async () => {
  const { vaultFact } = await import('../src/vaultFacts.ts')
  for (const lang of ['en', 'es', 'fr', 'de', 'ta', 'hi', 'zh', 'ja', 'ko', 'ar'] as const) {
    assert.equal(vaultFact(lang, 'Type RECOVER to continue').match(/RECOVER/g)?.length, 1)
    assert.notEqual(vaultFact(lang, 'Move remaining funds'), vaultFact(lang, 'Permanent recovery'))
    assert.notEqual(vaultFact(lang, 'Zero or unreadable'), '0')
  }
})
