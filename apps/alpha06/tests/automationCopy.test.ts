import {test} from 'node:test'
import assert from 'node:assert/strict'
import {languages} from '../src/language.ts'
import {automationLabels,automationText} from '../src/automationCopy.ts'
import {protectionAdvice} from '../src/keeperScans.ts'
test('reserve and renewal messages preserve lead times and distinguish unknown from off',()=>{
  for(const lang of languages){
    const t=automationText(lang)
    for(const [key,row] of Object.entries(automationLabels)){
      assert.equal(row.length,languages.length-1)
      assert.ok(t(key).trim(),key)
      assert.equal(t(key)===key,lang==='en',key)
      if(key.includes('86,400'))assert.match(t(key),/86[,. ]400/)
    }
    for(const text of [protectionAdvice(undefined,0,0),protectionAdvice(undefined,1,0),protectionAdvice(undefined,1,1)])
      assert.equal(t(text)===text,lang==='en')
    assert.notEqual(t('Automated renewals are switched off by the protocol.'),t('Automated renewal status unavailable.'))
  }
})

import {stamp} from '../src/rules.ts'
test('contract deadlines use UTC and reject unrepresentable seconds',()=>{
  assert.equal(stamp(1719835200n),'2024-07-01 12:00:00 UTC')
  for(const value of [-1n,8640000000001n,(1n<<64n)-1n])assert.equal(stamp(value),'—')
})
