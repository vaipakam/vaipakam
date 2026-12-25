import {test} from 'node:test'
import assert from 'node:assert/strict'
import {languages} from '../src/language.ts'
import {lenderLabels,lenderText} from '../src/lenderCopy.ts'
import {instructionTimes} from '../src/positionRules.ts'

test('lender and settlement labels preserve limits and both time refusals',()=>{
  for(const [key,row] of Object.entries(lenderLabels)){
    assert.equal(row.length,languages.length-1,key)
    for(const lang of languages){
      const text=lenderText(lang)(key)
      assert.ok(text.trim(),key)
      assert.equal(text===key,lang==='en',key)
      for(const amount of key.match(/\d+/g)??[])assert.ok(text.includes(amount),key)
    }
  }
  for(const hours of ['0','2161']){
    assert.throws(()=>instructionTimes('0',hours,1n,100000000n),(error:Error)=>Object.hasOwn(lenderLabels,error.message))
  }
})
