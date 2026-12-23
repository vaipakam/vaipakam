import assert from 'node:assert/strict'
import test from 'node:test'
import {requiredCases, verifyCases} from '../scripts/rehearsalMatrix.mjs'
test('both participants must complete grace and post-grace in each viewport and theme', () => {
  assert.equal(verifyCases(requiredCases),44)
  assert.throws(()=>verifyCases(requiredCases.map((key:string)=>key.replace('freshAfterGrace-lender','freshAfterGrace-borrower'))))
  assert.throws(()=>verifyCases(requiredCases.slice(1)))
})

import {evidence} from '../scripts/releaseReport.mjs'
test('a completed browser matrix cannot stand in for transaction evidence',()=>{
 const log=requiredCases.map((key:string)=>'Rehearsal passed '+key).join('\n')
 assert.throws(()=>evidence(log),/Missing evidence/)
 assert.throws(()=>evidence('Instant borrowing confirmed'),/Incomplete rehearsal/)
})
