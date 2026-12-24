import test from 'node:test'
import assert from 'node:assert/strict'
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
