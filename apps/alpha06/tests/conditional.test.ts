import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {messages,conditional} from '../src/conditional.ts'
import {renewalMessages} from '../src/extensionChecks.ts'
import {languages} from '../src/language.ts'

test('all Wave 9 and renewal refusals have explicit translations and external text stays intact',()=>{
 const vault=[...readFileSync('src/waveRefusal.ts','utf8').matchAll(/return '([^']+)'/g)].map(m=>m[1])
 assert.equal(vault.length,10)
 const expected=[...vault,...renewalMessages.map(r=>r[1])]
 for(const lang of languages){
   for(const text of expected){
     assert.ok(Object.hasOwn(messages,text))
     const value=conditional(lang,text)
     assert.ok(value.trim())
     assert.equal(value===text,lang==='en')
   }
   for(const value of ['constructor','External text · 0.005 mWETH','__proto__'])assert.equal(conditional(lang,value),value)
 }
})
