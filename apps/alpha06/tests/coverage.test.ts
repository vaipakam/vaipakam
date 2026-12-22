import test from 'node:test'
import assert from 'node:assert/strict'
import { missing } from '../scripts/coverage.mjs'

test('require both regression changes and the journey guide for Alpha06 behaviour', () => {
  assert.deepEqual(missing(['README.md']), [])
  for (const path of ['src/Trade.tsx', 'worker.mjs', 'src/activity.ts']) {
    assert.equal(missing([path]).length, 2)
    assert.equal(missing([path, 'TESTING.md', 'tests/note.md']).length, 1)
    assert.deepEqual(missing([path, 'TESTING.md', 'tests/actions.test.ts']), [])
    assert.deepEqual(missing([path, 'TESTING.md', 'scripts/browser.mjs']), [])
  }
})
