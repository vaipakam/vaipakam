import assert from 'node:assert/strict'
import test from 'node:test'
import {requiredCases, verifyCases} from '../scripts/rehearsalMatrix.mjs'
test('both participants must complete grace and post-grace in each viewport and theme', () => {
  assert.equal(verifyCases(requiredCases),48)
  assert.throws(()=>verifyCases(requiredCases.map((key:string)=>key.replace('freshAfterGrace-lender','freshAfterGrace-borrower'))))
  assert.throws(()=>verifyCases(requiredCases.filter((key:string)=>!key.startsWith('freshClaim-lender-'))))
  assert.throws(()=>verifyCases(requiredCases.slice(1)))
})

import {evidence} from '../scripts/releaseReport.mjs'
test('a completed browser matrix cannot stand in for transaction evidence',()=>{
 const log=requiredCases.map((key:string)=>'Rehearsal passed '+key).join('\n')
 assert.throws(()=>evidence(log),/Missing evidence/)
 const partial = log + '\nPost, accept and both positions verified\nVerified collateral release to borrower vault'
 assert.throws(()=>evidence(partial),/claim retained after refused withdrawal/)
 assert.throws(()=>evidence(partial+'\nVerified claim retained after refused withdrawal'),/separate claim and withdrawal receipts/)
 assert.throws(()=>evidence('Instant borrowing confirmed'),/Incomplete rehearsal/)
})
