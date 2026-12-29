import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile, stat, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { fingerprint, snapshots, modes, compact } from '../scripts/local/cache.mjs'

test('fresh and resume cannot be combined or silently accept other options', () => {
  assert.deepEqual(modes([]), { fresh: false, resume: false, check: false })
  assert.deepEqual(modes(['--resume', '--check']), { fresh: false, resume: true, check: true })
  assert.throws(() => modes(['--fresh', '--resume']))
  assert.throws(() => modes(['--url']))
})
const artifact = { diamond: '0xAbC' }
function dump(amount: number) {
  const state = {
    block: { timestamp: '0x5678' },
    accounts: { '0xabc': { code: '0x12', balance: amount } },
    best_block_number: 12,
    blocks: [{ history: 'discard' }],
    transactions: ['discard'],
    historical_states: null,
  }
  return async () => '0x' + gzipSync(JSON.stringify(state)).toString('hex')
}
test('baseline and session retain balances and timestamp independently without receipts', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'preview-test-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const cache = snapshots('original', base)
  await cache.save('baseline', artifact, 'one', dump(100))
  await cache.save('session', artifact, 'one', dump(0))
  const clean = await cache.load('baseline')
  const session = await cache.load('session')
  assert.equal(clean.timestamp, 0x5678n)
  assert.equal(JSON.parse(clean.raw).accounts['0xabc'].balance, 100)
  assert.equal(JSON.parse(session.raw).accounts['0xabc'].balance, 0)
  assert.deepEqual(JSON.parse(session.raw).blocks, [])
  assert.deepEqual(JSON.parse(session.raw).transactions, [])
  assert.equal((await stat(join(base, 'baseline.snapshot'))).mode & 0o077, 0)
  await assert.rejects(snapshots('changed', base).load('baseline'), /inputs changed/)
  await assert.rejects(cache.save('baseline', { diamond: '0xdef' }, 'two', dump(1)), /invalid snapshot/)
  assert.equal((await cache.load('baseline')).generation, 'one')
  const path = join(base, 'session.snapshot')
  const bytes = await readFile(path)
  bytes[bytes.length - 1] ^= 1
  await writeFile(path, bytes)
  await assert.rejects(cache.load('session'), /checksum/)
  assert.equal((await cache.load('baseline')).generation, 'one')
})
test('incomplete dumps are rejected', async () => {
  await assert.rejects(compact(gzipSync('{"accounts":{}}')), /Unsupported/)
})

test('fixture inputs invalidate the cache while layout changes reuse it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'preview-inputs-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const path of [
    'apps/alpha06/src',
    'apps/alpha06/scripts',
    'contracts/src',
    'contracts/script',
    'contracts/lib',
    'contracts/test/mocks',
    'contracts/storage-layout',
    'packages/anvil-harness/src',
    'packages/contracts/src/abis',
  ])
    await mkdir(join(root, path), { recursive: true })
  const app = join(root, 'apps/alpha06')
  for (const path of [
    'contracts/foundry.toml',
    'contracts/remappings.txt',
    'contracts/foundry.lock',
    'pnpm-lock.yaml',
    'apps/alpha06/scripts/seedLocal.ts',
    'apps/alpha06/src/terms.ts',
  ])
    await writeFile(join(root, path), 'initial')
  const key = () => fingerprint(['1.10.1'], app)
  const initial = key()
  await writeFile(join(app, 'src/Home.tsx'), 'layout')
  assert.equal(key(), initial)
  assert.notEqual(fingerprint(['new-build'], app), initial)
  await writeFile(join(root, 'contracts/src/Market.sol'), 'contract')
  const contract = key()
  assert.notEqual(contract, initial)
  await writeFile(join(app, 'scripts/seedLocal.ts'), 'changed')
  assert.notEqual(key(), contract)
})
