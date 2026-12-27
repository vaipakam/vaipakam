import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { languages } from '../src/language.ts'
import { transactionLabel, transactionText } from '../src/transactionText.ts'

test('transaction translations retain each reviewed amount and distinguish roles and permissions', () => {
  const slots = (s: string) => s.match(/\{\w+\}/g)?.sort() ?? []
  const amounts = { amount:'0.00650001 mWETH', due:'10.5555 mUSDC' }
  for (const lang of languages) {
    for (const key of Object.keys(transactionText)) {
      const text = transactionLabel(lang,key)
      assert.ok(text.trim(),lang + key)
      assert.deepEqual(slots(text),slots(key))
      for (const slot of slots(key)) {
        const rendered = transactionLabel(lang,key,amounts)
        assert.ok(rendered.includes(slot === '{amount}' ? amounts.amount : amounts.due))
        assert.deepEqual(slots(rendered),[])
      }
    }
    for (const [a,b] of [['You lend','You borrow'],['Confirm order','Confirm loan'],['Your wallet','Your vault'],
      ['Claim to vault','Claim and withdraw'],['Confirm token approval in your wallet','Confirm the loan in your wallet']]) {
      assert.notEqual(transactionLabel(lang,a),transactionLabel(lang,b))
    }
    for (const raw of ['constructor','__proto__','0x1234', 'Wallet rejected 42 mUSDC']) {
      assert.equal(transactionLabel(lang,raw),raw)
    }
  }
})

test('every transaction movement has a translated effect', () => {
  const source = new URL('../src/',import.meta.url)
  let count = 0
  for (const file of readdirSync(source).filter(name=>name.endsWith('.tsx'))) {
    const code = readFileSync(new URL(file,source),'utf8')
    for (const [flow] of code.matchAll(/<FundFlow\s[\s\S]*?\/>/g)) {
      const effect = flow.split('effect=')[1]
      const phrases = Array.from(effect.matchAll(/['"]([^'"]+\.)['"]/g))
      assert.ok(phrases.length,file)
      for(const [,text] of phrases) assert.ok(Object.hasOwn(transactionText,text),file+' '+text)
      count++
    }
  }
  assert.ok(count >= 9)
})
