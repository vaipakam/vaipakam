import test from 'node:test'
import assert from 'node:assert/strict'
import {languages} from '../src/language.ts'
import {privateLabels, privateText} from '../src/privateCopy.ts'

test('private offers distinguish local removal from cancellation in every language', () => {
  for (const lang of languages) {
    const t = privateText(lang)
    for (const [label, translations] of Object.entries(privateLabels)) {
      assert.equal(translations.length, languages.length - 1)
      assert.ok(t(label)?.trim(), lang + ' ' + label)
      if (lang !== 'en') assert.notEqual(t(label), label, lang + ' ' + label)
    }
    assert.notEqual(t('Remove local copy'), t('Cancel offer'))
    assert.notEqual(t('Outstanding'), t('Cancelled'))
    assert.equal(t('External message 0x1234'), 'External message 0x1234')
    assert.equal(t('constructor'), 'constructor')
  }
})
