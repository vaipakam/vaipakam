import assert from 'node:assert/strict'
import test from 'node:test'
import {requiredCases, verifyCases} from '../scripts/rehearsalMatrix.mjs'
test('both participants must complete grace and post-grace in each viewport and theme', () => {
  assert.equal(verifyCases(requiredCases),44)
  assert.throws(()=>verifyCases(requiredCases.map((key:string)=>key.replace('freshAfterGrace-lender','freshAfterGrace-borrower'))))
  assert.throws(()=>verifyCases(requiredCases.slice(1)))
})
