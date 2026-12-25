import {test} from 'node:test'
import assert from 'node:assert/strict'
import {languages} from '../src/language.ts'
import {ruleLabels,ruleText} from '../src/ruleCopy.ts'

test('rule messages preserve limits and distinguish the scan from an action',()=>{
  for(const lang of languages){
    const t=ruleText(lang)
    for(const [key,row] of Object.entries(ruleLabels)){
      assert.equal(row.length,languages.length-1)
      assert.ok(t(key).trim(),key)
      assert.equal(t(key)===key,lang==='en',key)
      for(const value of key.match(/\d+/g)??[])assert.ok(t(key).includes(value),key)
    }
    assert.notEqual(t('on'),t('off'))
    assert.notEqual(t('Price check passed.'),t('Price check off.'))
    assert.notEqual(t('A scan does not confirm reinvestment.'),t('Automatic reinvestment status unavailable.'))
  }
})
