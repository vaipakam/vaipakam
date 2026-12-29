import test from 'node:test'
import assert from 'node:assert/strict'
import { toFunctionSelector, zeroAddress } from 'viem'
import { actions, diamondAbi, registeredActions, registrationReport } from '../scripts/deploymentActions.mjs'
import { dashboard } from '../scripts/readinessView.mjs'
import { observation } from '../src/keeperScans.ts'
test('deployment view distinguishes a missing read from a disabled switch',()=>{
 const html=dashboard([{name:'<test>',paused:false,selectors:{},hours:{},scans:{}}])
 assert.match(html,/Paused<\/dt><dd>No/)
 assert.match(html,/Auto-lend<\/dt><dd>Unknown/)
 assert.ok(!html.includes('<test>'))
 const row={chainId:97,steps:[{step:'roll',pass:'matcher',observedAt:100,diamond:'test',armed:true,running:true}]}
 assert.ok(observation(row,'test','roll',110,97)?.scanned)
 assert.equal(observation(row,'test','roll',110,84532),undefined)
})

const address = '0x1111111111111111111111111111111111111111'
const facet = '0x2222222222222222222222222222222222222222'
const signature = (name: string) => toFunctionSelector(diamondAbi.find((item: any) => item.type === 'function' && item.name === name))

test('all fifteen selectors are read from the same deployment and block', async () => {
  const calls: any[] = []
  const selectors = await registeredActions({
    readContract(call: any) { calls.push(call); return facet },
  }, address, 55n)
  assert.equal(calls.length, 15)
  assert.equal(new Set(calls.map(call => call.args[0])).size, 15)
  assert.deepEqual(new Set(calls.map(call => call.args[0])), new Set(actions.map(signature)))
  assert.ok(calls.every(call => call.address === address && call.blockNumber === 55n && call.functionName === 'facetAddress'))
  assert.deepEqual(registrationReport(selectors), { complete: true, summary: 'Wave 10 selectors registered 15/15' })
  await assert.rejects(registeredActions({}, address, undefined), /pinned block/)
})

test('a missing selector differs from a failed read, an invalid response or an incomplete ABI', async () => {
  const abi = diamondAbi.filter((item: any) => item.name !== 'cancelSignedOffer')
  abi.push(abi.find((item: any) => item.name === 'acceptSignedOffer'))
  const selectors = await registeredActions({
    readContract({args}: any) {
      if (args[0] === signature('createOffer')) return zeroAddress
      if (args[0] === signature('borrowInstant')) throw Error('private RPC detail')
      if (args[0] === signature('addLendingBalance')) return 'invalid'
      return facet
    },
  }, address, 0n, abi)
  assert.equal(selectors.createOffer, false)
  assert.equal(selectors.fundBorrowingReserve, true)
  const report = registrationReport(selectors)
  assert.equal(report.complete, false)
  assert.match(report.summary, /10\/15 · Missing — createOffer · Unknown — acceptSignedOffer, cancelSignedOffer, borrowInstant, addLendingBalance/)
  assert.equal(registrationReport({}).complete, false)
  const html = dashboard([{selectors, hours:{}, scans:{}}])
  assert.match(html, /createOffer<\/dt><dd>No/)
  assert.match(html, /borrowInstant<\/dt><dd>Unknown/)
  assert.doesNotMatch(html, /private RPC detail/)
})

test('no single missing or unreadable action can pass the release check', () => {
  const all = Object.fromEntries(actions.map(name => [name, true]))
  for (const action of actions) for (const value of [false, undefined]) {
    const report = registrationReport({ ...all, [action]: value })
    assert.equal(report.complete, false)
    assert.ok(report.summary.endsWith((value === false ? 'Missing — ' : 'Unknown — ') + action))
  }
})
