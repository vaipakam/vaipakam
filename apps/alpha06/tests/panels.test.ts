import {test} from 'node:test'
import assert from 'node:assert/strict'
import {panelChunks} from '../scripts/panelBudget.mjs'
test('each deferred panel needs its own JavaScript chunk',()=>{
 const files=['Markets-a.js','CreateOrder-b.js','Channels-c.js']
 assert.deepEqual(panelChunks([...files].reverse()),files)
 for(const missing of files){
   assert.throws(()=>panelChunks([...files.filter(f=>f!==missing),missing+'.map',missing+'.css']),/load on demand/)
 }
})
