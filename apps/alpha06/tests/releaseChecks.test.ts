import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fixture } from '../scripts/forkCache.mjs'
import { runRelease } from '../scripts/releaseChecks.mjs'

const args = ['--browser']
function target(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'alpha06-release-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, path: join(dir, 'verified') }
}

test('release evidence appears once, only after all checks', async t => {
  const {dir, path} = target(t)
  const steps: string[] = []
  function check(name: string) {
    assert.equal(existsSync(path), false)
    steps.push(name)
  }
  await runRelease(args, path, check, () => { check('fork'); return fixture })
  assert.deepEqual(steps, ['test', 'test:browser-prep', 'fork', 'test:layout', 'test:wallet-modes'])
  const expected = 'fork=' + Number(fixture.number) + '\nhash=' + fixture.hash + '\n'
  assert.equal(readFileSync(path, 'utf8'), expected)
  await assert.rejects(runRelease(args, path, () => {}, () => fixture), {code:'EEXIST'})
  assert.deepEqual(readdirSync(dir), ['verified'])
  assert.equal(readFileSync(path, 'utf8'), expected)
})

test('incomplete, candidate and mismatched runs cannot issue evidence', async t => {
  const {dir, path} = target(t)
  const ok = () => {}
  for (const flags of [[], [...args, '--candidate'], [...args, '--recent']])
    await assert.rejects(runRelease(flags, path, ok, () => fixture), /pinned browser/)
  const candidate = { number: "0x1234", hash: "0x" + "aa".repeat(32) }
  for (const block of [undefined, candidate, {...fixture, hash:candidate.hash}, {...fixture, number:candidate.number}])
    await assert.rejects(runRelease(args, path, ok, () => block), /release fork/)
  for (const failed of ['test', 'test:browser-prep', 'fork', 'test:layout', 'test:wallet-modes']) {
    function check(name: string) { if (name === failed) throw Error('failed check') }
    await assert.rejects(runRelease(args, path, check, () => { check('fork'); return fixture }), /failed check/)
  }
  await runRelease(args, undefined, ok, () => fixture)
  assert.deepEqual(readdirSync(dir), [])
})
