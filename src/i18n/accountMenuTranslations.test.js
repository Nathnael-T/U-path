import test from 'node:test'
import assert from 'node:assert/strict'
import { supportedLanguages, translate } from './translations.js'

test('account menu labels are translated for every supported language', () => {
  for (const language of supportedLanguages) {
    assert.ok(translate(language, 'account.menu'))
    assert.ok(translate(language, 'account.openMenu'))
  }
})
