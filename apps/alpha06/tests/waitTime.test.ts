import test from 'node:test'
import assert from 'node:assert/strict'
import { localTime, remaining } from '../src/waitTime.ts'
test('cooldowns include an exact local timestamp and require a chain recheck at zero', () => {
  assert.match(localTime(1797613260n), /2026/)
  assert.match(remaining(601n, 1000), /10 min/)
  assert.match(remaining(86400n, 0), /24 hr/)
  assert.match(remaining(601n, 600100), /Less than/)
  assert.match(remaining(601n, 601000), /Recheck/)
})
