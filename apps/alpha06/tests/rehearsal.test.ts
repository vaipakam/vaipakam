import assert from 'node:assert/strict'
import test from 'node:test'
import {requiredCases, verifyCases} from '../scripts/rehearsalMatrix.mjs'
test('both participants must complete grace and post-grace in each viewport and theme', () => {
  assert.equal(verifyCases(requiredCases),128)
  assert.throws(()=>verifyCases(requiredCases.filter((key:string)=>!key.startsWith('freshCompare-'))))
  assert.throws(()=>verifyCases(requiredCases.filter((key:string)=>!key.startsWith('freshBudget-'))))
  assert.throws(()=>verifyCases(requiredCases.filter((key:string)=>!key.startsWith('freshCombination-'))))
  assert.throws(()=>verifyCases(requiredCases.filter((key:string)=>!key.startsWith('freshVaultFunding-'))))
  assert.throws(()=>verifyCases(requiredCases.filter((key:string)=>!key.startsWith('freshHandover'))))
  assert.throws(()=>verifyCases(requiredCases.filter((key:string)=>!key.startsWith("freshHome"))))
  assert.throws(()=>verifyCases(requiredCases.filter((key:string)=>!key.startsWith("freshRuleBook-"))))
  assert.throws(()=>verifyCases(requiredCases.filter((key:string)=>!key.startsWith('freshApproval-'))))
  assert.throws(()=>verifyCases(requiredCases.filter((key:string)=>!key.startsWith('freshTerms-borrower-'))))
  assert.throws(()=>verifyCases(requiredCases.map((key:string)=>key.replace('freshAfterGrace-lender','freshAfterGrace-borrower'))))
  assert.throws(()=>verifyCases(requiredCases.filter((key:string)=>!key.startsWith('freshClaim-lender-'))))
  assert.throws(()=>verifyCases(requiredCases.filter(key => !key.startsWith('freshFunding-borrower-'))))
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

import { mineFixtureBlocks } from '../scripts/fixtureBlocks.mjs'

test('fixture warm-up advances height without adding seconds for each block', async () => {
  function fixture(seconds: number, height = 1024) {
    return { async rpc(method: string, params: unknown[]) {
      if (method === 'eth_blockNumber') return '0x20'
      if (method === 'anvil_mine') {
        assert.deepEqual(params, ['0x400', '0x0'])
        return
      }
      assert.equal(method, 'eth_getBlockByNumber')
      if (params[0] === '0x21') return {timestamp:'0x64'}
      assert.deepEqual(params, ['latest', false])
      return {number:32 + height, timestamp:100 + seconds}
    }}
  }
  await mineFixtureBlocks(fixture(0))
  await assert.rejects(mineFixtureBlocks(fixture(1023)), /advanced the clock/)
  await assert.rejects(mineFixtureBlocks(fixture(0, 1023)), /height/)
})
